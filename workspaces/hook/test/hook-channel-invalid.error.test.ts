import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { stereotypes } from '@leyyo/core';
import { HookChannelInvalidError } from '../src/hooks/errors/hook-channel-invalid.error.ts';

describe('HookChannelInvalidError', () => {
  test('[playbook-t53] is an error with its params', () => {
    assert.equal(stereotypes.of(HookChannelInvalidError)?.kind, 'error');
    const e = new HookChannelInvalidError('x');
    assert.equal(e.channel, 'x');
  });
});
