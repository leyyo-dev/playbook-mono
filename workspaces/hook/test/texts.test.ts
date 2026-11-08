import { describe, expect, it } from 'vitest';
import { HookChannelInvalidError } from '../src/hooks/errors/hook-channel-invalid.error.ts';
import { HookChannelUnknownError } from '../src/hooks/errors/hook-channel-unknown.error.ts';
import en from '../src/assets/i18n/en.json' with { type: 'json' };

const texts = en as Record<string, Record<string, string> | undefined>;

describe('[8.1] texts', () => {
  it('[8.1.1] every error class has its en text', () => {
    const errors = texts['leyyo.playbook.hook.error'] ?? {};
    expect(Object.keys(errors).sort()).toEqual(
      [HookChannelInvalidError.name, HookChannelUnknownError.name].sort(),
    );
  });
});
