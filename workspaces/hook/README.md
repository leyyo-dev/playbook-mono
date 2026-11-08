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

| Module      | Folder           | What it does                                                                                 |
| ----------- | ---------------- | -------------------------------------------------------------------------------------------- |
| plumbing    | `src/hooks/`     | the routes of `/leyyo/hooks`, channels and polls (shared, broadcast), requests, auth, broker |
| data source | `src/sources/`   | the connections of every service (`{area}.opened`, `{area}.closed`), the secrets they share  |
| scheduler   | `src/scheduler/` | the services, pods, jobs and runs of the schedulers, and the commands queued for them        |
| entity      | (later)          | the search documents of leyyo/entity-mono                                                    |
| i18n        | (later)          | the texts of the services                                                                    |

A module registers on the plumbing with `hookChannels.onEvent(channel, handler)` and
`hookChannels.onRequest(channel, handler)`, and queues commands with
`hookChannels.write(channel, data)`; it never touches a route or a topic.

**Everything is kept in memory.** This is a reference of the contract, not a product: a restart
forgets every connection, job, run and queued command, each channel keeps its newest
`HOOK_RETENTION` items, and one process serves everything (no state shared between replicas).

## Run it

```bash
cp workspaces/hook/.env.example workspaces/hook/.env   # then adjust
leyyo start -w hook                                     # from the sources, watching them
# or: npm run build -w workspaces/hook && npm start -w workspaces/hook
```

It listens on port **7250** under the context path `playbook-hook`:
`http://localhost:7250/playbook-hook/...`. Health and metrics are those of `@leyyo/app-infra`,
under `/playbook-hook/infra/`.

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
  before answering, so each item reaches one poll of the group (at most once); polls are served
  one after the other. A group seen the first time starts at the oldest item kept, as a first
  broadcast poll does. `instance` is only for bookkeeping.
- Without a `mode` (an older transport): a poll with a `group` is `shared`, one without reads by
  its `after`.

Requests answered now: `sources.connections` (`{ service?, area? }`, the connections) and
`scheduler.jobs` (`{ service? }`, the jobs). A refusal is the status and public body of the Leyyo
error, which the HTTP client revives as its class; a channel no module answers is refused with
`HookChannelUnknownError` (404).

The application's own API, not under `/leyyo/`:

| Route                                                                           | What it does                                                   |
| ------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| `GET /registry/sources/connections?service=&area=&limit=&offset=`               | the connections by service, area and name                      |
| `GET /registry/sources/secrets`                                                 | every secret digest with its users; `isShared` across services |
| `GET /registry/scheduler/services`                                              | the services: version, pods (last beat, drained), jobs         |
| `GET /registry/scheduler/jobs?service=`                                         | the jobs with their control (pause, switch, stop)              |
| `GET /registry/scheduler/runs?service=&job=&limit=&offset=`                     | the runs, newest first                                         |
| `POST /registry/scheduler/jobs/:job/trigger` (`payload?`, `isDryRun?`, `by?`)   | queues `scheduler.trigger-job` (202 `{ channel, queuedAt }`)   |
| `POST /registry/scheduler/jobs/:job/pause` (`reason`, `from?`, `until?`, `by?`) | queues `scheduler.pause-job`                                   |
| `POST /registry/scheduler/jobs/:job/resume`, `/enable`, `/disable`              | queue `scheduler.resume-job`, `enable-job`, `disable-job`      |
| `POST /registry/scheduler/jobs/:job/changes`, `DELETE .../changes/:changeId`    | queue `scheduler.schedule-change`, `unschedule-change`         |
| `POST /registry/scheduler/runs/:runId/cancel`, `/clear`                         | queue `scheduler.cancel-run`, `clear-run`                      |
| `POST /registry/scheduler/stop-all`, `/start-all`                               | queue `scheduler.stop-all`, `start-all`                        |

Lists answer `{ items, pagination }`. A queued command is kept on its channel for the polls and,
with a broker, published to `leyyo.{channel}`; it runs when a scheduler consumes it.

### Why its FQNs start with `leyyo.`

