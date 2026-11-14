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

| Module      | Folder           | What it does                                                                                  |
| ----------- | ---------------- | --------------------------------------------------------------------------------------------- |
| plumbing    | `src/hooks/`     | the routes of `/leyyo/hooks`, channels and polls (shared, broadcast), requests, auth, broker  |
| data source | `src/sources/`   | the connections of every service and pod (`{area}.opened`, `.closed`), the secrets they share |
| scheduler   | `src/scheduler/` | the services, pods, jobs and runs of the schedulers, and the commands queued for them         |
| entity      | (later)          | the search documents of leyyo/entity-mono                                                     |
| i18n        | (later)          | the texts of the services                                                                     |

A module registers on the plumbing with `hookChannels.onEvent(channel, handler)` and
`hookChannels.onRequest(channel, handler)`, and queues commands with
`hookChannels.write(channel, data)`; it never touches a route or a topic.

The scheduler module takes the command channels (`SCHEDULER_COMMAND_CHANNELS`) and the command
types from `@leyyo/scheduler`. Importing the package starts no scheduler here: without a job and a
timing provider (`scheduler.isConfigured`) its host starts nothing (no store, timer, heartbeat or
command channel).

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

| Route                                                                           | What it does                                                           |
| ------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `GET /registry/sources/connections?service=&area=&limit=&offset=`               | the connections by service, pod, area and name                         |
| `GET /registry/sources/secrets`                                                 | every secret digest with its users; `isShared` across services         |
| `GET /registry/scheduler/services`                                              | the services: version, pods (last beat, drained), jobs                 |
| `GET /registry/scheduler/jobs?service=`                                         | the jobs with their control (pause, switch, stop)                      |
| `GET /registry/scheduler/runs?service=&job=&limit=&offset=`                     | the runs, newest first                                                 |
| `POST /registry/scheduler/jobs/:job/trigger` (`payload?`, `isDryRun?`, `by?`)   | queues `scheduler.trigger-job` (202 `{ channel, service?, queuedAt }`) |
| `POST /registry/scheduler/jobs/:job/pause` (`reason`, `from?`, `until?`, `by?`) | queues `scheduler.pause-job`                                           |
| `POST /registry/scheduler/jobs/:job/resume`, `/enable`, `/disable`              | queue `scheduler.resume-job`, `enable-job`, `disable-job`              |
| `POST /registry/scheduler/jobs/:job/changes`, `DELETE .../changes/:changeId`    | queue `scheduler.schedule-change`, `unschedule-change`                 |
| `POST /registry/scheduler/runs/:runId/cancel`, `/clear`                         | queue `scheduler.cancel-run`, `clear-run`                              |
| `POST /registry/scheduler/stop-all`, `/start-all` (`service`, `reason?`, `by?`) | queue `scheduler.stop-all`, `start-all` for one service                |

Lists answer `{ items, pagination }`. A queued command is kept on its channel for the polls and,
with a broker, published to `leyyo.{channel}`; it runs when a scheduler consumes it.

### The target service of a command

Every command endpoint takes the service that runs the command as the field `service`
(`SchedulerCommandTarget` of `@leyyo/scheduler`), in the body like the command's other fields;
the one `DELETE` (`.../changes/:changeId`) takes it in the query, `?service=`, as Leyyo reads the
input of a `DELETE`. The queued command carries it, and a scheduler of another service skips it.
The body was chosen over the path so every command keeps one route, with the target as one more
field of the command it fills.

- `stop-all` and `start-all` **require** it (422 without it): one call never stops every service.
  To stop them all, call it once per service of `GET /registry/scheduler/services`.
- A job command without it goes to the only known service that declares the job; a run command to
  the service of the known run. When the server knows no such service (it was restarted, or
  several services declare the job), the command goes out without a target and reaches every
  service, which skip the jobs and runs they do not have. The answer's `service` tells which.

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

| Key             | Accepts                                        |
| --------------- | ---------------------------------------------- |
| `HOOK_TOKENS`   | `Authorization: Bearer <token>`, `;`-separated |
| `HOOK_API_KEYS` | `Api-Key: <key>`, `;`-separated                |

Both are secrets. With neither set, **every route is open only on a developer machine
(`IS_LOCAL=true`)**; anywhere else the start fails with `leyyo.playbook.hook.no-credentials`, and
a route reached without a start answers 401. Every route of the application is checked, the
registry API too (it shows digests and queues commands).

## The broker side

With `HOOK_BROKER_DRIVER=nats` or `rabbitmq` the server also works over a broker, through the two
halves `@leyyo/broker` gives a server: `brokerHookTransport` consumes `leyyo.{channel}` of every
event channel (`shared`, in the groups of `HOOK_BROKER_GROUP`) and publishes the queued commands
to `leyyo.{channel}`; `brokerHookReplier` answers the request channels on
`leyyo.{channel}.reply` with a `HookReply` of `@leyyo/core`. A refusal over the broker is what
`hookReplyTool.fail` of `@leyyo/core` makes of it: a 4xx Leyyo error as it is, any other failure
as a bare `InternalServerError` (the server logs the cause). The driver reads its
own keys (`BROKER_NATS_*`, `BROKER_RABBITMQ_*`; `my-nats` and `my-rabbitmq` of the Docker
catalog).

## Environment

| Key                   | Default         | What it is                                     |
| --------------------- | --------------- | ---------------------------------------------- |
| `PRJ_CONTEXT_PATH`    | `playbook-hook` | the prefix of every route                      |
| `PRJ_SUB_DOMAIN`      |                 | the subdomain, when it has one                 |
| `PRJ_HOST`            | `0.0.0.0`       | the address it listens on                      |
| `PRJ_PORT`            | `7250`          | the port it listens on                         |
| `IS_LOCAL`            | `false`         | a developer machine: the routes may run open   |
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
