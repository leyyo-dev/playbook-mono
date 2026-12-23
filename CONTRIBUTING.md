# Contributing

A Leyyo monorepo (the leyyo `mon` rules) of example applications. Each application lives in
`workspaces/<role>` as `@leyyo/playbook-<role>` (`x-bare-app` + `x-mr-child`); the root
`workspaces` field lists them. They version on their own and are never published: every workspace is
`"private": true` and has no publish script. The developer tools (bump, commit, banner, generate,
start) come from the global leyyo CLI (`npm i -g @leyyo/cli-runner`); nothing a CI runs needs it.

## Dependencies

- `@leyyo/*` packages come from the registry, in the `dependencies` of the application that uses
  them; the root has only the shared dev tooling.
- Inside this repository packages resolve to their source through the `@leyyo/playbook-mono`
  condition (tsconfig `customConditions`, Vitest `resolve.conditions`), in builds to `dist/`.

## Code

English, JSDoc on every export, `.ts` extensions in relative imports, `import type`, full
strictness, no `any`, standard TC39 decorators, `@leyyo/core` imported first. FQNs come from each
application's `src/namespace.ts` (`FQN.of('X')`): the applications use the scope
`leyyo.playbook.<role>` (`leyyo.playbook.hook`), so they may serve Leyyo's own contracts under
`/leyyo/` where they are their other side.

An application is built as modules: what it shares (its plumbing) knows no module, and each module
registers on it. Config goes through `@Config` sections in `src/config/` (the leyyo `env` rule),
with every key in the workspace's `.env.example`; local ports come from the free range of the
Docker catalog.

State that must outlive the process goes through a store contract attached by the application
(`docs/design.md`; `hookStores` of the hook server): a memory implementation for one process and
the tests, one on the system records of `@leyyo/record` for replicas. A module never opens a
database of its own. What several replicas may change at once is changed in the store with an
atomic step (`HookRegistryStore.modify`), never written from a copy; its tests run two replicas
of the module (`$testReplica`) on one memory record store.

## Tests

- Vitest; tests live in each workspace's `test/` folder as `*.test.ts`, named by their id
  (`[playbook-t12] ...`, numbers from `commands/next-id.cjs` of leyyo/common-mono). They drive an application through the real clients of Leyyo (an `HttpClient`
  with its transports, a memory broker, an in-memory SQLite), never through mocks of its own code.
- `describe`/`test` are imported from `vitest` (never `it`); assertions use `node:assert`
  (`import { strict as assert } from 'node:assert'`), and `testMatch` of `@leyyo/core/testing`
  where it has no form (`same`, `like`, `error`, `anyOf`, `text`, `someOf`). Never Vitest's
  `expect`; ESLint asks for `test` and for an assertion in every test.
- `orders` runs its tests on the test kit of Leyyo (`@leyyo/test`: `vitestKit.useTestApp` with its
  in-memory server, `overrides`, `app.call`) and draws its data from Velo (`@leyyo/test-velo`, the
  leyyo `prd.8` rule); its fakes are providers replaced through `overrides`, never mocks.
- Helpers the applications' tests use live in the root's `test/support.ts`: `startOnFreePort`
  (an application's lifecycle cannot listen on port 0, so it takes a free port and tries another
  when a process took it in between) and `runEach` (cleanup steps that each run, also after one
  failed); config
  keys of a test go through `testTool.source(keys)` of `@leyyo/core/testing`, which also has
  `codeOf` for the developer errors.
- A test against a real server runs when the keys of its catalog entry are set
  (`SQL_POSTGRES_HOST` for `ly-postgres` of leyyo/docker-compose) and is skipped otherwise
  (`describe.skipIf`), so `npm run check` needs no container; it keeps its tables in a schema of
  its own and drops it at the end.
- Test runs are quiet: test workers write nothing to stdout (`vitest.setup.ts`).
- A test process is one service: `systemInfo.serviceName`, the workspace's package name without
  its scope. Another service is played by events that name it (`service`, `pod`); a command for
  another service is shown skipped by the real scheduler of the test process.
- A run against the real servers is recorded in `docs/real-runs.json`: every suite gated on a
  server's keys says what it runs against (`vitestKit.useRealRun(...)` of `@leyyo/test/vitest`,
  first in its `describe`). Record with a full run, the server keys set and `LEYYO_REAL_RUNS=1`
  (`LEYYO_REAL_RUNS=1 npm test`), never with a filter (`-t`, one file): the line counts the tests
  that ran. Without the switch nothing is written.

## Before committing

`npm run check` must pass, and `leyyo doctor` must be clean. Every commit raises the version, the
same in every workspace: `leyyo commit "<message>"` raises the build number when needed. The
pre-commit hook (`leyyo guard`) refuses a commit whose version is not greater than the one in
`HEAD`.
