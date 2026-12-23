import type { HookPollResponse } from '@leyyo/http';
import type { ChannelLogDropped, ChannelLogLimits, ChannelRead } from '../hooks/channel-log.ts';

/**
 * Where the plumbing keeps what is written to each channel and the cursors of the shared-poll
 * groups (`docs/design.md`, section 2). One process keeps them in memory
 * (`MemoryHookChannelStore`); replicas share them on a record store
 * (`RecordsHookChannelStore`). Whatever the backend:
 *
 * - an item gets the next sequence number of its channel, and the numbers of a channel have no
 *   holes, so a read after a cursor never passes an item that is written later;
 * - a read by group moves the group's cursor past the items before it answers, atomically: of two
 *   reads of one group, on one replica or on two, each item reaches one, and none is passed over.
 */
export interface HookChannelStore {
  /** The backend, for the logs: `memory`, `records:main`. */
  readonly name: string;
  /** Whether other processes read and write the same state (the replicas of the server). */
  readonly isShared: boolean;
  /** Makes the store ready (its collections); before the first use. */
  open(): Promise<void>;
  /**
   * Appends an item to a channel; gives its sequence number. `isRelay`: no module of the server
   * handles the channel, so it counts against `maxRelayChannels`.
   */
  append(
    channel: string,
    data: unknown,
    limits: ChannelLogLimits,
    isRelay?: boolean,
  ): Promise<number>;
  /**
   * Reads a channel: by the caller's cursor (nothing is kept), or by the cursor of a group, which
   * moves past the items read before the answer. A read never makes a channel.
   */
  read(channel: string, how: ChannelRead, limits: ChannelLogLimits): Promise<HookPollResponse>;
  /** Drops the groups not polled for `groupIdleMs`. */
  prune(limits: ChannelLogLimits): Promise<void>;
  /** The channels that have items, with how many each keeps. */
  channels(): Promise<Readonly<Record<string, number>>>;
  /** The number of shared-poll groups a channel keeps. */
  groupCount(channel: string): Promise<number>;
  /** What this process dropped since it started (relay channels, groups). */
  readonly dropped: ChannelLogDropped;
}
