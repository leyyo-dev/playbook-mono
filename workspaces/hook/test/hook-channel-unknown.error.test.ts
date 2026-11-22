import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { stereotypes } from '@leyyo/core';
import { HookChannelUnknownError } from '../src/hooks/errors/hook-channel-unknown.error.ts';

describe('HookChannelUnknownError', () => {
  test('[playbook-t55] is an error with its params', () => {
    assert.equal(stereotypes.of(HookChannelUnknownError)?.kind, 'error');
    const e = new HookChannelUnknownError('x');
    assert.equal(e.channel, 'x');
  });
});
