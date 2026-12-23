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

░██                           ░██
░██                           ░██
░████████  ░███████  ░███████ ░██    ░██
░██    ░██░██    ░██░██    ░██░██   ░██
░██    ░██░██    ░██░██    ░██░███████
░██    ░██░██    ░██░██    ░██░██   ░██
░██    ░██ ░███████  ░███████ ░██    ░██
```
<!-- banner:end -->
<!-- prettier-ignore-end -->

🟩 leyyo
🟩 playbook
🟩 hooks
🟩 reference

🟦 typescript

🟥 x-bare-app
🟥 x-mr-child

# @leyyo/playbook-hook

The reference server of Leyyo's hooks: the other side of the hook transports
(leyyo/common-mono `docs/hooks.md`, sections 3 and 3.1). A Leyyo library tells a server like this
what its instances do (a connection opened, a job ran) and takes its commands back (trigger a
job, pause it). The application takes the hooks of every Leyyo area, one module per area, on a
plumbing that knows no area:

| Module      | Folder             | What it does                                                                                   |
| ----------- | ------------------ | ---------------------------------------------------------------------------------------------- |
| plumbing    | `src/hooks/`       | the routes of `/leyyo/hooks`, channels and polls (shared, broadcast), requests, auth, broker   |
| stores      | `src/store/`       | where the channels, the cursors and the modules' entries are kept: memory, or shared records   |
| data source | `src/sources/`     | the connections of every service and pod (`{area}.opened`, `.closed`), the secrets they share  |
| scheduler   | `src/scheduler/`   | the services, pods, jobs and runs of the schedulers, and the commands queued for them          |
| errors      | `src/error-watch/` | the errors the services watch (rules set at run time), what is done with each raised one       |
| logger      | `src/logger/`      | the logger levels set on every pod, kept across restarts; the logger names the services use    |
| maintenance | `src/maintenance/` | the routes turned off for maintenance on every pod they name, kept across restarts of the pods |
| entity      | (later)            | the search documents of leyyo/entity-mono                                                      |
| i18n        | (later)            | the texts of the services                                                                      |

A module registers on the plumbing with `hookChannels.onEvent(channel, handler)` and
`hookChannels.onRequest(channel, handler)`, and queues commands with
`hookChannels.write(channel, data)`; it never touches the routes of `/leyyo/hooks` or a broker
topic (playbook-t133). Its own routes are those of its registry API.

The scheduler module takes the command channels (`SCHEDULER_COMMAND_CHANNELS`) and the command
types from `@leyyo/scheduler`. Importing the package starts no scheduler here: without a job and a
timing provider (`scheduler.isConfigured`) its host starts nothing (no store, timer, heartbeat or
command channel).

**Where the state is kept** is the application's choice (`HOOK_STORE_DRIVER`, see
[Stores](#stores)): in memory by default (one process; a restart forgets every connection, job,
run and queued command), or on a database shared by every replica.

**Everything it keeps is bounded**, by count or by age, with the defaults below (see
[Environment](#environment)); what a bound forgets is logged and counted (`dropped` of
`hookChannels`, `schedulerRegistry` and `sourceRegistry`), with two exceptions: a run over
`REGISTRY_MAX_RUNS` is only counted (`dropped.runs`), and the items of a channel past
`HOOK_RETENTION` go without either. Pod names change on
every Kubernetes deployment, so nothing keyed by a pod may live as long as the server.

| What                            | Bound                                                                                                                                |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| items of a channel              | the newest `HOOK_RETENTION` (1000)                                                                                                   |
| relay channels (no module)      | `HOOK_MAX_RELAY_CHANNELS` (100); the least recently written one is dropped with its items                                            |
| shared-poll groups of a channel | `HOOK_MAX_GROUPS` (1000), and none idle for `HOOK_GROUP_IDLE_MS` (1 hour)                                                            |
| scheduler pods                  | drained: `REGISTRY_DRAINED_POD_TTL_MS` (10 min); silent: `REGISTRY_SILENT_POD_TTL_MS` (15 min); at most `REGISTRY_MAX_PODS` (10 000) |
| scheduler services              | forgotten with their last pod; a new announcement declares them again                                                                |
| scheduler runs                  | the newest `REGISTRY_MAX_RUNS` (1000)                                                                                                |
| data-source connections         | closed: `REGISTRY_CLOSED_CONNECTION_TTL_MS` (1 hour); at most `REGISTRY_MAX_CONNECTIONS` (10 000), closed ones first                 |
| error counts                    | `REGISTRY_MAX_ERROR_COUNTS` (10 000), one per service and error name; the least recently raised first                                |
| error rules, logger levels      | `REGISTRY_MAX_RULES` (1000) each; a new one past it is refused (`HookLimitReachedError`, 422)                                        |
| declared logger names           | `REGISTRY_MAX_LOGGER_NAMES` (10 000) over every service; the service that declared least recently first                              |

A channel no module handles is a relay between services (one sends, another polls); a poll never
makes a channel (playbook-t34). A dropped group, or a broadcast cursor ahead of its channel (the channel was
dropped and made anew, or the server restarted), reads again from the oldest item kept: an item
may come twice, never be skipped (playbook-t35, playbook-t37). `RegistryPruner` prunes every `REGISTRY_PRUNE_INTERVAL_MS`
(1 minute; a loop of `backgroundWork` of `@leyyo/core` that never keeps the process alive and
stops at shutdown), and every read prunes too. The expiry of logger levels that a prune or the
level's `until` starts writes to the channels, so it is deferred work: the stop of the application
waits for it before the channels close. A pod that
dies without closing its connections leaves them open until `REGISTRY_MAX_CONNECTIONS` pushes them
out: the data-source events have no heartbeat.

## Stores

The server keeps its state in two stores (`hookStores`; the design is in the repository's
`docs/design.md`):

| Store    | Contract            | What it keeps                                                                                                                        |
| -------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| channels | `HookChannelStore`  | the items of every channel, their sequence numbers, the cursors of the shared-poll groups                                            |
| registry | `HookRegistryStore` | the entries of the modules (maintenances, levels, rules, pods, jobs, runs, connections) and the counters behind the command versions |

```ts
import { HookStoreRecords } from './store/hook-store-records.ts';

