import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { stereotypes, UnauthorizedError } from '@leyyo/core';
import { HookReportRefusedError } from '../src/hooks/errors/hook-report-refused.error.ts';

describe('[12.1] HookReportRefusedError', () => {
  test('[12.1.1] is a 401 error with its params', () => {
    assert.equal(stereotypes.of(HookReportRefusedError)?.kind, 'error');
    const e = new HookReportRefusedError('x.y', 'bad-signature');
    assert.equal(e instanceof UnauthorizedError, true);
    assert.equal(e.channel, 'x.y');
    assert.equal(e.reason, 'bad-signature');
  });
});
