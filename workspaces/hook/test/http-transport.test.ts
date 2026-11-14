import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DeveloperError, UnauthorizedError } from '@leyyo/core';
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

describe('[4.1] the HTTP transport', () => {
  it('[4.1.1] send keeps the event on its channel, and a consumer reads it', async () => {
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
    expect(seen).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
  });

  it('[4.1.2] request is answered by the module of its channel', async () => {
    const transport = server.transport('billing');
    const answer = await transport.request<unknown[]>('sources.connections', { area: 'sql' });
    expect(answer).toEqual([]);
  });

  it('[4.1.3] a request no module answers is refused, revived on the client', async () => {
    const transport = server.transport('billing');
    const refused = transport.request('nobody.answers', {});
    await expect(refused).rejects.toBeInstanceOf(HookChannelUnknownError);
    await expect(refused).rejects.toMatchObject({ params: { channel: 'nobody.answers' } });
  });

  it('[4.1.4] a path that is no channel is a 400', async () => {
    await expect(server.client().get('/leyyo/hooks/NotAChannel')).rejects.toBeInstanceOf(
      HookChannelInvalidError,
    );
  });

  it('[4.1.5] shared: the instances of a group split the items, each item once', async () => {
    for (const n of [1, 2, 3]) {
      await hookChannels.write('demo.do-it', { n });
    }
    // A new group starts at the oldest item kept, as a first broadcast poll does.
    const first = await poll('demo.do-it', { mode: 'shared', group: 'billing', instance: 'a' });
    await hookChannels.write('demo.do-it', { n: 4 });
    const second = await poll('demo.do-it', { mode: 'shared', group: 'billing', instance: 'b' });
    const third = await poll('demo.do-it', { mode: 'shared', group: 'billing', instance: 'a' });
    expect(first.items).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
    expect(second.items).toEqual([{ n: 4 }]);
    expect(third.items).toEqual([]);
    // Another group has a cursor of its own.
    const audit = await poll('demo.do-it', { mode: 'shared', group: 'audit', instance: 'a' });
    expect(audit.items).toHaveLength(4);
  });

  it('[4.1.6] broadcast: every instance reads every item with its own cursor', async () => {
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
    expect(a.items).toEqual([{ n: 1 }, { n: 2 }]);
    expect(b.items).toEqual([{ n: 1 }, { n: 2 }]);
    await hookChannels.write('demo.clear-cache', { n: 3 });
    const next = await poll('demo.clear-cache', {
      mode: 'broadcast',
      instance: 'a',
      after: a.cursor,
    });
    expect(next.items).toEqual([{ n: 3 }]);
  });

  it('[4.1.7] an unknown mode is a 400', async () => {
    await expect(poll('demo.x', { mode: 'sometimes' })).rejects.toMatchObject({
      name: 'BadRequestError',
    });
  });
  it('[4.1.8] shared: concurrent polls of a group never get the same items', async () => {
    for (let n = 0; n < 50; n++) {
      await hookChannels.write('demo.race', { n });
    }
    const polls = await Promise.all(
      ['a', 'b', 'c', 'd'].map((instance) =>
        poll('demo.race', { mode: 'shared', group: 'billing', instance }),
      ),
    );
    const all = polls.flatMap((p) => p.items as { n: number }[]).map((i) => i.n);
    expect(new Set(all).size).toBe(all.length);
  });

  it('[4.1.9] two instances consuming shared take each item once between them', async () => {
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
    expect(seen.map((s) => s.n).sort()).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('[4.1.10] two instances consuming broadcast take every item each', async () => {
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
    expect(seen.sort()).toEqual(['a1', 'a2', 'b1', 'b2']);
  });
});

describe('[4.2] authentication', () => {
  let secured: TestServer;

  beforeAll(async () => {
    await server.close();
    secured = await startServer({ HOOK_TOKENS: 'token-1;token-2', HOOK_API_KEYS: 'key-1' });
  });

  afterAll(async () => {
    await secured.close();
    server = await startServer();
  });

  it('[4.2.1] without a token or key the routes answer 401', async () => {
    await expect(secured.transport('billing').send('demo.x', {})).rejects.toBeInstanceOf(
      UnauthorizedError,
    );
    await expect(secured.client().get('/registry/sources/connections')).rejects.toBeInstanceOf(
      UnauthorizedError,
    );
  });

  it('[4.2.2] a bearer token or an Api-Key of the config is let through', async () => {
    await secured.client({ token: 'token-2' }).post('/leyyo/hooks/demo.x', { a: 1 });
    await secured.client({ apiKey: 'key-1' }).post('/leyyo/hooks/demo.x', { a: 2 });
    await expect(
      secured.client({ apiKey: 'wrong' }).post('/leyyo/hooks/demo.x', {}),
    ).rejects.toBeInstanceOf(UnauthorizedError);
  });
});

describe('[4.3] without credentials outside a developer machine', () => {
  let closed: TestServer;

  beforeAll(async () => {
    await server.close();
    closed = await startServer({ IS_LOCAL: 'false' });
  });

  afterAll(async () => {
    await closed.close();
    server = await startServer();
  });

  it('[4.3.1] every route answers 401', async () => {
    expect(hookAuthPolicy.isOpen()).toBe(false);
    await expect(closed.transport('billing').send('demo.x', {})).rejects.toBeInstanceOf(
      UnauthorizedError,
    );
    await expect(closed.client().get('/registry/sources/connections')).rejects.toBeInstanceOf(
      UnauthorizedError,
    );
  });

  it('[4.3.2] the start fails with leyyo.playbook.hook.no-credentials', () => {
    let code: string | undefined;
    try {
      hookAuthPolicy.check();
    } catch (e) {
      code = e instanceof DeveloperError ? e.code : undefined;
    }
    expect(code).toBe('leyyo.playbook.hook.no-credentials');
  });
});