// On the system records of @leyyo/record, in the record store `main` (any database it runs on):
HookStoreRecords.create().configure({ store: 'main' }).attach();
// Or in the memory of the process (what a first use does on its own):
hookStores.attachMemory();
```

`HookAppSetup` attaches them from `HOOK_STORE_DRIVER`, unless the application attached its own
before the start:

- `memory` (the default): one process, nothing survives a restart. Fine in `development` and
  `test`; anywhere else the start fails with `leyyo.playbook.hook.store.memory-refused` unless a
  reason says why memory is enough: `HOOK_STORE_MEMORY_REASON='one pod, a demo'`, or the option
  of the application's own attach, `hookStores.attachMemory({ memory: { reason: 'one pod, a demo' } })`
  (the first of the two that is not blank). The reason is read, never judged, and warned once
  at the start (`leyyo.playbook.hook.store.memory.exception`). The check covers memory stores
  however they were attached, also by a first use in a process that never starts (playbook-t156,
  playbook-t177, playbook-t178, playbook-t179).
- `postgres`: the system records on the PostgreSQL database of the `SQL_POSTGRES_*` keys
  (`@leyyo/sql-postgres`, `@leyyo/record-postgres`), in the tables `leyyo_playbook_hook_*`. The
  schema step `records.playbook_hook.main` makes them (`leyyo run core.schema`); in development
  and test the start does. `HOOK_STORE_SCHEMA` names their schema (`public` when unset). The
  hosts of `@leyyo/sql` and `@leyyo/record` open the database and the store at the start (a
  server that cannot be reached fails it) and close them at shutdown.

On a shared store:

- **A restart keeps everything but the statistics**: the items and cursors of the channels
  (playbook-t144), what the operators set and the versions of their commands (playbook-t153), the
  pods, jobs, runs and connections (playbook-t154). The error counts and the `dropped` counters
  start again at zero.
- **Replicas share the channels.** Every replica appends to one sequence per channel, without a
  hole and without a number given twice (playbook-t145), and a shared-poll group has one cursor
  for all of them, moved by compare-and-set: each item reaches one poll of the group, whichever
  replica answers, and none is passed over (playbook-t146).
- **Replicas share what the operators set.** A maintenance, a level or a rule is read from the
  store before it is changed and before a pod is answered, so a pod that asks any replica gets
  the state of the last change (playbook-t155); the list routes may be `HOOK_STORE_REFRESH_MS`
  behind.
- **Replicas share what the services tell.** An event of a scheduler, a connection or a logger
  declaration changes its entity in the store with an atomic read-modify-write, so the replica
  that takes it need not have seen the events before it: a beat keeps what the announcement
  told (playbook-t160), a run lands under the service of its pod and is never set back by a late
  event (playbook-t161), a close reaches the connection another replica saw open
  (playbook-t165). The bounds (`REGISTRY_MAX_PODS`, `_RUNS`, `_CONNECTIONS`, `_LOGGER_NAMES`) are
  counted in the store, not per replica (playbook-t162, playbook-t166), and a prune forgets only
  what is still aged out there (playbook-t163, playbook-t164). The list routes may be
  `HOOK_STORE_REFRESH_MS` behind for what another replica took.
- **Per replica, by decision:** the error counts and their alerts. Each replica counts the
  errors it took: the list shows the counts of the replica that answers, and an alert of `count`
  within `withinMs` is sent when one replica alone took that many (`docs/design.md`, 4.4, with
  the reason). With replicas, set `count` to the share of one.
- **Nothing is left behind.** A prune of the channel store also removes the items and groups
  of a relay channel whose head is gone (a replica that died while dropping it; playbook-t167).

A module keeps its own maps as the copy its reads are served from. What an operator sets is
written through to the registry store entry by entry; what the events tell is changed in the
store per entity, and the copy takes what the store then holds (`RegistryMirror`). `HookStoreHost`
loads the copies at the start and, on a shared store, again every `HOOK_STORE_REFRESH_MS`
(playbook-t168, on PostgreSQL).

## Run it

```bash
cp workspaces/hook/.env.example workspaces/hook/.env   # then adjust
leyyo start -w hook                                     # from the sources, watching them
# or: npm run build -w workspaces/hook && npm start -w workspaces/hook
```

It listens on port **7250** (`PORT` of `.env.example`; the server's 8040 without it) under the context path `playbook-hook`:
`http://localhost:7250/playbook-hook/...`. Health and metrics are those of `@leyyo/app-infra`,
under `/playbook-hook/infra/`.

