import { Fqn, NotFoundError } from '@leyyo/core';
import { HttpList } from '@leyyo/common-http';
import { Controller } from '@leyyo/server';
import { orderStore } from './order-store.ts';
import {
  OrdersApi,
  type NewOrderDto,
  type OrderDto,
  type OrderIdDto,
  type OrderQuery,
} from './orders.api.ts';

/** Serves `OrdersApi` from the memory store. */
@Fqn('leyyo.playbook.orders.OrdersController')
@Controller()
export class OrdersController extends OrdersApi {
  /** The orders of the store, filtered and cut to the page. */
  override list(input: OrderQuery): Promise<HttpList<OrderDto>> {
    const all = orderStore
      .list()
      .filter((o) => input.status === undefined || o.status === input.status)
      .filter((o) => input.country === undefined || o.address.country === input.country);
    const items = all.slice(input.offset, input.offset + input.limit);
    return Promise.resolve(
      HttpList.of(items, { limit: input.limit, offset: input.offset, total: all.length }),
    );
  }

  /** One order of the store; `NotFoundError` when there is none. */
  override one(input: OrderIdDto): Promise<OrderDto> {
    const order = orderStore.find(input.orderId);
    if (order === undefined) {
      return Promise.reject(new NotFoundError({ entity: 'order', id: input.orderId }));
    }
    return Promise.resolve(order);
  }

  /** Places the order in the store, once per idempotency key. */
  override create(input: NewOrderDto): Promise<OrderDto> {
    return Promise.resolve(orderStore.create(input));
  }
}
