import { DeveloperError } from '@leyyo/core';
import { hookStores, type HookStorePair } from './hook-stores.ts';
import {
  RecordsHookChannelStore,
  type RecordsHookStoreOptions,
} from './records-hook-channel-store.ts';
import { RecordsHookRegistryStore } from './records-hook-registry-store.ts';

/** Where the state of the hook server lives on the system records of `@leyyo/record`. */
export interface HookStoreRecordsOptions extends Omit<RecordsHookStoreOptions, 'store'> {
  /** The record store the records live in, by name (`recordStores.get(store)`). */
  readonly store: string;
}

/**
 * The setup of the server's stores on the system records of `@leyyo/record`:
 * `HookStoreRecords.create().configure({ store: 'main' }).attach()`; then the channels, their
 * cursors and the entries of the modules live in the collections `playbook_hook.*` of that record
 * store, shared by every replica of the server.
 */
export class HookStoreRecords {
  private _options: HookStoreRecordsOptions | undefined;

  private constructor(private readonly _name: string) {}

  /** Starts the setup of the server's stores (the server has one pair, `main`). */
  static create(): HookStoreRecords {
    return new HookStoreRecords('main');
  }

  /**
   * Names the record store and the tuning of the collections.
   * @throws {DeveloperError} `leyyo.playbook.hook.store.records.configured` when called twice.
   */
  configure(options: HookStoreRecordsOptions): this {
    if (this._options !== undefined) {
      throw new DeveloperError(
        'leyyo.playbook.hook.store.records.configured',
        'The record stores of the hook server are configured',
        { store: this._name, fix: 'Call configure once per setup.' },
      );
    }
    this._options = options;
    return this;
  }

  /**
   * Hands the stores to `hookStores`; they find their record store when they open, so
   * `@leyyo/record` is asked for it only then.
   * @throws {DeveloperError} `leyyo.playbook.hook.store.records.not-configured` without
   * `configure`, and the errors of `hookStores.attach`.
   */
  attach(): HookStorePair {
    const options = this._options;
    if (options === undefined) {
      throw new DeveloperError(
        'leyyo.playbook.hook.store.records.not-configured',
        'The record stores of the hook server name no record store',
        {
          store: this._name,
          fix: "HookStoreRecords.create().configure({ store: 'main' }).attach()",
        },
      );
    }
    return hookStores.attach({
      channels: new RecordsHookChannelStore(options),
      registry: new RecordsHookRegistryStore(options),
    });
  }
}
