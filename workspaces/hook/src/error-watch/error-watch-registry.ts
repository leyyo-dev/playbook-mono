import { BaseError, config, logger } from '@leyyo/core';
import { RegistryConfig } from '../config/registry.config.ts';
import type { ErrorRuleLevel } from './error-rule-level.ts';
import { HookLimitReachedError } from '../hooks/errors/hook-limit-reached.error.ts';
import { hookChannels, type HookSender } from '../hooks/hook-channels.ts';
import { hookStores } from '../store/hook-stores.ts';
import { RegistryMirror } from '../store/registry-mirror.ts';

/** The channels of the errors area (leyyo/common-mono `docs/hooks.md`, section 6.8). */
const ERROR_WATCH_CHANNELS = {
  /** Up: an error a service created while it is watched (`ErrorRaised` of `@leyyo/app-hub`). */
  raised: 'errors.raised',
  /** Down, every pod: the names to turn on and off (`ErrorWatch`); written by the server only. */
  watchChanged: 'errors.watch-changed',
  /** Request: `{ service }`, answered with the whole watch of the service. */
  watched: 'errors.watched',
  /** Written by the server only: an alert of a rule, for a notifier or the panel to poll. */
  alerted: 'errors.alerted',
} as const;

/** An alert as the server writes it on `errors.alerted` and hands it to the notifiers. */
export interface ErrorAlert {
  readonly service: string;
  readonly name: string;
  /** The rule whose count was reached. */
  readonly rule: string;
  /** The errors counted in the window. */
  readonly count: number;
  readonly withinMs: number;
  /** The errors of the service and name since the count began. */
  readonly total: number;
  /** The message of the last error. */
  readonly message: unknown;
  readonly lastAt: string;
  /** When the alert was written, ISO 8601. */
  readonly at: string;
}

/**
 * Delivers the alerts outside the hook server: a webhook (`webhookErrorAlertNotifier`), a chat
 * message, a ticket. `errorWatchRegistry.addNotifier(notifier)` adds one; each alert reaches every
 * notifier, after it was written on `errors.alerted`.
 */
export interface ErrorAlertNotifier {
  /** For logs: `webhook:ops`. */
  readonly name: string;
  /** Delivers one alert; a failure is logged, never retried here (a webhook retries itself). */
  notify(alert: ErrorAlert): Promise<void>;
}

/** An alert of a rule: `count` errors of a service within `withinMs`. */
export interface ErrorAlertRule {
  readonly count: number;
  readonly withinMs: number;
}

/**
 * What the server does when an error is raised, set by an operator at run time: the error's FQN
 * (or a `prefix.*` over whole parts, or `*`), for one service or for every service.
 */
export interface ErrorRule {
  readonly name: string;
  /** The service it is for; every service without it. */
  readonly service?: string;
  /** The level the server logs a raised error at. */
  readonly level: ErrorRuleLevel;
  /** When set, `errors.alerted` is written once `count` errors came within `withinMs`. */
  readonly alert?: ErrorAlertRule;
  readonly reason?: string;
  readonly by?: string;
  /**
   * When it was set, ISO 8601.
   * @see ISO 8601
   */
  readonly changedAt: string;
}

/** A rule as an operator sets it. */
type ErrorRuleInput = Omit<ErrorRule, 'changedAt' | 'level'> & {
  readonly level?: ErrorRuleLevel;
};

/** The count of one error name of one service, as the server heard of it. */
export interface ErrorCount {
  readonly service: string;
  readonly name: string;
  /** The errors told of: a folded message (`count` of `ErrorRaised`) counts as many. */
  readonly count: number;
  /** The messages taken on `errors.raised`. */
  readonly messages: number;
  /**
   * The first and the last error, ISO 8601, as the services told them.
   * @see ISO 8601
   */
  readonly firstAt: string;
  readonly lastAt: string;
  /** The pods that told of it, the latest last (at most 20). */
  readonly pods: readonly string[];
  /** The message, params and correlation id of the last one. */
  readonly last: Readonly<Record<string, unknown>>;
  /** The rule that matched it last; none when no rule matches (anymore). */
  readonly rule?: string;
  /**
   * When the last alert was written, ISO 8601.
   * @see ISO 8601
   */
  readonly alertedAt?: string;
}

