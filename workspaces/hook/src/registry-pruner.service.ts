import { config, Injectable, logger, OnReady, OnShutdown } from '@leyyo/core';
import { RegistryConfig } from './config/registry.config.ts';
import { hookChannels } from './hooks/hook-channels.ts';
import { loggerRegistry } from './logger/logger-registry.ts';
import { schedulerRegistry } from './scheduler/scheduler-registry.ts';
import { sourceRegistry } from './sources/source-registry.ts';

const log = logger.named('leyyo.playbook.hook.RegistryPruner');

/**
 * Forgets what aged out every `REGISTRY_PRUNE_INTERVAL_MS`: the pods of the scheduler registry,
 * the closed connections of the source registry, the idle groups of the channels and the logger
 * levels whose `until` came. The reads
 * prune too, so the timer only keeps memory down while nobody reads. The timer does not keep the
 * process alive (`unref`) and stops at shutdown.
 */
@Injectable()
export class RegistryPruner {
  private _timer: ReturnType<typeof setInterval> | undefined;

  /** Starts the timer; once. */
  @OnReady()
  start(): void {
    if (this._timer !== undefined) {
      return;
    }
    const { pruneIntervalMs } = config.get(RegistryConfig);
    this._timer = setInterval(
      () => {
        this.prune();
      },
      Math.max(1, pruneIntervalMs),
    );
    this._timer.unref();
  }

  /** Prunes every registry and the channels once; a failure is logged, the next tick tries again. */
  prune(): void {
    try {
      hookChannels.prune();
      schedulerRegistry.prune();
      sourceRegistry.prune();
    } catch (e) {
      log.warn('pruning failed', e);
    }
    // A level whose `until` came is removed on the pods; its own timer does it too.
    loggerRegistry.expire().catch((e: unknown) => {
      log.warn('expiring logger levels failed', e);
    });
  }

  /** Stops the timer. */
  @OnShutdown()
  stop(): void {
    clearInterval(this._timer);
    this._timer = undefined;
  }

  /** Whether the timer runs. */
  get isRunning(): boolean {
    return this._timer !== undefined;
  }
}
