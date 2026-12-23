import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { createServer } from 'node:net';
import { config, Injectable, lifecycle, OnBootstrap, provider } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { recordStores } from '@leyyo/record';
import { MemoryRecordStore } from '@leyyo/record/testing';
import { httpServer } from '@leyyo/server';
import { sqls } from '@leyyo/sql';
import { SqlSqlite } from '@leyyo/sql-sqlite';
import {
  errorWatchRegistry,
  HookAppSetup,
  hookChannels,
  HookStoreHost,
  hookStores,
  loggerRegistry,
  maintenanceRegistry,
  schedulerRegistry,
  sourceRegistry,
} from '../src/index.ts';
import { HookStoreRecords } from '../src/store/hook-store-records.ts';
import { runEach, startOnFreePort } from '../../../test/support.ts';

const MODULES = [
  maintenanceRegistry,
  loggerRegistry,
  errorWatchRegistry,
  schedulerRegistry,
  sourceRegistry,
];

/** What the bootstrap hook of the test attached, for the test to look at. */
const attached: {
  database?: ReturnType<typeof sqls.get> | undefined;
  store?: MemoryRecordStore | undefined;
} = {};
let shouldAttach = false;

/**
 * An application's own stores, attached as `HookAppSetup` attaches the ones of
 * `HOOK_STORE_DRIVER=postgres`: inside a bootstrap hook, so after the hosts of `@leyyo/sql` and
 * `@leyyo/record` began the start, and never opened here. An eager SQLite database in memory and
 * a memory record store stand in for the server.
 */
@Injectable()
class LateStores {
  @OnBootstrap({ before: [HookAppSetup] })
  attach(): void {
    if (!shouldAttach) {
      return;
    }
    attached.database = SqlSqlite.create('main')
      .configure({ file: ':memory:', eager: true })
      .attach();
    attached.store = MemoryRecordStore.create('main').attach();
    HookStoreRecords.create().configure({ store: 'main', shouldCreateCollections: true }).attach();
  }
}

/** A port of this machine that nothing listens on. */
function closedPort(): Promise<number> {
  return new Promise((resolve) => {
    const server = createServer();
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => {
        resolve(port);
      });
    });
  });
}

/** Stops the application and forgets what the process kept. */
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

const hooksRun = (): string[] => lifecycle.reports.map((r) => `${r.target}.${r.member}`);

describe('stores attached during the start', () => {
  afterEach(async () => {
    shouldAttach = false;
    attached.database = undefined;
    attached.store = undefined;
    vi.restoreAllMocks();
    await reset();
  });

  test('[playbook-t171] a database and a record store attached in a bootstrap hook are opened by their hosts, and the shutdown closes each once', async () => {
    assert.equal(LateStores.name, 'LateStores');
    shouldAttach = true;
    await startOnFreePort(async (port) => {
      config.load({
        sources: [testTool.source({ IS_LOCAL: 'true', PRJ_HOST: '127.0.0.1', PORT: String(port) })],
      });
      await lifecycle.start();
    }, reset);
    const { database, store } = attached;
    assert.ok(database !== undefined && store !== undefined);
    // Nobody called connect: the hosts took them in as they were attached.
    assert.equal(lifecycle.state, 'running');
    assert.equal(database.isConnected, true);
    assert.equal(hookStores.registry.name, 'records:main');
    for (const hook of ['SqlHost.connectLate', 'RecordStoreHost.connectLate']) {
      assert.ok(hooksRun().includes(hook), hook);
    }
    assert.ok(hooksRun().includes(`${HookStoreHost.name}.start`));
    testMatch.like(await database.execute('SELECT 1 AS n'), { rows: [{ n: 1 }] });
    await errorWatchRegistry.setRule({ name: 'velo.orders.Late' });
    assert.equal(errorWatchRegistry.rules().length, 1);

    const closeDatabase = vi.spyOn(database, 'close');
    const closeStore = vi.spyOn(store, 'close');
    await lifecycle.stop();
    assert.equal(closeDatabase.mock.calls.length, 1);
    assert.equal(closeStore.mock.calls.length, 1);
    assert.equal(database.isConnected, false);
    // The application setup has no close of its own left.
    assert.equal(hooksRun().includes(`${HookAppSetup.name}.close`), false);
  });

  test('[playbook-t172] HOOK_STORE_DRIVER=postgres with a server that cannot be reached fails the start, and nothing stays open', async () => {
    const down = await closedPort();
    const error = await testTool.rejectionOf(
      startOnFreePort(async (port) => {
        config.load({
          sources: [
            testTool.source({
              IS_LOCAL: 'true',
              PRJ_HOST: '127.0.0.1',
              PORT: String(port),
              HOOK_STORE_DRIVER: 'postgres',
              SQL_POSTGRES_HOST: '127.0.0.1',
              SQL_POSTGRES_PORT: String(down),
              SQL_POSTGRES_DATABASE: 'none',
              SQL_POSTGRES_USER: 'none',
            }),
          ],
        });
        await lifecycle.start();
      }, reset),
    );
    assert.match(JSON.stringify(error), /ECONNREFUSED/);
    assert.notEqual(lifecycle.state, 'running');
    assert.equal(sqls.get('main').isConnected, false);
  });
});
