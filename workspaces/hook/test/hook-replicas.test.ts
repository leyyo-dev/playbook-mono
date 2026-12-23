import { afterEach, beforeEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { MemoryRecordStore } from '@leyyo/record/testing';
import {
  loggerRegistry,
  schedulerRegistry,
  sourceRegistry,
  type HookRegistryStore,
} from '../src/index.ts';
import type { ChannelLogLimits } from '../src/hooks/channel-log.ts';
import { MemoryHookRegistryStore } from '../src/store/memory-hook-registry-store.ts';
import { RecordsHookChannelStore } from '../src/store/records-hook-channel-store.ts';
import { RecordsHookRegistryStore } from '../src/store/records-hook-registry-store.ts';

const SENDER = { transport: 'http' } as const;
const MINUTE = 60_000;
const LIMITS: ChannelLogLimits = {
  retention: 1000,
  maxPollItems: 100,
  maxRelayChannels: 100,
  maxGroups: 1000,
  groupIdleMs: 3_600_000,
};

let count = 0;

/** A clock that moves one millisecond with every read, so the writes of a test have an order. */
const ticking = (): (() => number) => {
  let at = Date.now();
  return () => ++at;
};

/** A connected memory record store of its own: the database the replicas of a test share. */
async function database(): Promise<string> {
  count++;
  const store = MemoryRecordStore.create(`replicas-${String(count)}`)
    .clock(ticking())
    .attach();
  await store.connect();
  return store.name;
}

/** A replica's registry store on a database: its own object, the same records. */
async function registryOn(store: string): Promise<RecordsHookRegistryStore> {
  const registry = new RecordsHookRegistryStore({
    store,
    shouldCreateCollections: true,
    clockRefreshMs: 0,
  });
  await registry.open();
  return registry;
}

/** A replica's channel store on a database. */
async function channelsOn(store: string): Promise<RecordsHookChannelStore> {
  const channels = new RecordsHookChannelStore({
    store,
    shouldCreateCollections: true,
    clockRefreshMs: 0,
  });
  await channels.open();
  return channels;
}

/** A registry store that runs `afterList` once, right after its first list of `kind` was read. */
const pausedAfterList = (
  store: HookRegistryStore,
  kind: string,
  afterList: () => Promise<void>,
): HookRegistryStore => {
  let isDone = false;
  return {
    name: store.name,
    isShared: store.isShared,
    open: () => store.open(),
    list: async (k, limit) => {
      const entries = await store.list(k, limit);
      if (k === kind && !isDone) {
        isDone = true;
        await afterList();
      }
      return entries;
    },
    count: (k) => store.count(k),
    get: (k, key) => store.get(k, key),
    put: (k, key, value) => store.put(k, key, value),
    remove: (k, key) => store.remove(k, key),
    modify: (k, key, change) => store.modify(k, key, change),
    advance: (counter, atLeast) => store.advance(counter, atLeast),
    current: (counter) => store.current(counter),
  };
};

/**
 * A registry store whose first change of an entry of `kind` waits: `reached` resolves when the
 * change is about to start, and it goes on once `release` is called.
 */
const pausedBeforeModify = (
  store: HookRegistryStore,
  kind: string,
): { store: HookRegistryStore; reached: Promise<void>; release: () => void } => {
  const reached = Promise.withResolvers<undefined>();
  const gate = Promise.withResolvers<undefined>();
  let isDone = false;
  return {
    store: {
      ...pausedAfterList(store, '', () => Promise.resolve()),
      modify: async (k, key, change) => {
        if (k === kind && !isDone) {
          isDone = true;
          reached.resolve(undefined);
          await gate.promise;
        }
        return store.modify(k, key, change);
      },
    },
    reached: reached.promise,
    release: () => {
      gate.resolve(undefined);
    },
  };
};

const keysOf = async (store: HookRegistryStore, kind: string): Promise<string[]> =>
  (await store.list(kind)).map((e) => e.key).sort();

const announcement = (pod: string, service = 'billing'): Record<string, unknown> => ({
  service,
  version: '1.0.0',
  pod,
  jobs: [{ job: 'Nightly' }],
  at: `announced-${pod}`,
});

const connection = (pod: string, name = 'main'): Record<string, unknown> => ({
  service: 'billing',
  pod,
  area: 'sql',
  name,
  tech: 'postgres',
  openedAt: 'T0',
});

const load = (keys: Readonly<Record<string, string>> = {}): void => {
  config.$testReset();
  config.load({ sources: [testTool.source({ IS_LOCAL: 'true', ...keys })] });
};

beforeEach(() => {
  load();
});

afterEach(() => {
  vi.useRealTimers();
  config.$testReset();
});

describe('the registry store changes one entry atomically', () => {
  /** What `modify`, `get`, `count` and a limited `list` do, whatever the backend. */
  const contract = async (one: HookRegistryStore, other: HookRegistryStore): Promise<void> => {
    // Thirty changes of one entry from two replicas at once: none is lost.
    await Promise.all(
      Array.from({ length: 30 }, (_, n) =>
        (n % 2 === 0 ? one : other).modify('tally', 'a', (current) => ({
          n: ((current?.['n'] as number | undefined) ?? 0) + 1,
        })),
      ),
    );
    testMatch.same(await one.get('tally', 'a'), { n: 30 });
    await one.put('tally', 'b', { n: 1 });
    // An entry given back as it is keeps its value and its place in the order.
    testMatch.same(await other.modify('tally', 'a', (current) => current), { n: 30 });
    testMatch.same(
      (await one.list('tally')).map((e) => e.key),
      ['a', 'b'],
    );
    // A changed one is the most recently written; `undefined` removes, also what is not there.
    await other.modify('tally', 'a', () => ({ n: 31 }));
    testMatch.same(await one.list('tally', 1), [{ key: 'b', value: { n: 1 } }]);
    assert.equal(await one.count('tally'), 2);
    assert.equal(await one.count('nothing'), 0);
    assert.equal(await other.modify('tally', 'b', () => undefined), undefined);
    assert.equal(await other.modify('tally', 'never-there', () => undefined), undefined);
    assert.equal(await one.get('tally', 'b'), undefined);
    assert.equal(await one.count('tally'), 1);
  };

  test('[playbook-t169] modify from two replicas at once loses no change, on a record store and in memory', async () => {
    const store = await database();
    await contract(await registryOn(store), await registryOn(store));
    const memory = new MemoryHookRegistryStore();
    await contract(memory, memory);
    assert.equal(await memory.count('tally'), 1);
  });
});

describe('the scheduler registry on two replicas', () => {
  test('[playbook-t160] a beat or a drain taken by a replica that never loaded the pod merges with what the other took', async () => {
    const store = await database();
    const shared = await registryOn(store);
    const a = schedulerRegistry.$testReplica(shared);
    const b = schedulerRegistry.$testReplica(await registryOn(store));
    await a.announced(announcement('b-1'), SENDER);
    // B has not read the store: its copy knows no pod and no service.
    testMatch.same(b.services(), []);
    await b.beat({ pod: 'b-1', at: 'beat-1', runIds: ['r-1'] });
    testMatch.like(await shared.get('scheduler-pod', 'b-1'), {
      seen: { service: 'billing' },
      view: { pod: 'b-1', announcedAt: 'announced-b-1', lastBeatAt: 'beat-1', runIds: ['r-1'] },
    });
    // B answers from what the store held after its own change.
    testMatch.like(b.services()[0], {
      service: 'billing',
      pods: [{ announcedAt: 'announced-b-1' }],
    });
    // One pod, a beat on one replica and a drain on the other at once: both are kept.
    const pods = Array.from({ length: 20 }, (_, n) => `c-${String(n)}`);
    for (const pod of pods) {
      await a.announced(announcement(pod), SENDER);
    }
    await Promise.all(
      pods.flatMap((pod, n) => {
        const [one, other] = n % 2 === 0 ? [a, b] : [b, a];
        return [
          one.beat({ pod, at: `beat-${pod}`, runIds: ['r'] }),
          other.drained({ pod, at: `drained-${pod}` }),
        ];
      }),
    );
    for (const pod of pods) {
      testMatch.like(await shared.get('scheduler-pod', pod), {
        seen: { service: 'billing' },
        view: {
          announcedAt: `announced-${pod}`,
          lastBeatAt: `beat-${pod}`,
          drainedAt: `drained-${pod}`,
        },
      });
    }
    // Both replicas show the same once they read the store.
    await a.load();
    await b.load();
    testMatch.same(a.services(), b.services());
    assert.equal(a.services()[0]?.pods.length, 21);
  });

  test('[playbook-t161] a run taken by a replica that never loaded its pod lands under its service, and no event replaces a later one', async () => {
    const store = await database();
    const shared = await registryOn(store);
    const a = schedulerRegistry.$testReplica(shared);
    const b = schedulerRegistry.$testReplica(await registryOn(store));
    await a.announced(announcement('b-1'), SENDER);
    await b.run('started', { runId: 'r-1', job: 'Nightly', pod: 'b-1', status: 'running' }, SENDER);
    testMatch.like(await shared.get('scheduler-run', 'r-1'), { service: 'billing', pod: 'b-1' });
    testMatch.like(b.runs()[0], { runId: 'r-1', service: 'billing' });
    // A control change that names only the pod finds the service in the store too.
    await b.controlChanged({ pod: 'b-1', job: 'Nightly', control: { isPaused: true }, at: 'T3' });
    testMatch.like(await shared.get('scheduler-service', 'billing'), {
      jobs: [{ job: 'Nightly', control: { isPaused: true }, controlChangedAt: 'T3' }],
    });
    // The end of a run on one replica, a late progress on the other: the end stays.
    await a.run(
      'finished',
      { runId: 'r-1', job: 'Nightly', pod: 'b-1', status: 'success' },
      SENDER,
    );
    await b.run(
      'progressed',
      { runId: 'r-1', job: 'Nightly', pod: 'b-1', status: 'running' },
      SENDER,
    );
    testMatch.like(await shared.get('scheduler-run', 'r-1'), {
      lastEvent: 'finished',
      status: 'success',
    });
    testMatch.like(b.runs()[0], { lastEvent: 'finished' });
    // Thirty runs whose start and end arrive on different replicas at once all end finished.
    const runs = Array.from({ length: 30 }, (_, n) => `x-${String(n)}`);
    await Promise.all(
      runs.flatMap((runId, n) => {
        const [one, other] = n % 2 === 0 ? [a, b] : [b, a];
        return [
          one.run('started', { runId, job: 'Nightly', pod: 'b-1', status: 'running' }, SENDER),
          other.run('finished', { runId, job: 'Nightly', pod: 'b-1', status: 'success' }, SENDER),
        ];
      }),
    );
    const kept = await shared.list('scheduler-run');
    assert.equal(kept.length, 31);
    testMatch.same(
      [
        ...new Set(
          kept.map((e) => `${String(e.value['lastEvent'])}/${String(e.value['service'])}`),
        ),
      ],
      ['finished/billing'],
    );
  });

  test('[playbook-t162] REGISTRY_MAX_PODS and REGISTRY_MAX_RUNS hold in the store when two replicas take new pods and runs at once', async () => {
    load({ REGISTRY_MAX_PODS: '10', REGISTRY_MAX_RUNS: '5' });
    const store = await database();
    const shared = await registryOn(store);
    const a = schedulerRegistry.$testReplica(shared);
    const b = schedulerRegistry.$testReplica(await registryOn(store));
    await Promise.all(
      Array.from({ length: 30 }, (_, n) =>
        (n % 2 === 0 ? a : b).announced(announcement(`p-${String(n)}`), SENDER),
      ),
    );
    // Each replica took 15 pods, more than the bound; the store keeps the bound, not 10 each
    // and not fewer: every drop was counted against the store.
    assert.equal(await shared.count('scheduler-pod'), 10);
    assert.equal(a.dropped.cappedPods + b.dropped.cappedPods, 20);
    // The service of the pods that stay is still declared.
    testMatch.like(await shared.get('scheduler-service', 'billing'), {
      jobs: [{ job: 'Nightly' }],
    });
    await Promise.all(
      Array.from({ length: 24 }, (_, n) =>
        (n % 2 === 0 ? a : b).run(
          'started',
          { runId: `r-${String(n)}`, job: 'Nightly', pod: 'p-29', status: 'running' },
          SENDER,
        ),
      ),
    );
    assert.equal(await shared.count('scheduler-run'), 5);
    assert.equal(a.dropped.runs + b.dropped.runs, 19);
    // A copy never holds more than the store does.
    await a.load();
    assert.equal(a.runs().length, 5);
    assert.equal(a.services()[0]?.pods.length, 10);
  });

  test('[playbook-t163] a prune forgets a pod only while it is still aged out in the store, and a service only while the store has no pod of it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    load({ REGISTRY_SILENT_POD_TTL_MS: String(15 * MINUTE) });
    const store = await database();
    const shared = await registryOn(store);
    const a = schedulerRegistry.$testReplica(shared);
    const b = schedulerRegistry.$testReplica(await registryOn(store));
    await a.announced(announcement('b-1'), SENDER);
    await a.announced(announcement('b-2'), SENDER);
    vi.advanceTimersByTime(15 * MINUTE);
    // B hears of b-1 again; A's copy still has both pods as silent.
    await b.beat({ pod: 'b-1', at: 'late' });
    a.prune();
    testMatch.same(a.services(), []);
    await a.settled();
    testMatch.same(await keysOf(shared, 'scheduler-pod'), ['b-1']);
    // The pod the store kept is back in A's copy, with its service and jobs.
    testMatch.like(a.services()[0], {
      service: 'billing',
      pods: [{ pod: 'b-1', lastBeatAt: 'late' }],
      jobs: [{ job: 'Nightly' }],
    });
    assert.equal(a.dropped.silentPods, 1);
    assert.equal(a.dropped.services, 0);
    // The last pod ages out: the service goes with it, and both replicas forget it.
    vi.advanceTimersByTime(15 * MINUTE);
    a.prune();
    await a.settled();
    testMatch.same(await keysOf(shared, 'scheduler-pod'), []);
    testMatch.same(await keysOf(shared, 'scheduler-service'), []);
    testMatch.like(a.dropped, { silentPods: 2, services: 1 });
    await b.load();
    testMatch.same(b.services(), []);
  });

  test('[playbook-t164] a service found without a pod is not forgotten when another replica takes an announcement of it meanwhile', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    load({ REGISTRY_SILENT_POD_TTL_MS: String(15 * MINUTE) });
    const store = await database();
    const shared = await registryOn(store);
    const b = schedulerRegistry.$testReplica(await registryOn(store));
    // A reads the service and lists the pods (none is left); before it removes the service, B
    // takes the announcement of a new pod of it.
    const a = schedulerRegistry.$testReplica(
      pausedAfterList(shared, 'scheduler-pod', () => b.announced(announcement('b-2'), SENDER)),
    );
    await a.announced(announcement('b-1'), SENDER);
    await a.controlChanged({ service: 'billing', job: 'Nightly', control: { isPaused: true } });
    vi.advanceTimersByTime(15 * MINUTE);
    a.prune();
    await a.settled();
    testMatch.same(await keysOf(shared, 'scheduler-pod'), ['b-2']);
    // The service stays as it was declared, with the control of its job.
    testMatch.like(await shared.get('scheduler-service', 'billing'), {
      version: '1.0.0',
      jobs: [{ job: 'Nightly', control: { isPaused: true } }],
    });
    assert.equal(a.dropped.services, 0);
    testMatch.like(a.services()[0], { service: 'billing', jobs: [{ job: 'Nightly' }] });
    // The announcement that had declared the service before A read it, and writes its pod only
    // after A listed the pods: it stamps the service again, so A's removal loses.
    const late = pausedBeforeModify(await registryOn(store), 'scheduler-pod');
    const c = schedulerRegistry.$testReplica(late.store);
    const race: { announced?: Promise<void> } = {};
    const d = schedulerRegistry.$testReplica(
      pausedAfterList(shared, 'scheduler-pod', async () => {
        late.release();
        await race.announced;
      }),
    );
    // D knows the pod that is left through an event (a load would list the pods).
    await d.beat({ pod: 'b-2' });
    vi.advanceTimersByTime(15 * MINUTE);
    race.announced = c.announced(announcement('b-3'), SENDER);
    await late.reached;
    d.prune();
    await d.settled();
    testMatch.same(await keysOf(shared, 'scheduler-pod'), ['b-3']);
    testMatch.like(await shared.get('scheduler-service', 'billing'), {
      jobs: [{ job: 'Nightly', control: { isPaused: true } }],
    });
    testMatch.like(d.services()[0], { service: 'billing', pods: [{ pod: 'b-3' }] });
    await a.load();
    // The same race the other way round, many times: prunes on A while B announces.
    for (let round = 0; round < 10; round++) {
      vi.advanceTimersByTime(15 * MINUTE);
      const fresh = `n-${String(round)}`;
      a.prune();
      await Promise.all([a.settled(), b.announced(announcement(fresh), SENDER)]);
      testMatch.same(await keysOf(shared, 'scheduler-pod'), [fresh]);
      testMatch.like(await shared.get('scheduler-service', 'billing'), {
        jobs: [{ job: 'Nightly' }],
      });
      await a.load();
    }
  });
});