`/leyyo/` is Leyyo's: `@leyyo/server` refuses a route there unless its controller's FQN starts
with `leyyo.` (`leyyo.server.reserved-path`), so an application never takes a path of Leyyo's
contracts. This application is the other side of one of them, so the whole application is in
Leyyo's scope: every FQN of it is under `leyyo.playbook.hook`, and its controller
`leyyo.playbook.hook.hooks.HooksController` serves `/leyyo/hooks` through the server's normal
owner check; nothing is bypassed. Every playbook application uses the scope
`leyyo.playbook.<name>`. A server of hooks of your own needs the same: an FQN under `leyyo.` for
the controller of `/leyyo/hooks`, as an implementation of Leyyo's contract.

## Authentication

| Key             | Accepts                                        |
| --------------- | ---------------------------------------------- |
| `HOOK_TOKENS`   | `Authorization: Bearer <token>`, `;`-separated |
| `HOOK_API_KEYS` | `Api-Key: <key>`, `;`-separated                |

Both are secrets. With neither set, **every route is open: for development only**. Every route
of the application is checked, the registry API too (it shows digests and queues commands).

## The broker side

With `HOOK_BROKER_DRIVER=nats` or `rabbitmq` the server also works over a broker, through the two
halves `@leyyo/broker` gives a server: `brokerHookTransport` consumes `leyyo.{channel}` of every
event channel (`shared`, in the groups of `HOOK_BROKER_GROUP`) and publishes the queued commands
to `leyyo.{channel}`; `brokerHookReplier` answers the request channels on
`leyyo.{channel}.reply` with a `HookReply` of `@leyyo/core`. A refusal over the broker is a 4xx
Leyyo error as it is; any other failure goes as a bare `InternalServerError`. The driver reads its
own keys (`BROKER_NATS_*`, `BROKER_RABBITMQ_*`; `my-nats` and `my-rabbitmq` of the Docker
catalog).

## Environment

| Key                   | Default         | What it is                                     |
| --------------------- | --------------- | ---------------------------------------------- |
| `PRJ_CONTEXT_PATH`    | `playbook-hook` | the prefix of every route                      |
| `PRJ_SUB_DOMAIN`      |                 | the subdomain, when it has one                 |
| `PRJ_HOST`            | `0.0.0.0`       | the address it listens on                      |
| `PRJ_PORT`            | `7250`          | the port it listens on                         |
| `HOOK_TOKENS`         |                 | bearer tokens (secret)                         |
| `HOOK_API_KEYS`       |                 | API keys (secret)                              |
| `HOOK_RETENTION`      | `1000`          | items kept per channel                         |
| `HOOK_MAX_POLL_ITEMS` | `100`           | items given per poll                           |
| `HOOK_BROKER_DRIVER`  | `none`          | `none`, `nats` or `rabbitmq`                   |
| `HOOK_BROKER_GROUP`   | `playbook-hook` | the first part of the server's consumer groups |

Plus the keys of `@leyyo/app-infra` (`INFRA_*`), of the log (`LOG_*`) and of `CommonConfig`
(`NODE_ENV`, ...); `leyyo config -w hook` lists them all.

## Point a service at it

A service attaches one transport to every area it reports; the same transport takes the
scheduler's commands:

```ts
import { systemInfo } from '@leyyo/core';
import { HttpClient, httpHookTransport } from '@leyyo/http';
import { scheduler } from '@leyyo/scheduler';
import { sqls } from '@leyyo/sql';

const hooks = httpHookTransport(
  new HttpClient({
    baseUrl: hookConfig.baseUrl, // http://localhost:7250/playbook-hook, from a config section
    timeoutMs: 3000,
    shouldSendCorrelationId: false,
    headers: { 'Api-Key': hookConfig.apiKey, 'Hook-Service': systemInfo.serviceName },
  }),
  { pollMs: 5000 },
);
sqls.hook(hooks, { digestKey }); // the same digest key in every service
scheduler.hook(hooks);
```

Over a broker, attach `brokerHookTransport(brokers.get())` instead, with this server on the same
broker.

`Hook-Service` is this server's own header, not part of the contract: the events of data sources
(`SourceOpened`, `SourceClosed`) do not name their service, so a sender names itself with it.
Without it, and always over the broker, its connections are listed under `unknown`. The
scheduler's events name their service themselves.
