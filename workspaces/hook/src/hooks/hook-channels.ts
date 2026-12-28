import {
  BadRequestError,
  config,
  DeveloperError,
  HubConfig,
  hubSigning,
  logger,
} from '@leyyo/core';
import { HookConfig } from '../config/hook.config.ts';
import { ChannelLog, type ChannelLogLimits, type ChannelRead } from './channel-log.ts';
import { HookChannelInvalidError } from './errors/hook-channel-invalid.error.ts';
import { HookChannelReservedError } from './errors/hook-channel-reserved.error.ts';
import { HookChannelUnknownError } from './errors/hook-channel-unknown.error.ts';
import { HookReportRefusedError } from './errors/hook-report-refused.error.ts';
import type { HookPollResponse } from '@leyyo/http';
import { HOOK_CHANNEL_PATTERN, type HookPollMode } from './hook-wire.ts';
import { FQN } from '../leyyo/namespace.ts';

/** Takes the events of a channel; a failure goes back to the transport (an error answer, a retry). */
type HookEventHandler = (data: unknown) => void | Promise<void>;

/** Answers the requests of a channel; a thrown Leyyo error is the refusal. */
type HookRequestHandler = (data: unknown) => unknown;

/** The query of a poll: `?after=&mode=&group=&instance=`. */
interface HookPollQuery {
  readonly after?: string | undefined;
  readonly mode?: string | undefined;
  readonly group?: string | undefined;
  readonly instance?: string | undefined;
}

const log = logger.named(FQN.of('HookChannels'));

const MODES: readonly string[] = ['shared', 'broadcast'] satisfies readonly HookPollMode[];

/**
 * The plumbing of `/leyyo/hooks` (leyyo/common-mono `docs/hooks.md`, sections 3 and 3.1), the
 * same for every area: it keeps what is written to each channel in memory (`ChannelLog`), hands
 * the events to the registered handlers, answers requests through them and serves the polls. It
 * knows no area; the code of an area plugs in with `onEvent`, `onRequest` and `write`.
 * As the central application it signs what it sends down (`hubSigning.sign` with
 * `HUB_SIGNING_KEY`, an Ed25519 private key, section 6.12) and checks what services send up
 * (`hubSigning.openReport` with `HUB_REPORT_KEY`); without the keys both go as they come. The
 * channels it writes itself (the commands, `reserve`) never take a service's post, so a service
 * cannot slip a command into them for the others to poll.
 */
/**
 * The ends of the downstream command channels of every area (`docs/hooks.md` of leyyo/common-mono,
 * 7.4): only the central application sends them, so a holder of a hook token never posts one
 * (pausing every reader of the services), whether or not a module reserved the channel.
 */
const SERVER_ONLY_ENDS: readonly string[] = ['.pause-reader', '.resume-reader'];

class HookChannels {
  private readonly _log = new ChannelLog();
  private readonly _reserved = new Set<string>();
  private readonly _events = new Map<string, HookEventHandler[]>();
  private readonly _requests = new Map<string, HookRequestHandler>();

  /** Adds a handler of a channel's events. */
  onEvent(channel: string, handler: HookEventHandler): void {
    this._checkSetup(channel);
    if (this._reserved.has(channel)) {
      throw new DeveloperError(
        'leyyo.playbook.hook.reserved-handler',
        `${channel} is reserved for the server's own writes, so it takes no events`,
        {
          channel,
          hint: 'A reserved channel is written only by the server; the services post their events to channels of their own.',
          fix: `Take the events on another channel than ${channel}.`,
        },
      );
    }
    const handlers = this._events.get(channel) ?? [];
    handlers.push(handler);
    this._events.set(channel, handlers);
  }

