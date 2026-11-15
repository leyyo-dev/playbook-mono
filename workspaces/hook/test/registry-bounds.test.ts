import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { hookChannels, RegistryPruner, schedulerRegistry, sourceRegistry } from '../src/index.ts';
import type { HookSender } from '../src/hooks/hook-channels.ts';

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
const deploy = (service: string, release: number, pods = 3): void => {
  for (let n = 0; n < pods; n++) {
    schedulerRegistry.announced(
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

describe('[11.1] the scheduler registry forgets pods', () => {
  it('[11.1.1] a drained pod is forgotten after REGISTRY_DRAINED_POD_TTL_MS', () => {
    deploy('billing', 1, 2);
    schedulerRegistry.drained({ service: 'billing', pod: 'billing-1-0' });
    vi.advanceTimersByTime(10 * MINUTE - 1);
    schedulerRegistry.beat({ service: 'billing', pod: 'billing-1-1' });
    expect(podCount()).toBe(2);
    vi.advanceTimersByTime(1);
    expect(schedulerRegistry.services()[0]?.pods.map((p) => p.pod)).toEqual(['billing-1-1']);
    expect(schedulerRegistry.dropped.drainedPods).toBe(1);
  });

  it('[11.1.2] a pod not heard of for REGISTRY_SILENT_POD_TTL_MS is forgotten, its service with its last pod', () => {
    deploy('billing', 1, 1);
    deploy('orders', 1, 1);
    vi.advanceTimersByTime(14 * MINUTE);
    schedulerRegistry.beat({ service: 'orders', pod: 'orders-1-0' });
    vi.advanceTimersByTime(MINUTE);
    expect(schedulerRegistry.services().map((s) => s.service)).toEqual(['orders']);
    expect(schedulerRegistry.jobs('billing')).toEqual([]);
    expect(schedulerRegistry.dropped).toMatchObject({ silentPods: 1, services: 1 });
  });

  it('[11.1.3] many deployments keep the pods bounded by age and by REGISTRY_MAX_PODS', () => {
    for (let release = 0; release < 100; release++) {
      deploy('billing', release);
      vi.advanceTimersByTime(MINUTE);
    }
    // 15 minutes of releases, 3 pods each, but never over the cap.
    expect(podCount()).toBeLessThanOrEqual(20);
    expect(schedulerRegistry.dropped.cappedPods).toBeGreaterThan(0);
    // The newest release is kept.
    expect(schedulerRegistry.services()[0]?.pods.map((p) => p.pod)).toContain('billing-99-2');
  });

  it('[11.1.4] runs are kept up to REGISTRY_MAX_RUNS', () => {
    deploy('billing', 1, 1);
    for (let n = 0; n < 12; n++) {
      schedulerRegistry.run(
        'finished',
        { runId: `r-${String(n)}`, job: 'Invoice', pod: 'billing-1-0', status: 'success' },
        SENDER,
      );
    }
    expect(schedulerRegistry.runs().map((r) => r.runId)).toEqual([
      'r-11',
      'r-10',
      'r-9',
      'r-8',
      'r-7',
    ]);
    expect(schedulerRegistry.dropped.runs).toBe(7);
  });
});

describe('[11.2] the source registry forgets connections', () => {
  it('[11.2.1] a closed connection is forgotten after REGISTRY_CLOSED_CONNECTION_TTL_MS', () => {
    sourceRegistry.opened(opened('p-1', 'main'), SENDER);
    sourceRegistry.opened(opened('p-1', 'reports'), SENDER);
    sourceRegistry.closed(opened('p-1', 'main'), SENDER);
    vi.advanceTimersByTime(60 * MINUTE - 1);
    expect(sourceRegistry.connections()).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(sourceRegistry.connections().map((c) => c.name)).toEqual(['reports']);
    expect(sourceRegistry.dropped.closed).toBe(1);
  });

  it('[11.2.2] at most REGISTRY_MAX_CONNECTIONS are kept, the closed ones going first', () => {
    for (let n = 0; n < 100; n++) {
      sourceRegistry.opened(opened(`p-${String(n)}`, 'main'), SENDER);
      if (n % 2 === 0) {
        sourceRegistry.closed(opened(`p-${String(n)}`, 'main'), SENDER);
      }
    }
    const kept = sourceRegistry.connections();
    expect(kept).toHaveLength(20);
    // Every open connection of the last 20 pods is kept, closed ones made room.
    expect(kept.filter((c) => c.isOpen).length).toBeGreaterThanOrEqual(10);
    expect(kept.map((c) => c.pod)).toContain('p-99');
    expect(sourceRegistry.dropped.capped).toBe(80);
  });
});

describe('[11.3] the channels are bounded', () => {
  it('[11.3.1] events on many channels no module handles keep HOOK_MAX_RELAY_CHANNELS channels', async () => {
    for (let n = 0; n < 50; n++) {
      await hookChannels.take(`spam.event-${String(n)}`, { n }, SENDER);
    }
    // A channel a module handles is never dropped.
    await hookChannels.take('scheduler.beat', { service: 'billing', pod: 'b-1' }, SENDER);
    for (let n = 50; n < 60; n++) {
      await hookChannels.take(`spam.event-${String(n)}`, { n }, SENDER);
    }
    const channels = Object.keys(hookChannels.channels);
    expect(channels.filter((c) => c.startsWith('spam.'))).toHaveLength(5);
    expect(channels).toContain('scheduler.beat');
    expect(hookChannels.dropped.channels).toBe(55);
  });

  it('[11.3.2] polls of unknown channels and new groups keep nothing beyond the bounds', async () => {
    for (let n = 0; n < 50; n++) {
      hookChannels.poll(`nobody.writes-${String(n)}`, { mode: 'shared', group: 'g' });
      hookChannels.poll(`nobody.writes-${String(n)}`, { mode: 'broadcast' });
    }
    expect(hookChannels.channels).toEqual({});
    await hookChannels.write('demo.do-it', { n: 1 });
    for (let n = 0; n < 50; n++) {
      hookChannels.poll('demo.do-it', { mode: 'shared', group: `group-${String(n)}` });
    }
    expect(hookChannels.groupCount('demo.do-it')).toBe(5);
  });
});

describe('[11.4] the pruner', () => {
  it('[11.4.1] prunes on its timer while nobody reads, and stops', () => {
    const pruner = new RegistryPruner();
    pruner.start();
    deploy('billing', 1, 1);
    sourceRegistry.opened(opened('p-1', 'main'), SENDER);
    sourceRegistry.closed(opened('p-1', 'main'), SENDER);
    vi.advanceTimersByTime(61 * MINUTE);
    expect(schedulerRegistry.dropped.silentPods).toBe(1);
    expect(sourceRegistry.dropped.closed).toBe(1);
    expect(pruner.isRunning).toBe(true);
    pruner.stop();
    expect(pruner.isRunning).toBe(false);
  });
});
