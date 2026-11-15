import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { systemInfo, UnprocessableContentError } from '@leyyo/core';
import {
  BaseScheduler,
  SCHEDULER_COMMAND_CHANNELS,
  Scheduler,
  scheduler,
  SchedulerProvider,
  SchedulerSetup,
  type AllJobsCommand,
  type JobControlChanged,
  type SchedulerOptions,
  type SchedulerSetupOptions,
  type TriggerJobCommand,
} from '@leyyo/scheduler';
import { schedulerTesting } from '@leyyo/scheduler/testing';
import { hookChannels, schedulerRegistry } from '../src/index.ts';
import type { QueuedCommand, SchedulerService } from '../src/scheduler/scheduler-registry.ts';
import { startServer, until, type TestServer } from './server.ts';

/** A timing provider that times nothing: the commands of the server trigger the jobs. */
class FakeTiming extends SchedulerProvider<undefined> {
  readonly native = undefined;

  static create(): SchedulerSetup<FakeTiming> {
    return new SchedulerSetup<FakeTiming, SchedulerSetupOptions>(
      undefined,
      (o) => new FakeTiming(o.scheduler),
    );
  }

  protected constructor(options: SchedulerOptions | undefined) {
    super('fake', undefined, options);
  }

  check(): void {
    // Times nothing.
  }

  addJob(): void {
    // Times nothing.
  }

  start(): void {
    // Times nothing.
  }

  stop(): void {
    // Times nothing.
  }
}

@Scheduler({ description: 'Sends the invoices', canDryRun: true })
class InvoiceScheduler extends BaseScheduler<{ sent: number }> {
  override run(): Promise<{ sent: number }> {
    return Promise.resolve({ sent: 3 });
  }
}

let server: TestServer;

beforeAll(async () => {
  server = await startServer();
  FakeTiming.create().scheduler({}).attach();
  scheduler.hook(server.transport('billing'));
  scheduler.mount({ jobs: [InvoiceScheduler] });
  await scheduler.start();
});

afterAll(async () => {
  schedulerTesting.reset();
  await server.close();
  hookChannels.$testReset();
  schedulerRegistry.$testReset();
});

const service = (): SchedulerService | undefined =>
  schedulerRegistry.services().find((s) => s.service !== 'unknown');

describe('[7.1] the scheduler module', () => {
  it('[7.1.1] scheduler.announced registers the service, its pod and its jobs', async () => {
    await until(() => service() !== undefined);
    const announced = service();
    expect(announced?.pods).toHaveLength(1);
    expect(announced?.jobs).toEqual([
      expect.objectContaining({ job: 'InvoiceScheduler', description: 'Sends the invoices' }),
    ]);
  });

  it('[7.1.2] a trigger queued through the API runs, and its run comes back', async () => {
    const queued = await server
      .client()
      .post<QueuedCommand>('/registry/scheduler/jobs/InvoiceScheduler/trigger', {
        by: 'tester',
      });
    expect(queued.status).toBe(202);
    expect(queued.body.channel).toBe('scheduler.trigger-job');
    await until(
      () => schedulerRegistry.runs({ job: 'InvoiceScheduler' })[0]?.lastEvent === 'finished',
    );
    expect(schedulerRegistry.runs({ job: 'InvoiceScheduler' })[0]).toMatchObject({
      service: service()?.service,
      status: 'success',
      triggeredBy: 'tester',
    });
  });

  it('[7.1.3] a pause queued through the API comes back as the job control', async () => {
    await server
      .client()
      .post('/registry/scheduler/jobs/InvoiceScheduler/pause', { reason: 'maintenance' });
    await until(() => schedulerRegistry.jobs()[0]?.control?.pause !== undefined);
    expect(schedulerRegistry.jobs()[0]?.control?.pause).toMatchObject({ reason: 'maintenance' });
  });

  it('[7.1.4] scheduler.jobs answers the jobs of a service', async () => {
    const jobs = await server
      .transport('panel')
      .request<{ job: string }[]>('scheduler.jobs', { service: service()?.service });
    expect(jobs.map((j) => j.job)).toEqual(['InvoiceScheduler']);
  });

  it('[7.1.5] the runs are listed newest first, a page at a time', async () => {
    const page = (
      await server
        .client()
        .post<{ items: { job: string }[]; pagination: { total: number } }>(
          '/registry/scheduler/runs/filter',
          { where: [{ name: 'job', op: 'eq', values: ['InvoiceScheduler'] }] },
          { query: { limit: 10 } },
        )
    ).body;
    expect(page.pagination.total).toBe(1);
    expect(page.items[0]?.job).toBe('InvoiceScheduler');
    // Without a filter: GET, with only the paging.
    const all = (
      await server
        .client()
        .get<{ items: unknown[]; pagination: unknown }>('/registry/scheduler/runs', {
          query: { limit: 10 },
        })
    ).body;
    expect(all.pagination).toEqual({ limit: 10, offset: 0, total: 1 });
    const jobs = (
      await server.client().post<{ items: { job: string }[] }>('/registry/scheduler/jobs/filter', {
        where: [{ name: 'service', op: 'eq', values: [service()?.service] }],
      })
    ).body;
    expect(jobs.items.map((j) => j.job)).toEqual(['InvoiceScheduler']);
  });

  it('[7.1.6] scheduler.drained marks the pod drained', async () => {
    await scheduler.drain();
    await until(() => service()?.pods[0]?.drainedAt !== undefined);
    expect(service()?.pods[0]?.runIds).toEqual([]);
  });
});

