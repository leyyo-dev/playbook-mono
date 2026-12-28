import { createHash, timingSafeEqual } from 'node:crypto';
import {
  AUTH_CLAIMS,
  AUTH_SCHEME,
  config,
  defineCheck,
  UnauthorizedError,
  type HandlerContext,
} from '@leyyo/core';
import { HTTP_REQUEST } from '@leyyo/server';
import { OrdersConfig } from '../config/orders.config.ts';
import { FQN } from '../leyyo/namespace.ts';

/** The digest of a key: equal lengths for `timingSafeEqual`, and no length leaks. */
const digestOf = (key: string): Buffer => createHash('sha256').update(key).digest();

/** The customer whose key of `ORDERS_API_KEYS` is `given`, compared in constant time per key. */
const customerOf = (given: string | undefined, entries: readonly string[]): string | undefined => {
  if (given === undefined || given === '') {
    return undefined;
  }
  const digest = digestOf(given);
  let found: string | undefined;
  for (const entry of entries) {
    const at = entry.indexOf(':');
    // A malformed entry (no customer or no key) never matches.
    if (at > 0 && at < entry.length - 1 && timingSafeEqual(digest, digestOf(entry.slice(at + 1)))) {
      found ??= entry.slice(0, at);
    }
  }
  return found;
};

const ordersAuthDef = defineCheck({
  fqn: FQN.of('OrdersAuth'),
  contexts: ['http'],
  // The server counts a check with this tag as the route's security; in production and staging it
  // closes a route without one (500).
  tags: ['security'],
  failure: UnauthorizedError,
  callback: (ctx: HandlerContext) => {
    const { apiKeys = [] } = config.get(OrdersConfig);
    // A call without an HTTP request (`app.call` of the test kit) has no key either.
    const customer = customerOf(ctx.find(HTTP_REQUEST)?.headers['api-key'], apiKeys);
    if (customer === undefined) {
      return false;
    }
    // Where a security package writes the caller: the routes read the customer from the claims.
    ctx.set(AUTH_SCHEME, 'api-key');
    ctx.set(AUTH_CLAIMS, { sub: customer });
    return true;
  },
});

/**
 * Lets a call through with an `Api-Key` of `ORDERS_API_KEYS` and writes its customer into the
 * claims (`AUTH_CLAIMS.sub`); 401 otherwise, also when no key is configured.
 */
export const OrdersAuth = ordersAuthDef.factory(() => ordersAuthDef.decorate());

/** The customer of the running call, written by `@OrdersAuth`. */
export const customerOfCall = (ctx: HandlerContext | undefined): string => {
  const customer = ctx?.find(AUTH_CLAIMS)?.['sub'];
  if (typeof customer !== 'string') {
    // Only a route without @OrdersAuth gets here; never answer it with someone's orders.
    throw new UnauthorizedError();
  }
  return customer;
};
