import { createHash } from 'node:crypto';
import { IdempotencyKeyReusedError } from './errors/idempotency-key-reused.error.ts';
import type { NewOrderDto, OrderDto } from './orders.api.ts';

/** The order a customer placed under an idempotency key, with the digest of what was sent. */
interface PlacedOrder {
  readonly orderId: string;
  readonly digest: string;
}

/**
 * The orders, kept in memory: this is an example, a restart forgets them. Every order belongs to
 * the customer who placed it, who alone sees it.
 */
class OrderStore {
  private readonly _orders = new Map<string, OrderDto>();
  private readonly _owners = new Map<string, string>();
  private readonly _byKey = new Map<string, PlacedOrder>();

  /** The orders of a customer, newest first. */
  list(customer: string): readonly OrderDto[] {
    return [...this._orders.values()].reverse().filter((o) => this._owners.get(o.id) === customer);
  }

  /** One order of a customer; `undefined` when there is none (or it is another customer's). */
  find(customer: string, id: string): OrderDto | undefined {
    return this._owners.get(id) === customer ? this._orders.get(id) : undefined;
  }

  /**
   * Places an order once per idempotency key of the customer: the same key with the same order
   * gives the first order again; the keys of other customers never meet.
   * @throws {IdempotencyKeyReusedError} for the same key with another order.
   */
  create(customer: string, input: NewOrderDto): OrderDto {
    const key = `${customer}\n${input.idempotencyKey}`;
    const digest = this._digestOf(input);
    const placed = this._byKey.get(key);
    const first = placed === undefined ? undefined : this._orders.get(placed.orderId);
    if (placed !== undefined && first !== undefined) {
      if (placed.digest !== digest) {
        throw new IdempotencyKeyReusedError();
      }
      return first;
    }
    const order: OrderDto = {
      id: crypto.randomUUID(),
      status: 'draft',
      email: input.email,
      address: input.address,
      lines: input.lines,
      total: input.lines.reduce((sum, i) => sum + i.price * i.quantity, 0),
      createdAt: new Date(),
    };
    this._orders.set(order.id, order);
    this._owners.set(order.id, customer);
    this._byKey.set(key, { orderId: order.id, digest });
    return order;
  }

  /** Forgets every order; for tests only. */
  $testReset(): void {
    this._orders.clear();
    this._owners.clear();
    this._byKey.clear();
  }

  /** The digest of an order as sent, without its key: the same fields give the same digest. */
  private _digestOf(input: NewOrderDto): string {
    const order = Object.entries(input).filter(([field]) => field !== 'idempotencyKey');
    return createHash('sha256')
      .update(this._canonical(Object.fromEntries(order)))
      .digest('hex');
  }

  /** JSON with the keys of every object sorted, so the order of the fields does not count. */
  private _canonical(value: unknown): string {
    if (Array.isArray(value)) {
      return `[${value.map((v) => this._canonical(v)).join(',')}]`;
    }
    if (typeof value === 'object' && value !== null) {
      const entries = Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${this._canonical(v)}`).join(',')}}`;
    }
    return JSON.stringify(value);
  }
}

/** The orders of the application. */
export const orderStore = new OrderStore();
