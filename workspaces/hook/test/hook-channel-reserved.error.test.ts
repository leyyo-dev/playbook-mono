import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { ForbiddenError, stereotypes } from '@leyyo/core';
import { HookChannelReservedError } from '../src/hooks/errors/hook-channel-reserved.error.ts';

describe('[14.1] HookChannelReservedError', () => {
  test('[14.1.1] is a 403 error with its params', () => {
    assert.equal(stereotypes.of(HookChannelReservedError)?.kind, 'error');
    const e = new HookChannelReservedError('scheduler.stop-all');
    assert.equal(e instanceof ForbiddenError, true);
    assert.equal(e.channel, 'scheduler.stop-all');
  });
});
