import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { randomBytes } from 'node:crypto';
import { BaseError } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { dataProtection, keyRing } from '@leyyo/protect';
import { MemoryKeyStore } from '@leyyo/protect/testing';
import { webhookEndpoints, webhooks } from '@leyyo/webhook';
import { memoryWebhookStore } from '@leyyo/webhook/testing';
import { errorWatchRegistry, hookChannels, type ErrorAlert } from '../src/index.ts';
import {
  ERROR_ALERT_TYPE,
  webhookErrorAlertNotifier,
} from '../src/error-watch/webhook-alert-notifier.ts';
import { startServer, until, type TestServer } from './server.ts';

let server: TestServer;

beforeAll(async () => {
  server = await startServer({ PROTECT_MASTER_KEYS: randomBytes(32).toString('base64') });
  dataProtection.configure({ store: new MemoryKeyStore() });
  await keyRing.refresh();
  webhooks.use(memoryWebhookStore());
});

afterAll(async () => {
  webhooks.$testReset();
  await server.close();
  hookChannels.$testReset();
  errorWatchRegistry.$testReset();
});

/** Raises an error of a service twice, past a rule that alerts at 2. */
async function alertOf(service: string, name: string): Promise<void> {
  await errorWatchRegistry.setRule({ name, service, alert: { count: 2, withinMs: 60_000 } });
  for (let n = 0; n < 2; n++) {
    await errorWatchRegistry.raised({ name, service, message: 'declined' }, { transport: 'http' });
  }
}

describe('alert notifiers', () => {
  test('[playbook-t129] every notifier gets the alert; a failing one never stops the others or the alert', async () => {
    const got: ErrorAlert[] = [];
    const remove = errorWatchRegistry.addNotifier({
      name: 'chat',
      notify: (alert) => {
        got.push(alert);
        return Promise.resolve();
      },
    });
    const removeBroken = errorWatchRegistry.addNotifier({
      name: 'broken',
      notify: () => Promise.reject(new BaseError('the chat is down')),
    });
    await alertOf('velo-orders', 'velo.orders.PaymentDeclinedError');
    await until(() => got.length === 1);
    testMatch.like(got[0], {
      service: 'velo-orders',
      name: 'velo.orders.PaymentDeclinedError',
      count: 2,
      withinMs: 60_000,
    });
    remove();
    removeBroken();
  });

  test('[playbook-t130] the webhook notifier emits errors.error-alerted to the endpoints of its owner', async () => {
    await webhookEndpoints.create({
      owner: 'ops',
      url: 'https://ops.velo.example/alerts',
      types: ['errors.*'],
    });
    const remove = errorWatchRegistry.addNotifier(webhookErrorAlertNotifier({ owner: 'ops' }));
    await alertOf('velo-invoices', 'velo.invoices.OverdueError');
    const messageId = await vi.waitFor(async () => {
      const { items } = await webhooks.listDeliveries({ owner: 'ops' });
      assert.equal(items.length, 1);
      return items[0]?.messageId ?? '';
    });
    const message = await webhooks.findMessage(messageId);
    const body = JSON.parse(message?.body ?? '{}') as { type?: string; data?: ErrorAlert };
    assert.equal(body.type, ERROR_ALERT_TYPE);
    assert.equal(body.data?.name, 'velo.invoices.OverdueError');
    remove();
  });
});
