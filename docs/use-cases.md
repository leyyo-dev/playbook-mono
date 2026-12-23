# Use cases

The reasons behind features, written down when they were decided, so the examples, the tutorials
and the getting-started guide (Phase 6 of leyyo/common-mono `todo.md`) can tell the story behind
each API. One section per feature: the situation, what NestJS does, what Leyyo offers, what it
brings and why it is shaped this way. This file covers `@leyyo/playbook-hook`, the reference server
of Leyyo's hooks (leyyo/common-mono `docs/hooks.md`).

## A central server that sees every service, pod and connection (2026-11-08)

**Situation.** A platform team runs forty services on Kubernetes. Someone asks: which pods talk to
the billing database right now, with which driver and options, and which services share the same
password? The answers are spread over deployment yamls, secret stores and the code of each
service. Nobody can see the running system as one picture.

**In NestJS.** Nothing. `@nestjs/terminus` tells whether one pod is healthy, Prometheus counts
things, but there is no protocol by which a module tells a central place what it opened and how
it is set up. A team builds a registry by hand in every service, or does without.

**What Leyyo offers.** Every Leyyo area reports its connections through a hook (`{area}.opened`,
`{area}.closed`, carrying `service` and `pod`), and `@leyyo/playbook-hook` is a server that takes
them. A service attaches one transport; the server lists the connections and the shared secrets:

```ts
import { HttpClient, httpHookTransport } from '@leyyo/http';
import { scheduler } from '@leyyo/scheduler';

const hooks = httpHookTransport(
  new HttpClient({ baseUrl: hookConfig.baseUrl, headers: { 'Api-Key': hookConfig.apiKey } }),
  { pollMs: 5000 },
);
scheduler.hook(hooks); // the other areas attach the same transport: sqls.hook(hooks, ...)
```

```text
GET  /playbook-hook/registry/sources/connections?limit=20&offset=0
POST /playbook-hook/registry/sources/connections/filter   (HttpFilterRequest)
GET  /playbook-hook/registry/sources/secrets              (every digest, isShared across services)
```

**What it brings.**

- One place that answers "who is connected to what, with which options", per service and pod.
- Secrets never leave in clear: a field marked `@Secret()` goes out as a digest, and equal digests
  show which services share a credential (`isShared`), so a leaked password's blast radius is one
  query away.
- Hooks never get in the way of the work: they run after it, are not awaited, and a failure is
  logged and dropped.

**Why it is shaped this way.** Hooks carry metadata, never measurements (no counts, no durations):
those are metrics, and sending them would make traffic grow with the work instead of with changes.

**playbook-u11**

## Operating schedulers of every service from one panel (2026-11-08)

**Situation.** Jobs run in many services. An operator wants to see every job and its last runs,
trigger one with a payload, pause it for a maintenance window, or stop every job of one service
during an incident, without a deploy and without opening a shell on a pod.

**In NestJS.** `@nestjs/schedule` gives `SchedulerRegistry`, which works only inside the process.
Remote control means writing an admin controller in each service, securing it, and calling every
pod by hand. bull-board shows BullMQ queues, not cron jobs.

**What Leyyo offers.** The scheduler module of the server keeps the services, pods, jobs and runs
that `@leyyo/scheduler` reports, and its API queues the scheduler's commands; every pod of the
target service picks them up through its transport:

```text
GET  /playbook-hook/registry/scheduler/jobs?limit=20&offset=0
POST /playbook-hook/registry/scheduler/jobs/nightly-report/trigger
     { "service": "billing", "payload": { "month": "2026-10" }, "isDryRun": true }
POST /playbook-hook/registry/scheduler/jobs/nightly-report/pause
     { "service": "billing", "reason": "db maintenance", "until": "2026-11-18T06:00:00Z" }
POST /playbook-hook/registry/scheduler/runs/:runId/cancel
POST /playbook-hook/registry/scheduler/stop-all   { "service": "billing", "reason": "incident" }
```

**What it brings.**

- One panel for the jobs of every service: history, pause and resume, enable and disable,
  schedule changes, cancel a run, dry runs.
