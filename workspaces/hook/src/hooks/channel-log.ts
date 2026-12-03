import { logger } from '@leyyo/core';
import type { HookPollResponse } from '@leyyo/http';

/** One item of a channel, with its place in the channel. */
interface LogItem {
  readonly seq: number;
  readonly data: unknown;
}

/** The cursor of a shared group and when it was last polled (server time, ms). */
interface GroupCursor {
  readonly cursor: number;
  readonly seenAt: number;
}

/** The items of one channel and the cursors of its shared groups. */
interface ChannelState {
  readonly items: LogItem[];
  /** Least recently polled first: a poll puts its group at the end. */
  readonly groups: Map<string, GroupCursor>;
  next: number;
  /** Whether no module of the server handles the channel: kept only up to `maxRelayChannels`. */
  isRelay: boolean;
}

/** A read by the caller's cursor: the items after `after`. */
export interface ChannelReadByCursor {
  readonly by: 'cursor';
  readonly after?: string | undefined;
}

/** A read by the cursor of a shared group. */
export interface ChannelReadByGroup {
  readonly by: 'group';
  readonly group: string;
}

/** How a channel is read: by the caller's cursor, or by the cursor of its group. */
export type ChannelRead = ChannelReadByCursor | ChannelReadByGroup;

/** What the log keeps. */
export interface ChannelLogLimits {
  /** Items kept per channel; older ones are dropped. */
  readonly retention: number;
  /** Items given per poll. */
  readonly maxPollItems: number;
  /** Relay channels kept; the least recently written one is dropped first. */
  readonly maxRelayChannels: number;
  /** Groups kept per channel; the least recently polled one is dropped first. */
  readonly maxGroups: number;
  /** Milliseconds after which a group not polled is dropped. */
  readonly groupIdleMs: number;
}

/** What the log dropped since it was made, by kind. */
export interface ChannelLogDropped {
  /** Relay channels dropped over `maxRelayChannels`. */
  readonly channels: number;
  /** Groups dropped over `maxGroups` or after `groupIdleMs`. */
  readonly groups: number;
}

const log = logger.named('leyyo.playbook.hook.ChannelLog');

/**
 * The items written to each channel, in memory: the events taken (`POST /leyyo/hooks/{channel}`)
 * and the commands the modules queue, read by the polls of `GET /leyyo/hooks/{channel}`. A cursor
 * is the sequence number of the last item read. Knows no area.
 *
 * Bounded: each channel keeps `retention` items; at most `maxRelayChannels` channels that no module
 * handles are kept (a caller may send to any name); each channel keeps at most `maxGroups` groups,
 * and a group not polled for `groupIdleMs` is dropped. A poll never creates a channel or keeps a
 * group of a channel that has no items. A dropped channel or group is logged and counted (`dropped`); items
 * past `retention` go without either. A
 * dropped group that polls again starts at the oldest item kept, as a new group does.
 */
export class ChannelLog {
  private readonly _channels = new Map<string, ChannelState>();
  private _droppedChannels = 0;
  private _droppedGroups = 0;

  /**
   * Appends an item to a channel; gives its sequence number. `isRelay`: no module of the server
   * handles the channel, so it counts against `maxRelayChannels`; a channel a module writes or
   * handles is never dropped.
   */
  append(channel: string, data: unknown, limits: ChannelLogLimits, isRelay = false): number {
    const state = this._writeStateOf(channel, isRelay);
    state.next += 1;
    state.items.push({ seq: state.next, data });
    const excess = state.items.length - Math.max(1, limits.retention);
    if (excess > 0) {
      state.items.splice(0, excess);
    }
    if (state.isRelay) {
      this._capRelays(limits);
    }
    return state.next;
  }

  /**
   * Reads a channel. By cursor (`broadcast`, and a poll without a mode or group), the items after
   * `after` (all kept ones without it), the caller keeping the cursor; a cursor ahead of the
   * channel (the channel was dropped and made anew, or the server restarted) reads from the start.
   * By group (`shared`), the items after the group's cursor, which moves past them, so each item
   * reaches one poll of the group; a new group starts at the oldest item kept.
   */
  read(channel: string, how: ChannelRead, limits: ChannelLogLimits): HookPollResponse {
    const state = this._channels.get(channel);
    if (how.by === 'group') {
      if (state === undefined) {
        // Nothing to read and nothing kept: a group of a channel without items starts at 0 anyway.
        return { items: [], cursor: '0' };
      }
      // A new group starts where a first broadcast poll would: at the oldest item kept.
      const cursor = state.groups.get(how.group)?.cursor ?? 0;
      const items = this._after(state, cursor, limits.maxPollItems);
      const last = items.at(-1);
      // Moved before the answer: the items reach this poll only, at most once.
      this._touchGroup(channel, state, how.group, last?.seq ?? cursor, limits);
      return { items: items.map((i) => i.data), cursor: String(last?.seq ?? cursor) };
    }
    const asked = this._cursorOf(how.after);
    const after = state === undefined || asked <= state.next ? asked : 0;
    const items = state === undefined ? [] : this._after(state, after, limits.maxPollItems);
    return {
      items: items.map((i) => i.data),
      cursor: String(items.at(-1)?.seq ?? Math.max(after, 0)),
    };
  }