  /**
   * Sets the handler of a channel's requests; one per channel.
   * @throws {DeveloperError} `leyyo.playbook.hook.duplicate-request` for a second one.
   */
  onRequest(channel: string, handler: HookRequestHandler): void {
    this._checkSetup(channel);
    if (this._requests.has(channel)) {
      throw new DeveloperError(
        'leyyo.playbook.hook.duplicate-request',
        `${channel} has a request handler already`,
        {
          channel,
          hint: 'A request on a channel is answered by one handler; a second one would leave it unclear whose answer goes back.',
          fix: `Register the handler of ${channel} once (in the module of its area), or answer the second kind of request on a channel of its own, e.g. hookChannels.onRequest('scheduler.jobs', handler).`,
        },
      );
    }
    this._requests.set(channel, handler);
  }

  /**
   * Reserves a channel the server writes itself (a command channel such as `scheduler.stop-all`):
   * `take` refuses a post to it (`HookChannelReservedError`), so only `write` fills it. A module
   * reserves every channel it writes when it registers.
   * @throws {DeveloperError} `leyyo.playbook.hook.invalid-channel`;
   * `leyyo.playbook.hook.reserved-handler` for a channel that has event handlers.
   */
  reserve(channel: string): void {
    this._checkSetup(channel);
    if (this._events.has(channel)) {
      throw new DeveloperError(
        'leyyo.playbook.hook.reserved-handler',
        `${channel} takes events, so it cannot be reserved`,
        {
          channel,
          hint: 'A reserved channel is written only by the server; the services post their events to channels of their own.',
          fix: `Take the events on another channel, or do not reserve ${channel}.`,
        },
      );
    }
    this._reserved.add(channel);
  }

  /** Whether only the server writes the channel: reserved, or a downstream command of an area. */
  private _isReserved(channel: string): boolean {
    return this._reserved.has(channel) || SERVER_ONLY_ENDS.some((end) => channel.endsWith(end));
  }

  /** The channels only the server writes. */
  get reservedChannels(): readonly string[] {
    return [...this._reserved];
  }

  /** The channels with items, and how many each keeps. */
  channels(): Readonly<Record<string, number>> {
    return this._log.channels();
  }

  /**
   * Takes an event: keeps it on its channel (so it can be polled) and hands it to the channel's
   * handlers, in order, without its signature. A channel without handlers is kept all the same,
   * as a relay channel between services: at most `HOOK_MAX_RELAY_CHANNELS` of them, the least
   * recently written one dropped first. A reserved channel (`reserve`) takes no post, nor does a
   * downstream command of an area (`{area}.pause-reader`, `{area}.resume-reader`).
   * @throws {HookChannelInvalidError} for a malformed channel; {HookChannelReservedError} for a
   * reserved one; {HookReportRefusedError} for an event not signed with `HUB_REPORT_KEY` while it
   * is set; what a handler throws.
   */
  async take(channel: string, data: unknown): Promise<void> {
    this.check(channel);
    if (this._isReserved(channel)) {
      log.warn('a post to a channel only the server writes is refused', { channel });
      throw new HookChannelReservedError(channel);
    }
    const opened = await this._opened(channel, data);
    this._log.append(channel, data, this._limits(), !this._events.has(channel));
    for (const handler of this._events.get(channel) ?? []) {
      await handler(opened);
    }
  }

  /**
   * Answers a request through the channel's handler; an answer that is an object is signed,
   * as a service checks the answers of its resync like the commands.
   * @throws {HookChannelInvalidError}, {HookChannelUnknownError}, {HookReportRefusedError}; what
   * the handler throws.
   */
  async answer(channel: string, data: unknown): Promise<unknown> {
    this.check(channel);
    const handler = this._requests.get(channel);
    if (handler === undefined) {
      throw new HookChannelUnknownError(channel);
    }
    const answer: unknown = await handler(await this._opened(channel, data));
    return this._isRecord(answer) ? this._signed(channel, answer) : answer;
  }

  /**
   * Writes an item for the other side (a command): kept for the polls, signed with
   * `HUB_SIGNING_KEY` when it is set. A service drops a command signed longer ago than
   * `HUB_SIGNATURE_MAX_AGE_MS`, so a pod polling late never applies an old one.
   * @throws {HookChannelInvalidError} for a malformed channel.
   */
  async write(channel: string, data: object): Promise<void> {
    this.check(channel);
    this._log.append(channel, await this._signed(channel, data), this._limits());
  }

