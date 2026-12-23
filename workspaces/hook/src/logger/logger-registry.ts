import {
  backgroundWork,
  BadRequestError,
  config,
  logger,
  type LogLevel,
  type StopWork,
} from '@leyyo/core';
import { isDeepStrictEqual } from 'node:util';
import { RegistryConfig } from '../config/registry.config.ts';
import { HookLimitReachedError } from '../hooks/errors/hook-limit-reached.error.ts';
import { hookChannels, type HookSender } from '../hooks/hook-channels.ts';
import type { HookRegistryStore, HookRegistryValue } from '../store/hook-registry-store.ts';
import { hookStores } from '../store/hook-stores.ts';
import { RegistryMirror } from '../store/registry-mirror.ts';

/** The channels of the logger area (leyyo/common-mono `docs/hooks.md`, section 6.5). */
const LOGGER_CHANNELS = {
  /** Up: `{ service, loggers }`, the logger names a service used so far. */
  declared: 'logger.declared',
  /** Down, every pod: `{ service?, version, levels, reason? }`; written by the server only. */
  levelsChanged: 'logger.levels-changed',
  /** Request: `{ service }`, answered with the whole state `{ version, levels }`. */
  levels: 'logger.levels',
} as const;

/** A logger name: `*`, a name or FQN, or `prefix.*` (the keys of `@leyyo/log-levels`). */
const LOGGER_KEY_PATTERN = /^(\*|[A-Za-z0-9_$-]+(\.[A-Za-z0-9_$-]+)*(\.\*)?)$/;

/** A level an operator set for a logger name, on every pod of one service or of every service. */
export interface LoggerLevel {
  /** A logger name (a class's FQN), a `prefix.*` (a namespace) or `*`. */
  readonly key: string;
  readonly level: LogLevel;
  /** The service it is for; every service without it. */
  readonly service?: string;
  /**
   * Until when it holds, ISO 8601; then the server removes it on every pod. Without it, until it
   * is removed.
   * @see ISO 8601
   */
  readonly until?: string;
  readonly reason?: string;
  readonly by?: string;
  /**
   * When it was set, ISO 8601.
   * @see ISO 8601
   */
  readonly setAt: string;
}

/** A level as an operator sets it. */
type LoggerLevelInput = Omit<LoggerLevel, 'setAt'>;

/** A change the server wrote on `logger.levels-changed`. */
export interface LoggerLevelsCommand {
  readonly channel: string;
  readonly service?: string;
  readonly version: number;
  /** A level sets a rule on the pods; `null` removes it. */
  readonly levels: Readonly<Record<string, LogLevel | null>>;
  readonly reason?: string;
  readonly queuedAt: string;
}

/** What a change of a level did: the level as kept (none after a removal) and the commands. */
export interface LoggerLevelChange {
  readonly level?: LoggerLevel;
  readonly commands: readonly LoggerLevelsCommand[];
}

/** The logger names a service declared. */
export interface DeclaredLoggers {
  readonly service: string;
  readonly loggers: readonly string[];
  /**
   * When the server took the declaration, ISO 8601.
   * @see ISO 8601
   */
  readonly declaredAt: string;
}

/** What the registry forgot since the start. */
interface LoggerDropped {
  /** Declarations forgotten over `REGISTRY_MAX_LOGGER_NAMES`. */
  readonly declarations: number;
  /** Levels removed when their `until` came. */
  readonly expired: number;
}

const GLOBAL = '';
/** The kind of the declarations in the registry store. */
const DECLARED_KIND = 'logger-declared';
/** The longest a timer of Node waits (about 24.8 days); a later `until` is waited for in steps. */
const MAX_TIMER_MS = 2_147_483_647;

const log = logger.named('leyyo.playbook.hook.LoggerRegistry');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const textOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

/**
 * The module of the logger area (`docs/hooks.md`, section 6.5): the levels an operator sets for a
 * class or a namespace, on every pod of a service or of every service, optionally until a time.
 * Each change goes down on `logger.levels-changed` with a version above every one before; a pod
 * that starts asks `logger.levels` and takes the whole state (`HUB_LOGGER_SHOULD_FETCH_ON_START`),
 * so a level survives a restart of the pods. It also keeps the logger names the services declare
 * (`logger.declared`), for the panel to choose from. The levels (the kind `logger-level`) are
 * written through to the registry store and the declarations (`logger-declared`) are changed
 * there per event, and the versions
 * come from its counter `logger-version`, so they outlive a restart and replicas agree on them.
 */
