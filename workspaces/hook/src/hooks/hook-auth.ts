import { createHash, timingSafeEqual } from 'node:crypto';
import { config, defineCheck, UnauthorizedError, type HandlerContext } from '@leyyo/core';
import { HTTP_REQUEST } from '@leyyo/server';
import { HookConfig } from '../config/hook.config.ts';
import { FQN } from '../fqn.ts';

/** Whether a given value equals one of the accepted ones, in constant time per value. */
const isAccepted = (given: string | undefined, accepted: readonly string[]): boolean => {
  if (given === undefined || given === '') {
    return false;
  }
  // Equal lengths for timingSafeEqual, and no length leaks: compare digests.
  const digest = createHash('sha256').update(given).digest();
  return accepted.some((a) => timingSafeEqual(digest, createHash('sha256').update(a).digest()));
};

const hookAuthDef = defineCheck({
  fqn: FQN.of('HookAuth'),
  contexts: ['http'],
  failure: UnauthorizedError,
  callback: (ctx: HandlerContext) => {
    const { tokens = [], apiKeys = [] } = config.get(HookConfig);
    if (tokens.length === 0 && apiKeys.length === 0) {
      // Nothing configured: open, for development only (the README says so).
      return true;
    }
    const headers = ctx.get(HTTP_REQUEST).headers;
    const authorization = headers['authorization'];
    const token =
      authorization?.startsWith('Bearer ') === true ? authorization.slice(7) : undefined;
    return isAccepted(token, tokens) || isAccepted(headers['api-key'], apiKeys);
  },
});

/**
 * Lets a call through with a bearer token of `HOOK_TOKENS` or an `Api-Key` of `HOOK_API_KEYS`;
 * 401 otherwise. Without either configured every call goes through (development).
 */
export const HookAuth = hookAuthDef.factory(() => hookAuthDef.decorate());
