import type { HookPollResponse } from '@leyyo/http';
import {
  ChannelLog,
  type ChannelLogDropped,
  type ChannelLogLimits,
  type ChannelRead,
} from '../hooks/channel-log.ts';
import type { HookChannelStore } from './hook-channel-store.ts';

/**
 * The channels in the memory of the process (`ChannelLog`): the default for one process and for
 * tests. A restart forgets every item and cursor, and no other replica sees them. Every call runs
 * in one turn of the event loop, so two reads of a group never get the same items.
 */
export class MemoryHookChannelStore implements HookChannelStore {
  readonly name = 'memory';
  readonly isShared = false;
  private readonly _log = new ChannelLog();

  /**
   *
   */
  open(): Promise<void> {
    return Promise.resolve();
  }

  /**
   *
   */
  append(
    channel: string,
    data: unknown,
    limits: ChannelLogLimits,
    isRelay = false,
  ): Promise<number> {
    return Promise.resolve(this._log.append(channel, data, limits, isRelay));
  }

  /**
   *
   */
  read(channel: string, how: ChannelRead, limits: ChannelLogLimits): Promise<HookPollResponse> {
    return Promise.resolve(this._log.read(channel, how, limits));
  }

  /**
   *
   */
  prune(limits: ChannelLogLimits): Promise<void> {
    this._log.prune(limits);
    return Promise.resolve();
  }

  /**
   *
   */
  channels(): Promise<Readonly<Record<string, number>>> {
    return Promise.resolve(this._log.channels());
  }

  /**
   *
   */
  groupCount(channel: string): Promise<number> {
    return Promise.resolve(this._log.groupCount(channel));
  }

  /**
   *
   */
  get dropped(): ChannelLogDropped {
    return this._log.dropped;
  }
}
