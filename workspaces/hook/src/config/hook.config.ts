import { Config, Field, Secret } from '@leyyo/core';
import { FQN } from '../fqn.ts';

/**
 * The hook routes (`HOOK_*`): who may call them and how much each channel keeps. Without tokens
 * and API keys the routes are open only on a developer machine (`IS_LOCAL=true`); anywhere else
 * the start fails.
 */
@Config(FQN.of('HookConfig'), { prefix: 'HOOK' })
export class HookConfig {
  /** `HOOK_TOKENS`: bearer tokens accepted in `Authorization`, separated by `;`. */
  @Field('List<text> | undefined') @Secret() tokens: string[] | undefined;
  /** `HOOK_API_KEYS`: keys accepted in the `Api-Key` header, separated by `;`. */
  @Field('List<text> | undefined') @Secret() apiKeys: string[] | undefined;
  /** `HOOK_RETENTION`: items kept per channel; older ones are dropped. */
  @Field('integer') retention = 1000;
  /** `HOOK_MAX_POLL_ITEMS`: items given per poll. */
  @Field('integer') maxPollItems = 100;
}
