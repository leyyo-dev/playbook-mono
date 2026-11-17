# Todo

## hook (`workspaces/hook`)

- [1][mid] **Modules of later areas**: entity (the search documents of leyyo/entity-mono, which
  `deliver` and must not be lost) and i18n, each a module of its own on `hookChannels`. Left for
  the end of the leyyo work (the user, 2026-11-13).
- [3][low] **Persistence**: everything is in memory and one process serves everything. A real
  server keeps the registry and the channels in a store and shares the shared-poll cursors between
  its replicas.
- [4][low] **Kafka**: the broker side supports NATS and RabbitMQ; Kafka (`@leyyo/broker-kafka`)
  needs its native module, left out for now.

## From the notes (user, 2026-11-17)

- [5][low] Load **`@leyyo/app-otel`** in the playbook services (y:inf; deep audit, group 10).

## From the NestJS comparison (user, 2026-11-17)

- [6][hot] **Let `orders` show what the comparison quotes**: its store through DI (`orderStore`
  is a module singleton, `order-store.ts` near 92) and its tests on `@leyyo/test`
  (`useTestApp`, `app.call`) instead of resetting seven singletons by hand (`test/app.test.ts`);
  `docs/nestjs-comparison.md` of leyyo/common-mono quotes this service (common-mono [114]).
