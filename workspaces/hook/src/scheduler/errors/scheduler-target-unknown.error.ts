import { ErrorDef, UnprocessableContentError } from '@leyyo/core';
import { FQN } from '../../namespace.ts';

/**
 * A command that must name its service (a trigger) gives none, and the server knows no single
 * service that declares the job; params `{ channel, job }`.
 */
@ErrorDef({
  message: 'name the service of {{channel}}: no single known service declares {{job}}',
  fqn: FQN.of('SchedulerTargetUnknownError'),
})
export class SchedulerTargetUnknownError extends UnprocessableContentError {
  constructor(channel: string, job: string) {
    super({ channel, job });
  }

  /** The `channel` param. */
  get channel(): string {
    return this.params['channel'] as string;
  }

  /** The `job` param. */
  get job(): string {
    return this.params['job'] as string;
  }
}
