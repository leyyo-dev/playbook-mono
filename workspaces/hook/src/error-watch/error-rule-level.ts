// leyyo-define:literal
const ITEMS = ['error', 'warn', 'info', 'debug', 'silent'] as const;
/** The level the server logs a raised error at; `silent` only counts it. */
export type ErrorRuleLevel = (typeof ITEMS)[number];
/** Every value of `ErrorRuleLevel`. */
export const ErrorRuleLevelItems: readonly [ErrorRuleLevel, ...ErrorRuleLevel[]] = ITEMS;
