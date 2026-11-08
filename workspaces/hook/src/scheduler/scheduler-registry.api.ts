import { Field, Input } from '@leyyo/core';
import type { HttpList } from '@leyyo/common-http';
import {
  Body,
  contract,
  Delete,
  Get,
  HttpApi,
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

/** The jobs of a service, or of every service. */
export class JobsQuery {
  @Field('text | undefined') service?: string;
}

/** The runs of a service or a job, newest first, a page at a time. */
export class RunsQuery extends PageQuery {
  @Field('text | undefined') service?: string;
  @Field('text | undefined') job?: string;
}

/** Runs a job now. */
export class TriggerJobInput {
  @Path() @Field('text') job!: string;
  @Body() @Field('unknown') payload?: unknown;
  @Body() @Field('boolean | undefined') isDryRun?: boolean;
  @Body() @Field('text | undefined') by?: string;
  /** The service that runs it (`SchedulerCommandTarget`); see `SchedulerRegistryApi`. */
  @Body() @Field('text | undefined') service?: string;
}

/** Pauses a job, from a time until a time (ISO 8601), or at once until resumed. */
export class PauseJobInput {
  @Path() @Field('text') job!: string;
  @Body() @Field('text') reason!: string;
  @Body() @Field('text | undefined') from?: string;
  @Body() @Field('text | undefined') until?: string;
  @Body() @Field('text | undefined') by?: string;
  /** The service that runs it (`SchedulerCommandTarget`); see `SchedulerRegistryApi`. */
  @Body() @Field('text | undefined') service?: string;
}

/** Ends the pause of a job. */
export class ResumeJobInput {
  @Path() @Field('text') job!: string;
  @Body() @Field('text | undefined') by?: string;
  /** The service that runs it (`SchedulerCommandTarget`); see `SchedulerRegistryApi`. */
  @Body() @Field('text | undefined') service?: string;
}

/** The remote switch of a job. */
export class SwitchJobInput {
  @Path() @Field('text') job!: string;
  @Body() @Field('text | undefined') reason?: string;
  @Body() @Field('text | undefined') by?: string;
  /** The service that runs it (`SchedulerCommandTarget`); see `SchedulerRegistryApi`. */
  @Body() @Field('text | undefined') service?: string;
}

/** Plans an activation or a deactivation of a job for a time. */
export class ScheduleChangeInput {
  @Path() @Field('text') job!: string;
  @Body() @Field('text') id!: string;
  /** `activate` or `deactivate`; the scheduler checks it. */
  @Body() @Field('text') action!: string;
  /** ISO 8601. */
  @Body() @Field('text') at!: string;
  @Body() @Field('text | undefined') reason?: string;
  @Body() @Field('text | undefined') by?: string;
  /** The service that runs it (`SchedulerCommandTarget`); see `SchedulerRegistryApi`. */
  @Body() @Field('text | undefined') service?: string;
}

/** Removes a timed change of a job. */
export class UnscheduleChangeInput {
  @Path() @Field('text') job!: string;
  @Path() @Field('text') changeId!: string;
  /** The service that runs it, in the query (`?service=`): a `DELETE` has no body. */
  @Field('text | undefined') service?: string;
}

/** Cancels a run. */
export class CancelRunInput {
  @Path() @Field('text') runId!: string;
  @Body() @Field('text | undefined') reason?: string;
  @Body() @Field('text | undefined') by?: string;
  /** The service that runs it (`SchedulerCommandTarget`); see `SchedulerRegistryApi`. */
  @Body() @Field('text | undefined') service?: string;
}

/** Clears a stuck run. */
export class ClearRunInput {
  @Path() @Field('text') runId!: string;
  /** The service that runs it (`SchedulerCommandTarget`); see `SchedulerRegistryApi`. */
  @Body() @Field('text | undefined') service?: string;
}

/** Stops or starts every job of one service. */
export class AllJobsInput {
  /** The service whose jobs stop or start: required, so no call stops every service at once. */
  @Body() @Field('text') service!: string;
  @Body() @Field('text | undefined') reason?: string;
  @Body() @Field('text | undefined') by?: string;
}

/**
 * What the server learned of the schedulers, and the commands it queues for them (not under
 * `/leyyo/`, the application's own API). A command answers 202: it is queued on its channel
 * (`scheduler.trigger-job`, ...) and runs when a scheduler consumes it.
 *
 * Every command takes its target service as the field `service`, in the body like its other
 * fields (in the query of the one `DELETE`), and the queued command carries it: a scheduler of
 * another service skips it. Without it, a job command goes to the only known service that
 * declares the job and a run command to the service of the known run; when the server knows no
 * such service, the command reaches every service. `stop-all` and `start-all` require it.
 */
@HttpApi('/registry/scheduler')
export class SchedulerRegistryApi {
  /** Every service with a scheduler: its version, pods and jobs. Not paged. */
  @Get('/services')
  services(): Promise<HttpList<SchedulerService>> {
    return contract(undefined);
  }

  /** The jobs of a service, or of every service. Not paged. */
  @Get('/jobs')
  @Input(JobsQuery)
  jobs(input: JobsQuery): Promise<HttpList<SchedulerJob>> {
    return contract(input);
  }

  /** The runs, newest first (`limit`, `offset`). */
  @Get('/runs')
  @Input(RunsQuery)
  runs(input: RunsQuery): Promise<HttpList<SchedulerRun>> {
    return contract(input);
  }

  /** Queues `scheduler.trigger-job`. */
  @Post('/jobs/:job/trigger')
  @Input(TriggerJobInput)
  @Status(202)
  trigger(input: TriggerJobInput): Promise<QueuedCommand> {
    return contract(input);
  }

  /** Queues `scheduler.pause-job`. */
  @Post('/jobs/:job/pause')
  @Input(PauseJobInput)
  @Status(202)
  pause(input: PauseJobInput): Promise<QueuedCommand> {
    return contract(input);
  }

  /** Queues `scheduler.resume-job`. */
  @Post('/jobs/:job/resume')
  @Input(ResumeJobInput)
  @Status(202)
  resume(input: ResumeJobInput): Promise<QueuedCommand> {
    return contract(input);
  }

  /** Queues `scheduler.enable-job`. */
  @Post('/jobs/:job/enable')
  @Input(SwitchJobInput)
  @Status(202)
  enable(input: SwitchJobInput): Promise<QueuedCommand> {
    return contract(input);
  }

  /** Queues `scheduler.disable-job`. */
  @Post('/jobs/:job/disable')
  @Input(SwitchJobInput)
  @Status(202)
  disable(input: SwitchJobInput): Promise<QueuedCommand> {
    return contract(input);
  }

  /** Queues `scheduler.schedule-change`. */
  @Post('/jobs/:job/changes')
  @Input(ScheduleChangeInput)
  @Status(202)
  schedule(input: ScheduleChangeInput): Promise<QueuedCommand> {
    return contract(input);
  }

  /** Queues `scheduler.unschedule-change`. */
  @Delete('/jobs/:job/changes/:changeId')
  @Input(UnscheduleChangeInput)
  @Status(202)
  unschedule(input: UnscheduleChangeInput): Promise<QueuedCommand> {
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
