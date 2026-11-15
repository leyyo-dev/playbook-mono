import { Fqn } from '@leyyo/core';
import { Controller } from '@leyyo/server';
import { HookAuth, HookOperatorAuth } from '../hooks/hook-auth.ts';
import { schedulerRegistry, type QueuedCommand } from './scheduler-registry.ts';
import {
  SchedulerJobsApi,
  type PauseJobInput,
  type ResumeJobInput,
  type ScheduleChangeInput,
  type SwitchJobInput,
  type TriggerJobInput,
  type UnscheduleChangeInput,
} from './scheduler-registry.api.ts';
import { given } from './scheduler-registry.controller.ts';

/** Serves `SchedulerJobsApi` from the scheduler module; every route queues a command: operators only. */
@Fqn('leyyo.playbook.hook.scheduler.SchedulerJobsController')
@Controller()
@HookAuth()
@HookOperatorAuth()
export class SchedulerJobsController extends SchedulerJobsApi {
  /**
   *
   */
  override trigger(input: TriggerJobInput): Promise<QueuedCommand> {
    return schedulerRegistry.trigger({
      job: input.job,
      ...given('service', input.service),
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
      ...given('service', input.service),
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
    return schedulerRegistry.resume({
      job: input.job,
      ...given('service', input.service),
      ...given('by', input.by),
    });
  }

  /**
   *
   */
  override enable(input: SwitchJobInput): Promise<QueuedCommand> {
    return schedulerRegistry.enable({
      job: input.job,
      ...given('service', input.service),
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
      ...given('service', input.service),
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
      ...given('service', input.service),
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
  override unschedule(input: UnscheduleChangeInput): Promise<QueuedCommand> {
    return schedulerRegistry.unschedule({
      job: input.job,
      changeId: input.changeId,
      ...given('service', input.service),
    });
  }
}