/** A command the server wrote on `errors.watch-changed`. */
export interface ErrorWatchCommand {
  readonly channel: string;
  readonly service?: string;
  readonly version: number;
  readonly on: readonly string[];
  readonly off: readonly string[];
  readonly queuedAt: string;
}

/** What a change of a rule did: the rule as kept (none after a removal) and the commands. */
export interface ErrorRuleChange {
  readonly rule?: ErrorRule;
  readonly commands: readonly ErrorWatchCommand[];
}

/** What the registry forgot since the start. */
interface ErrorWatchDropped {
  /** Counts dropped over `REGISTRY_MAX_ERROR_COUNTS`. */
  readonly counts: number;
  /** Malformed messages on `errors.raised`. */
  readonly malformed: number;
}

/** A count as kept: its view and the window of its alert. */
interface CountState {
  view: ErrorCount;
  /** When the alert window started (server time, ms) and what it counted. */
  windowStart: number;
  windowCount: number;
  hasAlerted: boolean;
}

/** A watched name: `*`, an FQN or name, or `prefix.*` (the pattern of `@leyyo/app-hub`). */
export const ERROR_NAME_PATTERN = /^(\*|[A-Za-z0-9_$-]+(\.[A-Za-z0-9_$-]+)*(\.\*)?)$/;

const UNKNOWN_SERVICE = 'unknown';
const MAX_PODS_PER_COUNT = 20;
const GLOBAL = '';

const log = logger.named('leyyo.playbook.hook.ErrorWatchRegistry');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const textOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

/** How well a rule's name matches an error name: -1 not at all, longer is better. */
const scoreOf = (pattern: string, name: string): number => {
  if (pattern === name) {
    return Number.MAX_SAFE_INTEGER;
  }
  if (pattern === '*') {
    return 0;
  }
  return pattern.endsWith('.*') && name.startsWith(pattern.slice(0, -1)) ? pattern.length : -1;
};

/**
 * The module of the errors area (`docs/hooks.md`, section 6.8): the rules an operator sets at run
 * time (which errors are watched, for which service, at which level they are logged, when they
 * alert), the watch they make for every service (sent down on `errors.watch-changed`, the whole of
 * it answered on `errors.watched` when a pod starts), and what is done with each `errors.raised`:
 * logged at its rule's level, counted per service and name, and an alert written on
 * `errors.alerted` when the rule's count is reached within its time. Nothing needs a deploy of the
 * services: the watch reaches every pod at once, and a new pod asks for it.
 */
class ErrorWatchRegistry {
  /** The rules by service (`''` for every service), then by name. */
  private readonly _rules = new Map<string, Map<string, ErrorRule>>();
  /** The counts by `service name`; least recently raised first. */
  private readonly _counts = new Map<string, CountState>();
  private _version = 0;
  private _isRegistered = false;
  private _notifiers: readonly ErrorAlertNotifier[] = [];
  private _dropped: ErrorWatchDropped = { counts: 0, malformed: 0 };
  /** The rules are written through to the registry store (the kind `error-rule`); the counts are not. */
  private readonly _mirror = new RegistryMirror('error-watch', {
    'error-rule': {
      read: (key) => {
        const [scope = GLOBAL, name = ''] = key.split('\n');
        const kept = this._rules.get(scope)?.get(name);
        return kept === undefined ? undefined : { ...kept };
      },
      restore: (entries) => {
        this._rules.clear();
        for (const { value } of entries) {
          const rule = value as unknown as ErrorRule;
          const scope = rule.service ?? GLOBAL;
          const kept = this._rules.get(scope) ?? new Map<string, ErrorRule>();
          kept.set(rule.name, rule);
          this._rules.set(scope, kept);
        }
      },
    },
  });