- A command reaches every pod of the service, whether the pod polls over HTTP or consumes from a
  broker; no pod address is needed.
- Safe defaults: `stop-all` requires a `service` (422 without it), so one call never stops the
  whole platform; a trigger with no known target is refused (`SchedulerTargetUnknownError`)
  instead of running the job in every service that has it.

**Why it is shaped this way.** The target service is a field of the body, not a path segment, so
every command keeps one route; the one `DELETE` takes it as `?service=`, as Leyyo reads a
`DELETE`'s input.

**playbook-u12**

## Only the server may write commands; services may only report (2026-11-15)

**Situation.** Every service polls the command channels. If any service could post to
`scheduler.stop-all`, one compromised or buggy service could stop the jobs of all the others.

**In NestJS.** Not applicable: there is no such protocol. A hand-made one usually trusts whatever
reaches the internal network.

**What Leyyo offers.** A module reserves the channels it writes (`hookChannels.reserve`); a post
to one is refused with `HookChannelReservedError` (403) whoever sends it. Credentials are split:
services report with `HOOK_TOKENS` / `HOOK_API_KEYS`, and only operator credentials
(`HOOK_OPERATOR_TOKENS`, `HOOK_OPERATOR_API_KEYS`) pass the routes that queue commands
(`HookOperatorAuth`). With no credentials the routes are open only on a developer machine
(`IS_LOCAL=true`); anywhere else the start fails (`leyyo.playbook.hook.no-credentials`).

**What it brings.**

- A service token can never become a command; the panel is the only writer.
- No "open by accident" in production: missing credentials stop the start, not the first request.
- The audit finding (3, 5.1) that a post to a command channel was relayed to every service is
  closed by construction, not by a convention.

**playbook-u13**

## Signed commands and signed reports (decided 2026-11-15)

**Situation.** A command travels through a broker or a poll and is applied later by a pod. The pod
must know the command came from the hub and is not old; the hub must know a report came from a
real service.

**In NestJS.** Nothing built in; `@nestjs/microservices` carries messages without signatures. A
team adds HMAC by hand per transport.

**What Leyyo offers.** With `HUB_SIGNING_KEY` (an Ed25519 private key only the server holds) every
command and every answer is signed (`hubSigning.sign`); services hold only the public
`HUB_VERIFY_KEY`, which can check but never sign. With `HUB_REPORT_KEY`, an event or request
without a valid report signature is refused (`HookReportRefusedError`, 401). A service drops a
command older than `HUB_SIGNATURE_MAX_AGE_MS` (5 minutes).

```bash
openssl genpkey -algorithm ed25519 -out hub.pem   # HUB_SIGNING_KEY of the server (secret)
openssl pkey -in hub.pem -pubout                  # HUB_VERIFY_KEY of every service
openssl rand -base64 48                           # HUB_REPORT_KEY of the server and the services
```

**What it brings.**

- A stolen service secret cannot forge a command: the services never hold the signing key.
- A pod that polls late never applies an old command (replay window of 5 minutes).
- The same protection over HTTP and over a broker.

**playbook-u14**

## One contract over HTTP polls or a broker (2026-11-08)

**Situation.** Some services can reach the central server only over HTTP; others already share a
NATS or RabbitMQ cluster and should not poll. The server must serve both without two code paths.

**In NestJS.** `@nestjs/microservices` gives transports, but each handler is bound to one
transport's patterns, and HTTP polling with cursors and consumer groups is not one of them.

**What Leyyo offers.** The same routes for every area (`POST /leyyo/hooks/{channel}`,
`.../request`, `GET /leyyo/hooks/{channel}?mode=&group=&after=`), with broadcast and shared polls.
With `HOOK_BROKER_DRIVER=nats` or `rabbitmq` the server also consumes `leyyo.{channel}` and
answers requests on `leyyo.{channel}.reply`, through the two halves `@leyyo/broker` gives a
server, `brokerHookTransport` and `brokerHookReplier`. A service switches with one line:
`brokerHookTransport(brokers.get())` instead of `httpHookTransport(...)`.

