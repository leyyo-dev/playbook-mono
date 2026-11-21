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

## With the modules of later areas, at the end of the leyyo work (user, 2026-11-20)

Same phase as [1]; no level yet (the user: "same phase as playbook, not now").

- [7] Deliver the alerts of the errors module outside the hook server: a webhook, a chat message,
  a ticket; today an alert is the polled channel `errors.alerted` and a log line.
- [8] Add routes that queue the maintenance commands `http.maintenance-on` and
  `http.maintenance-off` (an operator credential, signed like the others); the channels are only
  reserved so far (`src/maintenance/maintenance-module.ts`).
- [9] Sign with a key per area on the server (`HUB_ERRORS_SIGNING_KEY`, `HUB_LOGGER_SIGNING_KEY`,
  ...) like the services can verify per area; the server signs everything with `HUB_SIGNING_KEY`.

## From the notes (user, 2026-11-17)

- [5][low] Load **`@leyyo/app-otel`** in the playbook services (y:inf; deep audit, group 10).
