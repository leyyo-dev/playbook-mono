import {
  backgroundWork,
  config,
  Injectable,
  logger,
  OnReady,
  OnShutdown,
  type StopWork,
} from '@leyyo/core';
import { HookStoreConfig } from './config/hook-store.config.ts';
import { errorWatchRegistry } from './error-watch/error-watch-registry.ts';
import { loggerRegistry } from './logger/logger-registry.ts';
import { maintenanceRegistry } from './maintenance/maintenance-registry.ts';
import { schedulerRegistry } from './scheduler/scheduler-registry.ts';
import { sourceRegistry } from './sources/source-registry.ts';
import { hookStores } from './store/hook-stores.ts';

const log = logger.named('leyyo.playbook.hook.HookStoreHost');

/** The modules whose copies are built from the registry store. */
const MODULES = {
  maintenance: maintenanceRegistry,
  logger: loggerRegistry,
  'error-watch': errorWatchRegistry,
  scheduler: schedulerRegistry,
  sources: sourceRegistry,
} as const;

/**
 * Opens the stores when the application gets ready and builds the copy of every module from the
 * registry store, so a restart goes on with the maintenances, levels, rules, pods, runs and
 * connections it had. On a shared store it builds them again every `HOOK_STORE_REFRESH_MS`
 * (a loop of `backgroundWork`), so a replica sees what the others wrote; one process has nothing
 * to catch up with and runs no loop.
 */
@Injectable()
export class HookStoreHost {
  private _stopLoop: StopWork | undefined;

  /**
   * Opens the stores and loads the modules; once.
   * @throws {DeveloperError} `leyyo.record.missing-collection`, `leyyo.record.store.not-found`
   * from a records store that opens.
   */
  @OnReady()
  async start(): Promise<void> {
    if (this._stopLoop !== undefined) {
      return;
    }
    await hookStores.open();
    for (const module of Object.values(MODULES)) {
      await module.load();
    }
    const stores = { channels: hookStores.channels.name, registry: hookStores.registry.name };
    if (!hookStores.registry.isShared) {
      log.info('hook stores opened', stores);
      return;
    }
    const { refreshMs } = config.get(HookStoreConfig);
    this._stopLoop = backgroundWork.every(
      'leyyo.playbook.hook.HookStoreHost.refresh',
      Math.max(1, refreshMs),
      () => this.refresh(),
    );
    log.info('hook stores opened; the modules follow the other replicas', { ...stores, refreshMs });
  }

  /**
   * Builds the copy of every module again from a shared store; a failure of one is logged, the
   * others still run and the next tick tries again.
   */
  async refresh(): Promise<void> {
    for (const [name, module] of Object.entries(MODULES)) {
      try {
        await module.sync();
      } catch (e) {
        log.warn('reading a module from the registry store failed', e, { module: name });
      }
    }
  }

  /** Stops the loop. */
  @OnShutdown()
  stop(): void {
    this._stopLoop?.();
    this._stopLoop = undefined;
  }

  /** Whether the loop of a shared store runs. */
  get isRunning(): boolean {
    return this._stopLoop !== undefined;
  }
}
