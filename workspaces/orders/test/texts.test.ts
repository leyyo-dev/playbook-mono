import { describe, test } from 'vitest';
import { testMatch } from '@leyyo/core/testing';
import { IdempotencyKeyReusedError } from '../src/orders/errors/idempotency-key-reused.error.ts';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

const texts = en as Record<string, Record<string, string> | undefined>;

describe('texts', () => {
  test('[playbook-t127] every error class has its en text', () => {
    const errors = texts['leyyo.playbook.orders.error'] ?? {};
    testMatch.same(Object.keys(errors).sort(), [IdempotencyKeyReusedError.name].sort());
  });
});
