import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, lifecycle, provider } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { recordStores } from '@leyyo/record';
import { httpServer } from '@leyyo/server';
import { sqls } from '@leyyo/sql';
import { SqlPostgres } from '@leyyo/sql-postgres';
import {
  errorWatchRegistry,
  hookChannels,
  HookStoreHost,
  hookStores,
  loggerRegistry,
  maintenanceRegistry,
  schedulerRegistry,
  sourceRegistry,
} from '../src/index.ts';
import type { RecordsHookChannelStore } from '../src/store/records-hook-channel-store.ts';
import { RecordsHookRegistryStore } from '../src/store/records-hook-registry-store.ts';
import { runEach, startOnFreePort } from '../../../test/support.ts';
import { vitestKit } from '@leyyo/test/vitest';

// Runs against a real server when SQL_POSTGRES_HOST is set, with the other SQL_POSTGRES_* keys
// (`ly-postgres` of leyyo/docker-compose); skipped otherwise. The run keeps its tables in a
// schema of its own and drops it at the end.
const env = testTool.envOf('SQL_POSTGRES');
const isSet = env['host'] !== undefined;
const schema = `playbook_hook_${String(Date.now())}`;
const SENDER = { transport: 'http' } as const;
const MODULES = [
  maintenanceRegistry,
  loggerRegistry,
  errorWatchRegistry,
  schedulerRegistry,
  sourceRegistry,
];

/** The keys of the application: the shared stores on the server, refreshed every 50 ms. */
const keys = (port: number): Record<string, string> => ({
  IS_LOCAL: 'true',
  PRJ_HOST: '127.0.0.1',
  PORT: String(port),
  HOOK_STORE_DRIVER: 'postgres',
  HOOK_STORE_SCHEMA: schema,
  HOOK_STORE_REFRESH_MS: '50',
  SQL_POSTGRES_HOST: env['host'] ?? '',
  SQL_POSTGRES_DATABASE: env['database'] ?? '',
  SQL_POSTGRES_USER: env['user'] ?? '',
  ...(env['port'] === undefined ? {} : { SQL_POSTGRES_PORT: env['port'] }),
  ...(env['password'] === undefined ? {} : { SQL_POSTGRES_PASSWORD: env['password'] }),
});

/** Stops the application and forgets what the process kept: the next start is a new pod. */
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
      for (const module of MODULES) {
        module.$testReset();
      }
    },
    () => {
      hookChannels.$testReset();
    },
    () => {
      hookStores.$testReset();
    },
    () => {
      recordStores.$testReset();
    },
    () => {
      sqls.$testReset();
    },
    () => {
      config.$testReset();
    },
  ]);

/** Starts the application as `main.ts` does: the config, then the lifecycle. */
const start = (): Promise<void> =>
  startOnFreePort(async (port) => {
    config.load({ sources: [testTool.source(keys(port))] });
    await lifecycle.start();
  }, reset);

const until = (check: () => boolean): Promise<boolean> =>
  vi.waitUntil(check, { timeout: 5_000, interval: 20 });

const podsOf = (service: string): string[] =>
  schedulerRegistry
    .services()
    .filter((s) => s.service === service)
    .flatMap((s) => s.pods.map((p) => p.pod))
    .sort();

