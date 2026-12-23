import { afterEach, beforeEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, developerWarnings, provider } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';
import {
  errorWatchRegistry,
  HookAppSetup,
  hookChannels,
  hookStores,
  loggerRegistry,
  maintenanceRegistry,
  schedulerRegistry,
  sourceRegistry,
  type HookRegistryStore,
} from '../src/index.ts';
import type { ChannelLogLimits } from '../src/hooks/channel-log.ts';
import { HookStoreRecords } from '../src/store/hook-store-records.ts';
import { MemoryHookRegistryStore } from '../src/store/memory-hook-registry-store.ts';
import { RecordsHookChannelStore } from '../src/store/records-hook-channel-store.ts';
import { RecordsHookRegistryStore } from '../src/store/records-hook-registry-store.ts';

const LIMITS: ChannelLogLimits = {
  retention: 1000,
  maxPollItems: 100,
  maxRelayChannels: 100,
  maxGroups: 1000,
  groupIdleMs: 3_600_000,
};
const SENDER = { transport: 'http' } as const;

let count = 0;

/** A clock that moves one millisecond with every read, so the writes of a test have an order. */
const ticking = (): (() => number) => {
  let at = Date.now();
  return () => ++at;
};

/** A connected memory record store of its own, on `clock` when given: the database of a test. */
async function database(clock?: () => number): Promise<string> {
  count++;
  const setup = MemoryRecordStore.create(`hook-${String(count)}`);
  const store = (clock === undefined ? setup : setup.clock(clock)).attach();
  await store.connect();
  return store.name;
}

/** A replica's channel store on a database: its own object, the same records. */
async function channelsOn(store: string): Promise<RecordsHookChannelStore> {
  const channels = new RecordsHookChannelStore({
    store,
    shouldCreateCollections: true,
    clockRefreshMs: 0,
  });
  await channels.open();
  return channels;
}

/** A replica's registry store on a database. */
async function registryOn(store: string): Promise<RecordsHookRegistryStore> {
  const registry = new RecordsHookRegistryStore({
    store,
    shouldCreateCollections: true,
    clockRefreshMs: 0,
  });
  await registry.open();
  return registry;
}

/** The application's stores on a database, opened. */
async function attachRecords(store: string): Promise<void> {
  HookStoreRecords.create().configure({ store, shouldCreateCollections: true }).attach();
  await hookStores.open();
}

/** A restart of the process: every module forgets its copy, the stores stay, the start loads. */
async function restart(): Promise<void> {
  for (const module of [
    maintenanceRegistry,
    loggerRegistry,
    errorWatchRegistry,
    schedulerRegistry,
    sourceRegistry,
  ]) {
    module.$testReset();
    await module.load();
  }
}

/** The keys of a production start; made anew for each load, which takes the secrets out. */
const PRODUCTION = (): Record<string, string> => ({
  NODE_ENV: 'production',
  DEPLOY_ENV: 'production',
  HOOK_TOKENS: 'service-1',
  HOOK_OPERATOR_TOKENS: 'operator-1',
});

const numbers = (items: readonly unknown[]): number[] => items.map((i) => (i as { n: number }).n);

beforeEach(() => {
  config.load({ sources: [testTool.source({ IS_LOCAL: 'true' })] });
});

