import { BadRequestError, ErrorDef } from '@leyyo/core';
import { FQN } from '../../namespace.ts';

/** A path names no hook channel (`{area}.{event}` in kebab-case); params `{ channel }`. */
@ErrorDef({
  message: '{{channel}} is not a hook channel ({area}.{event} in kebab-case)',
  fqn: FQN.of('HookChannelInvalidError'),
})
export class HookChannelInvalidError extends BadRequestError {
  constructor(channel: string) {
    super({ channel });
  }

  /** The `channel` param. */
  get channel(): string {
    return this.params['channel'] as string;
  }
}
