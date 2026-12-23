# Design

Decisions of leyyo/playbook-mono, dated. A decision taken by Claude while building is marked
"(Claude)"; it stands until the user says otherwise.

## Persistence of the hook server (playbook-3, 2026-12-23)

`@leyyo/playbook-hook` kept everything in the memory of one process. Since 2026-12-23 it keeps
its state in two stores, attached by the application as the leyyo store convention says
(leyyo/common-mono `docs/stores.md`): a contract, a memory implementation that is the default for
one process and for tests, and an implementation on the system records of `@leyyo/record` that the
replicas of a real server share.

### 1. The state, and what happens to it

| State                                                       | Where it comes from                                         | Must survive a restart                                                                             | Replicas must agree                                                      | Kept in                   |
| ----------------------------------------------------------- | ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------- |
| items of a channel (events, queued commands)                | `take`, `write`                                             | yes: a command queued for a pod that polls later, an event a relay reader has not read             | yes: every replica appends to and reads one sequence                     | channel store             |
| the sequence number of a channel                            | each append                                                 | yes: a broadcast cursor a caller keeps must still mean the same item                               | yes, without holes (section 3)                                           | channel store             |
| cursors of the shared-poll groups                           | each `mode=shared` poll                                     | yes: after a restart a group would read every kept item again                                      | yes, moved atomically (section 3)                                        | channel store             |
| broadcast cursors                                           | the caller                                                  | the caller keeps them                                                                              | nothing to agree on                                                      | nowhere                   |
| handlers, reserved channels, broker writers                 | the modules, at `register()`                                | rebuilt by the code at every start                                                                 | every replica runs the same code                                         | memory                    |
| maintenances and their ids                                  | an operator                                                 | yes: a pod that starts asks `http.maintenances`                                                    | yes                                                                      | registry store            |
| logger levels                                               | an operator                                                 | yes: a pod that starts asks `logger.levels`                                                        | yes                                                                      | registry store            |
| error rules                                                 | an operator                                                 | yes: a pod that starts asks `errors.watched`                                                       | yes                                                                      | registry store            |
| versions of `logger.levels-changed`, `errors.watch-changed` | each change                                                 | yes: a later change must be above every earlier one                                                | yes: no two replicas may give one version                                | registry store (counters) |
| declared logger names                                       | `logger.declared`                                           | may be rebuilt (a service declares again when it starts), kept so the panel is not empty meanwhile | last declaration of a service wins                                       | registry store            |
| scheduler services, pods, jobs                              | `scheduler.announced`, `beat`, `control-changed`, `drained` | may be rebuilt only when the pods restart (they announce once), so it is kept                      | last write of a pod or a service wins (section 4.3)                      | registry store            |
| scheduler runs                                              | `scheduler.started`, `progressed`, `finished`               | not rebuilt by anything: kept                                                                      | last event of a run wins                                                 | registry store            |
| data-source connections                                     | `{area}.opened`, `{area}.closed`                            | not rebuilt (no heartbeat): kept                                                                   | last event of a connection wins                                          | registry store            |
| error counts, their alert windows                           | `errors.raised`                                             | may be lost: statistics since the start of the process                                             | no: each replica counts what it took (section 6, open)                   | memory                    |
| `dropped` counters                                          | the bounds                                                  | may be lost: since the start of the process                                                        | no: per process                                                          | memory                    |
| the logger expiry timer                                     | the `until` of the levels                                   | rebuilt when the levels are loaded                                                                 | each replica arms its own; a second removal of one level changes nothing | memory                    |

### 2. The contracts

