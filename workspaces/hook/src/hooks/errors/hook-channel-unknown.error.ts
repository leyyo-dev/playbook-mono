import { ErrorDef, NotFoundError } from '@leyyo/core';
import { FQN } from '../../namespace.ts';

/** No module answers the requests of a channel; params `{ channel }`. */
@ErrorDef({
  message: 'no handler answers the requests of {{channel}}',
  fqn: FQN.of('HookChannelUnknownError'),
})
export class HookChannelUnknownError extends NotFoundError {
  constructor(channel: string) {
    super({ channel });
  }

  /** The `channel` param. */
  get channel(): string {
    return this.params['channel'] as string;
  }
}
