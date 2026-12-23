import { createHash } from 'node:crypto';
import { RECORD_MAX_LIMIT, RecordCollection, type StoreValue } from '@leyyo/record';
import type {
  HookRegistryEntry,
  HookRegistryStore,
  HookRegistryValue,
} from './hook-registry-store.ts';
import {
  HOOK_RECORDS_NAMESPACE,
  type RecordsHookStoreOptions,
} from './records-hook-channel-store.ts';

/** An entry as a record: its kind and key, the entry, and when it was written (the store's clock, ms). */
type EntryBody = StoreValue & {
  kind: string;
  name: string;
  value: Readonly<Record<string, unknown>>;
  writtenAt: number;
};

/** A counter as a record. */
type CounterBody = StoreValue & {
  counter: string;
  value: number;
};

/** A key of one form and length whatever the names are. */
const keyOf = (...parts: readonly string[]): string =>
  createHash('sha256').update(parts.join('\n')).digest('hex');

/**
 * The entries of the modules on the system records of `@leyyo/record`, shared by the replicas of
 * the server: the collections `playbook_hook.registry_entries` (one record per kind and key; a
 * write replaces the record, so the last write of an entry wins; they are listed by the time of
 * their write on the store's clock, entries of one millisecond by key) and
 * `playbook_hook.registry_counters` (raised with `modify`, a read and a write at the revision
 * read, again on a lost race: no two callers get one value).
 */
export class RecordsHookRegistryStore implements HookRegistryStore {
  readonly name: string;
  readonly isShared = true;
  /** The entries, one record per kind and key. */
  readonly entries: RecordCollection<EntryBody>;
  /** The counters, one record each. */
  readonly counters: RecordCollection<CounterBody>;
  private readonly _shouldCreateCollections: boolean;

  constructor(options: RecordsHookStoreOptions = {}) {
    const store = options.store ?? 'main';
    this.name = `records:${store}`;
    this._shouldCreateCollections = options.shouldCreateCollections ?? false;
    const base = {
      namespace: HOOK_RECORDS_NAMESPACE,
      store,
      ...(options.clockRefreshMs === undefined ? {} : { clockRefreshMs: options.clockRefreshMs }),
    };
    this.entries = RecordCollection.define<EntryBody>({
      ...base,
      name: 'registry_entries',
      indexes: [{ name: 'kind', fields: ['kind', 'writtenAt', 'name'] }],
    });
    this.counters = RecordCollection.define<CounterBody>({ ...base, name: 'registry_counters' });
  }

  /**
   * Finds the record store and checks the collections; with `shouldCreateCollections`, creates
   * them first.
   * @throws {DeveloperError} `leyyo.record.missing-collection`, `leyyo.record.store.not-found`.
   */
  async open(): Promise<void> {
    for (const records of [this.entries, this.counters]) {
      if (this._shouldCreateCollections) {
        await records.ensure();
      }
      await records.start();
    }
  }

  /**
   * Reads the kind in pages by its write time. An entry written while the pages are read may come
   * twice (the later one counts) or be left for the next read; nothing else moves.
   */
  async list(kind: string, limit?: number): Promise<readonly HookRegistryEntry[]> {
    const byKey = new Map<string, HookRegistryEntry>();
    const max = limit ?? Number.POSITIVE_INFINITY;
    for (let offset = 0; byKey.size < max; offset += RECORD_MAX_LIMIT) {
      const page = await this.entries.find({
        where: [{ path: 'kind', op: 'eq', values: [kind] }],
        orderBy: [
          { path: 'writtenAt', direction: 'asc' },
          { path: 'name', direction: 'asc' },
        ],
        limit: RECORD_MAX_LIMIT,
        offset,
      });
      for (const { value } of page) {
        byKey.delete(value.name);
        byKey.set(value.name, { key: value.name, value: value.value });
      }
      if (page.length < RECORD_MAX_LIMIT) {
        break;
      }
    }
    return [...byKey.values()].slice(0, limit);
  }

  /**
   *
   */
  count(kind: string): Promise<number> {
    return this.entries.count([{ path: 'kind', op: 'eq', values: [kind] }]);
  }

  /**
   *
   */
  async get(kind: string, key: string): Promise<HookRegistryValue | undefined> {
    return (await this.entries.get(keyOf(kind, key)))?.value.value;
  }

  /**
   * `modify` of the record layer: a read and a write at the revision read, again on a lost race
   * (10 tries). An entry `change` leaves alone is written back as it was, with its write time, so
   * it keeps its place in the order.
   */
  async modify(
    kind: string,
    key: string,
    change: (current: HookRegistryValue | undefined) => HookRegistryValue | undefined,
  ): Promise<HookRegistryValue | undefined> {
    const writtenAt = await this.entries.now();
    const written = await this.entries.modify(keyOf(kind, key), (current) => {
      const next = change(current?.value);
      if (next === undefined) {
        return undefined;
      }
      return current?.value === next ? current : { kind, name: key, value: next, writtenAt };
    });
    return written?.value.value;
  }

  /**
   *
   */
  async put(kind: string, key: string, value: Readonly<Record<string, unknown>>): Promise<void> {
    const writtenAt = await this.entries.now();
    await this.entries.upsert(keyOf(kind, key), { kind, name: key, value, writtenAt });
  }

  /**
   *
   */
  async remove(kind: string, key: string): Promise<void> {
    await this.entries.modify(keyOf(kind, key), () => undefined);
  }

  /**
   *
   */
  async advance(counter: string, atLeast = 0): Promise<number> {
    const written = await this.counters.modify(keyOf(counter), (current) => ({
      counter,
      value: Math.max((current?.value ?? 0) + 1, atLeast),
    }));
    return written.value.value;
  }

  /**
   *
   */
  async current(counter: string): Promise<number> {
    return (await this.counters.get(keyOf(counter)))?.value.value ?? 0;
  }
}
