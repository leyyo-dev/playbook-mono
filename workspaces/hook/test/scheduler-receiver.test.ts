import { afterAll, afterEach, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { logger } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { hookChannels } from '../src/index.ts';
import { startServer, until, type TestServer } from './server.ts';

let server: TestServer;

beforeAll(async () => {
  server = await startServer();
});

afterEach(() => {
  hookChannels.$testReset();
  logger.$testReset();
});

afterAll(async () => {
  await server.close();
});

describe('the scheduler sample', () => {
  test('[playbook-t180] logs the known fields of an event and nothing else it carries', async () => {
    const lines = logger.$testCapture();
    const transport = server.transport('billing');
    const run = { service: 'billing', job: 'billing.Nightly', runId: 'r-1', status: 'succeeded' };
    await transport.send('scheduler.finished', { ...run, payload: { card: '4111' } });
    testMatch.same(lines.find((l) => l.message === 'scheduler event')?.fields, {
      event: 'finished',
      ...run,
    });
  });

  test('[playbook-t181] a triggered job reaches one pod of the service; without a service it is refused', async () => {
    const trigger = '/scheduler/jobs/billing.Nightly/trigger';
    await assert.rejects(
      server.client().post(trigger, {}),
      testMatch.error({ name: 'ValidationError' }),
    );
    const seen: unknown[] = [];
    const stops = await Promise.all(
      ['a', 'b'].map((pod) =>
        server.transport('billing', pod).consume(
          'scheduler.trigger-job',
          (data) => {
            seen.push(data);
            return Promise.resolve();
          },
          { mode: 'shared' },
        ),
      ),
    );
    await server.client().post(trigger, { service: 'billing', by: 'ops' });
    await until(() => seen.length > 0);
    await Promise.all(stops.map((stop) => stop()));
    testMatch.same(seen, [{ job: 'billing.Nightly', service: 'billing', by: 'ops' }]);
  });
});
