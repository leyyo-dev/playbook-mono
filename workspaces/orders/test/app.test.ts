import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, lifecycle, provider } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { httpServer } from '@leyyo/server';
import { orderStore } from '../src/index.ts';
import { runEach, startOnFreePort } from '../../../test/support.ts';

type Json = Record<string, unknown>;

/** The example of the JSON content of a request body or an answer. */
const exampleOf = (part: unknown): Json =>
  (part as { content: Record<string, { example: Json }> }).content['application/json']?.example ??
  {};

// The keys of two customers.
const ALICE = 'alice-key-0001';
const BOB = 'bob-key-0002';

let baseUrl = '';
let doc: Json = {};

/** Undoes a start, also a failed one: the lifecycle, the server, the store and the config. */
const reset = (): Promise<void> =>
  runEach([
    async () => {
      if (lifecycle.state === 'running') {
        await lifecycle.stop();
      }
    },
    () => {
      lifecycle.$testReset();
    },
    () => {
      httpServer.$testReset();
    },
    () => {
      provider.$testClear('http-server');
    },
    () => {
      provider.$testClear('api-doc');
    },
    () => {
      orderStore.$testReset();
    },
    () => {
      config.$testReset();
    },
  ]);

beforeAll(async () => {
  const port = await startOnFreePort(async (free) => {
    config.load({
      sources: [
        testTool.source({
          PRJ_HOST: '127.0.0.1',
          PRJ_PORT: String(free),
          ORDERS_API_KEYS: `alice:${ALICE};bob:${BOB};broken`,
        }),
      ],
    });
    await lifecycle.start();
    return free;
  }, reset);
  baseUrl = `http://127.0.0.1:${String(port)}/playbook-orders`;
  doc = (await (await fetch(`${baseUrl}/infra/openapi.json`)).json()) as Json;
});

afterAll(reset);

describe('[1.1] the OpenAPI document', () => {
  test('[1.1.1] is served with Swagger UI next to it', async () => {
    assert.equal(doc['openapi'], '3.1.0');
    assert.equal((await fetch(`${baseUrl}/infra/openapi`)).status, 200);
  });

  test('[1.1.2] every parameter, body and answer has a sample that follows its rules', () => {
    const paths = doc['paths'] as Record<string, Record<string, Json>>;
    const create = paths['/playbook-orders/orders']?.['post'] ?? {};
    const body = exampleOf(create['requestBody']);
    // The developer's examples: of the class and of the fields.
    assert.equal(body['note'], 'Leave it at the door');
    testMatch.same(body['tags'], ['gift', 'express']);
    // The validators' samples and the formats.
    assert.match(String(body['email']), /@example\.com$/);
    assert.equal(body['paymentToken'], '********');
    assert.equal(typeof body['refundIban'], 'string');
    // The list takes only the paging in its query (`pag`); the filters go in a body.
    const list = paths['/playbook-orders/orders']?.['get'] ?? {};
    const parameters = (list['parameters'] as Json[]).map((p) => p['name']);
    testMatch.same(parameters, testMatch.someOf(['limit', 'offset']));
    assert.ok(!parameters.includes('status'));
    const filter = paths['/playbook-orders/orders/filter']?.['post'] ?? {};
    testMatch.same(Object.keys(exampleOf(filter['requestBody'])), testMatch.someOf(['where']));
    const one = paths['/playbook-orders/orders/{orderId}']?.['get'] ?? {};
    const order = exampleOf((one['responses'] as Json)['200']);
    assert.notEqual(order['id'], (order['lines'] as Json[])[0]?.['productId']);
  });

  test('[1.1.3] the samples of a request are a request the server takes', async () => {
    const paths = doc['paths'] as Record<string, Record<string, Json>>;
    const create = paths['/playbook-orders/orders']?.['post'] ?? {};
    const [key] = create['parameters'] as Json[];
    const reply = await fetch(`${baseUrl}/orders`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'idempotency-key': String(key?.['example']),
        'api-key': ALICE,
      },
      body: JSON.stringify(exampleOf(create['requestBody'])),
    });
    assert.equal(reply.status, 201);
    const order = (await reply.json()) as Json;
    const read = await fetch(`${baseUrl}/orders/${String(order['id'])}`, {
      headers: { 'api-key': ALICE },
    });
    assert.equal(((await read.json()) as Json)['email'], order['email']);
  });
});

/** The sample body of `POST /orders`, with changes. */
const sampleOrder = (changes: Json = {}): Json => {
  const paths = doc['paths'] as Record<string, Record<string, Json>>;
  return { ...exampleOf(paths['/playbook-orders/orders']?.['post']?.['requestBody']), ...changes };
};