  /**
   * Answers a poll (`docs/hooks.md`, section 3). `broadcast` reads after the caller's cursor
   * (`after`) and keeps nothing per instance. `shared` reads after the cursor the server keeps
   * for the channel and the `group` and moves it past the items before answering, so each item
   * reaches one poll of the group; a new group starts where a first broadcast poll would, at the
   * oldest item kept. The cursor moves in one turn of the event loop, so two polls of a group
   * never get the same items. Without a `mode` (an older transport), a poll with a `group` is `shared`, one
   * without reads by its cursor. `instance` is only for bookkeeping. A poll never makes a channel;
   * each channel keeps at most `HOOK_MAX_GROUPS` groups, and drops one not polled for
   * `HOOK_GROUP_IDLE_MS` (it starts again at the oldest item kept).
   * @throws {HookChannelInvalidError}; `BadRequestError` for an unknown mode.
   */
  poll(channel: string, query: HookPollQuery): HookPollResponse {
    this.check(channel);
    const { mode, group } = query;
    if (mode !== undefined && !MODES.includes(mode)) {
      throw new BadRequestError({ field: 'mode', value: mode });
    }
    const isShared = mode === 'shared' || (mode === undefined && group !== undefined);
    const how: ChannelRead = isShared
      ? { by: 'group', group: group ?? '' }
      : { by: 'cursor', after: query.after };
    return this._log.read(channel, how, this._limits());
  }

  /**
   * Checks a channel taken from a path or a topic.
   * @throws {HookChannelInvalidError}
   */
  check(channel: string): void {
    if (!HOOK_CHANNEL_PATTERN.test(channel)) {
      throw new HookChannelInvalidError(channel);
    }
  }

  /**
   * Forgets the items of every channel; the handlers stay. Only for tests.
   */
  $testReset(): void {
    this._log.$testReset();
  }

  /**
   * `data` signed for `channel` with `HUB_SIGNING_KEY`; as it is without one.
   */
  private _signed(channel: string, data: object): Promise<object> {
    if (!config.isLoaded) {
      return Promise.resolve(data);
    }
    const key = config.get(HubConfig).signingKey;
    return key === undefined || key === '' ? Promise.resolve(data) : hubSigning.sign(channel, data);
  }

  /**
   * What a service sent up, without its signature, when it holds (or no `HUB_REPORT_KEY` is set).
   * @throws {HookReportRefusedError}
   */
  private async _opened(channel: string, data: unknown): Promise<unknown> {
    const opened = await hubSigning.openReport(channel, data);
    if (!opened.ok) {
      throw new HookReportRefusedError(channel, opened.reason);
    }
    return opened.data;
  }

  /** Whether an answer is a plain object, which a signature can be added to. */
  private _isRecord(value: unknown): value is object {
    if (typeof value !== 'object' || value === null) {
      return false;
    }
    const proto: unknown = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
  }

  private _limits(): ChannelLogLimits {
    const { retention, maxPollItems, maxRelayChannels, maxGroups, groupIdleMs } =
      config.get(HookConfig);
    return { retention, maxPollItems, maxRelayChannels, maxGroups, groupIdleMs };
  }

  /**
   * Checks a channel a module registers.
   * @throws {DeveloperError} `leyyo.playbook.hook.invalid-channel`.
   */
  private _checkSetup(channel: string): void {
    if (!HOOK_CHANNEL_PATTERN.test(channel)) {
      throw new DeveloperError(
        'leyyo.playbook.hook.invalid-channel',
        `A channel is {area}.{event} in kebab-case: ${channel}`,
        {
          channel,
          hint: 'Channels are the names transports subscribe and poll by; each is its area and its event, dotted, in kebab-case.',
          fix: "Name the channel {area}.{event} in kebab-case, e.g. hookChannels.onEvent('scheduler.started', handler).",
        },
      );
    }
  }
}

/** The channels of the server; the area modules register on it. */
export const hookChannels = new HookChannels();
