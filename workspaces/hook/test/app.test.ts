import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { config, lifecycle, provider } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { scheduler } from '@leyyo/scheduler';
import { httpServer } from '@leyyo/server';
import { hookChannels } from '../src/index.ts';
import { freePort } from '../../../test/support.ts';

// The application imports `@leyyo/scheduler` (its command channels and types), so the package's
// host joins the lifecycle; without a job and a timing provider it must start nothing.
const start = vi.spyOn(scheduler, 'start');

beforeAll(async () => {
  const port = String(await freePort());
  config.load({
    sources: [testTool.source({ IS_LOCAL: 'true', PRJ_HOST: '127.0.0.1', PRJ_PORT: port })],
  });
  await lifecycle.start();
});

afterAll(async () => {
  if (lifecycle.state === 'running') {
    await lifecycle.stop();
  }
  lifecycle.$testReset();
  httpServer.$testReset();
  provider.$testClear('http-server');
  hookChannels.$testReset();
  config.$testReset();
  start.mockRestore();
});

describe('[10.1] the application', () => {
  it('[10.1.1] runs its lifecycle without starting a scheduler', () => {
    expect(lifecycle.state).toBe('running');
    expect(scheduler.isConfigured).toBe(false);
    expect(lifecycle.reports.map((r) => `${r.target}.${r.member}`)).toContain(
      'SchedulerHost.start',
    );
    expect(start).not.toHaveBeenCalled();
    expect(Object.keys(hookChannels.channels).filter((c) => c.startsWith('scheduler.'))).toEqual(
      [],
    );
  });
});
