import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { getFqn } from '@leyyo/core';
import '../src/literals.ts';
import { HookBrokerDriverItems } from '../src/hook-broker-driver.ts';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

const texts = en as Record<string, Record<string, string> | undefined>;

describe('HookBrokerDriver', () => {
  test('[playbook-t52] has its FQN and a text per value', () => {
    assert.equal(getFqn(HookBrokerDriverItems), 'leyyo.playbook.hook.HookBrokerDriver');
    testMatch.same(
      Object.keys(texts['leyyo.playbook.hook.HookBrokerDriver'] ?? {}).sort(),
      [...HookBrokerDriverItems].sort(),
    );
  });
});
