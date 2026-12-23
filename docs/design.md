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
| declared logger names                                       | `logger.declared`                                           | may be rebuilt (a service declares again when it starts), kept so the panel is not empty meanwhile | last declaration of a service wins; the bound is counted in the store    | registry store            |
| scheduler services, pods, jobs                              | `scheduler.announced`, `beat`, `control-changed`, `drained` | may be rebuilt only when the pods restart (they announce once), so it is kept                      | yes: each event changes its entity atomically (section 4.3)              | registry store            |
| scheduler runs                                              | `scheduler.started`, `progressed`, `finished`               | not rebuilt by anything: kept                                                                      | yes: an event never replaces a later one of its run (section 4.3)        | registry store            |
| data-source connections                                     | `{area}.opened`, `{area}.closed`                            | not rebuilt (no heartbeat): kept                                                                   | yes: each event changes its connection atomically (section 4.3)          | registry store            |
| error counts, their alert windows                           | `errors.raised`                                             | may be lost: statistics since the start of the process                                             | no: each replica counts what it took (section 4.4, decided)              | memory                    |
| `dropped` counters                                          | the bounds                                                  | may be lost: since the start of the process                                                        | no: per process                                                          | memory                    |
| the logger expiry timer                                     | the `until` of the levels                                   | rebuilt when the levels are loaded                                                                 | each replica arms its own; a second removal of one level changes nothing | memory                    |

### 2. The contracts

