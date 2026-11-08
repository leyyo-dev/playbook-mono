# Todo

## hook (`workspaces/hook`)

- [1][mid] **Modules of later areas**: entity (the search documents of leyyo/entity-mono, which
  `deliver` and must not be lost) and i18n, each a module of its own on `hookChannels`.
- [2][mid] **Fix the attach guard of `@leyyo/core`**: it counts the folder of an application's
  registered guard as a package and refuses the attaches the application makes from its own `src/`
  (`leyyo.core.pool.attach-from-package`). The guard is registered without its module URL until
  core tells an application from a package; with it, the application's texts are found again
  (`txt.1.7`).
- [3][low] **Persistence**: everything is in memory and one process serves everything. A real
  server keeps the registry and the channels in a store and shares the shared-poll cursors between
  its replicas.
- [4][low] **Kafka**: the broker side supports NATS and RabbitMQ; Kafka (`@leyyo/broker-kafka`)
  needs its native module, left out for now.
