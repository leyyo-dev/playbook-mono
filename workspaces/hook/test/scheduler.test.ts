import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { systemInfo, UnprocessableContentError, ValidationError } from '@leyyo/core';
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

describe('the scheduler module', () => {
  test('[playbook-t96] scheduler.announced registers the service, its pod and its jobs', async () => {
    await until(() => service() !== undefined);
    const announced = service();
    assert.equal(announced?.pods.length, 1);
    testMatch.like(announced.jobs, [
      { job: 'InvoiceScheduler', description: 'Sends the invoices' },
    ]);
  });

  test('[playbook-t97] a trigger queued through the API runs, and its run comes back', async () => {
    const queued = await server
      .client()
      .post<QueuedCommand>('/registry/scheduler/jobs/InvoiceScheduler/trigger', {
        by: 'tester',
      });
    assert.equal(queued.status, 202);
    assert.equal(queued.body.channel, 'scheduler.trigger-job');
    await until(
      () => schedulerRegistry.runs({ job: 'InvoiceScheduler' })[0]?.lastEvent === 'finished',
    );
    testMatch.like(schedulerRegistry.runs({ job: 'InvoiceScheduler' })[0], {
      service: service()?.service,
      status: 'success',
      triggeredBy: 'tester',
    });
  });

  test('[playbook-t98] a pause queued through the API comes back as the job control', async () => {
    await server
      .client()
      .post('/registry/scheduler/jobs/InvoiceScheduler/pause', { reason: 'maintenance' });
    await until(() => schedulerRegistry.jobs()[0]?.control?.pause !== undefined);
    testMatch.like(schedulerRegistry.jobs()[0]?.control?.pause, { reason: 'maintenance' });
  });

  test('[playbook-t99] scheduler.jobs answers the jobs of a service', async () => {
    const jobs = await server
      .transport('panel')
      .request<{ job: string }[]>('scheduler.jobs', { service: service()?.service });
    testMatch.same(
      jobs.map((j) => j.job),
      ['InvoiceScheduler'],
    );
  });

  test('[playbook-t100] the runs are listed newest first, a page at a time', async () => {
    const page = (
      await server
        .client()
        .post<{ items: { job: string }[]; pagination: { total: number } }>(
          '/registry/scheduler/runs/filter',
          { where: [{ name: 'job', op: 'eq', values: ['InvoiceScheduler'] }] },
          { query: { limit: 10 } },
        )
    ).body;
    assert.equal(page.pagination.total, 1);
    assert.equal(page.items[0]?.job, 'InvoiceScheduler');
    // Without a filter: GET, with only the paging.
    const all = (
      await server
        .client()
        .get<{ items: unknown[]; pagination: unknown }>('/registry/scheduler/runs', {
          query: { limit: 10 },
        })
    ).body;
    testMatch.same(all.pagination, { limit: 10, offset: 0, total: 1 });
    const jobs = (
      await server.client().post<{ items: { job: string }[] }>('/registry/scheduler/jobs/filter', {
        where: [{ name: 'service', op: 'eq', values: [service()?.service] }],
      })
    ).body;
    testMatch.same(
      jobs.items.map((j) => j.job),
      ['InvoiceScheduler'],
    );
  });

  test('[playbook-t101] scheduler.drained marks the pod drained', async () => {
    await scheduler.drain();
    await until(() => service()?.pods[0]?.drainedAt !== undefined);
    testMatch.same(service()?.pods[0]?.runIds, []);
  });
});

/** What was written to a channel, oldest first: a broadcast poll of the server's own log. */
const written = async <T>(channel: string): Promise<T[]> =>
  (await hookChannels.poll(channel, { mode: 'broadcast' })).items as T[];

// One process, one service: the scheduler of this test file is the service of the process
// (`systemInfo.serviceName`, B); `orders` (A) is another service. A command for A is queued with
// its target, consumed by this scheduler and skipped. Commands are consumed in their order, so
// once a later command for B has run, the one for A before it was seen and skipped.
describe('commands name their target service', () => {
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

  test('[playbook-t102] a trigger for another service is queued with it and skipped by this one', async () => {
    const path = '/registry/scheduler/jobs/InvoiceScheduler/trigger';
    const other = await server.client().post<QueuedCommand>(path, { service: 'orders', by: 'a' });
    testMatch.like(other.body, { channel: 'scheduler.trigger-job', service: 'orders' });
    await server.client().post(path, { service: own, by: 'b' });
    testMatch.like(
      (await written<TriggerJobCommand>(SCHEDULER_COMMAND_CHANNELS.triggerJob)).slice(-2),
      [
        { job: 'InvoiceScheduler', service: 'orders', by: 'a' },
        { job: 'InvoiceScheduler', service: own, by: 'b' },
      ],
    );
    const triggeredBy = (by: string): number =>
      schedulerRegistry.runs({ job: 'InvoiceScheduler' }).filter((r) => r.triggeredBy === by)
        .length;
    await until(() => triggeredBy('b') === 1);
    assert.equal(triggeredBy('a'), 0);
  });

  test('[playbook-t103] stop-all requires its service, and stops only the jobs of that service', async () => {
    await assert.rejects(
      server.client().post('/registry/scheduler/stop-all', { reason: 'everything' }),
      ValidationError,
    );
    await server.client().post('/registry/scheduler/stop-all', { service: 'orders', reason: 'a' });
    await server.client().post('/registry/scheduler/stop-all', { service: own, reason: 'b' });
    await server.client().post('/registry/scheduler/start-all', { service: own });
    testMatch.same(await written<AllJobsCommand>(SCHEDULER_COMMAND_CHANNELS.stopAll), [
      { service: 'orders', reason: 'a' },
      { service: own, reason: 'b' },
    ]);
    const actions = async (): Promise<string[]> =>
      (await written<JobControlChanged>('scheduler.control-changed'))
        .filter((c) => c.action === 'stopped' || c.action === 'started')
        .map((c) => `${c.action}:${c.control.stopped?.reason ?? ''}`);
    await until(async () => (await actions()).includes('started:'));
    testMatch.same(await actions(), ['stopped:b', 'started:']);
  });

  test('[playbook-t104] without a service, the server targets the service it knows has the job or the run; a trigger without one is refused', async () => {
    const trigger = await server
      .client()
      .post<QueuedCommand>('/registry/scheduler/jobs/InvoiceScheduler/trigger', {});
    assert.equal(trigger.body.service, own);
    // A trigger without a service would run in every service that has the job: refused.
    await assert.rejects(
      server.client().post<QueuedCommand>('/registry/scheduler/jobs/NobodyHasIt/trigger', {}),
      UnprocessableContentError,
    );
    const runId = schedulerRegistry.runs({ job: 'InvoiceScheduler' })[0]?.runId ?? '';
    const cancel = await server
      .client()
      .post<QueuedCommand>(`/registry/scheduler/runs/${runId}/cancel`, {});
    assert.equal(cancel.body.service, own);
    const unschedule = await server
      .client()
      .delete<QueuedCommand>('/registry/scheduler/jobs/InvoiceScheduler/changes/c1', {
        query: { service: 'orders' },
      });
    assert.equal(unschedule.body.service, 'orders');
  });
});

describe('malformed announcements', () => {
  test('[playbook-t105] jobs that are not objects with a name are left out; the call does not fail', async () => {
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
    testMatch.same(
      state?.jobs.map((j) => j.job),
      ['GoodJob'],
    );
    testMatch.same(
      state?.pods.map((p) => p.pod),
      ['m-1'],
    );
  });
});