**What it brings.**

- Shared polls: one item reaches one poll of a group (at most once); broadcast polls reach every
  pod, with no state kept per instance.
- Request/reply over both transports, with a refusal revived as its Leyyo error class on the
  client side.
- Modules never touch a route or a topic, so a new transport changes no module.

**playbook-u15**

## Areas plug in as modules on a plumbing that knows none (2026-11-08)

**Situation.** Today the server handles data sources and the scheduler; tomorrow entity search
documents and i18n texts. Each new area must not mean editing the routes or the broker code.

**In NestJS.** Modules exist, but a team would still write a controller and a consumer per area.

**What Leyyo offers.** `hookChannels` is the plumbing; a module registers its channels and writes
commands, nothing more:

```ts
hookChannels.onEvent('scheduler.started', (data, sender) => registry.run('started', data, sender));
hookChannels.onRequest('scheduler.jobs', (data) => registry.jobs(serviceOf(data)));
hookChannels.reserve('scheduler.stop-all');
await hookChannels.write('scheduler.trigger-job', command);
```

A channel no module handles is a relay between services (one sends, another polls); a poll never
creates one.

**What it brings.**

- A new area is a folder with one `register()`; routes, auth, signing and broker come for free.
- Wire data is checked field by field; a malformed event is dropped with a warning, never trusted
  from its type.

**playbook-u16**

## Bounded memory, with every drop counted (2026-11-08)

**Situation.** Pod names change on every deployment. A registry keyed by pod grows forever unless
something forgets old pods, and a silent drop hides problems.

**In NestJS.** Not applicable; a hand-made registry usually forgets this until it runs out of
memory.

**What Leyyo offers.** Everything the server keeps is bounded by count or age, each with a key:
items per channel (`HOOK_RETENTION`), relay channels, poll groups (`HOOK_MAX_GROUPS`,
`HOOK_GROUP_IDLE_MS`), drained and silent pods (`REGISTRY_DRAINED_POD_TTL_MS`,
`REGISTRY_SILENT_POD_TTL_MS`), runs and connections. `RegistryPruner` prunes on a timer and every
read prunes too; what is dropped is logged and counted (`dropped` of `hookChannels`,
`schedulerRegistry`, `sourceRegistry`).

**What it brings.**

- Safe to run for months through many deployments.
- A dropped group or a restarted server reads again from the oldest item kept: an item may come
  twice, never be skipped.

**Why it is shaped this way.** It is a reference of the contract, not a product: everything is in
memory, and one process serves everything. Persistence is planned (below).

**playbook-u17**

## Modules for entity search documents and i18n texts (planned, todo [1])

Planned: two more modules on `hookChannels`. The entity module takes the search documents of
leyyo/entity-mono, which are sent with `deliver` instead of `emit` (the sender waits and retries,
so they are never lost); the i18n module takes the texts of the services. Left for the end of the
leyyo work.

**playbook-u18**

## Persistence and replicas (planned, todo [3])

Planned: keep the registry and the channels in a store and share the shared-poll cursors between
replicas, so a restart forgets nothing and the server can run as more than one pod. Today a
restart forgets every connection, job, run and queued command.

**playbook-u19**

## Kafka as the hook broker (2026-12-18)

**Situation.** The services of a company already send their events over Kafka; the hook server
should take their reports there too instead of asking for NATS or RabbitMQ.

**In NestJS.** A Kafka microservice (`Transport.KAFKA`) is started next to the HTTP one, with its
own consumer setup; each `@EventPattern` joins the same group, and the start waits for nothing.

**What Leyyo offers.** `HOOK_BROKER_DRIVER=kafka` attaches `BrokerKafka` of `@leyyo/broker-kafka`
with its `BROKER_KAFKA_*` keys, loaded only then. The broker side subscribes to every channel at
once, so the group joins of Kafka, seconds each, end within the ready hook; a subscription that
fails fails the start and the ones already made are stopped.

**playbook-u20** playbook-t142

## Tracing the playbook services (2026-12-18)