Both scripts (`dev` and `start`) load `@leyyo/app-otel/register` before the application, and
`src/main.ts` imports `@leyyo/app-otel`: every handler call is a span, named and labelled with the
same attribute names as the log lines, sent over OTLP to `OTEL_EXPORTER_OTLP_ENDPOINT`
(`http://localhost:4318` by default; `leyyo dev` starts the Aspire trace dashboard and points it there). Without a
Collector the service still starts; only the stop waits for the export and warns
(`traces not flushed`), so set `OTEL_SDK_DISABLED=true` in `.env` when you run it without one.

## Routes

The routes of the contract, the same for every area (`{channel}` is `{area}.{event}` in
kebab-case):

| Route                                                      | What it does                                                          |
| ---------------------------------------------------------- | --------------------------------------------------------------------- |
| `POST /leyyo/hooks/{channel}`                              | takes an event (204): keeps it on the channel, hands it to its module |
| `POST /leyyo/hooks/{channel}/request`                      | answers a request (200, the answer is the body)                       |
| `GET /leyyo/hooks/{channel}?mode=&group=&instance=&after=` | the poll, `{ items, cursor? }` (`HookPollResponse` of `@leyyo/http`)  |

- `mode=broadcast`: the items after `after` (all the kept ones without it) and the next `cursor`;
  nothing is kept per instance.
- `mode=shared`: the server keeps one cursor per channel and `group` and moves it past the items
  before answering, so each item reaches one poll of the group (at most once; playbook-t32, playbook-t68); the store
  moves it atomically, on one replica or on several (playbook-t146). A group seen the first time starts at the oldest item kept, as a first
  broadcast poll does. `instance` is only for bookkeeping.
- Without a `mode` (an older transport): a poll with a `group` is `shared`, one without reads by
  its `after`.

Requests answered now: `sources.connections` (`{ service?, area? }`, the connections),
`scheduler.jobs` (`{ service? }`, the jobs), `errors.watched` (`{ service }`, the whole watch
`{ version, on, off: [] }`) and `logger.levels` (`{ service }`, the whole state
`{ version, levels }`). A refusal is the status and public body of the Leyyo
error, which the HTTP client revives as its class; a channel no module answers is refused with
`HookChannelUnknownError` (404).

