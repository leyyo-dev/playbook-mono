import { backgroundWork, logger } from '@leyyo/core';
import type { HookRegistryEntry } from './hook-registry-store.ts';
import { hookStores } from './hook-stores.ts';

/** One kind of entries of a module, as the mirror reads and restores it. */
export interface MirrorKind {
  /** The entry of a key as the module keeps it now; `undefined` when it keeps none. */
  read(key: string): Readonly<Record<string, unknown>> | undefined;
  /** Replaces what the module keeps of the kind with the entries, least recently written first. */
  restore(entries: readonly HookRegistryEntry[]): void;
}

const log = logger.named('leyyo.playbook.hook.RegistryMirror');

/**
 * Keeps a module's copy and the registry store alike (`docs/design.md`, section 4): the module
 * works on its own maps, which stay the copy every read is served from, and names each entry it
 * changed (`touch`); the mirror writes those through to the store, one after the other, and
 * builds the maps again from the store at the start and when another replica may have written
 * (`sync`). The store is the truth, the maps are a copy that is rebuilt from it.
 */
export class RegistryMirror {
  /** The keys changed since the last write, by kind. */
  private readonly _touched = new Map<string, Set<string>>();
  /** The planned write of the touched keys. */
  private _pending: Promise<void> | undefined;
  /** The end of the queue: writes and restores run one after the other. */
  private _tail: Promise<void> = Promise.resolve();

  constructor(
    private readonly _owner: string,
    private readonly _kinds: Readonly<Record<string, MirrorKind>>,
  ) {}

  /** Whether other replicas write the same store, so the copy may be behind. */
  get isShared(): boolean {
    return hookStores.registry.isShared;
  }

  /**
   * Notes that the module changed (or forgot) an entry: its value is read and written when the
   * planned write runs, so several changes of one entry are one write.
   */
  touch(kind: string, key: string): void {
    const keys = this._touched.get(kind) ?? new Set<string>();
    keys.add(key);
    this._touched.set(kind, keys);
    if (this._pending !== undefined) {
      return;
    }
    const pending = this._enqueue(() => {
      this._pending = undefined;
      return this._flush();
    });
    this._pending = pending;
    // Deferred work: a stop waits for the write; a failure is the caller's (`settled`) or logged.
    backgroundWork.defer(
      pending.catch((e: unknown) => {
        log.warn(
          'writing registry entries failed; they are written again with the next change',
          e,
          {
            owner: this._owner,
          },
        );
      }),
    );
  }

  /**
   * Resolves when every change noted so far is in the store; rejects with what the write threw
   * (the entries stay noted and are written again with the next change).
   */
  settled(): Promise<void> {
    return this._pending ?? this._tail;
  }

  /**
   * Builds the module's copy from the store: the changes noted so far are written first, then
   * every kind is read and restored. A change noted while the store was read leaves the copy as
   * it is (the restore would undo it); the next call restores.
   */
  load(): Promise<void> {
    return this._enqueue(async () => {
      await this._flush();
      const store = hookStores.registry;
      const lists = new Map<string, readonly HookRegistryEntry[]>();
      for (const kind of Object.keys(this._kinds)) {
        lists.set(kind, await store.list(kind));
      }
      if (this._touched.size > 0) {
        return;
      }
      for (const [kind, entries] of lists) {
        this._kinds[kind]?.restore(entries);
      }
    });
  }

  /** `load` when other replicas write the store; nothing in one process, whose copy is current. */
  sync(): Promise<void> {
    return this.isShared ? this.load() : Promise.resolve();
  }

  /** Raises a counter of the store (`HookRegistryStore.advance`). */
  advance(counter: string, atLeast?: number): Promise<number> {
    return hookStores.registry.advance(counter, atLeast);
  }

  /** Forgets the changes noted and not yet written. Only for tests. */
  $testReset(): void {
    this._touched.clear();
  }

  /** Writes the touched entries; the ones not written stay noted when a write fails. */
  private async _flush(): Promise<void> {
    const store = hookStores.registry;
    const todo = [...this._touched].flatMap(([kind, keys]) =>
      [...keys].map((key) => ({ kind, key })),
    );
    this._touched.clear();
    for (const [index, { kind, key }] of todo.entries()) {
      try {
        const value = this._kinds[kind]?.read(key);
        await (value === undefined ? store.remove(kind, key) : store.put(kind, key, value));
      } catch (e) {
        for (const left of todo.slice(index)) {
          const keys = this._touched.get(left.kind) ?? new Set<string>();
          keys.add(left.key);
          this._touched.set(left.kind, keys);
        }
        throw e;
      }
    }
  }

  /** Runs work after everything queued before it, whether or not that failed. */
  private _enqueue(work: () => Promise<void>): Promise<void> {
    const run = this._tail.then(work);
    this._tail = run.catch(() => undefined);
    return run;
  }
}