**Situation.** An example service should show what a real one sends to a tracing backend: a span
per call, continued across services, with the libraries below it.

**In NestJS.** The OpenTelemetry SDK is set up by hand in a `tracing.ts` loaded before the
application (`--require` or `--import`), with the instrumentations chosen one by one; the span
names and attributes are those of the instrumentations, not of the application's handlers.

**What Leyyo offers.** Both playbook services start with `--import @leyyo/app-otel/register`
(their `dev` and `start` scripts) and import `@leyyo/app-otel` in `src/main.ts`. `OtelHost` joins
the lifecycle like any injectable: every handler call is a span named after its handler or route,
with the attribute names the log lines use, and the OTLP endpoint comes from the `OTEL_*` keys of
the specification. A missing Collector fails no start; the stop warns once that the spans were not
flushed.

**playbook-u21** playbook-t141

## The orders example shows DI and the test kit (2026-11-19)

**Situation.** A service's store is reached by its controller, and its tests replace the store
with a fake, or run a handler without a server, without undoing every singleton by hand.

**In NestJS.** The store is a provider in a module, injected through the constructor; a test builds
`Test.createTestingModule(...)`, replaces it with `overrideProvider(OrderStore).useValue(fake)`,
and starts the application (supertest) to reach the routes.

**What Leyyo offers.** `OrderStore` of `@leyyo/playbook-orders` is an `@Injectable()`, and the controller takes
it with `@Inject(OrderStore) private accessor _store!: OrderStore`, resolved at its first read. The
tests use `vitestKit.useTestApp({ config, http, overrides })` of `@leyyo/test`: config only from
the values given, the in-memory server of the kit (`app.inject`), and
`overrides: [{ key: OrderStore, provider: { useValue: store } }]` for a fake store that serves the
orders of `veloFactories.orders` (`test/fake-store.test.ts`). `app.call(OrdersController, 'one',
input)` runs the handler through its checks, validation and output whitelist without a server.

**What it brings.** No port, no `startOnFreePort` and no list of seven resets: stopping the test
application runs every reset registered in `testResets`. The override reads like Nest's, and the
same file shows a call with and without the `Api-Key` the check reads.

**playbook-u22**

## The hook server survives a restart (2026-12-23)

**Situation.** An operator turned the checkout routes off for a migration and set `debug` on one
class of the billing service. The hook server is deployed again an hour later. A billing pod that
starts after that asks for its levels and its maintenances; a command queued for a pod that polls
every few seconds was not read yet. With everything in memory the new process answers "nothing",
the pod opens the routes in the middle of the migration, and the queued command is gone.

**In NestJS.** There is no such server to compare; a team that builds one writes its own tables
for the queued commands and the settings, and decides per feature what is stored.

**What Leyyo offers.** The server keeps its state in two stores behind contracts, attached by the
application as every Leyyo area does (leyyo/common-mono `docs/stores.md`): memory for one process
and for tests, the system records of `@leyyo/record` for anything that must stay.

```ts
HookStoreRecords.create().configure({ store: 'main' }).attach();
// or, by config: HOOK_STORE_DRIVER=postgres with the SQL_POSTGRES_* keys
```

The items of the channels and the cursors of the shared-poll groups are records; each module
writes what it changes through to the registry store and builds its copy from it at the start.

**What it brings.** After a restart the pods get the same maintenances, levels and rules, the
versions of new commands go on above the old ones, the queued commands are still on their
channels, and the panel still lists the pods, runs and connections. Memory stays the default on a
developer machine (`development`, `test`); anywhere else it must be chosen with a reason
(`HOOK_STORE_MEMORY_REASON`, or `memory: { reason }` of `hookStores.attachMemory`), so
nobody runs a server in production that forgets its maintenances without having decided so.

**Why it is shaped this way.** The modules answer hot reads (the rule of every raised error) from
their own maps, so the maps stay and the store is written through and loaded from, instead of
every read going to the database. The error counts are statistics since the start and are not
stored.

**playbook-u157** playbook-t144, playbook-t153, playbook-t154, playbook-t156