  /** Registers the errors area on the plumbing; once. */
  register(): void {
    if (this._isRegistered) {
      return;
    }
    this._isRegistered = true;
    const ch = ERROR_WATCH_CHANNELS;
    hookChannels.onEvent(ch.raised, (data, sender) => this.raised(data, sender));
    hookChannels.onRequest(ch.watched, async (data) => {
      // Another replica may have changed a rule since this one last read the store.
      await this.sync();
      return this.watchOf(isRecord(data) ? textOf(data['service']) : undefined);
    });
    // Only the server writes them: a service's post to them is refused.
    hookChannels.reserve(ch.watchChanged);
    hookChannels.reserve(ch.alerted);
  }

  /**
   * Takes `errors.raised`: counts it for its service and name (a folded message as its `count`),
   * logs it at the level of the rule that matches it best (`info` without one) and writes an alert
   * when the rule's count is reached within its time. A malformed message is dropped and counted.
   */
  async raised(data: unknown, sender: HookSender): Promise<void> {
    if (!isRecord(data) || textOf(data['name']) === undefined) {
      this._dropped = { ...this._dropped, malformed: this._dropped.malformed + 1 };
      log.warn('malformed raised error dropped', { transport: sender.transport });
      return;
    }
    const name = data['name'] as string;
    const service = textOf(data['service']) ?? UNKNOWN_SERVICE;
    const pod = textOf(data['pod']);
    const folded = data['count'];
    const n = typeof folded === 'number' && Number.isSafeInteger(folded) && folded > 0 ? folded : 1;
    const now = Date.now();
    const at = textOf(data['at']) ?? new Date(now).toISOString();
    const rule = this.ruleOf(service, name);
    const state = this._countOf(service, name, textOf(data['firstAt']) ?? at, now);
    const pods =
      pod === undefined ? state.view.pods : [...state.view.pods.filter((p) => p !== pod), pod];
    const view = state.view;
    state.view = {
      service: view.service,
      name: view.name,
      count: view.count + n,
      messages: view.messages + 1,
      firstAt: view.firstAt,
      lastAt: at,
      pods: pods.slice(-MAX_PODS_PER_COUNT),
      last: {
        message: data['message'],
        ...(data['params'] === undefined ? {} : { params: data['params'] }),
        ...(data['items'] === undefined ? {} : { items: data['items'] }),
        ...(data['correlationId'] === undefined ? {} : { correlationId: data['correlationId'] }),
      },
      ...(rule === undefined ? {} : { rule: rule.name }),
      ...(view.alertedAt === undefined ? {} : { alertedAt: view.alertedAt }),
    };
    this._log(rule, state.view, n);
    if (rule?.alert !== undefined) {
      await this._alert(rule, rule.alert, state, n, now);
    }
  }

  /**
   * Sets a rule (a new one, or a change of the one of its name and service) and sends the watch
   * that changed: a name newly watched by a service goes down on `errors.watch-changed`.
   * @throws {HookLimitReachedError} for a new rule past `REGISTRY_MAX_RULES`.
   */
  async setRule(input: ErrorRuleInput): Promise<ErrorRuleChange> {
    await this.sync();
    const scope = input.service ?? GLOBAL;
    const rules = this._rules.get(scope);
    if (rules?.has(input.name) !== true && this.rules().length >= this._maxRules()) {
      throw new HookLimitReachedError('error rules', this._maxRules());
    }
    const wasWatched = this._isNameWatched(scope, input.name);
    const rule: ErrorRule = {
      ...input,
      level: input.level ?? 'warn',
      changedAt: new Date().toISOString(),
    };
    const kept = rules ?? new Map<string, ErrorRule>();
    kept.set(rule.name, rule);
    this._rules.set(scope, kept);
    this._mirror.touch('error-rule', `${scope}\n${rule.name}`);
    // In the store before the command goes out: a pod that asks right after it gets it.
    await this._mirror.settled();
    log.warn('error rule set', { ...rule });
    const commands = wasWatched ? [] : [await this._send(input.service, [rule.name], [])];
    return { rule, commands };
  }