The application's own API, not under `/leyyo/`:

| Route                                                                                                                     | What it does                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `GET /registry/sources/connections?limit=&offset=`                                                                        | the connections by service, pod, area and name                                                   |
| `POST /registry/sources/connections/filter?limit=&offset=` (`HttpFilterRequest`)                                          | the connections that match a filter                                                              |
| `GET /registry/sources/secrets`                                                                                           | every secret digest with its users; `isShared` across services                                   |
| `GET /registry/scheduler/services`                                                                                        | the services: version, pods (last beat, drained), jobs                                           |
| `GET /registry/scheduler/jobs?limit=&offset=`                                                                             | the jobs with their control (pause, switch, stop)                                                |
| `POST /registry/scheduler/jobs/filter?limit=&offset=` (`HttpFilterRequest`)                                               | the jobs that match a filter                                                                     |
| `GET /registry/scheduler/runs?limit=&offset=`                                                                             | the runs, newest first                                                                           |
| `POST /registry/scheduler/runs/filter?limit=&offset=` (`HttpFilterRequest`)                                               | the runs that match a filter                                                                     |
| `POST /registry/scheduler/jobs/:job/trigger` (`payload?`, `isDryRun?`, `by?`)                                             | queues `scheduler.trigger-job` (202 `{ channel, service?, queuedAt }`)                           |
| `POST /registry/scheduler/jobs/:job/pause` (`reason`, `from?`, `until?`, `by?`)                                           | queues `scheduler.pause-job`                                                                     |
| `POST /registry/scheduler/jobs/:job/resume`, `/enable`, `/disable`                                                        | queue `scheduler.resume-job`, `enable-job`, `disable-job`                                        |
| `POST /registry/scheduler/jobs/:job/changes`, `DELETE .../changes/:changeId`                                              | queue `scheduler.schedule-change`, `unschedule-change`                                           |
| `POST /registry/scheduler/runs/:runId/cancel`, `/clear`                                                                   | queue `scheduler.cancel-run`, `clear-run`                                                        |
| `POST /registry/scheduler/stop-all`, `/start-all` (`service`, `reason?`, `by?`)                                           | queue `scheduler.stop-all`, `start-all` for one service                                          |
| `GET /registry/errors/rules`                                                                                              | the error rules, those for every service first                                                   |
| `PUT /registry/errors/rules` (`name`, `service?`, `level?`, `alertCount?`, `alertWithinMs?`, `reason?`, `by?`)            | sets a rule; a newly watched name goes down on `errors.watch-changed` (200 `{ rule, commands }`) |
| `DELETE /registry/errors/rules?name=&service=`                                                                            | removes a rule; a name no rule watches anymore goes down as `off`                                |
| `GET /registry/errors/counts?limit=&offset=`, `POST .../counts/filter`                                                    | the counts per service and error name, the most recently raised first                            |
| `GET /registry/logger/levels`                                                                                             | the levels set, those for every service first                                                    |
| `PUT /registry/logger/levels` (`key`, `level`, `service?`, `until?`, `reason?`, `by?`)                                    | sets a level on every pod (202 `{ level, commands }`)                                            |
| `DELETE /registry/logger/levels?key=&service=&reason=`                                                                    | removes a level from every pod                                                                   |
| `GET /registry/logger/declared?limit=&offset=`, `POST .../declared/filter`                                                | the logger names each service declared                                                           |
| `GET /registry/maintenance`                                                                                               | the maintenances that hold, the oldest first                                                     |
| `POST /registry/maintenance` (`service?`, `pod?`, `controller?`, `method?`, `path?`, `reason?`, `until?`, `by?`, `page?`) | queues `http.maintenance-on` (202 `{ maintenance, command }`)                                    |
| `DELETE /registry/maintenance/:id?reason=`                                                                                | queues `http.maintenance-off` for its routes                                                     |

Lists answer `{ items, pagination }` and follow the `pag` rule: a `GET` takes only `limit` and
`offset`; a search, conditions and a sort go in the body of `POST .../filter` (paging still in
the query):

```json
{
  "query": "billing",
  "where": [{ "name": "status", "op": "in", "values": ["failed", "cancelled"] }],
  "orderBy": [{ "name": "startedAt", "direction": "desc" }]
}
```

