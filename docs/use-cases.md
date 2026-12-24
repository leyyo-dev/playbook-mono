# Use cases

The reasons behind features, written down when they were decided, so the examples, the tutorials
and the getting-started guide (Phase 6 of leyyo/common-mono `todo.md`) can tell the story behind
each API. One section per feature: the situation, what NestJS does, what Leyyo offers, what it
brings and why it is shaped this way. This file covers `@leyyo/playbook-hook`, a sample receiver
of Leyyo's hooks (leyyo/common-mono `docs/hooks.md`).

## Only the server may write commands; services may only report (2026-11-15)

**Situation.** Every service polls the command channels. If any service could post to
`scheduler.stop-all`, one compromised or buggy service could stop the jobs of all the others.

**In NestJS.** Not applicable: there is no such protocol. A hand-made one usually trusts whatever
reaches the internal network.

**What Leyyo offers.** The code of an area reserves the channels it writes (`hookChannels.reserve`); a post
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

**playbook-u14**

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
