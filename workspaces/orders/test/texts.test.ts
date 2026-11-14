import { describe, expect, it } from 'vitest';
import { IdempotencyKeyReusedError } from '../src/orders/errors/idempotency-key-reused.error.ts';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

const texts = en as Record<string, Record<string, string> | undefined>;

describe('[2.1] texts', () => {
  it('[2.1.1] every error class has its en text', () => {
    const errors = texts['leyyo.playbook.orders.error'] ?? {};
    expect(Object.keys(errors).sort()).toEqual([IdempotencyKeyReusedError.name].sort());
  });
});