Each list allows its own fields (named in its route's JSDoc) and checks every operator against the
field's type (text: `eq`, `in`, `starts`, `ends`, `contains`, `gt` ... `between` and their
`not-`; numbers: the comparisons and `in`; booleans: `true`, `false`; every type: `eq`, `null`,
`undefined`); `matches` is not taken. Anything else is a 400 `BadRequestError`. The service of a
job or a run is a filter, not a path scope: a job and a run belong to the scheduler registry, the
service is one of their fields. The job commands are served by `SchedulerJobsController`
(`/registry/scheduler/jobs/:job/...`), the rest by `SchedulerRegistryController`. A queued command is kept on its channel for the polls and,
with a broker, published to `leyyo.{channel}`; it runs when a scheduler consumes it.

### The target service of a command

Every command endpoint takes the service that runs the command as the field `service`
(`SchedulerCommandTarget` of `@leyyo/scheduler`), in the body like the command's other fields;
the one `DELETE` (`.../changes/:changeId`) takes it in the query, `?service=`, as Leyyo reads the
input of a `DELETE`. The queued command carries it, and a scheduler of another service skips it.
The body was chosen over the path so every command keeps one route, with the target as one more
field of the command it fills.

- `stop-all` and `start-all` **require** it (422 without it): one call never stops every service (playbook-t103).
  To stop them all, call it once per service of `GET /registry/scheduler/services`.
- A trigger without it goes to the only known service that declares the job; when the server
  knows no such service (it was restarted, or several services declare the job) it is refused
  with `SchedulerTargetUnknownError` (422): a scheduler drops a `trigger-job` without a service,
  which would run the job in every service that has it.
- Another job command without it goes to the only known service that declares the job; a run
  command to the service of the known run. When the server knows no such service, the command
  goes out without a target and reaches every service, which skip the jobs and runs they do not
  have. The answer's `service` tells which.

### Only the server writes the command channels

The scheduler module reserves its command channels (`scheduler.trigger-job`, ...,
`scheduler.stop-all`; `hookChannels.reserve`) when it registers, the errors module
`errors.watch-changed` and `errors.alerted`, the logger module `logger.levels-changed`, and the
maintenance module `http.maintenance-on` and `http.maintenance-off` (without `HUB_SIGNING_KEY` a
service would apply a forged one and turn off the routes of every service): a post to one of them
(`POST /leyyo/hooks/scheduler.stop-all`) is refused with `HookChannelReservedError` (403) and a
warning, whoever sends it, so a service cannot slip a command into the channel the others poll.
Before (audit 3, 5.1, 2026-11-15), the server kept such a post as a relay channel and every
service polling it ran it. Only the routes below queue commands, signed with `HUB_SIGNING_KEY`;
the schedulers drop an unsigned one when they hold `HUB_VERIFY_KEY`. A module that writes
commands of its own reserves their channels the same way.

### The errors module (card 23)

A service joins with the errors area of `@leyyo/app-hub` (`hubAreas.errors()`,
`HUB_ERRORS_CAN_WATCH=true`). An operator sets a rule for an error's FQN, a `prefix.*` or `*`, for
one service or for every service (`PUT /registry/errors/rules`): the services watch it from then
on, every pod at once (`errors.watch-changed`), and a pod that starts asks for the whole watch of
its service (`errors.watched`). Nothing is deployed. On each `errors.raised` the server:

- counts it per service and name (a folded message of a pod, `HUB_ERRORS_WINDOW_MS`, counts as its
  `count`), with the first and last time, the pods, the last message and params;
- logs it at the level of the rule that matches it best (the service's own before one for every
  service; the name, then the longest `prefix.*`, then `*`): `error`, `warn` (the default),
  `info`, `debug`, or `silent` to only count it; `info` without a rule;
- with `alertCount` and `alertWithinMs`, writes `errors.alerted` once that many errors of a
  service and name came within the time (one alert per window), for a notifier or the panel to
  poll (`GET /leyyo/hooks/errors.alerted`) and logs it at `error`.
- hands every alert to the notifiers added with `errorWatchRegistry.addNotifier(...)`, after it was
  written, without waiting for them (a failing one is logged): `webhookErrorAlertNotifier({ owner })`
  of `src/error-watch/webhook-alert-notifier.ts` (imported only where it is used, since
  `@leyyo/webhook` needs the key ring of `@leyyo/protect`)
  sends it as the webhook `errors.error-alerted` through `@leyyo/webhook` (signed, kept and tried
  again) to the endpoints of `owner`; a chat or a ticket system without webhooks gets a notifier
  of its own (`ErrorAlertNotifier`: `name`, `notify(alert)`).

