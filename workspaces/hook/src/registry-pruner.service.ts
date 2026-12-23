import {
  backgroundWork,
  config,
  Injectable,
  logger,
  OnReady,
  OnShutdown,
  type StopWork,
} from '@leyyo/core';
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
 * prune too, so the loop only keeps memory down while nobody reads. The loop runs on
 * `backgroundWork` of `@leyyo/core` (it never keeps the process alive, and runs at the ticks of a
 * platform cron on an edge isolate) and stops at shutdown.
 */
@Injectable()
export class RegistryPruner {
  private _stopLoop: StopWork | undefined;

  /** Starts the loop; once. */
  @OnReady()
  start(): void {
    if (this._stopLoop !== undefined) {
      return;
    }
    const { pruneIntervalMs } = config.get(RegistryConfig);
    this._stopLoop = backgroundWork.every(
      'leyyo.playbook.hook.RegistryPruner.prune',
      Math.max(1, pruneIntervalMs),
      () => {
        this.prune();
      },
    );
  }

  /**
   * Prunes every registry and the channels once; a failure is logged, the next tick tries again.
   * What writes is one piece of deferred work (`backgroundWork.defer`), so the application's stop
   * waits for it before the channels close: the channel store drops its idle groups, what the
   * registries forgot leaves the registry store, and the expiry of the logger levels writes to
   * the channels.
   */
  prune(): void {
    try {
      schedulerRegistry.prune();
      sourceRegistry.prune();
    } catch (e) {
      log.warn('pruning failed', e);
    }
    backgroundWork.defer(this._pruneStores());
  }

  /** The part of a prune that writes to the stores; each step logs its own failure. */
  private async _pruneStores(): Promise<void> {
    const steps: readonly (readonly [string, () => Promise<void>])[] = [
      ['pruning the channel store failed', () => hookChannels.prune()],
      ['writing what the registries forgot failed', () => schedulerRegistry.settled()],
      ['writing what the registries forgot failed', () => sourceRegistry.settled()],
      // A level whose `until` came is removed on the pods; its own timer does it too.
      ['expiring logger levels failed', () => loggerRegistry.expire()],
    ];
    for (const [message, step] of steps) {
      try {
        await step();
      } catch (e) {
        log.warn(message, e);
      }
    }
  }

  /** Stops the loop. */
  @OnShutdown()
  stop(): void {
    this._stopLoop?.();
    this._stopLoop = undefined;
  }

  /** Whether the loop runs. */
  get isRunning(): boolean {
    return this._stopLoop !== undefined;
  }
}
