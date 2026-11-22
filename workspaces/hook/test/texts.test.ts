import { describe, test } from 'vitest';
import { testMatch } from '@leyyo/core/testing';
import { HookChannelInvalidError } from '../src/hooks/errors/hook-channel-invalid.error.ts';
import { HookChannelReservedError } from '../src/hooks/errors/hook-channel-reserved.error.ts';
import { HookLimitReachedError } from '../src/hooks/errors/hook-limit-reached.error.ts';
import { HookChannelUnknownError } from '../src/hooks/errors/hook-channel-unknown.error.ts';
import { HookReportRefusedError } from '../src/hooks/errors/hook-report-refused.error.ts';
import { SchedulerTargetUnknownError } from '../src/scheduler/errors/scheduler-target-unknown.error.ts';
import { ErrorRuleLevelItems } from '../src/error-watch/error-rule-level.ts';
import { HookBrokerDriverItems } from '../src/hook-broker-driver.ts';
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
        HookLimitReachedError.name,
        HookReportRefusedError.name,
        SchedulerTargetUnknownError.name,
      ].sort(),
    );
  });

  test('[playbook-t112] every value of a literal has its en text', () => {
    for (const [fqn, items] of [
      ['leyyo.playbook.hook.HookBrokerDriver', HookBrokerDriverItems],
      ['leyyo.playbook.hook.ErrorRuleLevel', ErrorRuleLevelItems],
    ] as const) {
      testMatch.same(Object.keys(texts[fqn] ?? {}).sort(), [...items].sort());
    }
  });
});
