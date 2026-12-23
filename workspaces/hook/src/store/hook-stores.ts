import { DeveloperError } from '@leyyo/core';
import type { HookChannelStore } from './hook-channel-store.ts';
import type { HookRegistryStore } from './hook-registry-store.ts';
import { MemoryHookChannelStore } from './memory-hook-channel-store.ts';
import { MemoryHookRegistryStore } from './memory-hook-registry-store.ts';

/** The two stores of the server: the channels with their cursors, and the entries of the modules. */
export interface HookStorePair {
  readonly channels: HookChannelStore;
  readonly registry: HookRegistryStore;
}

/**
 * The stores the server keeps its state in (the leyyo store convention, leyyo/common-mono
 * `docs/stores.md`): the application attaches them once, before the first use
 * (`HookStoreRecords.create().configure({ store }).attach()`, or `hookStores.attachMemory()`);
 * the plumbing and the modules read them here. Without an attached pair a memory one is made at
 * the first use, so one process and the tests need no setup.
 */
class HookStores {
  private _pair: HookStorePair | undefined;
  private _isMemory = false;
  private _opened: Promise<void> | undefined;

  /**
   * Attaches the stores; once.
   * @throws {DeveloperError} `leyyo.playbook.hook.store.name-taken` when stores are attached, or
   * a memory pair was made by a first use.
   */
  attach(pair: HookStorePair): HookStorePair {
    if (this._pair !== undefined) {
      throw new DeveloperError(
        'leyyo.playbook.hook.store.name-taken',
        `The hook server keeps its state in ${this._pair.channels.name} already`,
        {
          attached: this._pair.channels.name,
          hint: 'The server has one pair of stores; whatever was written to the first would be left behind by a second.',
          fix: 'Attach the stores once, in the application setup, before anything writes to a channel or a module.',
        },
      );
    }
    this._pair = pair;
    this._isMemory = false;
    return pair;
  }

  /** Attaches stores in the memory of the process; as `attach`. */
  attachMemory(): HookStorePair {
    const pair = this.attach({
      channels: new MemoryHookChannelStore(),
      registry: new MemoryHookRegistryStore(),
    });
    this._isMemory = true;
    return pair;
  }

  /** The store of the channels and their cursors; a memory one unless stores are attached. */
  get channels(): HookChannelStore {
    return this._get().channels;
  }

  /** The store of the modules' entries; a memory one unless stores are attached. */
  get registry(): HookRegistryStore {
    return this._get().registry;
  }

  /** Whether stores are attached (or were made by a first use). */
  get isAttached(): boolean {
    return this._pair !== undefined;
  }

  /** Opens both stores; once, whoever asks first. */
  open(): Promise<void> {
    const pair = this._get();
    this._opened ??= pair.channels.open().then(() => pair.registry.open());
    return this._opened;
  }

  /** Forgets the stores: the next use makes memory ones, or a test attaches its own. Only for tests. */
  $testReset(): void {
    this._pair = undefined;
    this._isMemory = false;
    this._opened = undefined;
  }

  /**
   * Empties the entries of the modules when they are kept in memory (attached stores stay as
   * they are); the channels stay. Only for tests.
   */
  $testResetRegistry(): void {
    if (this._pair !== undefined && this._isMemory) {
      this._pair = { channels: this._pair.channels, registry: new MemoryHookRegistryStore() };
    }
  }

  private _get(): HookStorePair {
    return this._pair ?? this.attachMemory();
  }
}

/** The stores of the server. */
export const hookStores = new HookStores();