  /** Drops the groups of every channel that were not polled for `groupIdleMs`. */
  prune(limits: ChannelLogLimits): void {
    const now = Date.now();
    for (const [channel, state] of this._channels) {
      this._dropIdleGroups(channel, state, now, limits);
    }
  }

  /** The channels that have items, with their counts. */
  channels(): Readonly<Record<string, number>> {
    return Object.fromEntries([...this._channels].map(([name, s]) => [name, s.items.length]));
  }

  /** The number of groups a channel keeps. */
  groupCount(channel: string): number {
    return this._channels.get(channel)?.groups.size ?? 0;
  }

  /** What was dropped since the log was made. */
  get dropped(): ChannelLogDropped {
    return { channels: this._droppedChannels, groups: this._droppedGroups };
  }

  /** Forgets every channel and the counts. Only for tests. */
  $testReset(): void {
    this._channels.clear();
    this._droppedChannels = 0;
    this._droppedGroups = 0;
  }

  /** The items after a sequence number, at most `max`. */
  private _after(state: ChannelState, after: number, max: number): readonly LogItem[] {
    return state.items.filter((i) => i.seq > after).slice(0, Math.max(1, max));
  }

  /** A cursor as a sequence number; a missing or malformed one reads from the start. */
  private _cursorOf(after: string | undefined): number {
    const value = after === undefined ? Number.NaN : Number(after);
    return Number.isSafeInteger(value) && value >= 0 ? value : 0;
  }

  /** The state of a channel being written, made when missing; written last, so kept longest. */
  private _writeStateOf(channel: string, isRelay: boolean): ChannelState {
    const state = this._channels.get(channel) ?? { items: [], groups: new Map(), next: 0, isRelay };
    // A channel a module writes or handles is no longer a relay one.
    state.isRelay &&= isRelay;
    this._channels.delete(channel);
    this._channels.set(channel, state);
    return state;
  }

  /** Drops the least recently written relay channels over `maxRelayChannels`. */
  private _capRelays(limits: ChannelLogLimits): void {
    const relays = [...this._channels].filter(([, s]) => s.isRelay).map(([name]) => name);
    const excess = relays.length - Math.max(1, limits.maxRelayChannels);
    if (excess <= 0) {
      return;
    }
    const dropped = relays.slice(0, excess);
    for (const name of dropped) {
      this._channels.delete(name);
    }
    this._droppedChannels += dropped.length;
    log.warn('relay channels dropped over HOOK_MAX_RELAY_CHANNELS', {
      dropped: dropped.length,
      channels: dropped,
      maxRelayChannels: limits.maxRelayChannels,
    });
  }

  /** Moves a group's cursor and puts it last; drops idle groups and the ones over `maxGroups`. */
  private _touchGroup(
    channel: string,
    state: ChannelState,
    group: string,
    cursor: number,
    limits: ChannelLogLimits,
  ): void {
    const now = Date.now();
    state.groups.delete(group);
    state.groups.set(group, { cursor, seenAt: now });
    this._dropIdleGroups(channel, state, now, limits);
    const excess = state.groups.size - Math.max(1, limits.maxGroups);
    if (excess <= 0) {
      return;
    }
    const dropped = [...state.groups.keys()].slice(0, excess);
    for (const name of dropped) {
      state.groups.delete(name);
    }
    this._droppedGroups += dropped.length;
    log.warn('groups dropped over HOOK_MAX_GROUPS', {
      channel,
      dropped: dropped.length,
      maxGroups: limits.maxGroups,
    });
  }

  /** Drops the groups of a channel not polled for `groupIdleMs`; the least recently polled lead. */
  private _dropIdleGroups(
    channel: string,
    state: ChannelState,
    now: number,
    limits: ChannelLogLimits,
  ): void {
    let dropped = 0;
    for (const [name, group] of state.groups) {
      if (now - group.seenAt < Math.max(1, limits.groupIdleMs)) {
        break;
      }
      state.groups.delete(name);
      dropped += 1;
    }
    if (dropped > 0) {
      this._droppedGroups += dropped;
      log.info('idle groups dropped after HOOK_GROUP_IDLE_MS', {
        channel,
        dropped,
        groupIdleMs: limits.groupIdleMs,
      });
    }
  }
}
