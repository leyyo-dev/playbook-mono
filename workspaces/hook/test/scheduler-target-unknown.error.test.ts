import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { stereotypes, UnprocessableContentError } from '@leyyo/core';
import { SchedulerTargetUnknownError } from '../src/scheduler/errors/scheduler-target-unknown.error.ts';

describe('[15.1] SchedulerTargetUnknownError', () => {
  test('[15.1.1] is a 422 error with its params', () => {
    assert.equal(stereotypes.of(SchedulerTargetUnknownError)?.kind, 'error');
    const e = new SchedulerTargetUnknownError('scheduler.trigger-job', 'billing.Nightly');
    assert.equal(e instanceof UnprocessableContentError, true);
    assert.equal(e.channel, 'scheduler.trigger-job');
    assert.equal(e.job, 'billing.Nightly');
  });
});
