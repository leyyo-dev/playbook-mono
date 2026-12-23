import { afterEach, beforeEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { backgroundWork, config } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { hookChannels, RegistryPruner, schedulerRegistry, sourceRegistry } from '../src/index.ts';
import type { HookSender } from '../src/hooks/hook-channels.ts';
import { HookChannelReservedError } from '../src/hooks/errors/hook-channel-reserved.error.ts';

const SENDER: HookSender = { transport: 'http' };
const MINUTE = 60_000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  config.load({
    sources: [
      testTool.source({
        IS_LOCAL: 'true',
        REGISTRY_DRAINED_POD_TTL_MS: String(10 * MINUTE),
        REGISTRY_SILENT_POD_TTL_MS: String(15 * MINUTE),
        REGISTRY_MAX_PODS: '20',
        REGISTRY_MAX_RUNS: '5',
        REGISTRY_CLOSED_CONNECTION_TTL_MS: String(60 * MINUTE),
        REGISTRY_MAX_CONNECTIONS: '20',
        REGISTRY_PRUNE_INTERVAL_MS: String(MINUTE),
        HOOK_MAX_RELAY_CHANNELS: '5',
        HOOK_MAX_GROUPS: '5',
        HOOK_GROUP_IDLE_MS: String(60 * MINUTE),
      }),
    ],
  });
});

afterEach(() => {
  vi.useRealTimers();
  hookChannels.$testReset();
  schedulerRegistry.$testReset();
  sourceRegistry.$testReset();
  config.$testReset();
});

/** A deployment of a service: its pods announce themselves under new names. */
const deploy = async (service: string, release: number, pods = 3): Promise<void> => {
  for (let n = 0; n < pods; n++) {
    await schedulerRegistry.announced(
      { service, version: '1.0.0', pod: `${service}-${String(release)}-${String(n)}`, jobs: [] },
      SENDER,
    );
  }
};

const podCount = (): number =>
  schedulerRegistry.services().reduce((sum, s) => sum + s.pods.length, 0);

/** An opened event of a connection of a pod. */
const opened = (pod: string, name: string): Record<string, unknown> => ({
  service: 'billing',
  pod,
  area: 'sql',
  name,
  tech: 'postgres',
  openedAt: new Date().toISOString(),
});

describe('the scheduler registry forgets pods', () => {
  test('[playbook-t86] a drained pod is forgotten after REGISTRY_DRAINED_POD_TTL_MS', async () => {
    await deploy('billing', 1, 2);
    await schedulerRegistry.drained({ service: 'billing', pod: 'billing-1-0' });
    vi.advanceTimersByTime(10 * MINUTE - 1);
    await schedulerRegistry.beat({ service: 'billing', pod: 'billing-1-1' });
    assert.equal(podCount(), 2);
    vi.advanceTimersByTime(1);
    testMatch.same(
      schedulerRegistry.services()[0]?.pods.map((p) => p.pod),
      ['billing-1-1'],
    );
    await schedulerRegistry.settled();
    assert.equal(schedulerRegistry.dropped.drainedPods, 1);
  });

  test('[playbook-t87] a pod not heard of for REGISTRY_SILENT_POD_TTL_MS is forgotten, its service with its last pod', async () => {
    await deploy('billing', 1, 1);
    await deploy('orders', 1, 1);
    vi.advanceTimersByTime(14 * MINUTE);
    await schedulerRegistry.beat({ service: 'orders', pod: 'orders-1-0' });
    vi.advanceTimersByTime(MINUTE);
    testMatch.same(
      schedulerRegistry.services().map((s) => s.service),
      ['orders'],
    );
    testMatch.same(schedulerRegistry.jobs('billing'), []);
    await schedulerRegistry.settled();
    testMatch.like(schedulerRegistry.dropped, { silentPods: 1, services: 1 });
  });

  test('[playbook-t88] many deployments keep the pods bounded by age and by REGISTRY_MAX_PODS', async () => {
    for (let release = 0; release < 100; release++) {
      await deploy('billing', release);
      vi.advanceTimersByTime(MINUTE);
    }
    // 15 minutes of releases, 3 pods each, but never over the cap.
    assert.ok(podCount() <= 20);
    assert.ok(schedulerRegistry.dropped.cappedPods > 0);
    // The newest release is kept.
    assert.ok(
      schedulerRegistry
        .services()[0]
        ?.pods.map((p) => p.pod)
        .includes('billing-99-2'),
    );
  });

  test('[playbook-t89] runs are kept up to REGISTRY_MAX_RUNS', async () => {
    await deploy('billing', 1, 1);
    for (let n = 0; n < 12; n++) {
      await schedulerRegistry.run(
        'finished',
        { runId: `r-${String(n)}`, job: 'Invoice', pod: 'billing-1-0', status: 'success' },
        SENDER,
      );
    }
    testMatch.same(
      schedulerRegistry.runs().map((r) => r.runId),
      ['r-11', 'r-10', 'r-9', 'r-8', 'r-7'],
    );
    assert.equal(schedulerRegistry.dropped.runs, 7);
  });
});

