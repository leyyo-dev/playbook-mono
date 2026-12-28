<!-- prettier-ignore-start -->
<!-- banner:start -->
```text
          ░██                   ░██                           ░██
          ░██                   ░██                           ░██
░████████ ░██ ░██████ ░██    ░██░████████  ░███████  ░███████ ░██    ░██
░██    ░██░██      ░██░██    ░██░██    ░██░██    ░██░██    ░██░██   ░██
░██    ░██░██ ░███████░██    ░██░██    ░██░██    ░██░██    ░██░███████
░███   ░██░██░██   ░██░██   ░███░███   ░██░██    ░██░██    ░██░██   ░██
░██░█████ ░██ ░█████░██░█████░██░██░█████  ░███████  ░███████ ░██    ░██
░██                          ░██
░██                    ░███████

                        ░██
                        ░██
 ░███████ ░██░████░████████ ░███████ ░██░████░███████
░██    ░██░███   ░██    ░██░██    ░██░███   ░██
░██    ░██░██    ░██    ░██░█████████░██     ░███████
░██    ░██░██    ░██   ░███░██       ░██           ░██
 ░███████ ░██     ░█████░██ ░███████ ░██     ░███████
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

# @leyyo/playbook-orders

An orders API of a shop that shows the API documents of Leyyo: the OpenAPI document of its routes
(`@leyyo/doc-openapi`) with a sample of every parameter, request body and answer, and Swagger UI
next to it (`@leyyo/doc-swagger-ui`).

| Route                     | What it does                                              |
| ------------------------- | --------------------------------------------------------- |
| `GET /orders`             | the caller's orders, newest first (`limit`, `offset`)     |
| `POST /orders/filter`     | the caller's orders that match a filter (`pag`, below)    |
| `GET /orders/:orderId`    | one order of the caller                                   |
| `POST /orders`            | places an order, once per `Idempotency-Key` of the caller |
| `GET /infra/openapi.json` | the OpenAPI document                                      |
| `GET /infra/openapi`      | Swagger UI                                                |

Every path is below `PRJ_CONTEXT_PATH` (`/playbook-orders`); the server listens on `PORT`
(7251 in `.env.example`; the server's 8040 without it).

A list follows the `pag` rule: `GET /orders` takes only `limit` and `offset`; a search, conditions
and a sort go in the body of `POST /orders/filter?limit=&offset=` (`OrderFilter`: `query`,
`where`, `orderBy`). The fields are `status`, `email`, `address.country`, `address.city`, `total`
and `createdAt`; each operator is checked against the field's type, and anything else is a 422
`ValidationError` whose items name the allowed fields or operators at their path
(`$.where[0].name`). `httpListFilter` of `@leyyo/common-http` does it, for the hook application
too.

## Customers

The orders routes answer only a customer of `ORDERS_API_KEYS` (`{customer}:{key}`, separated by
`;`, a secret), who sends its key in `Api-Key`; without a key, with a wrong one, or with no keys
configured they answer 401 (`@OrdersAuth`, `src/orders/orders-auth.ts`). The check writes the
customer where a security package writes the caller (`AUTH_CLAIMS.sub` of `@leyyo/core`); an
application with `@leyyo/security` puts `@Authenticate` there instead. A customer lists and reads
only its own orders; another customer's order is a 404.

A check of your own needs `tags: ['security']` in its `defineCheck`, as `OrdersAuth` has it. In
production and staging, and where no environment is stated, the server closes a route that has
neither security nor `@Public()`: it answers 500 (`leyyo.http.unsecured-route` in the log).

**Behaviour change (2026-12-24):** `OrdersAuth` has the tag; without it every orders route answered
500 with `NODE_ENV=production`, with a valid key too (playbook-t183).

An `Idempotency-Key` belongs to the customer that sent it: the same key with the same order gives
the first order again, the same key with another order is 422 `IdempotencyKeyReusedError`, and
two customers never share a key (playbook-t118). The documents (`/infra/openapi.json`, `/infra/openapi`) stay
open.

## The samples

The DTOs of `src/orders/orders.api.ts` say what the samples are made of:

- `@Example` of `@leyyo/doc`: on a field (`city`, `tags`), or on the class for the fields it names
  (`note` of `NewOrderDto`).
- The validators of `@leyyo/rule-validator`, `@leyyo/rule-format` and `@leyyo/caller-geo`: `@IsIban` gives a test
  IBAN, `@IsPhoneNumber` a number kept for fiction, `@IsCountry` and `@IsCurrency` codes;
  `@Email` and `@IsUuid` a format, from which the document makes a new value per field.
- The limits: `@Min`, `@Max`, `@MinLength`, `@MaxLength`; the literal `OrderStatus` gives one of
  its values; `@Secret` shows `****`.

The values are seeded with their place, so the document is the same in every build. A test sends
the sample of `POST /orders` to the server: the samples of a request are a request it takes.

## Running

```bash
leyyo start -w orders
```

Then open `http://localhost:7251/playbook-orders/infra/openapi`, with `ORDERS_API_KEYS` set in
`.env` and the key sent as `Api-Key`. The orders are kept in memory by `OrderStore`, an
`@Injectable()` of the container; a restart forgets them. `OrdersController` takes it with
`@Inject(OrderStore) private accessor _store!: OrderStore`, resolved at its first read.

Both scripts (`dev` and `start`) load `@leyyo/app-otel/register` before the application, and
`src/main.ts` imports `@leyyo/app-otel`: every handler call is a span, named and labelled with the
same attribute names as the log lines, sent over OTLP to `OTEL_EXPORTER_OTLP_ENDPOINT`
(`http://localhost:4318` by default; `leyyo dev` starts the Aspire trace dashboard and points it there). Without a
Collector the service still starts; only the stop waits for the export and warns
(`traces not flushed`), so set `OTEL_SDK_DISABLED=true` in `.env` when you run it without one.

`OrdersAppSetup` attaches the server and the document in its `@OnBootstrap` hook, once the config
is loaded; a server attached before the start (the in-memory one of the test kit) is kept. The hosts of the document and of Swagger UI add their routes when the application gets
ready (`@OnReady({ before: [HttpServerHost] })`), so they find both, and the server listens after
them.

## Tests

The tests run on the test kit of Leyyo (`@leyyo/test`), with no port and no network, and draw
their customers, cities and orders from Velo, the made-up bicycle shop of `@leyyo/test-velo`
([Velo is made up](https://github.com/leyyo-dev/test-mono/blob/main/docs/velo.md)):

```ts
const app = vitestKit.useTestApp({
  config: { ORDERS_API_KEYS: `${ZOFIA.id}:${ZOFIA_KEY}` }, // the only config source
  http: { contextPath: 'playbook-orders' }, // the in-memory server: app().inject(...)
  overrides: [{ key: OrderStore, provider: { useValue: store } }], // a fake store
});

await app().call(OrdersController, 'one', { orderId }); // the handler, without a server
```

- `test/app.test.ts`: the document, the customers and the lists through `app().inject(...)`.
- `test/fake-store.test.ts`: `OrderStore` replaced with a store that serves the paid orders of
  `veloFactories.orders` (Nest's `overrideProvider(OrderStore).useValue(...)`), and
  `app().call(...)` with and without the `Api-Key` that `@OrdersAuth` reads.

Stopping the application (after the file) runs every reset of `testResets`; nothing is reset by
hand.
