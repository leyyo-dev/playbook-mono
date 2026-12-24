import { describe, test } from 'vitest';
import { testMatch } from '@leyyo/core/testing';
import { HookChannelInvalidError } from '../src/hooks/errors/hook-channel-invalid.error.ts';
import { HookChannelReservedError } from '../src/hooks/errors/hook-channel-reserved.error.ts';
import { HookChannelUnknownError } from '../src/hooks/errors/hook-channel-unknown.error.ts';
import { HookReportRefusedError } from '../src/hooks/errors/hook-report-refused.error.ts';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

const texts = en as Record<string, Record<string, string> | undefined>;

describe('texts', () => {
  test('[playbook-t111] every error class has its en text', () => {
    const errors = texts['leyyo.playbook.hook.error'] ?? {};
    testMatch.same(
      Object.keys(errors).sort(),
      [
        HookChannelInvalidError.name,
        HookChannelReservedError.name,
        HookChannelUnknownError.name,
        HookReportRefusedError.name,
      ].sort(),
    );
  });
});
