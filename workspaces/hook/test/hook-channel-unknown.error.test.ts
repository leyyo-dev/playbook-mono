import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { stereotypes } from '@leyyo/core';
import { HookChannelUnknownError } from '../src/hooks/errors/hook-channel-unknown.error.ts';

describe('[2.1] HookChannelUnknownError', () => {
  test('[2.1.1] is an error with its params', () => {
    assert.equal(stereotypes.of(HookChannelUnknownError)?.kind, 'error');
    const e = new HookChannelUnknownError('x');
    assert.equal(e.channel, 'x');
  });
});
