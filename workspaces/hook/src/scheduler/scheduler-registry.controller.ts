import { Fqn } from '@leyyo/core';
import {
  HttpList,
  httpListFilter,
  type HttpFilterFields,
  type HttpFilterRequest,
  type PageQuery,
} from '@leyyo/common-http';
import { Controller } from '@leyyo/server';
import { HookAuth, HookOperatorAuth } from '../hooks/hook-auth.ts';
import {
  schedulerRegistry,
  type QueuedCommand,
  type SchedulerJob,
  type SchedulerRun,
  type SchedulerService,
} from './scheduler-registry.ts';
import {
  SchedulerRegistryApi,
  type AllJobsInput,
  type CancelRunInput,
  type ClearRunInput,
} from './scheduler-registry.api.ts';

/** The fields `POST /registry/scheduler/jobs/filter` filters and sorts by. */
const JOB_FIELDS: HttpFilterFields<SchedulerJob> = {
  service: { type: 'text', of: (j) => j.service },
  job: { type: 'text', of: (j) => j.job },
  description: { type: 'text', of: (j) => j.description },
};

/** The fields `POST /registry/scheduler/runs/filter` filters and sorts by. */
const RUN_FIELDS: HttpFilterFields<SchedulerRun> = {
  service: { type: 'text', of: (r) => r.service },
  job: { type: 'text', of: (r) => r.job },
  pod: { type: 'text', of: (r) => r.pod },
  status: { type: 'text', of: (r) => r.status },
  trigger: { type: 'text', of: (r) => r.trigger },
  lastEvent: { type: 'text', of: (r) => r.lastEvent },
  triggeredBy: { type: 'text', of: (r) => r.triggeredBy },
  startedAt: { type: 'text', of: (r) => r.startedAt },
  finishedAt: { type: 'text', of: (r) => r.finishedAt },
  durationMs: { type: 'number', of: (r) => r.durationMs },
  isDryRun: { type: 'boolean', of: (r) => r.isDryRun },
};

/** `{ key: value }` when the value is given, else nothing: for the optional fields of a command. */
export const given = <K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> =>
  (value === undefined ? {} : { [key]: value }) as Partial<Record<K, V>>;

/** Serves `SchedulerRegistryApi` from the scheduler module; a filter is checked by `httpListFilter`. */
@Fqn('leyyo.playbook.hook.scheduler.SchedulerRegistryController')
@Controller()
@HookAuth()
export class SchedulerRegistryController extends SchedulerRegistryApi {
  /**
   *
   */
  override services(): Promise<HttpList<SchedulerService>> {
    return Promise.resolve(HttpList.of(schedulerRegistry.services()));
  }

  /**
   *
   */
  override jobs(input: PageQuery): Promise<HttpList<SchedulerJob>> {
    return Promise.resolve(httpListFilter.page(schedulerRegistry.jobs(), input));
  }

  /**
   *
   */
  override filterJobs(input: HttpFilterRequest): Promise<HttpList<SchedulerJob>> {
    return Promise.try(() =>
      httpListFilter.page(httpListFilter.apply(schedulerRegistry.jobs(), input, JOB_FIELDS), input),
    );
  }

  /**
   *
   */
  override runs(input: PageQuery): Promise<HttpList<SchedulerRun>> {
    return Promise.resolve(httpListFilter.page(schedulerRegistry.runs(), input));
  }

  /**
   *
   */
  override filterRuns(input: HttpFilterRequest): Promise<HttpList<SchedulerRun>> {
    return Promise.try(() =>
      httpListFilter.page(httpListFilter.apply(schedulerRegistry.runs(), input, RUN_FIELDS), input),
    );
  }

  /**
   * Queues a command: operators only (`HookOperatorAuth`).
   */
  @HookOperatorAuth()
  override cancel(input: CancelRunInput): Promise<QueuedCommand> {
    return schedulerRegistry.cancel({
      runId: input.runId,
      ...given('service', input.service),
      ...given('reason', input.reason),
      ...given('by', input.by),
    });
  }

  /**
   * Queues a command: operators only (`HookOperatorAuth`).
   */
  @HookOperatorAuth()
  override clear(input: ClearRunInput): Promise<QueuedCommand> {
    return schedulerRegistry.clear({ runId: input.runId, ...given('service', input.service) });
  }

  /**
   * Queues a command: operators only (`HookOperatorAuth`).
   */
  @HookOperatorAuth()
  override stopAll(input: AllJobsInput): Promise<QueuedCommand> {
    return schedulerRegistry.stopAll({
      service: input.service,
      ...given('reason', input.reason),
      ...given('by', input.by),
    });
  }

  /**
   * Queues a command: operators only (`HookOperatorAuth`).
   */
  @HookOperatorAuth()
  override startAll(input: AllJobsInput): Promise<QueuedCommand> {
    return schedulerRegistry.startAll({ service: input.service, ...given('by', input.by) });
  }
}
