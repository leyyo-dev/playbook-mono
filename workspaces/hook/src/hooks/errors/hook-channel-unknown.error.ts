import { ErrorDef, NotFoundError } from '@leyyo/core';
import { FQN } from '../../leyyo/namespace.ts';

/** No module answers the requests of a channel; params `{ channel }`. */
@ErrorDef(FQN, { message: 'no handler answers the requests of {{channel}}' })
export class HookChannelUnknownError extends NotFoundError {
  constructor(channel: string) {
    super({ channel });
  }

  /** The `channel` param. */
  get channel(): string {
    return this.params['channel'] as string;
  }
}