  /**
   * Removes a rule and sends the watch that changed: a name no rule of a service watches anymore
   * goes down as `off`. A rule for every service removed turns its name off everywhere, then on
   * again for the services that keep a rule of their own for it. Removing a rule that is not kept
   * changes nothing.
   */
  async removeRule(name: string, service?: string): Promise<ErrorRuleChange> {
    await this.sync();
    const scope = service ?? GLOBAL;
    const rules = this._rules.get(scope);
    if (rules?.delete(name) !== true) {
      return { commands: [] };
    }
    if (rules.size === 0) {
      this._rules.delete(scope);
    }
    this._mirror.touch('error-rule', `${scope}\n${name}`);
    await this._mirror.settled();
    log.warn('error rule removed', { name, ...(service === undefined ? {} : { service }) });
    if (service !== undefined) {
      return {
        commands: this._isNameWatched(GLOBAL, name) ? [] : [await this._send(service, [], [name])],
      };
    }
    const commands = [await this._send(undefined, [], [name])];
    for (const [own, kept] of this._rules) {
      if (own !== GLOBAL && kept.has(name)) {
        commands.push(await this._send(own, [name], []));
      }
    }
    return { commands };
  }

  /** Builds the rules again from the registry store; the application does at its start. */
  load(): Promise<void> {
    return this._mirror.load();
  }

  /**
   * `load` when replicas share the store, and the version of the last change any of them made
   * (the store's counter), so a watch answered here is never marked older than it is.
   */
  async sync(): Promise<void> {
    if (!this._mirror.isShared) {
      return;
    }
    await this._mirror.load();
    this._version = Math.max(this._version, await hookStores.registry.current('errors-version'));
  }

