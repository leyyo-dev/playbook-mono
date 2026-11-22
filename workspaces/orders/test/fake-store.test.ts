import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { UnauthorizedError } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { HTTP_REQUEST, type HttpRequest } from '@leyyo/server';
import { testKit } from '@leyyo/test';
import { vitestKit } from '@leyyo/test/vitest';
import {
  veloBranches,
  veloCities,
  veloCurrencies,
  veloFactories,
  veloPeople,
  type VeloOrder,
} from '@leyyo/test-velo';
import { OrdersController, OrderStore } from '../src/index.ts';
import type { NewOrderDto, OrderDto } from '../src/orders/orders.api.ts';

/** A Velo order of the factory as the orders service answers it. */
const dtoOf = (order: VeloOrder): OrderDto => {
  const branch = veloBranches.find((b) => b.id === order.branch);
  const city = veloCities.find((c) => c.id === branch?.city);
  const minorUnits = veloCurrencies.find((c) => c.code === order.total.currency)?.minorUnits ?? 2;
  return {
    id: crypto.randomUUID(),
    status: order.status === 'open' ? 'draft' : order.status,
    email: veloPeople.find((p) => p.id === order.customer)?.email ?? '',
    address: {
      street: `${branch?.address.street ?? ''} ${branch?.address.number ?? ''}`,
      city: city?.name ?? '',
      country: city?.country ?? '',
    },
    lines: order.lines.map((i) => ({
      productId: crypto.randomUUID(),
      quantity: i.quantity,
      price: i.unitPrice.amount / 10 ** minorUnits,
      currency: i.unitPrice.currency,
    })),
    total: order.total.amount / 10 ** minorUnits,
    createdAt: new Date(order.createdAt),
  };
};

/**
 * A store that stands in for the real one: it serves the paid orders of Velo's factory, each to
 * the customer the factory gave it, and keeps what is placed without storing it.
 */
class VeloOrderStore extends OrderStore {
  readonly orders: readonly { customer: string; order: OrderDto }[] = veloFactories.orders
    .count(4)
    .state('paid')
    .make()
    .map((o) => ({ customer: o.customer, order: dtoOf(o) }));
  readonly placed: { customer: string; input: NewOrderDto }[] = [];

  override list(customer: string): readonly OrderDto[] {
    return this.orders.filter((i) => i.customer === customer).map((i) => i.order);
  }

  override find(customer: string, id: string): OrderDto | undefined {
    return this.list(customer).find((o) => o.id === id);
  }

  override create(customer: string, input: NewOrderDto): OrderDto {
    this.placed.push({ customer, input });
    const [first] = this.orders;
    assert.ok(first !== undefined);
    return first.order;
  }
}

const store = new VeloOrderStore();
const [seeded] = store.orders;
assert.ok(seeded !== undefined);
const CUSTOMER = seeded.customer;
const KEY = `${CUSTOMER}-key`;
const PERSON = veloPeople.find((p) => p.id === CUSTOMER);
assert.ok(PERSON?.phone !== undefined, 'the first paid order is of a customer with a phone');

const app = vitestKit.useTestApp({
  config: { ORDERS_API_KEYS: `${CUSTOMER}:${KEY}` },
  http: { contextPath: 'playbook-orders' },
  // Nest's `overrideProvider(OrderStore).useValue(store)`: the controller gets the fake.
  overrides: [{ key: OrderStore, provider: { useValue: store } }],
});

describe('the order store replaced through overrides', () => {
  test('[playbook-t121] the controller serves the orders of the fake store', async () => {
    assert.equal(app().get(OrderStore), store);
    const reply = await app().inject({
      method: 'GET',
      path: '/playbook-orders/orders',
      headers: { 'api-key': KEY },
    });
    assert.equal(reply.status, 200);
    const items = (reply.body as { items: { id: string; status: string }[] }).items;
    testMatch.same(
      items.map((i) => i.id),
      store.list(CUSTOMER).map((o) => o.id),
    );
    assert.ok(items.length > 0 && items.every((i) => i.status === 'paid'));
  });

  test('[playbook-t122] app.call runs a handler through its checks without a server', async () => {
    const input = { orderId: seeded.order.id };
    // No HTTP request, so no Api-Key: @OrdersAuth refuses the call as it would refuse a request.
    testKit.assertFailure(await app().call(OrdersController, 'one', input), UnauthorizedError);
    // The request the check reads, given in the call's context.
    const request: HttpRequest = {
      method: 'GET',
      path: `/orders/${seeded.order.id}`,
      params: input,
      query: {},
      headers: { 'api-key': KEY },
      body: undefined,
      files: {},
    };
    const outcome = await app().call(OrdersController, 'one', input, {
      prepare: (ctx) => {
        ctx.setLocal(HTTP_REQUEST, request);
      },
    });
    testKit.assertSuccess(outcome);
    testMatch.like(outcome.body, { id: seeded.order.id, status: 'paid' });
  });

  test('[playbook-t123] an order placed through the controller reaches the fake', async () => {
    const reply = await app().inject({
      method: 'POST',
      path: '/playbook-orders/orders',
      headers: { 'api-key': KEY, 'idempotency-key': crypto.randomUUID() },
      body: {
        email: PERSON.email,
        phone: PERSON.phone,
        address: seeded.order.address,
        lines: seeded.order.lines,
        paymentToken: 'tok_visa_velo',
      },
    });
    assert.equal(reply.status, 201);
    assert.equal(store.placed.length, 1);
    testMatch.like(store.placed[0], {
      customer: CUSTOMER,
      input: { paymentToken: 'tok_visa_velo' },
    });
  });
});
