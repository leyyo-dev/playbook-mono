import { Field, Fqn, Input, Output } from '@leyyo/core';
import { Body, Path, Post, Status } from '@leyyo/common-http';
import { Controller } from '@leyyo/server';
import { HookAuth, HookOperatorAuth } from '../hooks/hook-auth.ts';
import { FQN } from '../namespace.ts';
import { schedulerReceiver } from './scheduler-receiver.ts';

/** Which job of which service to run now. */
@Fqn(FQN)
export class TriggerJobInput {
  /** The job's identity: the FQN of its class. */
  @Path()
  @Field('leyyo.core.PlainText')
  job!: string;
  /** The service that runs it; a scheduler drops a trigger that names none. */
  @Body()
  @Field('leyyo.core.PlainText')
  service!: string;
  /** Who asked for it. */
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  by?: string;
}

/** The server's own route, the sample of a panel: it sends a command, so only operators call it. */
@Fqn('leyyo.playbook.hook.scheduler.SchedulerJobsController')
@Controller({ path: '/scheduler/jobs' })
@HookAuth()
@HookOperatorAuth()
export class SchedulerJobsController {
  /** `POST /scheduler/jobs/{job}/trigger`: queues `scheduler.trigger-job` (202). */
  @Post('/:job/trigger')
  @Input(TriggerJobInput)
  @Status(202)
  @Output('undefined')
  async trigger(input: TriggerJobInput): Promise<void> {
    await schedulerReceiver.trigger({
      job: input.job,
      service: input.service,
      ...(input.by === undefined ? {} : { by: input.by }),
    });
  }
}
