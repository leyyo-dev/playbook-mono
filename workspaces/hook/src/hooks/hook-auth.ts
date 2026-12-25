import { createHash, timingSafeEqual } from 'node:crypto';
import {
  CommonConfig,
  config,
  defineCheck,
  DeveloperError,
  logger,
  UnauthorizedError,
  type HandlerContext,
} from '@leyyo/core';
import { HTTP_REQUEST } from '@leyyo/server';
import { HookConfig } from '../config/hook.config.ts';
import { FQN } from '../namespace.ts';

/** Whether a given value equals one of the accepted ones, in constant time per value. */
const isAccepted = (given: string | undefined, accepted: readonly string[]): boolean => {
  if (given === undefined || given === '') {
    return false;
  }
  // Equal lengths for timingSafeEqual, and no length leaks: compare digests.
  const digest = createHash('sha256').update(given).digest();
  return accepted.some((a) => timingSafeEqual(digest, createHash('sha256').update(a).digest()));
};

const log = logger.named('leyyo.playbook.hook.HookAuthPolicy');

/** Who a call proves to be: a service, an operator, or nobody. */
type HookCaller = 'service' | 'operator' | undefined;

/** When the hook routes may run without credentials, the check of the start, and who calls. */
class HookAuthPolicy {
  /**
   * Whether the routes are open: no credentials at all are set (`HOOK_TOKENS`, `HOOK_API_KEYS`,
   * `HOOK_OPERATOR_TOKENS`, `HOOK_OPERATOR_API_KEYS`) and the process runs on a developer machine
   * (`IS_LOCAL=true`). Anywhere else nothing is open.
   */
  isOpen(): boolean {
    return !this._hasCredentials() && config.get(CommonConfig).isLocal;
  }

  /**
   * Fails the start outside a developer machine when no credentials are set, so a deployed
   * server never runs open (every call would answer 401 otherwise); warns when no operator
   * credentials are set there, since every command route then answers 401.
   * @throws {DeveloperError} `leyyo.playbook.hook.no-credentials`.
   */
  check(): void {
    const isLocal = config.get(CommonConfig).isLocal;
    if (!this._hasCredentials() && !isLocal) {
      throw new DeveloperError(
        'leyyo.playbook.hook.no-credentials',
        'Neither HOOK_TOKENS nor HOOK_API_KEYS is set outside a developer machine',
        {
          hint: 'The hook routes queue commands for every service (stop-all included) and show the secret digests; only a developer machine (IS_LOCAL=true) runs them open.',
          fix: 'Set HOOK_TOKENS (bearer tokens) or HOOK_API_KEYS (Api-Key values), separated by ;, or IS_LOCAL=true on a developer machine.',
        },
      );
    }
    const { operatorTokens = [], operatorApiKeys = [] } = config.get(HookConfig);
    if (!isLocal && operatorTokens.length === 0 && operatorApiKeys.length === 0) {
      log.warn('no operator credentials: the command routes answer 401', {
        hint: 'Only an operator may queue commands (trigger, pause, stop-all, ...); a service token of HOOK_TOKENS never can.',
        fix: 'Set HOOK_OPERATOR_TOKENS or HOOK_OPERATOR_API_KEYS for the panel, separated by ;.',
      });
    }
  }

  /**
   * Who the call of `ctx` proves to be: an operator (`HOOK_OPERATOR_TOKENS`,
   * `HOOK_OPERATOR_API_KEYS`), a service (`HOOK_TOKENS`, `HOOK_API_KEYS`) or nobody; checked in
   * constant time per value.
   */
  callerOf(ctx: HandlerContext): HookCaller {
    const {
      tokens = [],
      apiKeys = [],
      operatorTokens = [],
      operatorApiKeys = [],
    } = config.get(HookConfig);
    const headers = ctx.get(HTTP_REQUEST).headers;
    const authorization = headers['authorization'];
    const token =
      authorization?.startsWith('Bearer ') === true ? authorization.slice(7) : undefined;
    const apiKey = headers['api-key'];
    if (isAccepted(token, operatorTokens) || isAccepted(apiKey, operatorApiKeys)) {
      return 'operator';
    }
    if (isAccepted(token, tokens) || isAccepted(apiKey, apiKeys)) {
      return 'service';
    }
    return undefined;
  }

  /** Whether any token or API key is configured, of a service or of an operator. */
  private _hasCredentials(): boolean {
    const {
      tokens = [],
      apiKeys = [],
      operatorTokens = [],
      operatorApiKeys = [],
    } = config.get(HookConfig);
    return (
      tokens.length > 0 ||
      apiKeys.length > 0 ||
      operatorTokens.length > 0 ||
      operatorApiKeys.length > 0
    );
  }
}

/** When the hook routes may run open; `HookAppSetup` checks it at start. */
export const hookAuthPolicy = new HookAuthPolicy();

const hookAuthDef = defineCheck({
  fqn: FQN.of('HookAuth'),
  contexts: ['http'],
  // The server counts a check with this tag as the route's security; in production and staging it
  // closes a route without one (500).
  tags: ['security'],
  failure: UnauthorizedError,
  callback: (ctx: HandlerContext) => {
    if (hookAuthPolicy.isOpen()) {
      // Nothing configured on a developer machine: open (the README says so).
      return true;
    }
    // Without credentials elsewhere nothing matches: 401.
    return hookAuthPolicy.callerOf(ctx) !== undefined;
  },
});

/**
 * Lets a call through with a bearer token of `HOOK_TOKENS` or an `Api-Key` of `HOOK_API_KEYS` (a
 * service), or with an operator's (`HOOK_OPERATOR_TOKENS`, `HOOK_OPERATOR_API_KEYS`); 401
 * otherwise. Without any configured every call goes through only on a developer machine
 * (`IS_LOCAL=true`); anywhere else it is 401 (and the start fails, `hookAuthPolicy.check`).
 */
export const HookAuth = hookAuthDef.factory(() => hookAuthDef.decorate());

const hookOperatorAuthDef = defineCheck({
  fqn: FQN.of('HookOperatorAuth'),
  contexts: ['http'],
  tags: ['security'],
  failure: UnauthorizedError,
  callback: (ctx: HandlerContext) =>
    hookAuthPolicy.isOpen() || hookAuthPolicy.callerOf(ctx) === 'operator',
});

/**
 * Lets a call through only with an operator's bearer token (`HOOK_OPERATOR_TOKENS`) or `Api-Key`
 * (`HOOK_OPERATOR_API_KEYS`); 401 otherwise, also with a service's token of `HOOK_TOKENS`. On the
 * routes that queue commands (trigger, pause, stop-all, ...), so a service that sends its events
 * can never command the jobs of the others. Open only where `HookAuth` is (`hookAuthPolicy.isOpen`).
 */
export const HookOperatorAuth = hookOperatorAuthDef.factory(() => hookOperatorAuthDef.decorate());
