import { Config, Field, Secret } from '@leyyo/core';
import { FQN } from '../namespace.ts';

/** Who may call the orders routes (`ORDERS_*`). */
@Config(FQN.of('OrdersConfig'), { prefix: 'ORDERS' })
export class OrdersConfig {
  /**
   * `ORDERS_API_KEYS`: the customers and their keys, `{customer}:{key}`, separated by `;`. A call
   * sends its key in `Api-Key` and sees only the orders of its customer. Without it every call of
   * the orders routes answers 401.
   */
  @Field('List<leyyo.core.PlainText> | undefined')
  @Secret()
  apiKeys: string[] | undefined;
}
