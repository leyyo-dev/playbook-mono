import { ErrorDef, UnprocessableContentError } from '@leyyo/core';
import { FQN } from '../../namespace.ts';

/**
 * An operator set a new rule (a watched error, a logger level) while a module keeps
 * `REGISTRY_MAX_RULES` of them already; params `{ what, max }`. A change of a kept rule is never
 * refused.
 */
@ErrorDef({
  message: 'at most {{max}} {{what}} are kept; remove one first',
  fqn: FQN.of('HookLimitReachedError'),
})
export class HookLimitReachedError extends UnprocessableContentError {
  constructor(what: string, max: number) {
    super({ what, max });
  }

  /** The `what` param: what is kept, plural (`error rules`, `logger levels`). */
  get what(): string {
    return this.params['what'] as string;
  }

  /** The `max` param. */
  get max(): number {
    return this.params['max'] as number;
  }
}