class LoggerRegistry {
  /** The levels by service (`''` for every service), then by key. */
  private readonly _levels = new Map<string, Map<string, LoggerLevel>>();
  /** The declarations by service; least recently declared first. */
  private readonly _declared = new Map<string, DeclaredLoggers>();
  private _version = 0;
  private _isRegistered = false;
  /** Cancels the planned expiry of the next `until`. */
  private _cancelExpiry: StopWork | undefined;
  private _dropped: LoggerDropped = { declarations: 0, expired: 0 };
  private readonly _mirror: RegistryMirror;

  /** @param _store The registry store of this copy; the server's unless a test plays a replica. */
  constructor(private readonly _store: () => HookRegistryStore = () => hookStores.registry) {
    this._mirror = new RegistryMirror(
      'logger',
      {
        'logger-level': {
          read: (key) => {
            const [scope = GLOBAL, name = ''] = key.split('\n');
            const kept = this._levels.get(scope)?.get(name);
            return kept === undefined ? undefined : { ...kept };
          },
          restore: (entries) => {
            this._levels.clear();
            for (const { value } of entries) {
              const level = value as unknown as LoggerLevel;
              const scope = level.service ?? GLOBAL;
              const kept = this._levels.get(scope) ?? new Map<string, LoggerLevel>();
              kept.set(level.key, level);
              this._levels.set(scope, kept);
            }
            this._arm();
          },
        },
        [DECLARED_KIND]: {
          restore: (entries) => {
            this._declared.clear();
            for (const { key, value } of entries) {
              this._declared.set(key, value as unknown as DeclaredLoggers);
            }
          },
        },
      },
      this._store,
    );
  }

  /** Registers the logger area on the plumbing; once. */
  register(): void {
    if (this._isRegistered) {
      return;
    }
    this._isRegistered = true;
    hookChannels.onEvent(LOGGER_CHANNELS.declared, (data, sender) => this.declared(data, sender));
    hookChannels.onRequest(LOGGER_CHANNELS.levels, async (data) => {
      // Another replica may have changed a level since this one last read the store.
      await this.sync();
      return this.stateOf(isRecord(data) ? textOf(data['service']) : undefined);
    });
    // Only the server writes it: a service's post to it is refused.
    hookChannels.reserve(LOGGER_CHANNELS.levelsChanged);
  }

  /**
   * Takes `logger.declared`: the names replace the service's last declaration in the store, and
   * the least recently declared services the store has over `REGISTRY_MAX_LOGGER_NAMES` names
   * are forgotten (one declared again since it was listed stays). Resolves once that is done.
   */
  declared(data: unknown, sender: HookSender): Promise<void> {
    const loggers = isRecord(data) ? data['loggers'] : undefined;
    const service = isRecord(data) ? textOf(data['service']) : undefined;
    if (service === undefined || !Array.isArray(loggers)) {
      log.warn('malformed logger declaration dropped', { transport: sender.transport });
      return Promise.resolve();
    }
    const max = Math.max(1, config.get(RegistryConfig).maxLoggerNames);
    const names = [...new Set(loggers.filter((l): l is string => textOf(l) !== undefined))]
      .sort()
      .slice(0, max);
    const declaration: DeclaredLoggers = {
      service,
      loggers: names,
      declaredAt: new Date().toISOString(),
    };
    return this._mirror.change(async (store) => {
      const written = await store.modify(DECLARED_KIND, service, () => ({ ...declaration }));
      this._setDeclared(service, written);
      const entries = await store.list(DECLARED_KIND);
      const sizeOf = (value: HookRegistryValue): number =>
        (value as unknown as DeclaredLoggers).loggers.length;
      let total = entries.reduce((sum, e) => sum + sizeOf(e.value), 0);
      for (const { key, value } of entries) {
        if (total <= max) {
          break;
        }
        if (key === service) {
          continue;
        }
        const was = { isDropped: false };
        const entry = await store.modify(DECLARED_KIND, key, (current) => {
          was.isDropped = current !== undefined && isDeepStrictEqual(current, value);
          return was.isDropped ? undefined : current;
        });
        this._setDeclared(key, entry);
        // What stays was declared again: its new size is counted by the next declaration.
        total -= sizeOf(value);
        if (was.isDropped) {
          this._dropped = { ...this._dropped, declarations: this._dropped.declarations + 1 };
          log.info('logger declaration forgotten over REGISTRY_MAX_LOGGER_NAMES', {
            service: key,
          });
        }
      }
    });
  }

