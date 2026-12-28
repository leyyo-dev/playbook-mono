import { Fqn, Inject, NotFoundError, type HandlerContext } from '@leyyo/core';
import type { HttpList } from '@leyyo/common-http';
import { Controller } from '@leyyo/server';
import { OrderStore } from './order-store.service.ts';
import { customerOfCall, OrdersAuth } from './orders-auth.ts';
import {
  OrdersApi,
  type NewOrderDto,
  type OrderDto,
  type OrderFilter,
  type OrderIdDto,
  type OrderQuery,
} from './orders.api.ts';
import { httpListFilter, type HttpFilterFields } from '@leyyo/common-http';
import { FQN } from '../leyyo/namespace.ts';

/** The fields `POST /orders/filter` filters and sorts by. */
const ORDER_FIELDS: HttpFilterFields<OrderDto> = {
  status: { type: 'text', of: (o) => o.status },
  email: { type: 'text', of: (o) => o.email },
  'address.country': { type: 'text', of: (o) => o.address.country },
  'address.city': { type: 'text', of: (o) => o.address.city },
  total: { type: 'number', of: (o) => o.total },
  createdAt: { type: 'text', of: (o) => o.createdAt.toISOString() },
};

/**
 * Serves `OrdersApi` from the order store, to the customers of `ORDERS_API_KEYS` (`@OrdersAuth`):
 * each sees and places only its own orders.
 */
@Fqn(FQN)
@Controller()
@OrdersAuth()
export class OrdersController extends OrdersApi {
  /** The orders, from the container: resolved at its first read, replaced by a test's override. */
  @Inject(OrderStore)
  private accessor _store!: OrderStore;

  /** The orders of the caller's customer, cut to the page. */
  override list(input: OrderQuery, ctx?: HandlerContext): Promise<HttpList<OrderDto>> {
    return Promise.resolve(httpListFilter.page(this._store.list(customerOfCall(ctx)), input));
  }

  /**
   * The orders of the caller's customer that match the filter, cut to the page;
   * `ValidationError` for a field, an operator or values the list does not take.
   */
  override filter(input: OrderFilter, ctx?: HandlerContext): Promise<HttpList<OrderDto>> {
    return Promise.try(() =>
      httpListFilter.page(
        httpListFilter.apply(this._store.list(customerOfCall(ctx)), input, ORDER_FIELDS),
        input,
      ),
    );
  }

  /** One order of the caller's customer; `NotFoundError` when there is none. */
  override one(input: OrderIdDto, ctx?: HandlerContext): Promise<OrderDto> {
    const order = this._store.find(customerOfCall(ctx), input.orderId);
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
    return Promise.try(() => this._store.create(customerOfCall(ctx), input));
  }
}
