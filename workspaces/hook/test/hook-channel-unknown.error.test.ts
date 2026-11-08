import { describe, expect, it } from 'vitest';
import { stereotypes } from '@leyyo/core';
import { HookChannelUnknownError } from '../src/hooks/errors/hook-channel-unknown.error.ts';

describe('[2.1] HookChannelUnknownError', () => {
  it('[2.1.1] is an error with its params', () => {
    expect(stereotypes.of(HookChannelUnknownError)?.kind).toBe('error');
    const e = new HookChannelUnknownError('x');
    expect(e.channel).toBe('x');
  });
});