describe('the source registry forgets connections', () => {
  test('[playbook-t90] a closed connection is forgotten after REGISTRY_CLOSED_CONNECTION_TTL_MS', async () => {
    await sourceRegistry.opened(opened('p-1', 'main'), SENDER);
    await sourceRegistry.opened(opened('p-1', 'reports'), SENDER);
    await sourceRegistry.closed(opened('p-1', 'main'), SENDER);
    vi.advanceTimersByTime(60 * MINUTE - 1);
    assert.equal(sourceRegistry.connections().length, 2);
    vi.advanceTimersByTime(1);
    testMatch.same(
      sourceRegistry.connections().map((c) => c.name),
      ['reports'],
    );
    await sourceRegistry.settled();
    assert.equal(sourceRegistry.dropped.closed, 1);
  });

  test('[playbook-t91] at most REGISTRY_MAX_CONNECTIONS are kept, the closed ones going first', async () => {
    for (let n = 0; n < 100; n++) {
      await sourceRegistry.opened(opened(`p-${String(n)}`, 'main'), SENDER);
      if (n % 2 === 0) {
        await sourceRegistry.closed(opened(`p-${String(n)}`, 'main'), SENDER);
      }
    }
    const kept = sourceRegistry.connections();
    assert.equal(kept.length, 20);
    // Every open connection of the last 20 pods is kept, closed ones made room.
    assert.ok(kept.filter((c) => c.isOpen).length >= 10);
    assert.ok(kept.map((c) => c.pod).includes('p-99'));
    assert.equal(sourceRegistry.dropped.capped, 80);
  });
});

describe('the channels are bounded', () => {
  test('[playbook-t92] events on many channels no module handles keep HOOK_MAX_RELAY_CHANNELS channels', async () => {
    for (let n = 0; n < 50; n++) {
      await hookChannels.take(`spam.event-${String(n)}`, { n }, SENDER);
    }
    // A channel a module handles is never dropped.
    await hookChannels.take('scheduler.beat', { service: 'billing', pod: 'b-1' }, SENDER);
    for (let n = 50; n < 60; n++) {
      await hookChannels.take(`spam.event-${String(n)}`, { n }, SENDER);
    }
    const channels = Object.keys(await hookChannels.channels());
    assert.equal(channels.filter((c) => c.startsWith('spam.')).length, 5);
    assert.ok(channels.includes('scheduler.beat'));
    assert.equal(hookChannels.dropped.channels, 55);
  });

  test('[playbook-t93] polls of unknown channels and new groups keep nothing beyond the bounds', async () => {
    for (let n = 0; n < 50; n++) {
      await hookChannels.poll(`nobody.writes-${String(n)}`, { mode: 'shared', group: 'g' });
      await hookChannels.poll(`nobody.writes-${String(n)}`, { mode: 'broadcast' });
    }
    testMatch.same(await hookChannels.channels(), {});
    await hookChannels.write('demo.do-it', { n: 1 });
    for (let n = 0; n < 50; n++) {
      await hookChannels.poll('demo.do-it', { mode: 'shared', group: `group-${String(n)}` });
    }
    assert.equal(await hookChannels.groupCount('demo.do-it'), 5);
  });
});

describe('the pruner', () => {
  test('[playbook-t94] prunes on its timer while nobody reads, and stops', async () => {
    const pruner = new RegistryPruner();
    pruner.start();
    await deploy('billing', 1, 1);
    await sourceRegistry.opened(opened('p-1', 'main'), SENDER);
    await sourceRegistry.closed(opened('p-1', 'main'), SENDER);
    // Async: a tick of `backgroundWork.every` ends in a microtask; until then the next one skips.
    await vi.advanceTimersByTimeAsync(61 * MINUTE);
    assert.equal(schedulerRegistry.dropped.silentPods, 1);
    assert.equal(sourceRegistry.dropped.closed, 1);
    assert.equal(pruner.isRunning, true);
    pruner.stop();
    assert.equal(pruner.isRunning, false);
  });

  test('[playbook-t131] the expiry of the logger levels a prune starts is pending work the stop waits for', async () => {
    const pruner = new RegistryPruner();
    pruner.prune();
    assert.equal(backgroundWork.pending, 1);
    await backgroundWork.settle();
    assert.equal(backgroundWork.pending, 0);
  });
});

describe('the downstream commands of an area', () => {
  test('[playbook-t128] a post to {area}.pause-reader or {area}.resume-reader is refused: only the server sends them', async () => {
    for (const channel of ['broker.pause-reader', 'queue.resume-reader']) {
      const error = await testTool.rejectionOf(() => hookChannels.take(channel, {}, SENDER));
      assert.ok(error instanceof HookChannelReservedError);
    }
  });
});
