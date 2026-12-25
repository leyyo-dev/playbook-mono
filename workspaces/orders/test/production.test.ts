import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import type { HttpReply } from '@leyyo/server';
import { vitestKit } from '@leyyo/test/vitest';
import '../src/index.ts';

const KEY = 'zofia-key-0001';

const app = vitestKit.useTestApp({
  config: { NODE_ENV: 'production', ORDERS_API_KEYS: `zofia-wojcik:${KEY}` },
  http: { contextPath: 'playbook-orders' },
});

const listed = (headers: Record<string, string>): Promise<HttpReply> =>
  app().inject({ method: 'GET', path: '/playbook-orders/orders', headers });

describe('in production', () => {
  test('[playbook-t183] the orders routes answer a customer with a key, and 401 without one', async () => {
    // A route the server finds no security on is closed in production (500).
    const reply = await listed({ 'api-key': KEY });
    assert.equal(reply.status, 200, JSON.stringify(reply.body));
    assert.equal((await listed({})).status, 401);
  });
});