  /** The rules, those for every service first, then by service and name. */
  rules(): readonly ErrorRule[] {
    return [...this._rules.keys()]
      .sort()
      .flatMap((scope) =>
        [...(this._rules.get(scope)?.values() ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
      );
  }

  /**
   * The rule a raised error of a service follows: one of the service before one for every
   * service; within them the name itself, then the longest `prefix.*`, then `*`.
   */
  ruleOf(service: string, name: string): ErrorRule | undefined {
    for (const scope of [service, GLOBAL]) {
      let best: ErrorRule | undefined;
      let bestScore = -1;
      for (const rule of this._rules.get(scope)?.values() ?? []) {
        const score = scoreOf(rule.name, name);
        if (score > bestScore) {
          best = rule;
          bestScore = score;
        }
      }
      if (best !== undefined) {
        return best;
      }
    }
    return undefined;
  }

  /**
   * The whole watch of a service, the answer of `errors.watched`: the names of its own rules and
   * of the rules for every service, with the version of the last change.
   */
  watchOf(service?: string): { version: number; on: string[]; off: string[] } {
    const names = new Set(this._rules.get(GLOBAL)?.keys());
    if (service !== undefined) {
      for (const name of this._rules.get(service)?.keys() ?? []) {
        names.add(name);
      }
    }
    return { version: this._version, on: [...names].sort(), off: [] };
  }

  /** The counts, the most recently raised first. */
  counts(): readonly ErrorCount[] {
    return [...this._counts.values()].map((c) => c.view).reverse();
  }

  /** What was forgotten or dropped since the start. */
  get dropped(): ErrorWatchDropped {
    return this._dropped;
  }

  /**
   * Adds a notifier that delivers every alert outside the hook server; answers what removes it.
   */
  addNotifier(notifier: ErrorAlertNotifier): () => void {
    this._notifiers = [...this._notifiers, notifier];
    return () => {
      this._notifiers = this._notifiers.filter((n) => n !== notifier);
    };
  }

  /** Forgets every rule and count, the version, the counts dropped and the notifiers. Only for tests. */
  $testReset(): void {
    this._notifiers = [];
    this._rules.clear();
    this._counts.clear();
    this._version = 0;
    this._dropped = { counts: 0, malformed: 0 };
    this._mirror.$testReset();
    hookStores.$testResetRegistry();
  }

  /** Whether a name is watched for a scope: by a rule of its own or one for every service. */
  private _isNameWatched(scope: string, name: string): boolean {
    return (
      this._rules.get(scope)?.has(name) === true || this._rules.get(GLOBAL)?.has(name) === true
    );
  }

  /**
   * Writes a change of the watch, with a version above every one before: the time in ms, or one
   * more when two changes come within one, so a server that restarts goes on above its old ones.
   */
  private async _send(
    service: string | undefined,
    on: string[],
    off: string[],
  ): Promise<ErrorWatchCommand> {
    // From the store's counter: above every version before, also another replica's.
    this._version = await this._mirror.advance(
      'errors-version',
      Math.max(this._version + 1, Date.now()),
    );
    const channel = ERROR_WATCH_CHANNELS.watchChanged;
    const command = {
      ...(service === undefined ? {} : { service }),
      version: this._version,
      on,
      off,
    };
    await hookChannels.write(channel, command);
    return { channel, ...command, queuedAt: new Date().toISOString() };
  }

  /** The count of a service and name, last in the map; the least recently raised over the limit go. */
  private _countOf(service: string, name: string, firstAt: string, now: number): CountState {
    const key = `${service} ${name}`;
    const known = this._counts.get(key);
    this._counts.delete(key);
    const state: CountState = known ?? {
      view: { service, name, count: 0, messages: 0, firstAt, lastAt: firstAt, pods: [], last: {} },
      windowStart: now,
      windowCount: 0,
      hasAlerted: false,
    };
    this._counts.set(key, state);
    const max = Math.max(1, config.get(RegistryConfig).maxErrorCounts);
    let dropped = 0;
    while (this._counts.size > max) {
      const oldest = this._counts.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this._counts.delete(oldest);
      dropped++;
    }
    if (dropped > 0) {
      this._dropped = { ...this._dropped, counts: this._dropped.counts + dropped };
      log.info('error counts forgotten over REGISTRY_MAX_ERROR_COUNTS', { dropped, max });
    }
    return state;
  }

  /** Logs a raised error at its rule's level; `info` without a rule, nothing when `silent`. */
  private _log(rule: ErrorRule | undefined, count: ErrorCount, n: number): void {
    const level = rule?.level ?? 'info';
    if (level === 'silent') {
      return;
    }
    log[level]('error raised in a service', {
      service: count.service,
      name: count.name,
      message: count.last['message'],
      count: n,
      total: count.count,
      ...(count.pods.length === 0 ? {} : { pod: count.pods[count.pods.length - 1] }),
      ...(count.last['correlationId'] === undefined
        ? {}
        : { correlationId: count.last['correlationId'] }),
      ...(rule === undefined ? { isWatched: false } : { rule: rule.name }),
    });
  }

  /**
   * Counts the errors in the alert window of their count (it starts with the first error after
   * the last one ended) and writes one alert per window, once the rule's count is reached.
   */
  private async _alert(
    rule: ErrorRule,
    alert: ErrorAlertRule,
    state: CountState,
    n: number,
    now: number,
  ): Promise<void> {
    if (now - state.windowStart >= alert.withinMs) {
      state.windowStart = now;
      state.windowCount = 0;
      state.hasAlerted = false;
    }
    state.windowCount += n;
    if (state.hasAlerted || state.windowCount < alert.count) {
      return;
    }
    state.hasAlerted = true;
    const alertedAt = new Date(now).toISOString();
    state.view = { ...state.view, alertedAt };
    const alerted: ErrorAlert = {
      service: state.view.service,
      name: state.view.name,
      rule: rule.name,
      count: state.windowCount,
      withinMs: alert.withinMs,
      total: state.view.count,
      message: state.view.last['message'],
      lastAt: state.view.lastAt,
      at: alertedAt,
    };
    log.error('error alert', { ...alerted });
    await hookChannels.write(ERROR_WATCH_CHANNELS.alerted, alerted);
    // Not awaited: a slow or failing notifier never holds the errors that come in.
    for (const notifier of this._notifiers) {
      notifier.notify(alerted).catch((e: unknown) => {
        log.warn('an error alert could not be delivered', BaseError.cast(e), {
          notifier: notifier.name,
          service: alerted.service,
          name: alerted.name,
        });
      });
    }
  }

  private _maxRules(): number {
    return Math.max(1, config.get(RegistryConfig).maxRules);
  }
}

/** The errors module of the server. */
export const errorWatchRegistry = new ErrorWatchRegistry();
