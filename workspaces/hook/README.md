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

A sample receiver of Leyyo's hooks: the other side of the HTTP hook transport
(leyyo/common-mono `docs/hooks.md`, sections 3 and 3.1). A Leyyo library tells a server like this
what its instances do (a connection opened, a job ran) and takes commands back (run a job now).
Read it to write the server of your own product.

It is an example, not a product: it hears one area, the scheduler, logs what it hears and sends
one command. Keeping the events, showing them on a panel, alerts, rules and several replicas are
the work of the server you build (decided by the user, 2026-12-24).

| Part               | File                                         | What it shows                                                                       |
| ------------------ | -------------------------------------------- | ----------------------------------------------------------------------------------- |
| the routes         | `src/hooks/hooks.controller.ts`              | the three routes of `/leyyo/hooks`, the same for every area                         |
| the channels       | `src/hooks/hook-channels.ts`                 | events to handlers, requests to answers, commands to polls; signatures              |
| what is kept       | `src/hooks/channel-log.ts`                   | the items of each channel and the cursors of the shared polls, in memory, bounded   |
| who may call       | `src/hooks/hook-auth.ts`                     | services report, only operators command                                             |
| one area           | `src/scheduler/scheduler-receiver.ts`        | the scheduler's events in the log, its command channels reserved, `trigger-job` out |
| a route of a panel | `src/scheduler/scheduler-jobs.controller.ts` | an operator runs a job of a service                                                 |

## Run it

```bash
cp workspaces/hook/.env.example workspaces/hook/.env   # then adjust
leyyo start -w hook                                     # from the sources, watching them
# or: npm run build -w workspaces/hook && npm start -w workspaces/hook
```

