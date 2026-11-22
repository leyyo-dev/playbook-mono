import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, lifecycle, provider } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { scheduler } from '@leyyo/scheduler';
import { httpServer } from '@leyyo/server';
import { hookChannels, RegistryPruner } from '../src/index.ts';
import { runEach, startOnFreePort } from '../../../test/support.ts';

// The application imports `@leyyo/scheduler` (its command channels and types), so the package's
// host joins the lifecycle; without a job and a timing provider it must start nothing.
const start = vi.spyOn(scheduler, 'start');

/** Undoes a start, also a failed one: the lifecycle, the server, the channels and the config. */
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
      hookChannels.$testReset();
    },
    () => {
      config.$testReset();
    },
  ]);

beforeAll(async () => {
  await startOnFreePort(async (port) => {
    config.load({
      sources: [
        testTool.source({ IS_LOCAL: 'true', PRJ_HOST: '127.0.0.1', PRJ_PORT: String(port) }),
      ],
    });
    await lifecycle.start();
  }, reset);
});

afterAll(async () => {
  try {
    await reset();
  } finally {
    start.mockRestore();
  }
});

describe('the application', () => {
  test('[playbook-t23] runs its lifecycle without starting a scheduler', () => {
    assert.equal(lifecycle.state, 'running');
    assert.equal(scheduler.isConfigured, false);
    assert.ok(
      lifecycle.reports.map((r) => `${r.target}.${r.member}`).includes('SchedulerHost.start'),
    );
    assert.equal(start.mock.calls.length, 0);
    testMatch.same(
      Object.keys(hookChannels.channels).filter((c) => c.startsWith('scheduler.')),
      [],
    );
  });

  test('[playbook-t24] starts the pruner of the registries when it gets ready', () => {
    assert.ok(
      lifecycle.reports
        .map((r) => `${r.target}.${r.member}`)
        .includes(`${RegistryPruner.name}.start`),
    );
  });
});
