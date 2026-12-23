// leyyo-define:literal
const ITEMS = ['memory', 'postgres'] as const;
/** Where the server keeps its state: in its own memory, or on the system records of a PostgreSQL database. */
export type HookStoreDriver = (typeof ITEMS)[number];
/** Every value of `HookStoreDriver`. */
export const HookStoreDriverItems: readonly [HookStoreDriver, ...HookStoreDriver[]] = ITEMS;