It listens on port **7250** (`PORT` of `.env.example`; the server's 8040 without it) under the
context path `playbook-hook`: `http://localhost:7250/playbook-hook/...`. Health and metrics are
those of `@leyyo/app-infra`, under `/playbook-hook/infra/`; the traces are those of
`@leyyo/app-otel` (`OTEL_SDK_DISABLED=true` without a Collector).

## Point a service at it

```ts
import { HttpClient, httpHookTransport } from '@leyyo/http';
import { scheduler } from '@leyyo/scheduler';

const hooks = httpHookTransport(
  new HttpClient({
    baseUrl: hookConfig.baseUrl, // http://localhost:7250/playbook-hook, from a config section
    timeoutMs: 3000,
    shouldSendCorrelationId: false,
    headers: { 'Api-Key': hookConfig.apiKey },
  }),
  { pollMs: 5000 },
);
scheduler.hook(hooks);
```

The same transport serves every area (`sqls.hook(hooks, { digestKey })`, ...). An event of an area
the server has no handler for is kept on its channel, where another service may poll it.

## Add an area

```ts
hookChannels.onEvent('sql.opened', (data) => connections.opened(data)); // hears an event
hookChannels.onRequest('logger.levels', (data) => levels.stateOf(data)); // answers a pod that starts
hookChannels.reserve('logger.levels-changed'); // no service may post the command
await hookChannels.write('logger.levels-changed', { version, levels }); // sends it
```

What a service sends is wire data: check every field before use, and keep what you keep bounded by
count or age, since pod names change on every deployment.

## Routes

| Route                                                      | What it does                                                         |
| ---------------------------------------------------------- | -------------------------------------------------------------------- |
| `POST /leyyo/hooks/{channel}`                              | takes an event (204): keeps it on the channel, hands it to handlers  |
| `POST /leyyo/hooks/{channel}/request`                      | answers a request (200, the answer is the body); 404 without handler |
| `GET /leyyo/hooks/{channel}?mode=&group=&instance=&after=` | the poll, `{ items, cursor? }` (`HookPollResponse` of `@leyyo/http`) |
| `POST /scheduler/jobs/{job}/trigger` (`service`, `by?`)    | sends `scheduler.trigger-job` (202); operators only                  |

- `{channel}` is `{area}.{event}` in kebab-case; anything else is a 400.
- `mode=broadcast`: the items after `after` (all the kept ones without it) and the next `cursor`;
  nothing is kept per instance (playbook-t66).
- `mode=shared`: the server keeps one cursor per channel and `group` and moves it past the items
  before answering, so each item reaches one poll of the group (at most once; playbook-t68).
- A group or a channel the server forgot (a restart, a bound) reads again from the oldest item
  kept: an item may come twice, never be skipped (playbook-t35, playbook-t37).

The controller extends `HookServerApi` of `@leyyo/http`, the contract of these routes, so it keeps an
FQN of the application's own namespace (`velo.panel.HooksController`). `@leyyo/server` serves a path
under `/leyyo/` only for Leyyo's own controllers and for the routes of such a contract; any other is
refused (`leyyo.http.reserved-path`).

## Security

- **Services report, operators command.** `HOOK_TOKENS` (bearer) and `HOOK_API_KEYS` (`Api-Key`)
  are what the services send their events with; every service holds one, so they never send a
  command (playbook-t75). Only `HOOK_OPERATOR_TOKENS` and `HOOK_OPERATOR_API_KEYS` do.
- **Never open by accident.** With no credentials the routes are open only on a developer machine
  (`IS_LOCAL=true`); anywhere else the start fails with `leyyo.playbook.hook.no-credentials`.
- **Command channels are reserved.** A post to one is refused with `HookChannelReservedError`
  (403), whoever sends it, so no service slips a command to the others (playbook-t76).
- **Signatures.** With `HUB_SIGNING_KEY`, an Ed25519 private key only this server holds, every
  command and every answer is signed; the services check them with the public `HUB_VERIFY_KEY`
  and drop one older than `HUB_SIGNATURE_MAX_AGE_MS`, 5 minutes (playbook-t58, playbook-t134).
  With `HUB_REPORT_KEY`, an event or a request without a valid report signature is refused
  (`HookReportRefusedError`, 401; playbook-t59).

```bash
openssl genpkey -algorithm ed25519 -out hub.pem   # HUB_SIGNING_KEY of the server (secret)
openssl pkey -in hub.pem -pubout                  # HUB_VERIFY_KEY of every service
openssl rand -base64 48                           # HUB_REPORT_KEY of the server and the services
```

## Memory

The channels live in the memory of one process: a restart loses the events, the commands and the
cursors, and a second replica sees none of them. That is free in `development` and `test`;
anywhere else the start fails with `leyyo.playbook.hook.memory-refused` unless
`HOOK_MEMORY_REASON='one pod, a demo'` says why it is enough (playbook-t182). A server with replicas
keeps the channels in a database: one sequence per channel without holes, and a group's cursor
moved atomically past the items before the answer.

## Environment

| Key                       | Default         | What it is                                                                               |
| ------------------------- | --------------- | ---------------------------------------------------------------------------------------- |
| `PRJ_CONTEXT_PATH`        | `playbook-hook` | the prefix of every route                                                                |
| `PRJ_SUB_DOMAIN`          |                 | the subdomain, when it has one                                                           |
| `PRJ_HOST`                | `0.0.0.0`       | the address it listens on                                                                |
| `PORT` (or `SERVER_PORT`) | `8040`          | the port it listens on; `.env.example` sets `7250`                                       |
| `IS_LOCAL`                | `false`         | a developer machine: the routes may run open                                             |
| `HOOK_TOKENS`             |                 | bearer tokens of the services, `;`-separated (secret)                                    |
| `HOOK_API_KEYS`           |                 | API keys of the services (secret)                                                        |
| `HOOK_OPERATOR_TOKENS`    |                 | bearer tokens of the operators, who send commands (secret)                               |
| `HOOK_OPERATOR_API_KEYS`  |                 | API keys of the operators (secret)                                                       |
| `HUB_SIGNING_KEY`         |                 | Ed25519 private key (PEM) commands are signed with (secret)                              |
| `HUB_REPORT_KEY`          |                 | HMAC key what services send up is checked with (secret)                                  |
| `HOOK_RETENTION`          | `1000`          | items kept per channel                                                                   |
| `HOOK_MAX_POLL_ITEMS`     | `100`           | items given per poll                                                                     |
| `HOOK_MAX_RELAY_CHANNELS` | `100`           | channels kept that have no handler here; the least recently written one is dropped first |
| `HOOK_MAX_GROUPS`         | `1000`          | shared-poll groups kept per channel                                                      |
| `HOOK_GROUP_IDLE_MS`      | `3600000`       | a group not polled this long is dropped                                                  |
| `HOOK_MEMORY_REASON`      |                 | why channels in memory are enough outside `development` and `test`                       |

Plus the keys of `@leyyo/app-infra` (`INFRA_*`), `@leyyo/app-otel` (`OTEL_*`), the log (`LOG_*`) and
`CommonConfig` (`NODE_ENV`, ...); `leyyo config -w hook` lists them all.