describe('the source registry on two replicas', () => {
  test('[playbook-t165] a close taken by a replica that never saw the open closes the connection, and REGISTRY_MAX_CONNECTIONS holds in the store', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    load({
      REGISTRY_MAX_CONNECTIONS: '10',
      REGISTRY_CLOSED_CONNECTION_TTL_MS: String(60 * MINUTE),
    });
    const store = await database();
    const shared = await registryOn(store);
    const a = sourceRegistry.$testReplica(shared);
    const b = sourceRegistry.$testReplica(await registryOn(store));
    await a.opened(connection('p-1'), SENDER);
    testMatch.same(b.connections(), []);
    await b.closed({ ...connection('p-1'), closedAt: 'T9', openMs: 12 }, SENDER);
    testMatch.like(await shared.get('source-connection', 'billing|p-1|sql|main'), {
      view: { isOpen: false, closedAt: 'T9', openMs: 12, tech: 'postgres', openedAt: 'T0' },
    });
    testMatch.like(b.connections()[0], { isOpen: false, tech: 'postgres' });
    // A close of a connection the store never saw open keeps nothing.
    await b.closed(connection('never-opened'), SENDER);
    assert.equal(await shared.count('source-connection'), 1);
    // A's copy still has the connection open; the store says closed, and aged out: a prune on
    // A does not go by its copy, and one opened again meanwhile stays.
    vi.advanceTimersByTime(60 * MINUTE);
    await a.load();
    await b.opened(connection('p-1'), SENDER);
    a.prune();
    await a.settled();
    testMatch.like(a.connections()[0], { pod: 'p-1', isOpen: true });
    assert.equal(a.dropped.closed, 0);
    // Thirty new connections on two replicas at once, every third closed again.
    await Promise.all(
      Array.from({ length: 30 }, async (_, n) => {
        const [one, other] = n % 2 === 0 ? [a, b] : [b, a];
        await one.opened(connection(`q-${String(n)}`), SENDER);
        if (n % 3 === 0) {
          await other.closed(connection(`q-${String(n)}`), SENDER);
        }
      }),
    );
    assert.equal(await shared.count('source-connection'), 10);
    assert.equal(a.dropped.capped + b.dropped.capped, 21);
    await a.load();
    await b.load();
    testMatch.same(a.connections(), b.connections());
    assert.equal(a.connections().length, 10);
  });
});

