import { Config, Field, Secret } from '@leyyo/core';
import { FQN } from '../fqn.ts';

/**
 * The hook routes (`HOOK_*`): who may call them (the services with `HOOK_TOKENS` /
 * `HOOK_API_KEYS`, the operators with `HOOK_OPERATOR_TOKENS` / `HOOK_OPERATOR_API_KEYS`), how much
 * each channel keeps and how many channels and groups are kept. The counts and times are clamped
 * to at least 1. Without any credentials the routes are open only on a developer machine
 * (`IS_LOCAL=true`); anywhere else the start fails.
 */
@Config(FQN.of('HookConfig'), { prefix: 'HOOK' })
export class HookConfig {
  /** `HOOK_TOKENS`: bearer tokens accepted in `Authorization`, separated by `;`. */
  @Field('List<text> | undefined') @Secret() tokens: string[] | undefined;
  /** `HOOK_API_KEYS`: keys accepted in the `Api-Key` header, separated by `;`. */
  @Field('List<text> | undefined') @Secret() apiKeys: string[] | undefined;
  /**
   * `HOOK_OPERATOR_TOKENS`: bearer tokens of the operators (the panel), separated by `;`. Only
   * they may queue commands (trigger, pause, stop-all, ...); they pass the other routes too. Never
   * give one to a service: `HOOK_TOKENS` are what the services send their events with.
   */
  @Field('List<text> | undefined') @Secret() operatorTokens: string[] | undefined;
  /** `HOOK_OPERATOR_API_KEYS`: `Api-Key` values of the operators, as `HOOK_OPERATOR_TOKENS`. */
  @Field('List<text> | undefined') @Secret() operatorApiKeys: string[] | undefined;
  /** `HOOK_RETENTION`: items kept per channel; older ones are dropped. */
  @Field('integer') retention = 1000;
  /** `HOOK_MAX_POLL_ITEMS`: items given per poll. */
  @Field('integer') maxPollItems = 100;
  /**
   * `HOOK_MAX_RELAY_CHANNELS`: channels kept that no module of the server handles (a service sends,
   * another polls); the least recently written one is dropped with its items and groups.
   */
  @Field('integer') maxRelayChannels = 100;
  /** `HOOK_MAX_GROUPS`: shared-poll groups kept per channel; the least recently polled one is dropped. */
  @Field('integer') maxGroups = 1000;
  /** `HOOK_GROUP_IDLE_MS`: a group not polled for this long is dropped (1 hour). */
  @Field('integer') groupIdleMs = 3_600_000;
}
