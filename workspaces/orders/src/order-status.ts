// leyyo-define:literal
const ITEMS = ['draft', 'paid', 'shipped', 'cancelled'] as const;
/** Where an order is in its life. */
export type OrderStatus = (typeof ITEMS)[number];
/** Every value of `OrderStatus`. */
export const OrderStatusItems: readonly [OrderStatus, ...OrderStatus[]] = ITEMS;