  /**
   * Sets a level and sends it to the pods. A level for every service is sent again for the
   * services that keep one of their own for the key, so theirs still wins on their pods.
   * @throws {BadRequestError} for a key the pods would skip, or an `until` that is no time or is
   * past; {HookLimitReachedError} for a new level past `REGISTRY_MAX_RULES`.
   */
  async set(input: LoggerLevelInput): Promise<LoggerLevelChange> {
    if (!LOGGER_KEY_PATTERN.test(input.key)) {
      throw new BadRequestError({ field: 'key', value: input.key });
    }
    if (input.until !== undefined) {
      const untilMs = Date.parse(input.until);
      if (Number.isNaN(untilMs) || untilMs <= Date.now()) {
        throw new BadRequestError({ field: 'until', value: input.until });
      }
    }
    await this.sync();
    const scope = input.service ?? GLOBAL;
    const kept = this._levels.get(scope) ?? new Map<string, LoggerLevel>();
    const max = Math.max(1, config.get(RegistryConfig).maxRules);
    if (!kept.has(input.key) && this.levels().length >= max) {
      throw new HookLimitReachedError('logger levels', max);
    }
    const { until, ...rest } = input;
    const level: LoggerLevel = {
      ...rest,
      ...(until === undefined ? {} : { until: new Date(until).toISOString() }),
      setAt: new Date().toISOString(),
    };
    kept.set(level.key, level);
    this._levels.set(scope, kept);
    this._mirror.touch('logger-level', `${scope}\n${level.key}`);
    // In the store before the command goes out: a pod that asks right after it gets it.
    await this._mirror.settled();
    log.warn('logger level set', { ...level });
    const commands = [
      await this._send(input.service, { [level.key]: level.level }, input.reason),
      ...(input.service === undefined ? await this._resendOwn(level.key) : []),
    ];
    this._arm();
    return { level, commands };
  }

  /**
   * Removes a level and sends the removal to the pods: on the pods of a service that has a level
   * for every service under the key, that level applies again; a level for every service removed
   * is sent again for the services that keep one of their own. Removing one not kept changes
   * nothing.
   */
  async remove(key: string, service?: string, reason?: string): Promise<LoggerLevelChange> {
    await this.sync();
    const scope = service ?? GLOBAL;
    const kept = this._levels.get(scope);
    if (kept?.delete(key) !== true) {
      return { commands: [] };
    }
    if (kept.size === 0) {
      this._levels.delete(scope);
    }
    this._mirror.touch('logger-level', `${scope}\n${key}`);
    await this._mirror.settled();
    log.warn('logger level removed', {
      key,
      ...(service === undefined ? {} : { service }),
      ...(reason === undefined ? {} : { reason }),
    });
    const fallback = service === undefined ? undefined : this._levels.get(GLOBAL)?.get(key);
    const commands = [
      await this._send(service, { [key]: fallback?.level ?? null }, reason),
      ...(service === undefined ? await this._resendOwn(key) : []),
    ];
    this._arm();
    return { commands };
  }

  /** The levels, those for every service first, then by service and key; expired ones go first. */
  levels(): readonly LoggerLevel[] {
    return [...this._levels.keys()]
      .sort()
      .flatMap((scope) =>
        [...(this._levels.get(scope)?.values() ?? [])].sort((a, b) => a.key.localeCompare(b.key)),
      );
  }

  /**
   * The whole state of a service, the answer of `logger.levels`: the levels for every service and
   * its own over them, with the version of the last change.
   */
  stateOf(service?: string): { version: number; levels: Record<string, LogLevel> } {
    const levels: Record<string, LogLevel> = {};
    for (const scope of service === undefined ? [GLOBAL] : [GLOBAL, service]) {
      for (const level of this._levels.get(scope)?.values() ?? []) {
        if (!this._isExpired(level, Date.now())) {
          levels[level.key] = level.level;
        }
      }
    }
    return { version: this._version, levels };
  }

  /** Builds the levels and the declarations again from the registry store; the application does at its start. */
  load(): Promise<void> {
    return this._mirror.load();
  }

  /**
   * `load` when replicas share the store, and the version of the last change any of them made
   * (the store's counter), so a state answered here is never marked older than it is.
   */
  async sync(): Promise<void> {
    if (!this._mirror.isShared) {
      return;
    }
    await this._mirror.load();
    this._version = Math.max(this._version, await this._store().current('logger-version'));
  }

