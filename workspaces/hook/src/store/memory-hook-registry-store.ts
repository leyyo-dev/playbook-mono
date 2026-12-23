import type { HookRegistryEntry, HookRegistryStore } from './hook-registry-store.ts';

/**
 * The entries of the modules in the memory of the process: the default for one process and for
 * tests. A restart forgets them, and no other replica sees them.
 */
export class MemoryHookRegistryStore implements HookRegistryStore {
  readonly name = 'memory';
  readonly isShared = false;
  /** By kind, then by key; least recently written first. */
  private readonly _kinds = new Map<string, Map<string, Readonly<Record<string, unknown>>>>();
  private readonly _counters = new Map<string, number>();

  /**
   *
   */
  open(): Promise<void> {
    return Promise.resolve();
  }

  /**
   *
   */
  list(kind: string): Promise<readonly HookRegistryEntry[]> {
    return Promise.resolve(
      [...(this._kinds.get(kind) ?? [])].map(([key, value]) => ({
        key,
        value: structuredClone(value),
      })),
    );
  }

  /**
   *
   */
  put(kind: string, key: string, value: Readonly<Record<string, unknown>>): Promise<void> {
    const entries = this._kinds.get(kind) ?? new Map<string, Readonly<Record<string, unknown>>>();
    // Re-inserted, so the map keeps the most recently written last.
    entries.delete(key);
    entries.set(key, structuredClone(value));
    this._kinds.set(kind, entries);
    return Promise.resolve();
  }

  /**
   *
   */
  remove(kind: string, key: string): Promise<void> {
    this._kinds.get(kind)?.delete(key);
    return Promise.resolve();
  }

  /**
   *
   */
  advance(counter: string, atLeast = 0): Promise<number> {
    const value = Math.max((this._counters.get(counter) ?? 0) + 1, atLeast);
    this._counters.set(counter, value);
    return Promise.resolve(value);
  }

  /**
   *
   */
  current(counter: string): Promise<number> {
    return Promise.resolve(this._counters.get(counter) ?? 0);
  }
}