- **`HookChannelStore`** (`src/store/hook-channel-store.ts`): `append`, `read` (by the caller's
  cursor, or by a group, which moves the group's cursor), `prune`, `channels`, `groupCount`,
  `dropped`. Two promises whatever the backend: the numbers of a channel have no holes, and a
  read by group moves the cursor atomically before it answers.
- **`HookRegistryStore`** (`src/store/hook-registry-store.ts`): entries by kind and key (`list`,
  `put`, `remove`; listed least recently written first, which is the order the bounds of the
  modules drop by) and counters that only grow (`advance(counter, atLeast)`, `current`).
- **`hookStores`** (`src/store/hook-stores.ts`) keeps the attached pair; the plumbing
  (`hookChannels`) and the modules read it there. Attached once; a second attach is
  `leyyo.playbook.hook.store.name-taken`. One pair only, so there are no names (the server is one
  application, not a library with several stores) (Claude).
- **Memory**: `hookStores.attachMemory()`, or made at the first use when nothing is attached, so
  one process and the tests need no setup. `HookAppSetup` attaches it for `HOOK_STORE_DRIVER=memory`
  (the default): freely on a developer machine (`IS_LOCAL=true`) and in `development` and `test`,
  elsewhere only with `HOOK_STORE_MEMORY_REASON` (logged as a warning at the start), else the
  start fails with `leyyo.playbook.hook.store.memory-refused`.
- **Records**: `HookStoreRecords.create().configure({ store: 'main' }).attach()`; the stores ask
  `@leyyo/record` for the record store when they open, so its packages load only when used.
  `HookAppSetup` does it for `HOOK_STORE_DRIVER=postgres` (`SqlPostgres` with the `SQL_POSTGRES_*`
  keys, `PostgresRecordStore`, then the setup). An application that wants another database
  attaches its record store and `HookStoreRecords` before the start; `HookAppSetup` then leaves
  the stores alone. Only PostgreSQL has a config value: one driver shows the way, and every further
  one is a dependency of the example (Claude).
- **Collections** (namespace `playbook_hook`, tables `leyyo_playbook_hook_*`): `channels`,
  `channel_items`, `channel_groups`, `registry_entries`, `registry_counters`. They join the schema
  step `records.playbook_hook.{store}` (`leyyo run core.schema`); development and test make them
  at the start. All are `durable`: a cache is no backend for them.
- **`HookStoreHost`** opens the stores when the application gets ready and loads every module
  from the registry store; on a shared store it loads them again every `HOOK_STORE_REFRESH_MS`
  (2 s).

`hookChannels.poll`, `channels()`, `groupCount()` and `prune()` are asynchronous since this
change, as a store on a database needs; `channels` was a getter and is a method now.

### 3. Channels on records: the two atomic steps

`@leyyo/record` has no append with a sequence, so the store builds it from `insertIfAbsent` (a
taken key comes back) and writes by revision (compare-and-set). No gap was found in the record
contract: both steps below use only what it offers on every store.

**A channel has a head record** (key: the channel name): `stream` (a UUID that names this life of
the channel), `next` (the last number known to be written), `floor` (the last number retention
forgot), `kind` (`relay` or `module`) and `writtenAt`. Items and groups carry the `stream`, so
those of a relay channel that was dropped and made anew are never read as the new one's.

**Appending.** An item of number `n` is the record of the key `(stream, n)`. A writer reads the
head, then inserts at `next + 1`, `next + 2`, ... until its `insertIfAbsent` wins; then it raises
`next` (and `floor = next - HOOK_RETENTION`) on the head with `modify`.

- _No holes._ `n` is only ever tried after `n - 1` was found taken or was the head's `next`, so
  `n` exists only when `n - 1` did. The item existing is the commit: there is no moment at which a
  number is given out but not yet readable, which is what makes a "counter first, item second"
  design skip items (a reader passes the missing number, the item lands behind its cursor).
- _A writer that dies_ between its insert and the head's `modify` leaves `next` one behind; the
  next writer finds the number taken and goes one up. `next` only saves steps.
- _A stale writer._ When the head is another `stream` by the time of the `modify` (the channel
  was dropped and made anew), or retention already passed the number (the writer read a head more
  than `HOOK_RETENTION` appends ago), the item is taken back and the append starts again. Readers
  never saw it: they read one `stream`, above the `floor`.
- _Considered and dropped:_ the whole channel in one record (one `modify` per append is atomic by
  itself, but rewrites up to `HOOK_RETENTION` items on every append and makes every writer of a
  channel fight for one revision); a counter record plus items (the hole above).

**Reading by group (the shared poll).** The cursor of a group is a record `(stream, group)` with
`cursor` and `seenAt`. A read takes the cursor with its revision, reads the items after it, and
writes the new cursor **at that revision** before it answers; a new group is inserted with
`insertIfAbsent`. The replica that loses the write gives its items up and reads again from the new
cursor; after 8 lost races the poll answers nothing and the next one goes on. So of two polls of
one group, on one replica or on two, each item reaches one, and none is passed over: a cursor only
ever moves over items its own poll answers with. As before it is at most once (the cursor moves
before the answer; a poll whose answer is lost on the way loses those items).

**A read gives only an unbroken run.** The items after the cursor are taken while their numbers
follow each other; a query that misses one in the middle (an index that lags behind the write on
some stores) is cut before it and the rest comes with the next poll. A first number further on
than expected is taken only when the head, read again, says retention moved the `floor` there.

**Bounds, as in memory.** Retention: the `floor` moves with every append, the items below it are
removed right after and are invisible from the moment the head is written. Relay channels over
`HOOK_MAX_RELAY_CHANNELS`: the least recently written head is removed at the revision read (one
written meanwhile stays), then its items and groups. Groups over `HOOK_MAX_GROUPS` are dropped
when a new group is inserted; idle ones by `prune`. A group's `seenAt` is written again only when
it is older than a quarter of `HOOK_GROUP_IDLE_MS` or the cursor moves, so an empty poll costs no
write (Claude). Times are the store's clock (`now()` of the record layer), not the replicas'.

**What it costs.** An append is a read of the head, an insert, and a read and a write of the
head; a shared poll a read of the head and of the group, a query, and a write when items came.
The server takes hook events and operator commands, not a message stream; a broker is the
transport for load (`HOOK_BROKER_DRIVER`).

### 4. Modules on the registry store: cache-aside with write-through

The modules answer their hot reads from memory: `ruleOf` runs for every raised error, the panel
lists pods and runs, a prune walks every pod. So each module keeps its maps as a **copy**, and
`RegistryMirror` (`src/store/registry-mirror.ts`) keeps the copy and the store alike. The store
is the truth; the copy is always rebuilt from it.

1. **Write-through.** A module changes its maps and names the entry (`touch(kind, key)`); the
   mirror writes the entry as it is at that moment (`put`, or `remove` when the module no longer
   has it), one write after the other. The handler of an event returns `settled()`, so the event
   is answered only once its change is in the store, and a failed write fails the event (the
   transport sends it again). What a bound or a prune forgets leaves the store the same way.
2. **Load at the start.** `HookStoreHost` builds every copy from the store (`load`). Entries come
   least recently written first, which is the order the maps keep for their bounds.
3. **Refresh instead of invalidation events.** On a shared store every replica loads its copies
   again every `HOOK_STORE_REFRESH_MS` (2 s). A load first writes what is still noted, and leaves
   the copy alone when something was changed while it read (the restore would undo it). One
   process (memory) never refreshes: its copy is the only writer.
4. **Read-your-writes where it matters.** What an operator sets is read from the store before it
   is changed and before a pod is answered: `set` and `remove` of the maintenances, levels and
   rules, the expiry of the levels, and the requests `http.maintenances`, `logger.levels` and
   `errors.watched` all `sync()` first. A change is in the store **before** its command goes to
   the channel, so a pod that asks right after the command, on any replica, gets the state that
   includes it. The list routes of the panel may be up to one refresh behind.
5. **Versions and ids from counters.** `advance(counter, atLeast)` is a `modify` on records (a
   read and a write at the revision read, again on a lost race). The versions of the logger and
   errors commands are `advance(..., Date.now())`: the time in ms as before, or one above the last
   when that is higher (two changes in one ms, a replica whose clock is behind), and never the
   same on two replicas. A state answered to a pod carries `current(counter)`, the version of the
   last change any replica made. Maintenance ids are `m{n}` from `maintenance-id`.

Not the `cas` rule to the letter, on purpose (Claude): there is no negative cache and no TTL per
key, because a module does not read single keys on a miss; it holds a whole kind (at most
`REGISTRY_MAX_*` entries) and a key it does not have is known to be missing. The safety net of
`cas.1.5` is the refresh.

#### 4.3 What replicas do not yet agree on

The copies of the event-driven modules (scheduler, sources, declared loggers) are written
entry by entry and the last write of an entry wins. A replica that has not refreshed yet writes
from a copy that may be up to `HOOK_STORE_REFRESH_MS` old:

- A beat that reaches replica B before B loaded the pod replica A took the announcement of
  writes the pod without its `announcedAt`; a run event that reaches B before B knows the pod is
  kept under the service `unknown`. The next announcement, or the next event after a refresh,
  writes them right.
- The bounds (`REGISTRY_MAX_PODS`, `_RUNS`, `_CONNECTIONS`) are applied per replica to its copy;
  two replicas may each drop a different oldest entry, so the store may hold a few less than the
  bound, never more for long.
- Two replicas whose timers expire one logger level both send its removal (two commands, two
  versions, the same effect on the pods).

One replica, and a restart of it, have none of this. Closing it for several replicas means the
modules read and change each entity in the store per event (asynchronous registries with a
`modify` per pod, run and connection) instead of mirroring a copy: section 6.

### 5. Verified

- `workspaces/hook/test/hook-stores.test.ts` (playbook-t143 to playbook-t156) on the memory record
  store of `@leyyo/record/testing`: numbers and cursors, a restart, two replicas appending at once
  (no number twice, no hole), two replicas polling one group while items are written (each item
  once, none passed over; the test fails when the cursor is written without its revision),
  retention, the relay bound, the group bounds, a read cut at a hole, the registry contract on
  records and in memory, a restart of every module, another replica's rule answered here, and the
  memory refusal.
- 2026-12-23, once by hand on PostgreSQL (`ly-postgres` of leyyo/docker-compose) through
  `@leyyo/record-postgres`: the same appends and shared polls from two store objects, a restart,
  retention, the relay bound, the prune of idle groups, and the registry entries and counters. It
  passed; it is not part of `npm run check`, which needs no container.

### 6. Open

- The event-driven modules on several replicas (4.3): entity-wise reads and writes in the store
  instead of a mirrored copy.
- Error counts and the alert windows are per replica: an alert of `count` within `withinMs` fires
  when one replica took that many. Shared counts need a `modify` per raised error (a write per
  error), or the counts of the replicas added up when they are read.
- A relay channel dropped by a replica that dies between removing the head and removing the
  items leaves those items and groups in the store; nothing reads them (their `stream` is gone),
  and nothing removes them yet.
- Only PostgreSQL has a `HOOK_STORE_DRIVER` value; the stores run on any record store attached in
  code. They were run on the memory record store and on PostgreSQL, not on the document stores.
- `prune` and `channels()` of the records store read every head (pages of 1000); fine for the
  bounded number of channels of a hook server.