/** Places an order as a customer under an idempotency key. */
const place = (apiKey: string, key: string, body: Json): Promise<Response> =>
  fetch(`${baseUrl}/orders`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': key, 'api-key': apiKey },
    body: JSON.stringify(body),
  });

describe('[1.2] the customers of the orders', () => {
  test('[1.2.1] without a key of ORDERS_API_KEYS every orders route answers 401', async () => {
    assert.equal((await fetch(`${baseUrl}/orders`)).status, 401);
    assert.equal(
      (await fetch(`${baseUrl}/orders`, { headers: { 'api-key': 'wrong' } })).status,
      401,
    );
    // A malformed entry of the config is no key.
    assert.equal(
      (await fetch(`${baseUrl}/orders`, { headers: { 'api-key': 'broken' } })).status,
      401,
    );
    const key = crypto.randomUUID();
    assert.equal((await place('', key, sampleOrder())).status, 401);
    assert.equal((await fetch(`${baseUrl}/infra/openapi.json`)).status, 200);
  });

  test('[1.2.2] a customer lists and reads only its own orders', async () => {
    const mine = (await (await place(BOB, crypto.randomUUID(), sampleOrder())).json()) as Json;
    const listOf = async (apiKey: string): Promise<string[]> =>
      (
        (await // fetch sends `Accept-Language: *`, which is no locale.
        (
          await fetch(`${baseUrl}/orders`, {
            headers: { 'api-key': apiKey, 'accept-language': 'en' },
          })
        ).json()) as { items: Json[] }
      ).items.map((o) => String(o['id']));
    testMatch.same(await listOf(BOB), [mine['id']]);
    assert.ok(!((await listOf(ALICE)) as unknown[]).includes(mine['id']));
    const read = (apiKey: string): Promise<Response> =>
      fetch(`${baseUrl}/orders/${String(mine['id'])}`, { headers: { 'api-key': apiKey } });
    assert.equal((await read(BOB)).status, 200);
    assert.equal((await read(ALICE)).status, 404);
  });

  test('[1.2.3] an idempotency key is the customer’s own and holds one order', async () => {
    const key = crypto.randomUUID();
    const first = await place(ALICE, key, sampleOrder());
    assert.equal(first.status, 201);
    const id = ((await first.json()) as Json)['id'];
    // The same key with the same order: the first order again.
    const again = await place(ALICE, key, sampleOrder());
    assert.equal(((await again.json()) as Json)['id'], id);
    // The same key with another order: refused.
    const other = await place(ALICE, key, sampleOrder({ note: 'another order' }));
    assert.equal(other.status, 422);
    assert.equal(
      ((await other.json()) as Json)['name'],
      'leyyo.playbook.orders.IdempotencyKeyReusedError',
    );
    // Another customer with the same key places its own order.
    const bob = await place(BOB, key, sampleOrder({ note: 'another order' }));
    assert.equal(bob.status, 201);
    assert.notEqual(((await bob.json()) as Json)['id'], id);
  });
});

describe('[1.3] the list of the orders follows pag', () => {
  /** A list call of a customer; the body makes it `POST /orders/filter`. */
  const list = async (path: string, body?: Json): Promise<{ status: number; body: Json }> => {
    const reply = await fetch(`${baseUrl}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'content-type': 'application/json', 'api-key': BOB, 'accept-language': 'en' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: reply.status, body: (await reply.json()) as Json };
  };

  test('[1.3.1] GET takes only the paging; the filters go to POST /orders/filter', async () => {
    const izmir = sampleOrder({
      address: { street: 'Main 1', city: 'Izmir', country: 'TR' },
      note: 'filter',
    });
    await place(BOB, crypto.randomUUID(), izmir);
    const all = await list('/orders?limit=100&status=paid');
    // A filter in the query is no filter.
    assert.ok((all.body['items'] as Json[]).length > 0);
    const found = await list('/orders/filter?limit=1', {
      where: [
        { name: 'status', op: 'in', values: ['draft', 'paid'] },
        { name: 'address.city', op: 'eq', values: ['Izmir'] },
      ],
      orderBy: [{ name: 'createdAt', direction: 'desc' }],
    });
    assert.equal(found.status, 200);
    testMatch.same(found.body['pagination'], { limit: 1, offset: 0, total: 1 });
    testMatch.like((found.body['items'] as Json[])[0]?.['address'], { city: 'Izmir' });
  });

  test('[1.3.2] a field or an operator the list does not take is a 400', async () => {
    const refused = await list('/orders/filter', {
      where: [{ name: 'paymentToken', op: 'eq', values: ['x'] }],
    });
    assert.equal(refused.status, 400);
    const wrongOp = await list('/orders/filter', {
      where: [{ name: 'total', op: 'starts', values: [1] }],
    });
    assert.equal(wrongOp.status, 400);
  });
});