describe.skipIf(!isSet)('the application on PostgreSQL', () => {
  vitestKit.useRealRun({
    package: '@leyyo/playbook-hook',
    target: 'PostgreSQL 16 (postgres:16-alpine)',
    kind: 'container',
  });
  beforeAll(start);

  afterAll(async () => {
    await reset();
    const database = SqlPostgres.create('playbook-hook-cleanup')
      .configure({
        host: env['host'] ?? '',
        port: env['port'] === undefined ? undefined : Number(env['port']),
        database: env['database'] ?? '',
        user: env['user'] ?? '',
        password: env['password'],
      })
      .attach();
    try {
      await database.connect();
      await database.execute(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    } finally {
      await database.close();
      sqls.$testReset();
      config.$testReset();
    }
  });

  test('[playbook-t168] HOOK_STORE_DRIVER=postgres opens the stores at the start, follows another replica through the refresh loop and loads everything again after a restart', async () => {
    // The start opened the stores on the records and runs the loop of a shared store.
    assert.equal(lifecycle.state, 'running');
    assert.equal(hookStores.registry.name, 'records:main');
    assert.equal(hookStores.channels.isShared, true);
    assert.ok(
      lifecycle.reports
        .map((r) => `${r.target}.${r.member}`)
        .includes(`${HookStoreHost.name}.start`),
    );
    // What this replica takes is in the store when the event is answered.
    await hookChannels.take(
      'scheduler.announced',
      { service: 'billing', version: '1.0.0', pod: 'b-1', jobs: [{ job: 'Nightly' }], at: 'T1' },
      SENDER,
    );
    await errorWatchRegistry.setRule({ name: 'velo.orders.Late' });
    await hookChannels.write('demo.do-it', { n: 1 });
    // Another replica: its own stores and copies on the same tables.
    const other = new RecordsHookRegistryStore({ store: 'main' });
    await other.open();
    const replica = schedulerRegistry.$testReplica(other);
    await replica.beat({ pod: 'b-1', at: 'T2', runIds: ['r-1'] });
    await replica.announced(
      { service: 'billing', version: '1.0.0', pod: 'b-2', jobs: [{ job: 'Nightly' }] },
      SENDER,
    );
    await replica.run('started', { runId: 'r-1', job: 'Nightly', pod: 'b-1' }, SENDER);
    await other.put('error-rule', '\nvelo.payments.*', {
      name: 'velo.payments.*',
      level: 'warn',
      changedAt: new Date().toISOString(),
    });
    // The refresh loop brings it here, with no event and no request in between.
    await until(
      () =>
        podsOf('billing').length === 2 &&
        errorWatchRegistry.rules().length === 2 &&
        schedulerRegistry.runs().length === 1,
    );
    testMatch.same(podsOf('billing'), ['b-1', 'b-2']);
    // The other replica's beat merged with the announcement taken here.
    testMatch.like(
      schedulerRegistry.services()[0]?.pods.find((p) => p.pod === 'b-1'),
      { announcedAt: 'T1', lastBeatAt: 'T2', runIds: ['r-1'] },
    );
    testMatch.like(schedulerRegistry.runs()[0], { runId: 'r-1', service: 'billing' });
    // A relay channel whose head went without its records (a replica that died while dropping
    // it): the prune removes them, on the real tables.
    const channels = hookStores.channels as RecordsHookChannelStore;
    await hookChannels.take('spam.dead', { n: 1 }, SENDER);
    const [head] = await channels.heads.find({
      where: [{ path: 'kind', op: 'eq', values: ['relay'] }],
      limit: 10,
    });
    assert.equal(head?.value.channel, 'spam.dead');
    const ofDead = [{ path: 'stream', op: 'eq', values: [head.value.stream] }] as const;
    await channels.heads.remove(head.key, head.revision);
    assert.equal(await channels.items.count(ofDead), 1);
    await hookChannels.prune();
    assert.equal(await channels.items.count(ofDead), 0);
    const services = schedulerRegistry.services();
    const rules = errorWatchRegistry.rules().map((r) => r.name);
    // A restart: a new pod of the server on the same tables loads everything at its start.
    await reset();
    testMatch.same(schedulerRegistry.services(), []);
    await start();
    testMatch.same(schedulerRegistry.services(), services);
    testMatch.same(
      errorWatchRegistry.rules().map((r) => r.name),
      rules,
    );
    testMatch.like(schedulerRegistry.runs()[0], { runId: 'r-1', service: 'billing' });
    testMatch.same(await hookChannels.poll('demo.do-it', { mode: 'broadcast' }), {
      items: [{ n: 1 }],
      cursor: '1',
    });
  });
});
