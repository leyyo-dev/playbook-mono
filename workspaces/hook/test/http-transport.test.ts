import { afterAll, afterEach, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { DeveloperError, ForbiddenError, logger, UnauthorizedError } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { hookChannels } from '../src/index.ts';
import { hookAuthPolicy } from '../src/hooks/hook-auth.ts';
import { HookChannelInvalidError } from '../src/hooks/errors/hook-channel-invalid.error.ts';
import { HookChannelUnknownError } from '../src/hooks/errors/hook-channel-unknown.error.ts';
import type { HookPollResponse } from '@leyyo/http';
import { startServer, until, type TestServer } from './server.ts';

let server: TestServer;

beforeAll(async () => {
  server = await startServer();
});

afterEach(() => {
  hookChannels.$testReset();
});

afterAll(async () => {
  await server.close();
});

/** One poll of a channel, as an instance of a service polls it. */
const poll = async (
  channel: string,
  query: Record<string, string | undefined>,
): Promise<HookPollResponse> =>
  (await server.client().get<HookPollResponse>(`/leyyo/hooks/${channel}`, { query })).body;

describe('the HTTP transport', () => {
  test('[playbook-t61] send keeps the event on its channel, and a consumer reads it', async () => {
    const transport = server.transport('billing');
    await transport.send('demo.happened', { n: 1 });
    await transport.send('demo.happened', { n: 2 });
    const seen: unknown[] = [];
    const stop = await transport.consume('demo.happened', (data) => {
      seen.push(data);
      return Promise.resolve();
    });
    await until(() => seen.length === 2);
    await transport.send('demo.happened', { n: 3 });
    await until(() => seen.length === 3);
    await stop();
    testMatch.same(seen, [{ n: 1 }, { n: 2 }, { n: 3 }]);
  });

  test('[playbook-t62] request is answered by the module of its channel', async () => {
    const transport = server.transport('billing');
    const answer = await transport.request<unknown[]>('sources.connections', { area: 'sql' });
    testMatch.same(answer, []);
  });

  test('[playbook-t63] a request no module answers is refused, revived on the client', async () => {
    const transport = server.transport('billing');
    const refused = transport.request('nobody.answers', {});
    await assert.rejects(refused, HookChannelUnknownError);
    await assert.rejects(refused, testMatch.error({ params: { channel: 'nobody.answers' } }));
  });

  test('[playbook-t64] a path that is no channel is a 400', async () => {
    await assert.rejects(server.client().get('/leyyo/hooks/NotAChannel'), HookChannelInvalidError);
  });

  test('[playbook-t65] shared: the instances of a group split the items, each item once', async () => {
    for (const n of [1, 2, 3]) {
      await hookChannels.write('demo.do-it', { n });
    }
    // A new group starts at the oldest item kept, as a first broadcast poll does.
    const first = await poll('demo.do-it', { mode: 'shared', group: 'billing', instance: 'a' });
    await hookChannels.write('demo.do-it', { n: 4 });
    const second = await poll('demo.do-it', { mode: 'shared', group: 'billing', instance: 'b' });
    const third = await poll('demo.do-it', { mode: 'shared', group: 'billing', instance: 'a' });
    testMatch.same(first.items, [{ n: 1 }, { n: 2 }, { n: 3 }]);
    testMatch.same(second.items, [{ n: 4 }]);
    testMatch.same(third.items, []);
    // Another group has a cursor of its own.
    const audit = await poll('demo.do-it', { mode: 'shared', group: 'audit', instance: 'a' });
    assert.equal(audit.items.length, 4);
  });

  test('[playbook-t66] broadcast: every instance reads every item with its own cursor', async () => {
    for (const n of [1, 2]) {
      await hookChannels.write('demo.clear-cache', { n });
    }
    const a = await poll('demo.clear-cache', {
      mode: 'broadcast',
      group: 'billing',
      instance: 'a',
    });
    const b = await poll('demo.clear-cache', {
      mode: 'broadcast',
      group: 'billing',
      instance: 'b',
    });
    testMatch.same(a.items, [{ n: 1 }, { n: 2 }]);
    testMatch.same(b.items, [{ n: 1 }, { n: 2 }]);
    await hookChannels.write('demo.clear-cache', { n: 3 });
    const next = await poll('demo.clear-cache', {
      mode: 'broadcast',
      instance: 'a',
      after: a.cursor,
    });
    testMatch.same(next.items, [{ n: 3 }]);
  });

  test('[playbook-t67] an unknown mode is a 400', async () => {
    await assert.rejects(
      poll('demo.x', { mode: 'sometimes' }),
      testMatch.error({
        name: 'BadRequestError',
      }),
    );
  });
  test('[playbook-t68] shared: concurrent polls of a group never get the same items', async () => {
    for (let n = 0; n < 50; n++) {
      await hookChannels.write('demo.race', { n });
    }
    const polls = await Promise.all(
      ['a', 'b', 'c', 'd'].map((instance) =>
        poll('demo.race', { mode: 'shared', group: 'billing', instance }),
      ),
    );
    const all = polls.flatMap((p) => p.items as { n: number }[]).map((i) => i.n);
    assert.equal(new Set(all).size, all.length);
  });

  test('[playbook-t69] two instances consuming shared take each item once between them', async () => {
    const seen: { instance: string; n: number }[] = [];
    const stops = await Promise.all(
      ['a', 'b'].map((instance) =>
        server.transport('billing', instance).consume(
          'demo.split',
          (data) => {
            seen.push({ instance, n: (data as { n: number }).n });
            return Promise.resolve();
          },
          { mode: 'shared' },
        ),
      ),
    );
    for (let n = 1; n <= 6; n++) {
      await hookChannels.write('demo.split', { n });
    }
    await until(() => seen.length === 6);
    await Promise.all(stops.map((stop) => stop()));
    testMatch.same(seen.map((s) => s.n).sort(), [1, 2, 3, 4, 5, 6]);
  });

  test('[playbook-t70] two instances consuming broadcast take every item each', async () => {
    const seen: string[] = [];
    const stops = await Promise.all(
      ['a', 'b'].map((instance) =>
        server.transport('billing', instance).consume(
          'demo.flush',
          (data) => {
            seen.push(`${instance}${String((data as { n: number }).n)}`);
            return Promise.resolve();
          },
          { mode: 'broadcast' },
        ),
      ),
    );
    for (const n of [1, 2]) {
      await hookChannels.write('demo.flush', { n });
    }
    await until(() => seen.length === 4);
    await Promise.all(stops.map((stop) => stop()));
    testMatch.same(seen.sort(), ['a1', 'a2', 'b1', 'b2']);
  });
});

describe('authentication', () => {
  let secured: TestServer;

  beforeAll(async () => {
    await server.close();
    secured = await startServer({ HOOK_TOKENS: 'token-1;token-2', HOOK_API_KEYS: 'key-1' });
  });

  afterAll(async () => {
    await secured.close();
    server = await startServer();
  });

  test('[playbook-t71] without a token or key the routes answer 401', async () => {
    await assert.rejects(secured.transport('billing').send('demo.x', {}), UnauthorizedError);
    await assert.rejects(secured.client().get('/registry/sources/connections'), UnauthorizedError);
  });

  test('[playbook-t72] a bearer token or an Api-Key of the config is let through', async () => {
    await secured.client({ token: 'token-2' }).post('/leyyo/hooks/demo.x', { a: 1 });
    await secured.client({ apiKey: 'key-1' }).post('/leyyo/hooks/demo.x', { a: 2 });
    await assert.rejects(
      secured.client({ apiKey: 'wrong' }).post('/leyyo/hooks/demo.x', {}),
      UnauthorizedError,
    );
  });
});

describe('without credentials outside a developer machine', () => {
  let closed: TestServer;

  beforeAll(async () => {
    await server.close();
    closed = await startServer({ IS_LOCAL: 'false' });
  });

  afterAll(async () => {
    await closed.close();
    server = await startServer();
  });

  test('[playbook-t73] every route answers 401', async () => {
    assert.equal(hookAuthPolicy.isOpen(), false);
    await assert.rejects(closed.transport('billing').send('demo.x', {}), UnauthorizedError);
    await assert.rejects(closed.client().get('/registry/sources/connections'), UnauthorizedError);
  });

  test('[playbook-t74] the start fails with leyyo.playbook.hook.no-credentials', () => {
    assert.equal(
      testTool.codeOf(() => {
        hookAuthPolicy.check();
      }),
      'leyyo.playbook.hook.no-credentials',
    );
  });
});

describe('operators and the command channels', () => {
  let secured: TestServer;

  beforeAll(async () => {
    await server.close();
    secured = await startServer({
      HOOK_TOKENS: 'service-1',
      HOOK_OPERATOR_TOKENS: 'operator-1',
      HOOK_OPERATOR_API_KEYS: 'operator-key',
    });
  });

  afterAll(async () => {
    await secured.close();
    server = await startServer();
  });

  test('[playbook-t75] a service token reads and sends events but queues no command; an operator does all', async () => {
    const service = secured.client({ token: 'service-1' });
    await service.get('/registry/scheduler/services');
    await service.post('/leyyo/hooks/demo.x', { a: 1 });
    await assert.rejects(
      service.post('/registry/scheduler/stop-all', { service: 'billing' }),
      UnauthorizedError,
    );
    await assert.rejects(
      service.post('/registry/scheduler/jobs/billing.Nightly/trigger', { service: 'billing' }),
      UnauthorizedError,
    );
    await assert.rejects(
      service.post('/registry/scheduler/runs/r-1/cancel', { service: 'billing' }),
      UnauthorizedError,
    );
    const operator = secured.client({ token: 'operator-1' });
    await operator.get('/registry/scheduler/services');
    await operator.post('/leyyo/hooks/demo.x', { a: 2 });
    await operator.post('/registry/scheduler/stop-all', { service: 'billing' });
    await secured
      .client({ apiKey: 'operator-key' })
      .post('/registry/scheduler/jobs/billing.Nightly/trigger', { service: 'billing' });
    testMatch.same(Object.keys(await hookChannels.channels()).sort(), [
      'demo.x',
      'scheduler.stop-all',
      'scheduler.trigger-job',
    ]);
  });

  test('[playbook-t76] a post to a command channel is refused, whoever sends it; the server writes it alone', async () => {
    const lines = logger.$testCapture();
    try {
      for (const auth of [{ token: 'service-1' }, { token: 'operator-1' }]) {
        await assert.rejects(
          secured.client(auth).post('/leyyo/hooks/scheduler.stop-all', {}),
          ForbiddenError,
        );
      }
      assert.equal((await hookChannels.channels())['scheduler.stop-all'], undefined);
      assert.ok(hookChannels.reservedChannels.includes('scheduler.trigger-job'));
      assert.equal(
        lines.filter((l) => l.message === 'a post to a channel only the server writes is refused')
          .length,
        2,
      );
      assert.throws(
        () => {
          hookChannels.onEvent('scheduler.stop-all', () => undefined);
        },
        (e: unknown) =>
          e instanceof DeveloperError && e.code === 'leyyo.playbook.hook.reserved-handler',
      );
      assert.throws(
        () => {
          hookChannels.reserve('scheduler.announced');
        },
        (e: unknown) =>
          e instanceof DeveloperError && e.code === 'leyyo.playbook.hook.reserved-handler',
      );
    } finally {
      logger.$testReset();
    }
  });
});
