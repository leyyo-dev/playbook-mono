# Todo

## hook (`workspaces/hook`)

- **Modules of later areas**: entity (the search documents of leyyo/entity-mono, which `deliver`
  and must not be lost) and i18n, each a module of its own on `hookChannels`.
- **The service of a data-source event**: `SourceOpened` and `SourceClosed` of `@leyyo/core` carry
  no service and no pod, so the server takes the service from its own `Hook-Service` header and
  shows `unknown` over the broker. Proposed for core: add `service` and `pod` to both events, as
  the scheduler's events have them; then drop the header.
- **`hookReplyTool.fail` of `@leyyo/core`** sends a developer error with its message and params
  (the key and the params of a `DeveloperError`), while the HTTP side hides every 5xx. The server
  turns anything but a 4xx into a bare `InternalServerError` before replying; to be fixed in core.
- **The attach guard of `@leyyo/core`** counts the folder of an application's registered guard as
  a package and refuses the attaches the application makes from its own `src/`
  (`leyyo.core.pool.attach-from-package`). The guard is registered without its module URL until
  core tells an application from a package; with it, the application's texts are found again
  (`txt.1.7`).
- **Scheduler commands reach every service**: the command channels carry no service, so every
  scheduler consumes every command and skips the jobs it lacks; a `stop-all` stops every service.
  A target service in the commands (or a channel per service) is a decision of
  leyyo/scheduler-mono.
- **Persistence**: everything is in memory and one process serves everything. A real server keeps
  the registry and the channels in a store and shares the shared-poll cursors between its
  replicas.
- **Kafka**: the broker side supports NATS and RabbitMQ; Kafka (`@leyyo/broker-kafka`) needs its
  native module, left out for now.