A rule removed for every service turns its name off everywhere, then on again for the services
that keep a rule of their own for it; the versions are the time in ms (or one more), so they go on
above the old ones after a restart of the server.

### The logger module (card 24)

A service joins with the logger area of `@leyyo/app-hub` fed into `@leyyo/log-levels`
(`logLevels.install()`, `hubAreas.logger(logLevels)`, `HUB_LOGGER_CAN_SET_LEVELS=true`). An
operator sets a level for a class (its logger name, an FQN) or a namespace (`prefix.*`), on every
pod of one service or of every service, optionally until a time (`PUT /registry/logger/levels`).
It goes down at once on `logger.levels-changed`, and a pod that starts takes the whole state of
its service on `logger.levels` (`HUB_LOGGER_SHOULD_FETCH_ON_START`, on by default), so the level
holds across restarts. When its `until` comes the server removes it on every pod (a planned
expiry on `backgroundWork` of `@leyyo/core`, and the pruner; the stop of the application waits
for an expiry still writing). A service's own level wins over one for every service on its pods; removing
it sends the one for every service back. The server keeps the levels in memory like the
scheduler module: a restart of the server forgets them (todo [3]).

### The maintenance module

A service turns the hub's maintenance commands on with `SERVER_MAINTENANCE_CAN_SWITCH_FROM_HUB=true`
(`@leyyo/server`, off by default). An operator turns routes off by the fields of
`HttpMaintenanceCommand` (`POST /registry/maintenance`): a field left out matches every service,
pod, controller, method or path, so `{ service: 'velo-orders', path: '/orders-api/orders/:orderId' }`
turns that route off on every pod of the service, and it answers 503 with `Retry-After` from
`until`. It goes down at once on `http.maintenance-on`, and a pod that starts takes the ones that
hold for its service and pod on `http.maintenances`. Removing one (`DELETE
/registry/maintenance/:id`) sends `http.maintenance-off` with its route fields: the pods lift every
command those fields cover, so the server forgets those of the same pods too. One whose `until`
passed is dropped on both sides on its own. `page` (at most 64 KiB) is the HTML a `@Render` route
answers meanwhile. Like the other modules it keeps them in memory (todo [3]).

### Why its FQNs start with `leyyo.`

`/leyyo/` is Leyyo's: `@leyyo/server` refuses a route there unless its controller's FQN starts
with `leyyo.` (`leyyo.http.reserved-path`), so an application never takes a path of Leyyo's
contracts. This application is the other side of one of them, so the whole application is in
Leyyo's scope: every FQN of it is under `leyyo.playbook.hook`, and its controller
`leyyo.playbook.hook.hooks.HooksController` serves `/leyyo/hooks` through the server's normal
owner check; nothing is bypassed. Every playbook application uses the scope
`leyyo.playbook.<name>`. A server of hooks of your own needs the same: an FQN under `leyyo.` for
the controller of `/leyyo/hooks`, as an implementation of Leyyo's contract.

## Authentication

| Key                      | Who       | Accepts                                        |
| ------------------------ | --------- | ---------------------------------------------- |
| `HOOK_TOKENS`            | services  | `Authorization: Bearer <token>`, `;`-separated |
| `HOOK_API_KEYS`          | services  | `Api-Key: <key>`, `;`-separated                |
| `HOOK_OPERATOR_TOKENS`   | operators | `Authorization: Bearer <token>`, `;`-separated |
| `HOOK_OPERATOR_API_KEYS` | operators | `Api-Key: <key>`, `;`-separated                |

All are secrets. With none set, **every route is open only on a developer machine
(`IS_LOCAL=true`)**; anywhere else the start fails with `leyyo.playbook.hook.no-credentials`, and
a route reached without a start answers 401. Every route of the application is checked, the
registry API too (it shows digests and queues commands).

The services send their events with `HOOK_TOKENS`; every service holds one, so they never queue
commands (playbook-t75). Only an operator credential (the panel) passes the routes that queue a command
(`HookOperatorAuth`: every route of `SchedulerJobsController`, `cancel`, `clear`, `stop-all`,
`start-all` of `SchedulerRegistryController`, and the `PUT` and `DELETE` routes of the error rules
and the logger levels); a service token gets 401 there (audit 3, 5.1,
2026-11-15). An operator credential passes the other routes too. Outside a developer machine the
start warns when no operator credential is set, since every command route then answers 401.

