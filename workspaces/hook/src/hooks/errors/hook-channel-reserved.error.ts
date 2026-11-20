import { ErrorDef, ForbiddenError } from '@leyyo/core';
import { FQN } from '../../namespace.ts';

/**
 * A service posted to a channel only the server writes (a command channel, such as
 * `scheduler.stop-all`); params `{ channel }`.
 */
@ErrorDef({
  message: 'only the hook server writes {{channel}}',
  fqn: FQN.of('HookChannelReservedError'),
})
export class HookChannelReservedError extends ForbiddenError {
  constructor(channel: string) {
    super({ channel });
  }

  /** The `channel` param. */
  get channel(): string {
    return this.params['channel'] as string;
  }
}
