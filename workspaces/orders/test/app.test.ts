import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config, lifecycle, provider } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { httpServer } from '@leyyo/server';
import { orderStore } from '../src/index.ts';
import { freePort } from '../../../test/support.ts';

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

beforeAll(async () => {
  const port = String(await freePort());
  config.load({
    sources: [
      testTool.source({
        PRJ_HOST: '127.0.0.1',
        PRJ_PORT: port,
        ORDERS_API_KEYS: `alice:${ALICE};bob:${BOB};broken`,
      }),
    ],
  });
  await lifecycle.start();
  baseUrl = `http://127.0.0.1:${port}/playbook-orders`;
  doc = (await (await fetch(`${baseUrl}/infra/openapi.json`)).json()) as Json;
});

afterAll(async () => {
  if (lifecycle.state === 'running') {
    await lifecycle.stop();
  }
  lifecycle.$testReset();
  httpServer.$testReset();
  provider.$testClear('http-server');
  provider.$testClear('api-doc');
  orderStore.$testReset();
  config.$testReset();
});

describe('[1.1] the OpenAPI document', () => {
  it('[1.1.1] is served with Swagger UI next to it', async () => {
    expect(doc['openapi']).toBe('3.1.0');
    expect((await fetch(`${baseUrl}/infra/openapi`)).status).toBe(200);
  });

  it('[1.1.2] every parameter, body and answer has a sample that follows its rules', () => {
    const paths = doc['paths'] as Record<string, Record<string, Json>>;
    const create = paths['/playbook-orders/orders']?.['post'] ?? {};
    const body = exampleOf(create['requestBody']);
    // The developer's examples: of the class and of the fields.
    expect(body['note']).toBe('Leave it at the door');
    expect(body['tags']).toEqual(['gift', 'express']);
    // The validators' samples and the formats.
    expect(body['email']).toMatch(/@example\.com$/);
    expect(body['paymentToken']).toBe('********');
    expect(typeof body['refundIban']).toBe('string');
    const list = paths['/playbook-orders/orders']?.['get'] ?? {};
    const parameters = list['parameters'] as Json[];
    const status = parameters.find((p) => p['name'] === 'status');
    expect(['draft', 'paid', 'shipped', 'cancelled']).toContain(status?.['example']);
    const one = paths['/playbook-orders/orders/{orderId}']?.['get'] ?? {};
    const order = exampleOf((one['responses'] as Json)['200']);
    expect(order['id']).not.toBe((order['lines'] as Json[])[0]?.['productId']);
  });

  it('[1.1.3] the samples of a request are a request the server takes', async () => {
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
    expect(reply.status).toBe(201);
    const order = (await reply.json()) as Json;
    const read = await fetch(`${baseUrl}/orders/${String(order['id'])}`, {
      headers: { 'api-key': ALICE },
    });
    expect(((await read.json()) as Json)['email']).toBe(order['email']);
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
  it('[1.2.1] without a key of ORDERS_API_KEYS every orders route answers 401', async () => {
    expect((await fetch(`${baseUrl}/orders`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/orders`, { headers: { 'api-key': 'wrong' } })).status).toBe(
      401,
    );
    // A malformed entry of the config is no key.
    expect((await fetch(`${baseUrl}/orders`, { headers: { 'api-key': 'broken' } })).status).toBe(
      401,
    );
    const key = crypto.randomUUID();
    expect((await place('', key, sampleOrder())).status).toBe(401);
    expect((await fetch(`${baseUrl}/infra/openapi.json`)).status).toBe(200);
  });

  it('[1.2.2] a customer lists and reads only its own orders', async () => {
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
    expect(await listOf(BOB)).toEqual([mine['id']]);
    expect(await listOf(ALICE)).not.toContain(mine['id']);
    const read = (apiKey: string): Promise<Response> =>
      fetch(`${baseUrl}/orders/${String(mine['id'])}`, { headers: { 'api-key': apiKey } });
    expect((await read(BOB)).status).toBe(200);
    expect((await read(ALICE)).status).toBe(404);
  });

  it('[1.2.3] an idempotency key is the customer’s own and holds one order', async () => {
    const key = crypto.randomUUID();
    const first = await place(ALICE, key, sampleOrder());
    expect(first.status).toBe(201);
    const id = ((await first.json()) as Json)['id'];
    // The same key with the same order: the first order again.
    const again = await place(ALICE, key, sampleOrder());
    expect(((await again.json()) as Json)['id']).toBe(id);
    // The same key with another order: refused.
    const other = await place(ALICE, key, sampleOrder({ note: 'another order' }));
    expect(other.status).toBe(422);
    expect(((await other.json()) as Json)['name']).toBe(
      'leyyo.playbook.orders.IdempotencyKeyReusedError',
    );
    // Another customer with the same key places its own order.
    const bob = await place(BOB, key, sampleOrder({ note: 'another order' }));
    expect(bob.status).toBe(201);
    expect(((await bob.json()) as Json)['id']).not.toBe(id);
  });
});