## Signed messages

The server is the central application of the hub (leyyo/common-mono `docs/hooks.md`, section
6.12). With `HUB_SIGNING_KEY` set, every command it writes and every object it answers a request
with is signed (`hubSigning.sign`); with `HUB_REPORT_KEY` set, an event or a request a service
sent without a valid report signature is refused (`HookReportRefusedError`, 401).

`HUB_SIGNING_KEY` is the private key of an Ed25519 pair, and only this server holds it; the
services get its public key as `HUB_VERIFY_KEY`, which can check a command but never sign one:

```bash
openssl genpkey -algorithm ed25519 -out hub.pem   # HUB_SIGNING_KEY of the server (secret)
openssl pkey -in hub.pem -pubout                  # HUB_VERIFY_KEY of every service
openssl rand -base64 48                           # HUB_REPORT_KEY of the server and the services
```

A service drops a command signed longer ago than `HUB_SIGNATURE_MAX_AGE_MS` (5 minutes), so a pod
that polls late never applies an old one (playbook-t134).

An area may have a key of its own: `HUB_LOGGER_SIGNING_KEY`, `HUB_ERRORS_SIGNING_KEY`,
`HUB_ERROR_REPORTS_SIGNING_KEY` and `HUB_CONFIG_SIGNING_KEY` sign the channels `logger.*`,
`errors.*`, `error-reports.*` and `config.*` instead of `HUB_SIGNING_KEY` (the sections of
`@leyyo/app-hub`, which the services check those areas with: there the public key of the pair).
So a key that leaks, or is rotated, is one area's; an area without one is signed with
`HUB_SIGNING_KEY` (playbook-t139, playbook-t140).

## The broker side

With `HOOK_BROKER_DRIVER=nats`, `rabbitmq` or `kafka` the server also works over a broker, through the two
halves `@leyyo/broker` gives a server: `brokerHookTransport` consumes `leyyo.{channel}` of every
event channel (`shared`, in the groups of `HOOK_BROKER_GROUP`) and publishes the queued commands
to `leyyo.{channel}`; `brokerHookReplier` answers the request channels on
`leyyo.{channel}.reply` with a `HookReply` of `@leyyo/core`. A refusal over the broker is what
`hookReplyTool.fail` of `@leyyo/core` makes of it: a 4xx Leyyo error as it is, any other failure
as a bare `InternalServerError` (the server logs the cause). The driver reads its
own keys (`BROKER_NATS_*`, `BROKER_RABBITMQ_*`, `BROKER_KAFKA_*`; `ly-nats`, `ly-rabbitmq` and
`ly-kafka` of the leyyo catalog). The channels are subscribed all at once: a Kafka consumer waits
seconds for its group to settle, and one after the other the channels (more than 40) would outlast the 10 s of
a ready hook (playbook-t142).

## Environment