## Replicas of the hook server hand each command to one pod (2026-12-23)

**Situation.** The hook server runs as two replicas behind a load balancer. Three pods of the
billing service poll `scheduler.trigger-job` as one group (`mode=shared`): a trigger must run
once. The polls land on either replica. If each replica kept the group's cursor itself, both would
hand the same trigger out, and a job would run twice; if they shared it carelessly (read, then
write), two polls at the same moment would still both get it, or a cursor would jump over an item
that another replica was just writing.

**In NestJS.** Nothing comparable; a team would reach for a broker's consumer groups, which is
what the broker transport of the hooks is for. The HTTP transport exists for services without a
broker, and it needs the same promise.

**What Leyyo offers.** On the records store the replicas share one sequence per channel and one
cursor per group, with two atomic steps built from what every record store has
(`insertIfAbsent` and writes by revision):

- an item of number `n` is the record of the key `(channel, n)`; a writer inserts at the first
  free number, so `n` exists only once `n - 1` does and a read never passes an item that is still
  to come;
- a shared poll reads the cursor with its revision and writes the new cursor at that revision
  before it answers; the replica that loses reads again.

**What it brings.** Each item reaches one poll of the group, whichever replica answers, and none
is passed over; a relay channel between two services keeps its order across replicas. What the
operators set is read from the store before a pod is answered, so both replicas answer alike.

**Why it is shaped this way.** A counter record plus item records is the obvious design and is
wrong: between the counter and the item a reader passes the missing number. Making the item's own
key the claim removes that moment. The pods, runs and connections of the registries are exact
between replicas too, in their own way (the next use case).

**playbook-u158** playbook-t145, playbook-t146, playbook-t150, playbook-t155

## Two replicas of the hook server tell one story about a pod (2026-12-23)

**Situation.** The hook server runs as two replicas behind one address. A billing pod announces
its jobs; the request lands on replica A. Two seconds later its first heartbeat lands on replica
B, then the start of a run. B has not read the store since the announcement. If each replica
wrote the pod as its own copy knows it, B would write a pod that never announced (no
`announcedAt`), file the run under the service `unknown`, and a `closed` event of a connection
that A saw open would be dropped by B as "never opened". With both replicas dropping the oldest
pods over the bound from their own copies, the panel would show fewer pods than the bound allows,
and a different set after every refresh.

**In NestJS.** Nothing comparable ships; a team that scales such a registry out moves the state
to a database and usually writes whole rows from each instance (the last write wins), or puts a
lock around every event.

**What Leyyo offers.** The registry store of the server has one more step, built on `modify` of
`@leyyo/record` (a read and a write at the revision read, again on a lost race):

```ts
await store.modify('scheduler-pod', pod, (current) => ({
  ...current, // what the announcement told, whichever replica took it
  lastBeatAt: at,
}));
```

Every event of a scheduler, a connection or a logger declaration changes its entity that way, and
the replica's copy takes what the store holds afterwards. The bounds are counted in the store and
the oldest entries are removed only while they are still as they were listed; a prune forgets a
pod only while it is still aged out in the store.

**What it brings.** Whichever replica takes an event, the result is the one a single server
would have reached: the pod keeps its announcement, the run has its service, a finished run is
not set back to running by a late progress event, and the store keeps exactly the bound. An
event is answered only once its change is in the store, so a transport that got no answer sends
it again.

**Why it is shaped this way.** The reads stay on the copy (the panel lists thousands of pods; a
prune walks all of them), only the writes moved: a copy may be behind, but nothing is ever
written from it. A service and its pods are separate entries, so a service is removed only at
the stamp it was read with, and an announcement stamps it again after its pod is written; that
closes the one race two entries leave open, without a lock and without putting every pod of a
service into one contended record. The error counts stay per replica on purpose: a shared count
is a contended write per raised error, at its worst during an incident (`docs/design.md`, 4.4).

**playbook-u170** playbook-t160, playbook-t161, playbook-t162, playbook-t163, playbook-t164,
playbook-t165, playbook-t166, playbook-t167, playbook-t168, playbook-t169