afterEach(() => {
  for (const module of [
    maintenanceRegistry,
    loggerRegistry,
    errorWatchRegistry,
    schedulerRegistry,
    sourceRegistry,
  ]) {
    module.$testReset();
  }
  hookChannels.$testReset();
  provider.$testClear('http-server');
  config.$testReset();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('the channels on a record store', () => {
  test('[playbook-t143] items get the next number of their channel and are read after a cursor', async () => {
    const channels = await channelsOn(await database());
    for (let n = 1; n <= 5; n++) {
      assert.equal(await channels.append('demo.do-it', { n }, LIMITS), n);
    }
    const first = await channels.read(
      'demo.do-it',
      { by: 'cursor' },
      { ...LIMITS, maxPollItems: 3 },
    );
    testMatch.same(numbers(first.items), [1, 2, 3]);
    const rest = await channels.read('demo.do-it', { by: 'cursor', after: first.cursor }, LIMITS);
    testMatch.same(numbers(rest.items), [4, 5]);
    assert.equal(rest.cursor, '5');
    // A cursor ahead of the channel reads from the start; a poll never makes a channel.
    const ahead = await channels.read('demo.do-it', { by: 'cursor', after: '900' }, LIMITS);
    testMatch.same(numbers(ahead.items), [1, 2, 3, 4, 5]);
    await channels.read('nobody.writes', { by: 'group', group: 'g' }, LIMITS);
    testMatch.same(await channels.channels(), { 'demo.do-it': 5 });
  });

  test('[playbook-t144] a restart keeps the items and the cursor of a group', async () => {
    const store = await database();
    const before = await channelsOn(store);
    for (let n = 1; n <= 4; n++) {
      await before.append('demo.do-it', { n }, LIMITS);
    }
    const taken = await before.read(
      'demo.do-it',
      { by: 'group', group: 'billing' },
      { ...LIMITS, maxPollItems: 2 },
    );
    testMatch.same(numbers(taken.items), [1, 2]);
    // The process is gone; a new one opens the same records.
    const after = await channelsOn(store);
    assert.equal(await after.append('demo.do-it', { n: 5 }, LIMITS), 5);
    const next = await after.read('demo.do-it', { by: 'group', group: 'billing' }, LIMITS);
    testMatch.same(numbers(next.items), [3, 4, 5]);
    testMatch.same(
      numbers((await after.read('demo.do-it', { by: 'cursor' }, LIMITS)).items),
      [1, 2, 3, 4, 5],
    );
    assert.equal(await after.groupCount('demo.do-it'), 1);
  });

  test('[playbook-t145] two replicas that append at once give every item its own number, without a hole', async () => {
    const store = await database();
    const first = await channelsOn(store);
    const second = await channelsOn(store);
    const seqs = await Promise.all(
      Array.from({ length: 40 }, (_, n) =>
        (n % 2 === 0 ? first : second).append('demo.do-it', { n }, LIMITS),
      ),
    );
    testMatch.same(
      [...seqs].sort((a, b) => a - b),
      Array.from({ length: 40 }, (_, n) => n + 1),
    );
    const read = await first.read('demo.do-it', { by: 'cursor' }, LIMITS);
    assert.equal(read.items.length, 40);
    assert.equal(read.cursor, '40');
    assert.equal(new Set(numbers(read.items)).size, 40);
  });

  test('[playbook-t146] two replicas that poll one group while items are written hand each item out once, and none is passed over', async () => {
    const store = await database();
    const a = await channelsOn(store);
    const b = await channelsOn(store);
    const limits = { ...LIMITS, maxPollItems: 3 };
    const total = 60;
    const gotA: number[] = [];
    const gotB: number[] = [];
    let isWritten = false;
    const write = async (): Promise<void> => {
      await Promise.all(
        Array.from({ length: total }, (_, n) =>
          (n % 2 === 0 ? a : b).append('demo.do-it', { n }, limits),
        ),
      );
      isWritten = true;
    };
    const poll = async (replica: RecordsHookChannelStore, into: number[]): Promise<void> => {
      for (let idle = 0; idle < 3;) {
        const { items } = await replica.read(
          'demo.do-it',
          { by: 'group', group: 'billing' },
          limits,
        );
        into.push(...numbers(items));
        // Done after three empty polls once everything is written.
        idle = items.length === 0 && isWritten ? idle + 1 : 0;
      }
    };
    await Promise.all([write(), poll(a, gotA), poll(b, gotB), poll(a, gotA), poll(b, gotB)]);
    const all = [...gotA, ...gotB];
    assert.equal(all.length, total, 'an item came twice or not at all');
    testMatch.same(
      [...all].sort((x, y) => x - y),
      Array.from({ length: total }, (_, n) => n),
    );
    assert.equal(await a.groupCount('demo.do-it'), 1);
  });

  test('[playbook-t147] retention keeps the newest items; a group behind it goes on at the oldest one kept', async () => {
    const store = await database();
    const channels = await channelsOn(store);
    const limits = { ...LIMITS, retention: 3 };
    await channels.append('demo.do-it', { n: 1 }, limits);
    const early = await channels.read('demo.do-it', { by: 'group', group: 'slow' }, limits);
    testMatch.same(numbers(early.items), [1]);
    for (let n = 2; n <= 7; n++) {
      await channels.append('demo.do-it', { n }, limits);
    }
    testMatch.same(await channels.channels(), { 'demo.do-it': 3 });
    assert.equal(await channels.items.count(), 3);
    testMatch.same(
      numbers((await channels.read('demo.do-it', { by: 'cursor' }, limits)).items),
      [5, 6, 7],
    );
    const late = await channels.read('demo.do-it', { by: 'group', group: 'slow' }, limits);
    testMatch.same(numbers(late.items), [5, 6, 7]);
  });

  test('[playbook-t148] the least recently written relay channel is dropped with its items and groups; a channel made anew starts again', async () => {
    let at = 1000;
    const channels = await channelsOn(await database(() => at));
    const limits = { ...LIMITS, maxRelayChannels: 2 };
    await channels.append('scheduler.beat', { n: 0 }, limits);
    for (const name of ['relay.one', 'relay.two']) {
      at += 10;
      await channels.append(name, { n: 1 }, limits, true);
      await channels.append(name, { n: 2 }, limits, true);
    }
    await channels.read('relay.one', { by: 'group', group: 'g' }, limits);
    at += 10;
    await channels.append('relay.three', { n: 1 }, limits, true);
    testMatch.same(Object.keys(await channels.channels()).sort(), [
      'relay.three',
      'relay.two',
      'scheduler.beat',
    ]);
    testMatch.same(channels.dropped, { channels: 1, groups: 0 });
    assert.equal(await channels.items.count(), 4);
    assert.equal(await channels.groups.count(), 0);
    // Made anew: its numbers start again, and a cursor of its old life reads from the start.
    at += 10;
    assert.equal(await channels.append('relay.one', { n: 9 }, limits, true), 1);
    testMatch.same(
      numbers((await channels.read('relay.one', { by: 'cursor', after: '2' }, limits)).items),
      [9],
    );
  });

  test('[playbook-t149] a channel keeps HOOK_MAX_GROUPS groups, and a prune drops the ones not polled for HOOK_GROUP_IDLE_MS', async () => {
    let at = 1000;
    const channels = await channelsOn(await database(() => at));
    const limits = { ...LIMITS, maxGroups: 3, groupIdleMs: 1000 };
    await channels.append('demo.do-it', { n: 1 }, limits);
    for (let n = 1; n <= 5; n++) {
      at += 10;
      await channels.read('demo.do-it', { by: 'group', group: `group-${String(n)}` }, limits);
    }
    assert.equal(await channels.groupCount('demo.do-it'), 3);
    assert.equal(channels.dropped.groups, 2);
    // group-5 polls again later; the others stay idle past the limit.
    at += 900;
    await channels.read('demo.do-it', { by: 'group', group: 'group-5' }, limits);
    at += 200;
    await channels.prune(limits);
    assert.equal(await channels.groupCount('demo.do-it'), 1);
    assert.equal(channels.dropped.groups, 4);
    // A dropped group starts again at the oldest item kept: an item may come twice, never be skipped.
    const again = await channels.read('demo.do-it', { by: 'group', group: 'group-3' }, limits);
    testMatch.same(numbers(again.items), [1]);
  });

  test('[playbook-t150] a read that misses an item in the middle stops before the hole, and the cursor waits there', async () => {
    const channels = await channelsOn(await database());
    for (let n = 1; n <= 5; n++) {
      await channels.append('demo.do-it', { n }, LIMITS);
    }
    // What a query on a lagging index looks like: item 3 is written but not found yet.
    const [third] = await channels.items.find({
      where: [{ path: 'seq', op: 'eq', values: [3] }],
      limit: 1,
    });
    assert.ok(third !== undefined);
    await channels.items.remove(third.key);
    const cut = await channels.read('demo.do-it', { by: 'group', group: 'g' }, LIMITS);
    testMatch.same(numbers(cut.items), [1, 2]);
    assert.equal(cut.cursor, '2');
    // The item shows up: the next poll goes on from it, nothing was passed over.
    await channels.items.insertIfAbsent(third.key, third.value);
    const rest = await channels.read('demo.do-it', { by: 'group', group: 'g' }, LIMITS);
    testMatch.same(numbers(rest.items), [3, 4, 5]);
  });
});

describe('the entries of the modules', () => {
  /** What every registry store does, whatever its backend. */
  const contract = async (one: HookRegistryStore, other: HookRegistryStore): Promise<number> => {
    await one.put('rule', 'a', { n: 1 });
    await one.put('rule', 'b', { n: 2 });
    await other.put('rule', 'a', { n: 3 });
    await one.put('level', 'a', { n: 4 });
    // The least recently written first; a kind sees only its own.
    testMatch.same(await other.list('rule'), [
      { key: 'b', value: { n: 2 } },
      { key: 'a', value: { n: 3 } },
    ]);
    await other.remove('rule', 'b');
    await other.remove('rule', 'never-there');
    testMatch.same(await one.list('rule'), [{ key: 'a', value: { n: 3 } }]);
    // A counter only grows, and no two callers get one value.
    assert.equal(await one.current('version'), 0);
    const values = await Promise.all(
      Array.from({ length: 20 }, (_, n) => (n % 2 === 0 ? one : other).advance('version')),
    );
    testMatch.same(
      [...values].sort((x, y) => x - y),
      Array.from({ length: 20 }, (_, n) => n + 1),
    );
    assert.equal(await one.advance('version', 500), 500);
    assert.equal(await other.advance('version', 100), 501);
    return one.current('version');
  };

  test('[playbook-t151] on a record store two replicas share the entries and never get one counter value', async () => {
    const store = await database(ticking());
    assert.equal(await contract(await registryOn(store), await registryOn(store)), 501);
  });

  test('[playbook-t152] in memory the entries and the counters follow the same contract', async () => {
    const memory = new MemoryHookRegistryStore();
    assert.equal(await contract(memory, memory), 501);
  });
});

describe('the server on a shared store', () => {
  test('[playbook-t153] a restart keeps what the operators set, and the versions go on above the old ones', async () => {
    await attachRecords(await database());
    const { maintenance } = await maintenanceRegistry.set({ service: 'billing', reason: 'deploy' });
    await loggerRegistry.set({ key: 'velo.orders.*', level: 'debug', service: 'billing' });
    await errorWatchRegistry.setRule({ name: 'velo.orders.*', level: 'error' });
    const levelVersion = loggerRegistry.stateOf('billing').version;
    const watchVersion = errorWatchRegistry.watchOf('billing').version;
    await restart();
    testMatch.same(maintenanceRegistry.list(), [maintenance]);
    testMatch.same(loggerRegistry.stateOf('billing').levels, { 'velo.orders.*': 'debug' });
    testMatch.like(errorWatchRegistry.ruleOf('billing', 'velo.orders.Late'), {
      name: 'velo.orders.*',
      level: 'error',
    });
    // The pods ask right after the restart: the answers carry the versions of the last changes.
    testMatch.like(await hookChannels.answer('logger.levels', { service: 'billing' }, SENDER), {
      version: levelVersion,
    });
    testMatch.like(await hookChannels.answer('errors.watched', { service: 'billing' }, SENDER), {
      version: watchVersion,
      on: ['velo.orders.*'],
    });
    const second = await maintenanceRegistry.set({ service: 'orders' });
    assert.notEqual(second.maintenance.id, maintenance.id);
    const [command] = (await loggerRegistry.set({ key: 'velo.*', level: 'warn' })).commands;
    assert.ok(command !== undefined && command.version > levelVersion);
    // The commands queued before the restart are still on their channels.
    assert.equal((await hookChannels.channels())['http.maintenance-on'], 2);
  });

  test('[playbook-t154] a restart keeps the pods, jobs and runs of the schedulers and the connections', async () => {
    await attachRecords(await database());
    await hookChannels.take(
      'scheduler.announced',
      { service: 'billing', version: '1.2.0', pod: 'b-1', jobs: [{ job: 'Nightly' }] },
      SENDER,
    );
    await hookChannels.take(
      'scheduler.started',
      { runId: 'r-1', job: 'Nightly', pod: 'b-1', status: 'running' },
      SENDER,
    );
    await hookChannels.take(
      'sql.opened',
      { service: 'billing', pod: 'b-1', area: 'sql', name: 'main', tech: 'postgres' },
      SENDER,
    );
    const services = schedulerRegistry.services();
    const runs = schedulerRegistry.runs();
    const connections = sourceRegistry.connections();
    assert.equal(services.length, 1);
    assert.equal(runs.length, 1);
    assert.equal(connections.length, 1);
    await restart();
    testMatch.same(schedulerRegistry.services(), services);
    testMatch.same(schedulerRegistry.runs(), runs);
    testMatch.same(sourceRegistry.connections(), connections);
    // What a prune forgets leaves the store too: the next restart does not bring it back.
    await hookChannels.take('scheduler.drained', { service: 'billing', pod: 'b-1' }, SENDER);
    config.$testReset();
    config.load({
      sources: [testTool.source({ IS_LOCAL: 'true', REGISTRY_DRAINED_POD_TTL_MS: '1' })],
    });
    await testTool.until(() => {
      schedulerRegistry.prune();
      return schedulerRegistry.services().length === 0;
    });
    await schedulerRegistry.settled();
    await restart();
    testMatch.same(schedulerRegistry.services(), []);
  });

  test('[playbook-t155] what another replica wrote is answered here: a pod that asks gets the rule and the version of the last change', async () => {
    const store = await database();
    await attachRecords(store);
    await errorWatchRegistry.setRule({ name: 'velo.orders.Late' });
    // The other replica: its own stores on the same records.
    const other = await registryOn(store);
    await other.put('error-rule', '\nvelo.payments.*', {
      name: 'velo.payments.*',
      level: 'warn',
      changedAt: new Date().toISOString(),
    });
    const version = await other.advance('errors-version', Date.now() + 60_000);
    testMatch.same(
      errorWatchRegistry.rules().map((r) => r.name),
      ['velo.orders.Late'],
    );
    testMatch.same(await hookChannels.answer('errors.watched', { service: 'billing' }, SENDER), {
      version,
      on: ['velo.orders.Late', 'velo.payments.*'],
      off: [],
    });
    // A change made here goes above the other replica's version.
    const { commands } = await errorWatchRegistry.removeRule('velo.orders.Late');
    assert.equal(commands[0]?.version, version + 1);
    testMatch.same(
      (await other.list('error-rule')).map((e) => e.key),
      ['\nvelo.payments.*'],
    );
  });

  test('[playbook-t156] memory stores are refused outside a developer machine, development and test, unless a reason is stated', async () => {
    // Made anew for each load: a load takes the secrets out of what it read them from.
    const keys = (): Record<string, string> => ({
      NODE_ENV: 'production',
      DEPLOY_ENV: 'production',
      HOOK_TOKENS: 'service-1',
      HOOK_OPERATOR_TOKENS: 'operator-1',
    });
    config.$testReset();
    config.load({ sources: [testTool.source(keys())] });
    await assert.rejects(
      new HookAppSetup().attach(),
      testMatch.error({ code: 'leyyo.playbook.hook.store.memory-refused' }),
    );
    assert.equal(hookStores.isAttached, false);
    provider.$testClear('http-server');
    config.$testReset();
    config.load({
      sources: [testTool.source({ ...keys(), HOOK_STORE_MEMORY_REASON: 'one pod, a demo' })],
    });
    await new HookAppSetup().attach();
    assert.equal(hookStores.channels.name, 'memory');
    assert.equal(hookStores.registry.isShared, false);
  });

  test('[playbook-t177] the reason is also an option of attachMemory: the first that is not blank of the option and the variable, logged once', async () => {
    const warn = vi.spyOn(developerWarnings, 'warn');
    config.$testReset();
    vi.stubEnv('DEPLOY_ENV', 'production');
    // The application's own attach, before the config is loaded: nothing is decided yet.
    hookStores.attachMemory({ memory: { reason: 'a preview deploy' } });
    assert.equal(warn.mock.calls.length, 0);
    config.load({ sources: [testTool.source(PRODUCTION())] });
    await new HookAppSetup().attach();
    await hookStores.open();
    assert.equal(hookStores.channels.name, 'memory');
    testMatch.same(
      warn.mock.calls.map((c) => [c[0], c[2]?.['reason'], c[2]?.['environment']]),
      [['leyyo.playbook.hook.store.memory.exception', 'a preview deploy', 'production']],
    );

    // An empty option never hides the variable.
    warn.mockClear();
    hookChannels.$testReset();
    provider.$testClear('http-server');
    config.$testReset();
    config.load({
      sources: [testTool.source({ ...PRODUCTION(), HOOK_STORE_MEMORY_REASON: 'one pod, a demo' })],
    });
    hookStores.attachMemory({ memory: { reason: '  ' } });
    testMatch.same(
      warn.mock.calls.map((c) => [c[0], c[2]?.['reason']]),
      [['leyyo.playbook.hook.store.memory.exception', 'one pod, a demo']],
    );
  });

  test('[playbook-t178] memory stores the application attached itself before the start are checked too: refused without a reason, logged once with one', async () => {
    const warn = vi.spyOn(developerWarnings, 'warn');
    config.$testReset();
    vi.stubEnv('DEPLOY_ENV', 'production');
    hookStores.attachMemory();
    config.load({ sources: [testTool.source(PRODUCTION())] });
    await assert.rejects(new HookAppSetup().attach(), (e: unknown) => {
      testMatch.error({
        code: 'leyyo.playbook.hook.store.memory-refused',
        params: { environment: 'production' },
      })(e);
      // The fix leads with the one line that states a reason, and names the option too.
      assert.match(JSON.stringify(e), /state why; one line is enough:\\nHOOK_STORE_MEMORY_REASON=/);
      assert.match(JSON.stringify(e), /attachMemory\(\{ memory: \{ reason:/);
      return true;
    });
    // Without the application setup the open (the ready stage) and a first use refuse it as well.
    assert.throws(
      () => hookStores.open(),
      testMatch.error({ code: 'leyyo.playbook.hook.store.memory-refused' }),
    );
    assert.throws(
      () => hookStores.registry,
      testMatch.error({ code: 'leyyo.playbook.hook.store.memory-refused' }),
    );
    assert.equal(warn.mock.calls.length, 0);

    provider.$testClear('http-server');
    config.$testReset();
    config.load({
      sources: [testTool.source({ ...PRODUCTION(), HOOK_STORE_MEMORY_REASON: 'one pod' })],
    });
    await new HookAppSetup().attach();
    await hookStores.open();
    assert.equal(hookStores.registry.isShared, false);
    testMatch.same(
      warn.mock.calls.map((c) => [c[0], c[2]?.['reason']]),
      [['leyyo.playbook.hook.store.memory.exception', 'one pod']],
    );
  });

  test('[playbook-t179] only development and test need no reason: a developer machine in production states one, and a first use with no start is refused', async () => {
    const warn = vi.spyOn(developerWarnings, 'warn');
    for (const environment of ['development', 'test']) {
      hookChannels.$testReset();
      provider.$testClear('http-server');
      config.$testReset();
      config.load({
        sources: [
          testTool.source({ ...PRODUCTION(), NODE_ENV: environment, DEPLOY_ENV: environment }),
        ],
      });
      warn.mockClear();
      await new HookAppSetup().attach();
      assert.equal(hookStores.channels.name, 'memory');
      testMatch.same(
        warn.mock.calls.map((c) => c[0]),
        ['leyyo.playbook.hook.store.memory'],
      );
    }
    // IS_LOCAL lifts nothing here: the reason is asked for wherever the environment is another.
    hookChannels.$testReset();
    provider.$testClear('http-server');
    config.$testReset();
    config.load({ sources: [testTool.source({ ...PRODUCTION(), IS_LOCAL: 'true' })] });
    await assert.rejects(
      new HookAppSetup().attach(),
      testMatch.error({ code: 'leyyo.playbook.hook.store.memory-refused' }),
    );
    assert.equal(hookStores.isAttached, false);
    // A process that never starts: the pair a first use would make is refused there.
    assert.throws(
      () => hookStores.channels,
      testMatch.error({ code: 'leyyo.playbook.hook.store.memory-refused' }),
    );
    assert.equal(hookStores.isAttached, false);
  });
});