| Key                                 | Default         | What it is                                                                                                          |
| ----------------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------- |
| `PRJ_CONTEXT_PATH`                  | `playbook-hook` | the prefix of every route                                                                                           |
| `PRJ_SUB_DOMAIN`                    |                 | the subdomain, when it has one                                                                                      |
| `PRJ_HOST`                          | `0.0.0.0`       | the address it listens on                                                                                           |
| `PORT` (or `SERVER_PORT`)           | `8040`          | the port it listens on; `.env.example` sets `7250`                                                                  |
| `IS_LOCAL`                          | `false`         | a developer machine: the routes may run open                                                                        |
| `HOOK_TOKENS`                       |                 | bearer tokens (secret)                                                                                              |
| `HOOK_API_KEYS`                     |                 | API keys (secret)                                                                                                   |
| `HOOK_OPERATOR_TOKENS`              |                 | bearer tokens of the operators, who queue commands (secret)                                                         |
| `HOOK_OPERATOR_API_KEYS`            |                 | API keys of the operators (secret)                                                                                  |
| `HUB_SIGNING_KEY`                   |                 | Ed25519 private key (PEM) commands are signed with (secret)                                                         |
| `HUB_<AREA>_SIGNING_KEY`            |                 | the key of one area (`LOGGER`, `ERRORS`, `ERROR_REPORTS`, `CONFIG`), instead of `HUB_SIGNING_KEY` (secret)          |
| `HUB_REPORT_KEY`                    |                 | HMAC key what services send up is checked with (secret)                                                             |
| `HOOK_RETENTION`                    | `1000`          | items kept per channel                                                                                              |
| `HOOK_MAX_POLL_ITEMS`               | `100`           | items given per poll                                                                                                |
| `HOOK_MAX_RELAY_CHANNELS`           | `100`           | channels kept that no module handles                                                                                |
| `HOOK_MAX_GROUPS`                   | `1000`          | shared-poll groups kept per channel                                                                                 |
| `HOOK_GROUP_IDLE_MS`                | `3600000`       | a group not polled this long is dropped                                                                             |
| `REGISTRY_DRAINED_POD_TTL_MS`       | `600000`        | a drained pod is forgotten after this                                                                               |
| `REGISTRY_SILENT_POD_TTL_MS`        | `900000`        | a pod not heard of this long is forgotten                                                                           |
| `REGISTRY_MAX_PODS`                 | `10000`         | scheduler pods kept over every service                                                                              |
| `REGISTRY_MAX_RUNS`                 | `1000`          | scheduler runs kept                                                                                                 |
| `REGISTRY_CLOSED_CONNECTION_TTL_MS` | `3600000`       | a closed connection is forgotten after this                                                                         |
| `REGISTRY_MAX_CONNECTIONS`          | `10000`         | connections kept                                                                                                    |
| `REGISTRY_MAX_ERROR_COUNTS`         | `10000`         | error counts kept, per service and name                                                                             |
| `REGISTRY_MAX_RULES`                | `1000`          | error rules and logger levels kept, each                                                                            |
| `REGISTRY_MAX_LOGGER_NAMES`         | `10000`         | declared logger names kept over every service                                                                       |
| `REGISTRY_PRUNE_INTERVAL_MS`        | `60000`         | how often the pruner runs                                                                                           |
| `HOOK_STORE_DRIVER`                 | `memory`        | where the state is kept: `memory`, or `postgres` (the system records; reads `SQL_POSTGRES_*`)                       |
| `HOOK_STORE_MEMORY_REASON`          | unset           | why memory is enough outside `development` and `test`; the start fails without it (or the option of `attachMemory`) |
| `HOOK_STORE_REFRESH_MS`             | `2000`          | how often a replica reads its modules again from a shared store                                                     |
| `HOOK_STORE_SCHEMA`                 | unset           | the PostgreSQL schema of the tables of `HOOK_STORE_DRIVER=postgres`, made when missing; `public` when unset         |
| `HOOK_BROKER_DRIVER`                | `none`          | `none`, `nats`, `rabbitmq` or `kafka`                                                                               |
| `HOOK_BROKER_GROUP`                 | `playbook-hook` | the first part of the server's consumer groups                                                                      |

Plus the keys of `@leyyo/app-infra` (`INFRA_*`), of `@leyyo/app-otel` (`OTEL_*`), of the log (`LOG_*`) and of `CommonConfig`
(`NODE_ENV`, ...); `leyyo config -w hook` lists them all.

## Point a service at it

A service attaches one transport to every area it reports; the same transport takes the
scheduler's commands:

```ts
import { HttpClient, httpHookTransport } from '@leyyo/http';
import { scheduler } from '@leyyo/scheduler';
import { sqls } from '@leyyo/sql';

const hooks = httpHookTransport(
  new HttpClient({
    baseUrl: hookConfig.baseUrl, // http://localhost:7250/playbook-hook, from a config section
    timeoutMs: 3000,
    shouldSendCorrelationId: false,
    headers: { 'Api-Key': hookConfig.apiKey },
  }),
  { pollMs: 5000 },
);
sqls.hook(hooks, { digestKey }); // the same digest key in every service
scheduler.hook(hooks);
```

Over a broker, attach `brokerHookTransport(brokers.get())` instead, with this server on the same
broker.

Every event names its service and pod itself, over every transport: the data-source events
(`SourceOpened`, `SourceClosed` of `@leyyo/core`) carry `service` and `pod`, and the server keys
a connection by them (an event without them is dropped as malformed); the scheduler's events carry
`service` (a run record names its pod, whose announcement gave the service). The service is the
application's package name without its scope (`systemInfo.serviceName`).
