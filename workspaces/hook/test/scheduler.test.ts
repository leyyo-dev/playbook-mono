import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BaseScheduler,
  Scheduler,
  scheduler,
  SchedulerProvider,
  SchedulerSetup,
  type SchedulerOptions,
  type SchedulerSetupOptions,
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
        .get<{ items: { job: string }[]; pagination: { total: number } }>(
          '/registry/scheduler/runs',
          { query: { job: 'InvoiceScheduler', limit: 10 } },
        )
    ).body;
    expect(page.pagination.total).toBe(1);
    expect(page.items[0]?.job).toBe('InvoiceScheduler');
  });

  it('[7.1.6] scheduler.drained marks the pod drained', async () => {
    await scheduler.drain();
    await until(() => service()?.pods[0]?.drainedAt !== undefined);
    expect(service()?.pods[0]?.runIds).toEqual([]);
  });
});