describe('the declared loggers on two replicas', () => {
  test('[playbook-t166] REGISTRY_MAX_LOGGER_NAMES is counted over the declarations the store holds, whichever replica took them', async () => {
    load({ REGISTRY_MAX_LOGGER_NAMES: '10' });
    const store = await database();
    const shared = await registryOn(store);
    const a = loggerRegistry.$testReplica(shared);
    const b = loggerRegistry.$testReplica(await registryOn(store));
    const names = (service: string): string[] =>
      Array.from({ length: 4 }, (_, n) => `${service}.Logger${String(n)}`);
    const total = async (): Promise<number> =>
      (await shared.list('logger-declared')).reduce(
        (sum, e) => sum + (e.value['loggers'] as string[]).length,
        0,
      );
    await a.declared({ service: 's-1', loggers: names('s-1') }, SENDER);
    await a.declared({ service: 's-2', loggers: names('s-2') }, SENDER);
    // B never read the store: by its own copy 4 names are far below the bound.
    await b.declared({ service: 's-3', loggers: names('s-3') }, SENDER);
    testMatch.same(await keysOf(shared, 'logger-declared'), ['s-2', 's-3']);
    assert.equal(b.dropped.declarations, 1);
    // A service that declares again replaces its names, on either replica.
    await b.declared({ service: 's-2', loggers: ['s-2.Only'] }, SENDER);
    testMatch.like(await shared.get('logger-declared', 's-2'), { loggers: ['s-2.Only'] });
    // Declarations on both replicas at once: never more names than the bound, and the two
    // that were just declared stay.
    await Promise.all([
      a.declared({ service: 's-4', loggers: names('s-4') }, SENDER),
      b.declared({ service: 's-5', loggers: names('s-5') }, SENDER),
    ]);
    assert.ok((await total()) <= 10);
    const kept = await keysOf(shared, 'logger-declared');
    assert.ok(kept.includes('s-4') && kept.includes('s-5'));
    await a.load();
    await b.load();
    testMatch.same(a.declarations(), b.declarations());
  });
});

