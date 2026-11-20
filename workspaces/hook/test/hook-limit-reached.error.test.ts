import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { stereotypes, UnprocessableContentError } from '@leyyo/core';
import { HookLimitReachedError } from '../src/hooks/errors/hook-limit-reached.error.ts';

describe('[16.1] HookLimitReachedError', () => {
  test('[16.1.1] is a 422 error with its params', () => {
    assert.equal(stereotypes.of(HookLimitReachedError)?.kind, 'error');
    const e = new HookLimitReachedError('error rules', 1000);
    assert.equal(e instanceof UnprocessableContentError, true);
    assert.equal(e.what, 'error rules');
    assert.equal(e.max, 1000);
  });
});
