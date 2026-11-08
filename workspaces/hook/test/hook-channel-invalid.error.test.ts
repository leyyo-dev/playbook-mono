import { describe, expect, it } from 'vitest';
import { stereotypes } from '@leyyo/core';
import { HookChannelInvalidError } from '../src/hooks/errors/hook-channel-invalid.error.ts';

describe('[3.1] HookChannelInvalidError', () => {
  it('[3.1.1] is an error with its params', () => {
    expect(stereotypes.of(HookChannelInvalidError)?.kind).toBe('error');
    const e = new HookChannelInvalidError('x');
    expect(e.channel).toBe('x');
  });
});
