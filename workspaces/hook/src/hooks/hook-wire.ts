// What the plumbing adds to the wire contract of leyyo/common-mono `docs/hooks.md`, section 3.
// The contract's own types come from the packages: `HookReply` and `hookReplyTool`,
// `HookConsumeOptions` from `@leyyo/core`, `HookPollResponse` from `@leyyo/http`.
import type { HookConsumeOptions } from '@leyyo/core';

/** How a poll of a channel is shared between the instances of a service. */
export type HookPollMode = NonNullable<HookConsumeOptions['mode']>;

/** `{area}.{event}` or `{area}.{command}`, each part in kebab-case (`sql.opened`). */
export const HOOK_CHANNEL_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*(\.[a-z0-9]+(-[a-z0-9]+)*)+$/;