  /** The logger names of every service, the most recently declared first. */
  declarations(): readonly DeclaredLoggers[] {
    return [...this._declared.values()].reverse();
  }

  /**
   * Removes the levels whose `until` came, on every pod. The timer of the next `until` calls it,
   * the pruner too.
   */
  async expire(): Promise<void> {
    await this.sync();
    const now = Date.now();
    const due = this.levels().filter((l) => this._isExpired(l, now));
    for (const level of due) {
      await this.remove(level.key, level.service, 'until reached');
      this._dropped = { ...this._dropped, expired: this._dropped.expired + 1 };
    }
    this._arm();
  }

  /** What this process forgot since its start. */
  get dropped(): LoggerDropped {
    return this._dropped;
  }

  /** Another replica of the module: its own copy on a registry store. Only for tests. */
  $testReplica(store: HookRegistryStore): LoggerRegistry {
    return new LoggerRegistry(() => store);
  }

  /** Sets a declaration of the copy to what the store holds, the most recently declared last. */
  private _setDeclared(service: string, value: HookRegistryValue | undefined): void {
    this._declared.delete(service);
    if (value !== undefined) {
      this._declared.set(service, value as unknown as DeclaredLoggers);
    }
  }

  /**
   * Forgets every level and declaration, the version and the timer: this copy, and the store's
   * entries when they are kept in memory (an attached store keeps them, as a restart does). Only
   * for tests.
   */
  $testReset(): void {
    this._levels.clear();
    this._declared.clear();
    this._version = 0;
    this._dropped = { declarations: 0, expired: 0 };
    this._mirror.$testReset();
    hookStores.$testResetRegistry();
    this._cancelExpiry?.();
    this._cancelExpiry = undefined;
  }

  private _isExpired(level: LoggerLevel, now: number): boolean {
    return level.until !== undefined && Date.parse(level.until) <= now;
  }

  /** Sends the levels of the services that keep their own for `key` again, after a global change. */
  private async _resendOwn(key: string): Promise<LoggerLevelsCommand[]> {
    const commands: LoggerLevelsCommand[] = [];
    for (const [scope, kept] of this._levels) {
      const own = kept.get(key);
      if (scope !== GLOBAL && own !== undefined) {
        commands.push(await this._send(scope, { [key]: own.level }, own.reason));
      }
    }
    return commands;
  }

  /**
   * Writes a change of the levels, with a version above every one before: the time in ms, or one
   * more than the last when that is higher (two changes within one ms, a replica whose clock is
   * behind). The store's counter gives it, so a server that restarts goes on above its old ones
   * and two replicas never give one version.
   */
  private async _send(
    service: string | undefined,
    levels: Record<string, LogLevel | null>,
    reason: string | undefined,
  ): Promise<LoggerLevelsCommand> {
    this._version = await this._mirror.advance(
      'logger-version',
      Math.max(this._version + 1, Date.now()),
    );
    const channel = LOGGER_CHANNELS.levelsChanged;
    const command = {
      ...(service === undefined ? {} : { service }),
      version: this._version,
      levels,
      ...(reason === undefined ? {} : { reason }),
    };
    await hookChannels.write(channel, command);
    return { channel, ...command, queuedAt: new Date().toISOString() };
  }

  /**
   * Plans the expiry of the next `until` on `backgroundWork` of `@leyyo/core` (it never keeps the
   * process alive). The expiry writes to the channels, so it is deferred work: the application's
   * stop waits for it before the channels close.
   */
  private _arm(): void {
    this._cancelExpiry?.();
    this._cancelExpiry = undefined;
    const next = Math.min(
      ...this.levels().map((l) =>
        l.until === undefined ? Number.POSITIVE_INFINITY : Date.parse(l.until),
      ),
    );
    if (!Number.isFinite(next)) {
      return;
    }
    this._cancelExpiry = backgroundWork.retryLater(
      'leyyo.playbook.hook.LoggerRegistry.expire',
      Math.min(Math.max(0, next - Date.now()), MAX_TIMER_MS),
      () => {
        backgroundWork.defer(
          this.expire().catch((e: unknown) => {
            log.warn('expiring logger levels failed', e);
          }),
        );
      },
    );
  }
}

/** The logger module of the server. */
export const loggerRegistry = new LoggerRegistry();
