import { createHash, timingSafeEqual } from 'node:crypto';
import {
  CommonConfig,
  config,
  defineCheck,
  DeveloperError,
  UnauthorizedError,
  type HandlerContext,
} from '@leyyo/core';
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

/** When the hook routes may run without credentials, and the check of the start. */
class HookAuthPolicy {
  /**
   * Whether the routes are open: neither `HOOK_TOKENS` nor `HOOK_API_KEYS` is set and the
   * process runs on a developer machine (`IS_LOCAL=true`). Anywhere else nothing is open.
   */
  isOpen(): boolean {
    return !this._hasCredentials() && config.get(CommonConfig).isLocal;
  }

  /**
   * Fails the start outside a developer machine when no credentials are set, so a deployed
   * server never runs open (every call would answer 401 otherwise).
   * @throws {DeveloperError} `leyyo.playbook.hook.no-credentials`.
   */
  check(): void {
    if (this._hasCredentials() || config.get(CommonConfig).isLocal) {
      return;
    }
    throw new DeveloperError(
      'leyyo.playbook.hook.no-credentials',
      'Neither HOOK_TOKENS nor HOOK_API_KEYS is set outside a developer machine',
      {
        hint: 'The hook routes queue commands for every service (stop-all included) and show the secret digests; only a developer machine (IS_LOCAL=true) runs them open.',
        fix: 'Set HOOK_TOKENS (bearer tokens) or HOOK_API_KEYS (Api-Key values), separated by ;, or IS_LOCAL=true on a developer machine.',
      },
    );
  }

  /** Whether a token or an API key is configured. */
  private _hasCredentials(): boolean {
    const { tokens = [], apiKeys = [] } = config.get(HookConfig);
    return tokens.length > 0 || apiKeys.length > 0;
  }
}

/** When the hook routes may run open; `HookAppSetup` checks it at start. */
export const hookAuthPolicy = new HookAuthPolicy();

const hookAuthDef = defineCheck({
  fqn: FQN.of('HookAuth'),
  contexts: ['http'],
  failure: UnauthorizedError,
  callback: (ctx: HandlerContext) => {
    if (hookAuthPolicy.isOpen()) {
      // Nothing configured on a developer machine: open (the README says so).
      return true;
    }
    // Without credentials elsewhere nothing matches: 401.
    const { tokens = [], apiKeys = [] } = config.get(HookConfig);
    const headers = ctx.get(HTTP_REQUEST).headers;
    const authorization = headers['authorization'];
    const token =
      authorization?.startsWith('Bearer ') === true ? authorization.slice(7) : undefined;
    return isAccepted(token, tokens) || isAccepted(headers['api-key'], apiKeys);
  },
});

/**
 * Lets a call through with a bearer token of `HOOK_TOKENS` or an `Api-Key` of `HOOK_API_KEYS`;
 * 401 otherwise. Without either configured every call goes through only on a developer machine
 * (`IS_LOCAL=true`); anywhere else it is 401 (and the start fails, `hookAuthPolicy.check`).
 */
export const HookAuth = hookAuthDef.factory(() => hookAuthDef.decorate());
