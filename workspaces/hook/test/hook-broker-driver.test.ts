import { describe, expect, it } from 'vitest';
import { getFqn } from '@leyyo/core';
import '../src/literals.ts';
import { HookBrokerDriverItems } from '../src/hook-broker-driver.ts';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

const texts = en as Record<string, Record<string, string> | undefined>;

describe('[1.1] HookBrokerDriver', () => {
  it('[1.1.1] has its FQN and a text per value', () => {
    expect(getFqn(HookBrokerDriverItems)).toBe('leyyo.playbook.hook.HookBrokerDriver');
    expect(Object.keys(texts['leyyo.playbook.hook.HookBrokerDriver'] ?? {}).sort()).toEqual(
      [...HookBrokerDriverItems].sort(),
    );
  });
});
