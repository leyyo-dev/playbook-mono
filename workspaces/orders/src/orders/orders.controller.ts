import { Fqn, NotFoundError, type HandlerContext } from '@leyyo/core';
import { HttpList } from '@leyyo/common-http';
import { Controller } from '@leyyo/server';
import { orderStore } from './order-store.ts';
import { customerOfCall, OrdersAuth } from './orders-auth.ts';
import {
  OrdersApi,
  type NewOrderDto,
  type OrderDto,
  type OrderIdDto,
  type OrderQuery,
} from './orders.api.ts';

/**
 * Serves `OrdersApi` from the memory store, to the customers of `ORDERS_API_KEYS` (`@OrdersAuth`):
 * each sees and places only its own orders.
 */
@Fqn('leyyo.playbook.orders.OrdersController')
@Controller()
@OrdersAuth()
export class OrdersController extends OrdersApi {
  /** The orders of the caller's customer, filtered and cut to the page. */
  override list(input: OrderQuery, ctx?: HandlerContext): Promise<HttpList<OrderDto>> {
    const all = orderStore
      .list(customerOfCall(ctx))
      .filter((o) => input.status === undefined || o.status === input.status)
      .filter((o) => input.country === undefined || o.address.country === input.country);
    const items = all.slice(input.offset, input.offset + input.limit);
    return Promise.resolve(
      HttpList.of(items, { limit: input.limit, offset: input.offset, total: all.length }),
    );
  }

  /** One order of the caller's customer; `NotFoundError` when there is none. */
  override one(input: OrderIdDto, ctx?: HandlerContext): Promise<OrderDto> {
    const order = orderStore.find(customerOfCall(ctx), input.orderId);
    if (order === undefined) {
      return Promise.reject(new NotFoundError({ entity: 'order', id: input.orderId }));
    }
    return Promise.resolve(order);
  }

  /**
   * Places the order in the store, once per idempotency key of the caller's customer;
   * `IdempotencyKeyReusedError` for the key with another order.
   */
  override create(input: NewOrderDto, ctx?: HandlerContext): Promise<OrderDto> {
    return Promise.try(() => orderStore.create(customerOfCall(ctx), input));
  }
}
