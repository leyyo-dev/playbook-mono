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

| Route                     | What it does                                          |
| ------------------------- | ----------------------------------------------------- |
| `GET /orders`             | the orders, newest first (`limit`, `offset`, filters) |
| `GET /orders/:orderId`    | one order                                             |
| `POST /orders`            | places an order, once per `Idempotency-Key`           |
| `GET /infra/openapi.json` | the OpenAPI document                                  |
| `GET /infra/openapi`      | Swagger UI                                            |

Every path is below `PRJ_CONTEXT_PATH` (`/playbook-orders`); the server listens on `PRJ_PORT`
(7251).

## The samples

The DTOs of `src/orders/orders.api.ts` say what the samples are made of:

- `@Example` of `@leyyo/doc`: on a field (`city`, `tags`), or on the class for the fields it names
  (`note` of `NewOrderDto`).
- The validators of `@leyyo/rule-validator` and `@leyyo/rule-format`: `@IsIban` gives a test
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

Then open `http://localhost:7251/playbook-orders/infra/openapi`. The orders are kept in memory; a
restart forgets them.

`OrdersAppSetup` attaches the server and the document in its `@OnBootstrap` hook, once the config
is loaded. The hosts of the document and of Swagger UI add their routes when the application gets
ready (`@OnReady({ before: [HttpServerHost] })`), so they find both, and the server listens after
them.
