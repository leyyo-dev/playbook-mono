import type { HookPollResponse } from '@leyyo/http';

/** One item of a channel, with its place in the channel. */
interface LogItem {
  readonly seq: number;
  readonly data: unknown;
}

/** The items of one channel and the cursors of its shared groups. */
interface ChannelState {
  readonly items: LogItem[];
  readonly groups: Map<string, number>;
  next: number;
}

/** How a channel is read: by the caller's cursor, or by the cursor of its group. */
export type ChannelRead =
  | { readonly by: 'cursor'; readonly after?: string | undefined }
  | { readonly by: 'group'; readonly group: string };

/** What the log keeps. */
export interface ChannelLogLimits {
  /** Items kept per channel; older ones are dropped. */
  readonly retention: number;
  /** Items given per poll. */
  readonly maxPollItems: number;
}

/**
 * The items written to each channel, in memory: the events taken (`POST /leyyo/hooks/{channel}`)
 * and the commands the modules queue, read by the polls of `GET /leyyo/hooks/{channel}`. A cursor
 * is the sequence number of the last item read. Knows no area.
 */
export class ChannelLog {
  private readonly _channels = new Map<string, ChannelState>();

  /** Appends an item to a channel; gives its sequence number. */
  append(channel: string, data: unknown, limits: ChannelLogLimits): number {
    const state = this._stateOf(channel);
    state.next += 1;
    state.items.push({ seq: state.next, data });
    const excess = state.items.length - limits.retention;
    if (excess > 0) {
      state.items.splice(0, excess);
    }
    return state.next;
  }

  /**
   * Reads a channel. By cursor (`broadcast`, and a poll without a mode or group), the items after
   * `after` (all kept ones without it), the caller keeping the cursor. By group (`shared`), the
   * items after the group's cursor, which moves past them, so each item reaches one poll of the
   * group; a new group starts at the oldest item kept.
   */
  read(channel: string, how: ChannelRead, limits: ChannelLogLimits): HookPollResponse {
    const state = this._stateOf(channel);
    if (how.by === 'group') {
      // A new group starts where a first broadcast poll would: at the oldest item kept.
      const cursor = state.groups.get(how.group) ?? 0;
      const items = this._after(state, cursor, limits.maxPollItems);
      const last = items.at(-1);
      // Moved before the answer: the items reach this poll only, at most once.
      state.groups.set(how.group, last?.seq ?? cursor);
      return { items: items.map((i) => i.data), cursor: String(last?.seq ?? cursor) };
    }
    const after = this._cursorOf(how.after);
    const items = this._after(state, after, limits.maxPollItems);
    return {
      items: items.map((i) => i.data),
      cursor: String(items.at(-1)?.seq ?? Math.max(after, 0)),
    };
  }

  /** The channels that have items, with their counts. */
  channels(): Readonly<Record<string, number>> {
    return Object.fromEntries([...this._channels].map(([name, s]) => [name, s.items.length]));
  }

  /** Forgets every channel. Only for tests. */
  $testReset(): void {
    this._channels.clear();
  }

  /** The items after a sequence number, at most `max`. */
  private _after(state: ChannelState, after: number, max: number): readonly LogItem[] {
    return state.items.filter((i) => i.seq > after).slice(0, max);
  }

  /** A cursor as a sequence number; a missing or malformed one reads from the start. */
  private _cursorOf(after: string | undefined): number {
    const value = after === undefined ? Number.NaN : Number(after);
    return Number.isSafeInteger(value) && value >= 0 ? value : 0;
  }

  private _stateOf(channel: string): ChannelState {
    let state = this._channels.get(channel);
    if (state === undefined) {
      state = { items: [], groups: new Map(), next: 0 };
      this._channels.set(channel, state);
    }
    return state;
  }
}
