// samet-define:literal
const ITEMS = ['none', 'nats', 'rabbitmq'] as const;
/** The broker the server also listens on; `none` serves HTTP only. */
export type HookBrokerDriver = (typeof ITEMS)[number];
/** Every value of `HookBrokerDriver`. */
export const HookBrokerDriverItems: readonly [HookBrokerDriver, ...HookBrokerDriver[]] = ITEMS;
