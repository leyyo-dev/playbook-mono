import type { NewOrderDto, OrderDto } from './orders.api.ts';

/** The orders, kept in memory: this is an example, a restart forgets them. */
class OrderStore {
  private readonly _orders = new Map<string, OrderDto>();
  private readonly _byKey = new Map<string, string>();

  /** The orders, newest first. */
  list(): readonly OrderDto[] {
    return [...this._orders.values()].reverse();
  }

  /** One order; `undefined` when there is none. */
  find(id: string): OrderDto | undefined {
    return this._orders.get(id);
  }

  /** Places an order once per idempotency key; the same key gives the first order again. */
  create(input: NewOrderDto): OrderDto {
    const known = this._byKey.get(input.idempotencyKey);
    const first = known === undefined ? undefined : this._orders.get(known);
    if (first !== undefined) {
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
    this._byKey.set(input.idempotencyKey, order.id);
    return order;
  }

  /** Forgets every order; for tests only. */
  $testReset(): void {
    this._orders.clear();
    this._byKey.clear();
  }
}

/** The orders of the application. */
export const orderStore = new OrderStore();
