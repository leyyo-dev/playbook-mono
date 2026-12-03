import { Field, Fqn, Input } from '@leyyo/core';
import type { HttpList } from '@leyyo/common-http';
import {
  Body,
  contract,
  Delete,
  Get,
  HttpApi,
  HttpFilterRequest,
  PageQuery,
  Path,
  Post,
  Status,
} from '@leyyo/common-http';
import type {
  QueuedCommand,
  SchedulerJob,
  SchedulerRun,
  SchedulerService,
} from './scheduler-registry.ts';
import { FQN } from '../namespace.ts';

/** Runs a job now. */
@Fqn(FQN)
export class TriggerJobInput {
  @Path()
  @Field('leyyo.core.PlainText')
  job!: string;
  @Body()
  @Field('unknown')
  payload?: unknown;
  @Body()
  @Field('boolean | undefined')
  isDryRun?: boolean;
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  by?: string;
  /** The service that runs it (`SchedulerCommandTarget`); see `SchedulerRegistryApi`. */
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  service?: string;
}

/**
 * Pauses a job, from a time until a time (ISO 8601), or at once until resumed.
 * @see ISO 8601
 */
@Fqn(FQN)
export class PauseJobInput {
  @Path()
  @Field('leyyo.core.PlainText')
  job!: string;
  @Body()
  @Field('leyyo.core.PlainText')
  reason!: string;
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  from?: string;
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  until?: string;
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  by?: string;
  /** The service that runs it (`SchedulerCommandTarget`); see `SchedulerRegistryApi`. */
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  service?: string;
}

/** Ends the pause of a job. */
@Fqn(FQN)
export class ResumeJobInput {
  @Path()
  @Field('leyyo.core.PlainText')
  job!: string;
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  by?: string;
  /** The service that runs it (`SchedulerCommandTarget`); see `SchedulerRegistryApi`. */
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  service?: string;
}

/** The remote switch of a job. */
@Fqn(FQN)
export class SwitchJobInput {
  @Path()
  @Field('leyyo.core.PlainText')
  job!: string;
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  reason?: string;
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  by?: string;
  /** The service that runs it (`SchedulerCommandTarget`); see `SchedulerRegistryApi`. */
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  service?: string;
}

/** Plans an activation or a deactivation of a job for a time. */
@Fqn(FQN)
export class ScheduleChangeInput {
  @Path()
  @Field('leyyo.core.PlainText')
  job!: string;
  @Body()
  @Field('leyyo.core.PlainText')
  id!: string;
  /** `activate` or `deactivate`; the scheduler checks it. */
  @Body()
  @Field('leyyo.core.PlainText')
  action!: string;
  /**
   * ISO 8601.
   * @see ISO 8601
   */
  @Body()
  @Field('leyyo.core.PlainText')
  at!: string;
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  reason?: string;
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  by?: string;
  /** The service that runs it (`SchedulerCommandTarget`); see `SchedulerRegistryApi`. */
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  service?: string;
}

/** Removes a timed change of a job. */
@Fqn(FQN)
export class UnscheduleChangeInput {
  @Path()
  @Field('leyyo.core.PlainText')
  job!: string;
  @Path()
  @Field('leyyo.core.PlainText')
  changeId!: string;
  /** The service that runs it, in the query (`?service=`): a `DELETE` has no body. */
  @Field('leyyo.core.PlainText | undefined')
  service?: string;
}

/** Cancels a run. */
@Fqn(FQN)
export class CancelRunInput {
  @Path()
  @Field('leyyo.core.PlainText')
  runId!: string;
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  reason?: string;
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  by?: string;
  /** The service that runs it (`SchedulerCommandTarget`); see `SchedulerRegistryApi`. */
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  service?: string;
}

/** Clears a stuck run. */
@Fqn(FQN)
export class ClearRunInput {
  @Path()
  @Field('leyyo.core.PlainText')
  runId!: string;
  /** The service that runs it (`SchedulerCommandTarget`); see `SchedulerRegistryApi`. */
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  service?: string;
}

/** Stops or starts every job of one service. */
@Fqn(FQN)
export class AllJobsInput {
  /** The service whose jobs stop or start: required, so no call stops every service at once. */
  @Body()
  @Field('leyyo.core.PlainText')
  service!: string;
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  reason?: string;
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  by?: string;
}

/**
 * What the server learned of the schedulers, and the commands it queues for them (not under
 * `/leyyo/`, the application's own API); the commands of one job are in `SchedulerJobsApi`. A
 * command answers 202: it is queued on its channel (`scheduler.trigger-job`, ...) and runs when a
 * scheduler consumes it.
 *
 * Every command takes its target service as the field `service`, in the body like its other
 * fields (in the query of the one `DELETE`), and the queued command carries it: a scheduler of
 * another service skips it. Without it, a job command goes to the only known service that
 * declares the job and a run command to the service of the known run; when the server knows no
 * such service, the command reaches every service. `stop-all` and `start-all` require it.
 *
 * Lists follow the `pag` rule: `GET` takes only `limit` and `offset`; a search, filters and a sort
 * go in the body of `POST .../filter?limit=&offset=` (`HttpFilterRequest`).
 */
