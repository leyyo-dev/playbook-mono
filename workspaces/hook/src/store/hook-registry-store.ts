/** An entry as JSON. */
export type HookRegistryValue = Readonly<Record<string, unknown>>;

/** One entry a module keeps: a rule, a level, a pod, a run, a connection. */
export interface HookRegistryEntry {
  /** The entry's key within its kind. */
  readonly key: string;
  /** The entry as JSON. */
  readonly value: Readonly<Record<string, unknown>>;
}

/**
 * Where the modules keep what must outlive the process (`docs/design.md`, section 2): the entries
 * of each kind by key (the maintenances, the logger levels, the error rules, the pods, jobs and
 * runs of the schedulers, the connections) and the counters behind the versions of the commands.
 * One process keeps them in memory (`MemoryHookRegistryStore`); replicas share them on a record
 * store (`RecordsHookRegistryStore`). A module answers from its own copy (`RegistryMirror`): what an
 * operator sets is written through entry by entry (`put`, `remove`), what the events of the
 * services tell is changed entity by entity in the store (`modify`).
 */
export interface HookRegistryStore {
  /** The backend, for the logs: `memory`, `records:main`. */
  readonly name: string;
  /** Whether other processes read and write the same state (the replicas of the server). */
  readonly isShared: boolean;
  /** Makes the store ready (its collections); before the first use. */
  open(): Promise<void>;
  /** The entries of a kind, the least recently written first; only the first `limit` when given. */
  list(kind: string, limit?: number): Promise<readonly HookRegistryEntry[]>;
  /** How many entries a kind has. */
  count(kind: string): Promise<number>;
  /** The entry of a key, or `undefined`. */
  get(kind: string, key: string): Promise<HookRegistryValue | undefined>;
  /** Writes an entry whether or not one of its key is there; it is the most recently written. */
  put(kind: string, key: string, value: Readonly<Record<string, unknown>>): Promise<void>;
  /** Removes an entry; one that is not there changes nothing. */
  remove(kind: string, key: string): Promise<void>;
  /**
   * Changes one entry atomically: reads it, hands it to `change` (`undefined` when there is none)
   * and writes what comes back at the revision it read; `undefined` removes the entry, and the
   * value it was handed, given back as it is, leaves the entry and its place in the order alone.
   * When another writer, on this replica or on another, got there first, it reads again and calls
   * `change` again, a bounded number of times: `change` is a pure function of what it gets.
   * Gives the entry as it is afterwards.
   * @throws {RecordConflictError} on a record store when other writers won every try.
   */
  modify(
    kind: string,
    key: string,
    change: (current: HookRegistryValue | undefined) => HookRegistryValue | undefined,
  ): Promise<HookRegistryValue | undefined>;
  /**
   * Raises a counter that only grows and gives its new value: one above the last, or `atLeast`
   * when that is higher. Atomic: two callers, on one replica or on two, never get the same value.
   */
  advance(counter: string, atLeast?: number): Promise<number>;
  /** The value of a counter as it is, `0` for one never raised. */
  current(counter: string): Promise<number>;
}
