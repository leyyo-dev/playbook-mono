import { Fqn } from '@leyyo/core';
import { HttpList } from '@leyyo/common-http';
import { Controller } from '@leyyo/server';
import { HookAuth } from '../hooks/hook-auth.ts';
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
  type ChangePath,
  type JobsQuery,
  type PauseJobInput,
  type ResumeJobInput,
  type RunPath,
  type RunsQuery,
  type ScheduleChangeInput,
  type SwitchJobInput,
  type TriggerJobInput,
} from './scheduler-registry.api.ts';

/** `{ key: value }` when the value is given, else nothing: for the optional fields of a command. */
const given = <K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> =>
  (value === undefined ? {} : { [key]: value }) as Partial<Record<K, V>>;

/** Serves `SchedulerRegistryApi` from the scheduler module. */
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
  override jobs(input: JobsQuery): Promise<HttpList<SchedulerJob>> {
    return Promise.resolve(HttpList.of(schedulerRegistry.jobs(input.service)));
  }

  /**
   *
   */
  override runs(input: RunsQuery): Promise<HttpList<SchedulerRun>> {
    const all = schedulerRegistry.runs({ service: input.service, job: input.job });
    const items = all.slice(input.offset, input.offset + input.limit);
    return Promise.resolve(
      HttpList.of(items, { limit: input.limit, offset: input.offset, total: all.length }),
    );
  }

  /**
   *
   */
  override trigger(input: TriggerJobInput): Promise<QueuedCommand> {
    return schedulerRegistry.trigger({
      job: input.job,
      ...given('payload', input.payload),
      ...(input.isDryRun === true ? { isDryRun: true } : {}),
      ...given('by', input.by),
    });
  }

  /**
   *
   */
  override pause(input: PauseJobInput): Promise<QueuedCommand> {
    return schedulerRegistry.pause({
      job: input.job,
      reason: input.reason,
      ...given('from', input.from),
      ...given('until', input.until),
      ...given('by', input.by),
    });
  }

  /**
   *
   */
  override resume(input: ResumeJobInput): Promise<QueuedCommand> {
    return schedulerRegistry.resume({ job: input.job, ...given('by', input.by) });
  }

  /**
   *
   */
  override enable(input: SwitchJobInput): Promise<QueuedCommand> {
    return schedulerRegistry.enable({
      job: input.job,
      ...given('reason', input.reason),
      ...given('by', input.by),
    });
  }

  /**
   *
   */
  override disable(input: SwitchJobInput): Promise<QueuedCommand> {
    return schedulerRegistry.disable({
      job: input.job,
      ...given('reason', input.reason),
      ...given('by', input.by),
    });
  }

  /**
   *
   */
  override schedule(input: ScheduleChangeInput): Promise<QueuedCommand> {
    return schedulerRegistry.schedule({
      job: input.job,
      change: {
        id: input.id,
        // The scheduler checks the action; anything else is dropped there.
        action: input.action as 'activate' | 'deactivate',
        at: input.at,
        ...given('reason', input.reason),
        ...given('by', input.by),
      },
    });
  }

  /**
   *
   */
  override unschedule(input: ChangePath): Promise<QueuedCommand> {
    return schedulerRegistry.unschedule({ job: input.job, changeId: input.changeId });
  }

  /**
   *
   */
  override cancel(input: CancelRunInput): Promise<QueuedCommand> {
    return schedulerRegistry.cancel({
      runId: input.runId,
      ...given('reason', input.reason),
      ...given('by', input.by),
    });
  }

  /**
   *
   */
  override clear(input: RunPath): Promise<QueuedCommand> {
    return schedulerRegistry.clear({ runId: input.runId });
  }

  /**
   *
   */
  override stopAll(input: AllJobsInput): Promise<QueuedCommand> {
    return schedulerRegistry.stopAll({
      ...given('reason', input.reason),
      ...given('by', input.by),
    });
  }

  /**
   *
   */
  override startAll(input: AllJobsInput): Promise<QueuedCommand> {
    return schedulerRegistry.startAll(given('by', input.by));
  }
}
