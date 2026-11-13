import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer } from 'node:net';
import { config, lifecycle, provider, type ConfigSource } from '@leyyo/core';
import { httpServer } from '@leyyo/server';
import { orderStore } from '../src/index.ts';

/** A config source of a test, from a map of keys. */
const keysOf = (keys: Readonly<Record<string, string>>): ConfigSource => ({
  name: 'test',
  keys: () => Object.keys(keys),
  get: (key: string) => keys[key],
});

/** A port nobody listens on: `PRJ_PORT` takes 1-65535, not 0. */
const freePort = (): Promise<number> =>
  new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      probe.close(() => {
        resolve(port);
      });
    });
  });

type Json = Record<string, unknown>;

/** The example of the JSON content of a request body or an answer. */
const exampleOf = (part: unknown): Json =>
  (part as { content: Record<string, { example: Json }> }).content['application/json']?.example ??
  {};

let baseUrl = '';
let doc: Json = {};

beforeAll(async () => {
  const port = String(await freePort());
  config.load({ sources: [keysOf({ PRJ_HOST: '127.0.0.1', PRJ_PORT: port })] });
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
      },
      body: JSON.stringify(exampleOf(create['requestBody'])),
    });
    expect(reply.status).toBe(201);
    const order = (await reply.json()) as Json;
    const read = await fetch(`${baseUrl}/orders/${String(order['id'])}`);
    expect(((await read.json()) as Json)['email']).toBe(order['email']);
  });
});
