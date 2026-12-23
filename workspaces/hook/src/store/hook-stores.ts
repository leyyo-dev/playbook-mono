import { config, deployment, DeveloperError, developerWarnings } from '@leyyo/core';
import { HookStoreConfig } from '../config/hook-store.config.ts';
import type { HookChannelStore } from './hook-channel-store.ts';
import type { HookRegistryStore } from './hook-registry-store.ts';
import { MemoryHookChannelStore } from './memory-hook-channel-store.ts';
import { MemoryHookRegistryStore } from './memory-hook-registry-store.ts';

/** The two stores of the server: the channels with their cursors, and the entries of the modules. */
export interface HookStorePair {
  readonly channels: HookChannelStore;
  readonly registry: HookRegistryStore;
}

/** The options of `hookStores.attachMemory`. */
export interface HookStoreAttachOptions {
  /**
   * Lets the memory stores run outside `development` and `test`, with the reason (a text that is
   * not empty; read, never judged): `{ memory: { reason: 'one pod, a demo' } }`. The variable
   * `HOOK_STORE_MEMORY_REASON` says the same; an empty text of one never hides the other.
   */
  readonly memory?: { readonly reason: string };
}

/** What memory stores risk, for the warnings and the refusal. */
const MEMORY_RISK =
  'Memory stores lose every channel item, cursor, rule, level and maintenance when the pod dies, and a second replica sees none of them';

/**
 * The stores the server keeps its state in (the leyyo store convention, leyyo/common-mono
 * `docs/stores.md`): the application attaches them once, before the first use
 * (`HookStoreRecords.create().configure({ store }).attach()`, or `hookStores.attachMemory()`);
 * the plumbing and the modules read them here. Without an attached pair a memory one is made at
 * the first use, so one process and the tests need no setup. A memory pair, however it was
 * attached (by the application, by `HookAppSetup`, by a first use), is checked against the
 * environment once: free in `development` and `test`, elsewhere only with a stated reason.
 */
class HookStores {
  private _pair: HookStorePair | undefined;
  private _isMemory = false;
  private _memory: HookStoreAttachOptions['memory'];
  /** Whether the memory pair passed the check: it is checked, and logged, once. */
  private _isMemoryChecked = false;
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

  /**
   * Attaches stores in the memory of the process; as `attach`. Checked against the environment
   * here when the config is loaded, else at the open or at the first use after the load.
   * @throws {DeveloperError} `leyyo.playbook.hook.store.memory-refused` outside `development` and
   * `test` without a reason (`options.memory.reason` or `HOOK_STORE_MEMORY_REASON`); nothing is
   * attached then.
   */
  attachMemory(options: HookStoreAttachOptions = {}): HookStorePair {
    if (this._pair === undefined) {
      // Checked before it is attached: a refused pair is never left behind.
      this._isMemoryChecked = this._checkMemory(options.memory);
    }
    const pair = this.attach({
      channels: new MemoryHookChannelStore(),
      registry: new MemoryHookRegistryStore(),
    });
    this._isMemory = true;
    this._memory = options.memory;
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

  /**
   * Checks an attached memory pair against the environment, when it was not yet (one attached
   * before the config was loaded); attached stores of another kind, and none, pass.
   * @throws {DeveloperError} `leyyo.playbook.hook.store.memory-refused` outside `development` and
   * `test` without a reason.
   */
  checkMemory(): void {
    if (this._isMemory && !this._isMemoryChecked) {
      this._isMemoryChecked = this._checkMemory(this._memory);
    }
  }

  /**
   * Opens both stores; once, whoever asks first.
   * @throws {DeveloperError} `leyyo.playbook.hook.store.memory-refused` for memory stores outside
   * `development` and `test` without a reason.
   */
  open(): Promise<void> {
    const pair = this._get();
    this._opened ??= pair.channels.open().then(() => pair.registry.open());
    return this._opened;
  }

  /** Forgets the stores: the next use makes memory ones, or a test attaches its own. Only for tests. */
  $testReset(): void {
    this._pair = undefined;
    this._isMemory = false;
    this._memory = undefined;
    this._isMemoryChecked = false;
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

  /**
   * The pair, a memory one at the first use. A memory pair attached before the config was loaded
   * is checked here: a process that never opens its stores has no start to fail at, so the first
   * use after the load checks.
   */
  private _get(): HookStorePair {
    const pair = this._pair ?? this.attachMemory();
    this.checkMemory();
    return pair;
  }

  /**
   * Checks memory stores against the environment (the org's rule on setups that are not
   * preferred): free in `development` and `test`, a reason everywhere else, logged once with it.
   * @returns whether it was decided; `false` before the config stage, where the variable cannot
   * be read yet.
   * @throws {DeveloperError} `leyyo.playbook.hook.store.memory-refused`.
   */
  private _checkMemory(memory: HookStoreAttachOptions['memory']): boolean {
    const environment = deployment.environment;
    if (environment === 'development' || environment === 'test') {
      developerWarnings.warn(
        'leyyo.playbook.hook.store.memory',
        'The hook server keeps its state in memory',
        {
          hint: `${MEMORY_RISK}; outside development and test it needs a reason.`,
          fix: 'Use a shared store: HOOK_STORE_DRIVER=postgres with the SQL_POSTGRES_* keys.',
        },
      );
      return true;
    }
    if (!config.isLoaded) {
      return false;
    }
    // The option first, the variable second; an empty text of one never hides the other.
    const reason = [memory?.reason, config.get(HookStoreConfig).memoryReason].find(
      (i) => typeof i === 'string' && i.trim() !== '',
    );
    if (reason === undefined) {
      throw new DeveloperError(
        'leyyo.playbook.hook.store.memory-refused',
        `The hook server would keep its state in memory in ${environment}`,
        {
          environment,
          hint: `${MEMORY_RISK}, so it runs outside development and test only with a stated reason.`,
          fix: "For one pod whose state may be lost, state why; one line is enough:\nHOOK_STORE_MEMORY_REASON='one pod, a demo'\n(or hookStores.attachMemory({ memory: { reason: 'one pod, a demo' } })). With several replicas or state to keep, use a shared store: HOOK_STORE_DRIVER=postgres with the SQL_POSTGRES_* keys.",
        },
      );
    }
    developerWarnings.warn(
      'leyyo.playbook.hook.store.memory.exception',
      `The hook server keeps its state in memory in ${environment}`,
      {
        environment,
        reason,
        hint: `The reason is taken as given and cannot be checked. ${MEMORY_RISK}.`,
      },
    );
    return true;
  }
}

/** The stores of the server. */
export const hookStores = new HookStores();