- **`HookChannelStore`** (`src/store/hook-channel-store.ts`): `append`, `read` (by the caller's
  cursor, or by a group, which moves the group's cursor), `prune`, `channels`, `groupCount`,
  `dropped`. Two promises whatever the backend: the numbers of a channel have no holes, and a
  read by group moves the cursor atomically before it answers.
- **`HookRegistryStore`** (`src/store/hook-registry-store.ts`): entries by kind and key (`list`,
  `get`, `count`, `put`, `remove`; listed least recently written first, which is the order the
  bounds of the modules drop by), `modify(kind, key, change)`, an atomic read-modify-write of one
  entry at its revision (section 4.3), and counters that only grow (`advance(counter, atLeast)`,
  `current`).
- **`hookStores`** (`src/store/hook-stores.ts`) keeps the attached pair; the plumbing
  (`hookChannels`) and the modules read it there. Attached once; a second attach is
  `leyyo.playbook.hook.store.name-taken`. One pair only, so there are no names (the server is one
  application, not a library with several stores) (Claude).
- **Memory**: `hookStores.attachMemory()`, or made at the first use when nothing is attached, so
  one process and the tests need no setup. `HookAppSetup` attaches it for `HOOK_STORE_DRIVER=memory`
  (the default). A memory pair is checked by `hookStores` itself, once, however it was attached
  (by `HookAppSetup`, by the application before the start, by a first use): free in `development`
  and `test` (the developer warning `leyyo.playbook.hook.store.memory`), elsewhere only with a
  reason, the first that is not blank of the option
  (`hookStores.attachMemory({ memory: { reason } })`) and the variable
  (`HOOK_STORE_MEMORY_REASON`), warned once with it
  (`leyyo.playbook.hook.store.memory.exception`); without one it is
  `leyyo.playbook.hook.store.memory-refused` and nothing is attached. The check runs when the
  pair is attached with the config loaded, else at `HookAppSetup` (bootstrap), at the open (ready)
  or at the first use after the load, so a process that never starts is covered too
  (playbook-t156, playbook-t177, playbook-t178, playbook-t179).
  - 2026-12-23 (Claude, by the org's rule on setups that are not preferred): the check moved from
    `HookAppSetup` into `hookStores`, because a pair the application attached itself skipped it;
    the reason got its option form; the line became a developer warning as the sibling packages
    name theirs. `IS_LOCAL=true` no longer lifts the check: the design gave no reason for it, the
    siblings relax on `development` and `test` only, and a developer machine runs in
    `development` (`.env.example`). `IS_LOCAL` still decides whether the routes may run open.
- **Records**: `HookStoreRecords.create().configure({ store: 'main' }).attach()`; the stores ask
  `@leyyo/record` for the record store when they open, so its packages load only when used.
  `HookAppSetup` does it for `HOOK_STORE_DRIVER=postgres` (`SqlPostgres` with the `SQL_POSTGRES_*`
  keys, `PostgresRecordStore`, then the setup). An application that wants another database
  attaches its record store and `HookStoreRecords` before the start; `HookAppSetup` then leaves
  the stores alone. The hosts of `@leyyo/sql` and `@leyyo/record` open the database and the
  record store `HookAppSetup` attaches, fail the start when the server cannot be reached and
  close each once at shutdown (record-39, 2026-12-23; since core 2.0.269 a host takes in what is
  attached after its bootstrap hook). `app-setup.service.ts` imports `@leyyo/sql` and
  `@leyyo/record` statically for it: a host joins the lifecycle only when its package is loaded
  before the start, and the drivers are loaded inside the hook. The connect and the shutdown
  hook `HookAppSetup` had of its own (added the same day for playbook-t168, when the hosts
  opened only what was attached before the start) are gone. The order holds without them:
  `RecordStoreHost` opens the store as it is attached, on the database its first statement
  opens, and `HookStoreHost` (ready) waits for that open (playbook-t171, playbook-t172; run on
  PostgreSQL 16 with playbook-t168) (Claude).
  `HOOK_STORE_SCHEMA` names the PostgreSQL schema of the tables (`public` when unset) (Claude). Only PostgreSQL has a config value: one driver shows the way, and every further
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
written meanwhile stays), then its items and groups. A replica that dies between the two leaves
records of a life that has no head; nothing reads them (their `stream` is gone), and `prune`
removes them (2026-12-23): it walks the items and the groups life by life (the first record
above the last `stream` seen, a query per life), and a life is over when the head of its
channel, read by key, is gone or names another `stream`. A head is written before the first
record of its life and a `stream` is never used twice, so a life found over stays over. Items
carry their channel for this since then; one of an older version without it is checked against
every head. Groups over `HOOK_MAX_GROUPS` are dropped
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

1. **Write-through** (what an operator sets; the event-driven modules: section 4.3). A module changes its maps and names the entry (`touch(kind, key)`); the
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

#### 4.3 The event-driven modules: each entity changed in the store (playbook-159, 2026-12-23)

Until 2026-12-23 the scheduler, the sources and the declared loggers were mirrored like the
rest: written entry by entry from a copy up to `HOOK_STORE_REFRESH_MS` old, the last write
winning. A beat that reached a replica before it had loaded the pod wrote the pod without its
`announcedAt`, a run was kept under the service `unknown`, a close of a connection the replica
had not seen open was dropped, and every replica applied the bounds to its own copy.

Now an event changes its entity **in the store**: `RegistryMirror.change` runs the work in the
module's queue (after the writes and loads queued before it), the work calls
`HookRegistryStore.modify`, which reads the entry, hands it to a pure function and writes the
result at the revision read (again on a lost race, 10 tries on records, then the event fails
with `RecordConflictError` and the transport sends it again), and the copy takes what the store
holds afterwards. The handler of an event returns that work, so the event is answered only once
its change is in the store. The copy is still what every read is answered from, and is still
loaded again every `HOOK_STORE_REFRESH_MS`; it may be behind, it is never written from.

- `scheduler.announced`: the service (`scheduler-service`): an older version than the stored
  one changes nothing; the same version keeps the controls of its jobs; a new one declares
  anew. Then the pod (`scheduler-pod`), then the service's stamp (below).
- `scheduler.beat`, `scheduler.drained`: the pod, from what the store has of it: `announcedAt`,
  the service and the drain time are kept; a pod the store does not have is made.
- `scheduler.control-changed`: the job of the service, when the store has it; the service of an
  event that names only its pod is read from the copy, else from the store.
- `scheduler.started`, `progressed`, `finished`: the run (`scheduler-run`) under the service its
  pod has (the copy, else the store). An event never replaces a later one of its run
  (`started` < `progressed` < `finished`): a late `progressed` taken by another replica changes
  nothing (Claude).
- `{area}.opened`: the connection (`source-connection`), replaced. `{area}.closed`: the
  connection as the store has it, closed; one the store never saw open keeps nothing.
- `logger.declared`: the declaration of the service (`logger-declared`), replaced.

**Bounds are counted in the store.** A change that made a new entry counts the kind
(`count`) and, over the bound, lists the least recently written ones (`list(kind, excess)`) and
removes each only while it is still as it was listed (a `modify` that compares the entry): two
replicas that drop at once remove the same oldest entries, and the store ends at the bound, not
at the bound per replica and not below it. `REGISTRY_MAX_PODS`, `_RUNS`, `_CONNECTIONS` (the
closed ones first) and `_LOGGER_NAMES` go this way. The count costs one indexed query per new
pod, run or connection; a beat or a progress of a known entity costs none. The `dropped`
counters count what this replica really removed.

**A prune goes by the store.** The copy forgets what aged out at once (the reads prune before
they answer); in the store a pod is removed only while it is still aged out there, a closed
connection only while it is still closed that long. One that another replica heard of or opened
again stays and comes back into the copy.

**A service is forgotten only with its last pod, across replicas.** The pods and the service are
two entries, so "no pod is left" and "remove the service" cannot be one atomic step. A service
entry carries a `stamp` that every announcement changes twice: with the declaration, and again
after its pod is written. A replica that forgets a service reads it (with its stamp), then lists
the pods of the store, and removes the service only at that stamp. An announcement that runs in
between either has its pod in the list, or stamps the service after the list was read, so the
removal loses; when the removal came first, the announcement's second step declares the service
again. Considered and dropped: the pods as a list inside the service entry (every beat of every
pod of a service would fight for one revision).

**What stays approximate, on purpose** (Claude):

- A run is put under the service its pod has in the copy; only a pod the copy does not know is
  read from the store. A pod that announces under another service is seen by the other
  replicas after their next refresh (a pod does not change its service in practice).
- A bound and a prune that run at the same moment may leave the store a few entries under the
  bound; never over it once the last new entry was counted.
- The list routes of the panel are answered from the copy, up to `HOOK_STORE_REFRESH_MS` behind
  for what other replicas took.
- Two replicas whose timers expire one logger level both send its removal (two commands, two
  versions, the same effect on the pods). Not part of playbook-159.

#### 4.4 Error counts and alert windows stay per replica (Claude, 2026-12-23)

Decided not to put them in the store. What was weighed:

- **A shared count per raised error** is a `modify` (a read and a write at a revision) of one
  record per service and error name, for every `errors.raised`. That event is the one whose rate
  follows the failures of the services: in an incident every pod of a service reports the same
  name at the same moment, to every replica, and all of them fight for one revision. Lost races
  are retried, and after ten the event fails and the transport sends it again, which adds load
  exactly when the server is needed. The pods already fold a flood into one event with a count
  (playbook-t42); the server would turn each back into a contended write.
- **Counts flushed per replica and added up when read** (one entry per replica, service and
  name, written every few seconds) make the listed counts right within an interval at a bounded
  cost. They do not make the alerts right: "`count` within `withinMs`, once per window" needs
  the windows of the replicas added up and exactly one replica to send the alert, so a claim
  per rule and window on top, and the entries of a replica that died must age out without being
  counted twice or lost. That is a second mechanism with its own races for a number that is a
  statistic "since the start of the process" by design (section 1).
- **What an operator sees on two replicas today:** the list of the counts is answered with the
  counts of the replica that took the request, so two requests may show different numbers, each
  about its share. An alert of `count` within `withinMs` is sent when one replica alone took
  that many: with R replicas up to `R × (count − 1) + 1` errors may pass before it, and each
  replica may send its own alert for one window (at most R). The rules themselves, their
  versions and the commands to the pods are shared and exact.

So neither variant is both cheap and correct. An operator who runs replicas sets `count` to the
share one replica sees, or reads the errors where they are complete (the logs and traces of the
services). If exact alerts are needed later, the place is a windowed counter of the store layer
(an atomic increment with an expiry), not a `modify` per error; `@leyyo/record` has none today.

### 5. Verified

- `workspaces/hook/test/hook-stores.test.ts` (playbook-t143 to playbook-t156) on the memory record
  store of `@leyyo/record/testing`: numbers and cursors, a restart, two replicas appending at once
  (no number twice, no hole), two replicas polling one group while items are written (each item
  once, none passed over; the test fails when the cursor is written without its revision),
  retention, the relay bound, the group bounds, a read cut at a hole, the registry contract on
  records and in memory, a restart of every module, another replica's rule answered here, and the
  memory refusal.
- `workspaces/hook/test/hook-replicas.test.ts` (playbook-t160 to playbook-t167, playbook-t169),
  two replicas of a module (`$testReplica`: its own copy and its own store object) on one memory
  record store, with events on both at once: a beat and a drain of one pod merged with its
  announcement, a run under its real service and never set back, the bounds of pods, runs,
  connections and logger names held in the store (not per replica, not below), a prune that
  leaves what another replica heard of again, a service kept when an announcement races its
  removal (both interleavings forced with a store that pauses), a close on the replica that
  never saw the open, `modify` from two replicas without a lost change on records and in
  memory, and the prune of records without a head. The tests fail when the stamp is not
  compared, when the second stamp of an announcement is left out, and when the prune skips the
  orphans (checked by breaking each once).
- `workspaces/hook/test/hook-store-postgres.test.ts` (playbook-t168): the real start of the
  application (`lifecycle.start()` with `HOOK_STORE_DRIVER=postgres`) against `ly-postgres` of
  leyyo/docker-compose, in a schema of its own (`HOOK_STORE_SCHEMA`), dropped at the end: the
  stores open, what another replica writes on the same tables arrives through the refresh loop
  of `HookStoreHost`, a relay channel's records without a head are pruned, and a restart loads
  everything again. It runs when `SQL_POSTGRES_HOST` is set and is skipped otherwise, so
  `npm run check` needs no container. Run 2026-12-23, passed.
- 2026-12-23, once by hand on PostgreSQL (`ly-postgres` of leyyo/docker-compose) through
  `@leyyo/record-postgres`: the same appends and shared polls from two store objects, a restart,
  retention, the relay bound, the prune of idle groups, and the registry entries and counters. It
  passed; it is not part of `npm run check`, which needs no container.

### 6. Open

- Only PostgreSQL has a `HOOK_STORE_DRIVER` value; the stores run on any record store attached in
  code. They were run on the memory record store and on PostgreSQL, not on the document stores.
  The two-replica tests of the modules (section 5) run on the memory record store only.
- `prune` and `channels()` of the records store read every head (pages of 1000), and the prune
  walks the items and the groups life by life (a query per channel); fine for the bounded number
  of channels of a hook server.
- Forgetting a service lists every pod of the store (up to `REGISTRY_MAX_PODS`); it runs only
  when a pod was removed or a copy has a service without a pod.
- The logger levels of two replicas expire twice (section 4.3).
