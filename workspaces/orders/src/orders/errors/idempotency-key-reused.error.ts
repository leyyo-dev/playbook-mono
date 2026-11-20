import { ErrorDef, UnprocessableContentError } from '@leyyo/core';
import { FQN } from '../../namespace.ts';

/**
 * An `Idempotency-Key` the caller already used for an order is sent with another order; 422. The
 * same key with the same order gives the first order again.
 */
@ErrorDef({
  message: 'the Idempotency-Key was already used for another order',
  fqn: FQN.of('IdempotencyKeyReusedError'),
})
export class IdempotencyKeyReusedError extends UnprocessableContentError {}
