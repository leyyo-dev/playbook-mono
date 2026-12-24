import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, logger } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { HookAppSetup } from '../src/index.ts';

afterEach(() => {
  vi.unstubAllEnvs();
  logger.$testReset();
  config.$testReset();
});

/** The code of the check in an environment, with a reason or without. */
const codeIn = (environment: string, reason?: string): string | undefined => {
  vi.stubEnv('DEPLOY_ENV', environment);
  const keys: Record<string, string> = {
    IS_LOCAL: 'true',
    ...(reason === undefined ? {} : { HOOK_MEMORY_REASON: reason }),
  };
  config.load({ sources: [testTool.source(keys)] });
  return testTool.codeOf(() => {
    new HookAppSetup().checkMemory();
  });
};

describe('the channels in memory', () => {
  test('[playbook-t182] are refused in production without a reason, and logged with one', () => {
    assert.equal(codeIn('test'), undefined);
    assert.equal(codeIn('production'), 'leyyo.playbook.hook.memory-refused');
    assert.equal(codeIn('production', '  '), 'leyyo.playbook.hook.memory-refused');
    const lines = logger.$testCapture();
    assert.equal(codeIn('production', 'one pod, a demo'), undefined);
    assert.equal(
      lines.find((l) => l.message === 'the channels are kept in memory')?.fields?.['reason'],
      'one pod, a demo',
    );
  });
});