/** What was written to a channel, oldest first: a broadcast poll of the server's own log. */
const written = <T>(channel: string): T[] =>
  hookChannels.poll(channel, { mode: 'broadcast' }).items as T[];

// One process, one service: the scheduler of this test file is the service of the process
// (`systemInfo.serviceName`, B); `orders` (A) is another service. A command for A is queued with
// its target, consumed by this scheduler and skipped. Commands are consumed in their order, so
// once a later command for B has run, the one for A before it was seen and skipped.
describe('[7.2] commands name their target service', () => {
  const own = systemInfo.serviceName ?? '';

  beforeAll(async () => {
    // A new scheduler after the drain of 7.1.6; the channels are emptied first, so it does not
    // read the commands of 7.1 again.
    schedulerTesting.reset();
    hookChannels.$testReset();
    FakeTiming.create().scheduler({}).attach();
    scheduler.hook(server.transport('billing', 'pod-2'));
    scheduler.mount({ jobs: [InvoiceScheduler] });
    await scheduler.start();
    // The same pod (the host name) announces itself again: no longer drained.
    await until(() => service()?.pods[0]?.drainedAt === undefined);
  });

  afterAll(async () => {
    await scheduler.drain();
  });

  it('[7.2.1] a trigger for another service is queued with it and skipped by this one', async () => {
    const path = '/registry/scheduler/jobs/InvoiceScheduler/trigger';
    const other = await server.client().post<QueuedCommand>(path, { service: 'orders', by: 'a' });
    expect(other.body).toMatchObject({ channel: 'scheduler.trigger-job', service: 'orders' });
    await server.client().post(path, { service: own, by: 'b' });
    expect(
      written<TriggerJobCommand>(SCHEDULER_COMMAND_CHANNELS.triggerJob).slice(-2),
    ).toMatchObject([
      { job: 'InvoiceScheduler', service: 'orders', by: 'a' },
      { job: 'InvoiceScheduler', service: own, by: 'b' },
    ]);
    const triggeredBy = (by: string): number =>
      schedulerRegistry.runs({ job: 'InvoiceScheduler' }).filter((r) => r.triggeredBy === by)
        .length;
    await until(() => triggeredBy('b') === 1);
    expect(triggeredBy('a')).toBe(0);
  });

  it('[7.2.2] stop-all requires its service, and stops only the jobs of that service', async () => {
    await expect(
      server.client().post('/registry/scheduler/stop-all', { reason: 'everything' }),
    ).rejects.toBeInstanceOf(UnprocessableContentError);
    await server.client().post('/registry/scheduler/stop-all', { service: 'orders', reason: 'a' });
    await server.client().post('/registry/scheduler/stop-all', { service: own, reason: 'b' });
    await server.client().post('/registry/scheduler/start-all', { service: own });
    expect(written<AllJobsCommand>(SCHEDULER_COMMAND_CHANNELS.stopAll)).toEqual([
      { service: 'orders', reason: 'a' },
      { service: own, reason: 'b' },
    ]);
    const actions = (): string[] =>
      written<JobControlChanged>('scheduler.control-changed')
        .filter((c) => c.action === 'stopped' || c.action === 'started')
        .map((c) => `${c.action}:${c.control.stopped?.reason ?? ''}`);
    await until(() => actions().includes('started:'));
    expect(actions()).toEqual(['stopped:b', 'started:']);
  });

  it('[7.2.3] without a service, the server targets the service it knows has the job or the run', async () => {
    const trigger = await server
      .client()
      .post<QueuedCommand>('/registry/scheduler/jobs/InvoiceScheduler/trigger', {});
    expect(trigger.body.service).toBe(own);
    const unknownJob = await server
      .client()
      .post<QueuedCommand>('/registry/scheduler/jobs/NobodyHasIt/trigger', {});
    expect(unknownJob.body.service).toBeUndefined();
    const runId = schedulerRegistry.runs({ job: 'InvoiceScheduler' })[0]?.runId ?? '';
    const cancel = await server
      .client()
      .post<QueuedCommand>(`/registry/scheduler/runs/${runId}/cancel`, {});
    expect(cancel.body.service).toBe(own);
    const unschedule = await server
      .client()
      .delete<QueuedCommand>('/registry/scheduler/jobs/InvoiceScheduler/changes/c1', {
        query: { service: 'orders' },
      });
    expect(unschedule.body.service).toBe('orders');
  });
});

describe('[7.3] malformed announcements', () => {
  it('[7.3.1] jobs that are not objects with a name are left out; the call does not fail', async () => {
    await hookChannels.take(
      'scheduler.announced',
      {
        service: 'malformed',
        version: '1.0.0',
        pod: 'm-1',
        jobs: [null, 7, 'text', [], { job: '' }, { description: 'no name' }, { job: 'GoodJob' }],
      },
      { transport: 'http' },
    );
    const state = schedulerRegistry.services().find((s) => s.service === 'malformed');
    expect(state?.jobs.map((j) => j.job)).toEqual(['GoodJob']);
    expect(state?.pods.map((p) => p.pod)).toEqual(['m-1']);
  });
});