@Fqn('leyyo.playbook.hook.scheduler.SchedulerRegistryApi')
@HttpApi('/registry/scheduler')
export class SchedulerRegistryApi {
  /** Every service with a scheduler: its version, pods and jobs. Not paged. */
  @Get('/services')
  services(): Promise<HttpList<SchedulerService>> {
    return contract(undefined);
  }

  /** The jobs of every service (`limit`, `offset`). */
  @Get('/jobs')
  @Input(PageQuery)
  jobs(input: PageQuery): Promise<HttpList<SchedulerJob>> {
    return contract(input);
  }

  /** The jobs that match a filter on `service`, `job` or `description` (`limit`, `offset`). */
  @Post('/jobs/filter')
  @Input(HttpFilterRequest)
  @Status(200)
  filterJobs(input: HttpFilterRequest): Promise<HttpList<SchedulerJob>> {
    return contract(input);
  }

  /** The runs, newest first (`limit`, `offset`). */
  @Get('/runs')
  @Input(PageQuery)
  runs(input: PageQuery): Promise<HttpList<SchedulerRun>> {
    return contract(input);
  }

  /**
   * The runs that match a filter on `service`, `job`, `pod`, `status`, `trigger`, `lastEvent`,
   * `triggeredBy`, `startedAt`, `finishedAt`, `durationMs` or `isDryRun`; newest first unless
   * sorted (`limit`, `offset`).
   */
  @Post('/runs/filter')
  @Input(HttpFilterRequest)
  @Status(200)
  filterRuns(input: HttpFilterRequest): Promise<HttpList<SchedulerRun>> {
    return contract(input);
  }

  /** Queues `scheduler.cancel-run`. */
  @Post('/runs/:runId/cancel')
  @Input(CancelRunInput)
  @Status(202)
  cancel(input: CancelRunInput): Promise<QueuedCommand> {
    return contract(input);
  }

  /** Queues `scheduler.clear-run`. */
  @Post('/runs/:runId/clear')
  @Input(ClearRunInput)
  @Status(202)
  clear(input: ClearRunInput): Promise<QueuedCommand> {
    return contract(input);
  }

  /** Queues `scheduler.stop-all` for one service (`service` in the body). */
  @Post('/stop-all')
  @Input(AllJobsInput)
  @Status(202)
  stopAll(input: AllJobsInput): Promise<QueuedCommand> {
    return contract(input);
  }

  /** Queues `scheduler.start-all` for one service (`service` in the body). */
  @Post('/start-all')
  @Input(AllJobsInput)
  @Status(202)
  startAll(input: AllJobsInput): Promise<QueuedCommand> {
    return contract(input);
  }
}

/**
 * The commands of one job (`/registry/scheduler/jobs/:job/...`), a child of `SchedulerRegistryApi`
 * with the same target service rules; each answers 202 with the queued command.
 */
@Fqn('leyyo.playbook.hook.scheduler.SchedulerJobsApi')
@HttpApi('/registry/scheduler/jobs')
export class SchedulerJobsApi {
  /** Queues `scheduler.trigger-job`. */
  @Post('/:job/trigger')
  @Input(TriggerJobInput)
  @Status(202)
  trigger(input: TriggerJobInput): Promise<QueuedCommand> {
    return contract(input);
  }

  /** Queues `scheduler.pause-job`. */
  @Post('/:job/pause')
  @Input(PauseJobInput)
  @Status(202)
  pause(input: PauseJobInput): Promise<QueuedCommand> {
    return contract(input);
  }

  /** Queues `scheduler.resume-job`. */
  @Post('/:job/resume')
  @Input(ResumeJobInput)
  @Status(202)
  resume(input: ResumeJobInput): Promise<QueuedCommand> {
    return contract(input);
  }

  /** Queues `scheduler.enable-job`. */
  @Post('/:job/enable')
  @Input(SwitchJobInput)
  @Status(202)
  enable(input: SwitchJobInput): Promise<QueuedCommand> {
    return contract(input);
  }

  /** Queues `scheduler.disable-job`. */
  @Post('/:job/disable')
  @Input(SwitchJobInput)
  @Status(202)
  disable(input: SwitchJobInput): Promise<QueuedCommand> {
    return contract(input);
  }

  /** Queues `scheduler.schedule-change`. */
  @Post('/:job/changes')
  @Input(ScheduleChangeInput)
  @Status(202)
  schedule(input: ScheduleChangeInput): Promise<QueuedCommand> {
    return contract(input);
  }

  /** Queues `scheduler.unschedule-change`. */
  @Delete('/:job/changes/:changeId')
  @Input(UnscheduleChangeInput)
  @Status(202)
  unschedule(input: UnscheduleChangeInput): Promise<QueuedCommand> {
    return contract(input);
  }
}