describe('records of a channel without a head', () => {
  test('[playbook-t167] a prune removes the items and groups a replica left that died while dropping a relay channel', async () => {
    const store = await database();
    const one = await channelsOn(store);
    const other = await channelsOn(store);
    for (let n = 1; n <= 3; n++) {
      await one.append('spam.dead', { n }, LIMITS, true);
      await one.append('spam.alive', { n }, LIMITS, true);
    }
    await one.read('spam.dead', { by: 'group', group: 'g' }, LIMITS);
    await one.read('spam.alive', { by: 'group', group: 'g' }, LIMITS);
    // The replica dies right after it removed the head: the items and the group stay.
    const [head] = (await one.heads.find({ where: [], limit: 1000 })).filter(
      (h) => h.value.channel === 'spam.dead',
    );
    assert.ok(head !== undefined);
    await one.heads.remove(head.key, head.revision);
    assert.equal(await one.items.count(), 6);
    assert.equal(await one.groups.count(), 2);
    // The channel is made anew meanwhile: another life, which the prune must leave alone.
    await other.append('spam.dead', { n: 10 }, LIMITS, true);
    await other.prune(LIMITS);
    assert.equal(await one.items.count(), 4);
    assert.equal(await one.groups.count(), 1);
    testMatch.same(
      (await one.items.find({ where: [], limit: 1000 })).filter(
        (i) => i.value.stream === head.value.stream,
      ),
      [],
    );
    testMatch.same(await other.read('spam.dead', { by: 'cursor' }, LIMITS), {
      items: [{ n: 10 }],
      cursor: '1',
    });
    testMatch.same(await other.read('spam.alive', { by: 'group', group: 'g' }, LIMITS), {
      items: [],
      cursor: '3',
    });
    testMatch.same(await other.channels(), { 'spam.alive': 3, 'spam.dead': 1 });
    // A second prune finds nothing more to remove.
    await one.prune(LIMITS);
    assert.equal(await one.items.count(), 4);
  });
});
