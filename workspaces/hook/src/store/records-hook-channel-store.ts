import { createHash, randomUUID } from 'node:crypto';
import { logger } from '@leyyo/core';
import type { HookPollResponse } from '@leyyo/http';
import {
  RECORD_MAX_LIMIT,
  RecordCollection,
  type StoreValue,
  RecordConflictError,
  type StoreCondition,
  type SystemRecord,
} from '@leyyo/record';
import type { ChannelLogDropped, ChannelLogLimits, ChannelRead } from '../hooks/channel-log.ts';
import type { HookChannelStore } from './hook-channel-store.ts';

/** The namespace of the collections: the tables are `{prefix}playbook_hook_{name}`. */
export const HOOK_RECORDS_NAMESPACE = 'playbook_hook';

/** Options of the stores of the hook server on the system records of `@leyyo/record`. */
export interface RecordsHookStoreOptions {
  /** The record store the records live in, by name; `main` when left out. */
  readonly store?: string;
  /**
   * Creates the collections and their indexes at `open` unless they exist; `false` by default:
   * the schema step `records.playbook_hook.{store}` of `@leyyo/core` makes them
   * (`leyyo run core.schema`), and in development and test the start does.
   */
  readonly shouldCreateCollections?: boolean;
  /**
   * How long the offset to the store's clock is used before it is read again, in milliseconds
   * (`clockRefreshMs` of the collections); 10 s by default, `0` reads the store's clock every time.
   */
  readonly clockRefreshMs?: number;
}

/**
 * The head of a channel, one record per channel name. `stream` names this life of the channel:
 * its items and groups carry it, so those of a channel that was dropped and made anew are never
 * read as the new one's. `next` is the last sequence number known to be written, `floor` the last
 * one retention forgot: the items kept are `floor + 1` to `next`.
 */
type HeadBody = StoreValue & {
  channel: string;
  stream: string;
  next: number;
  floor: number;
  /** `relay`: no module handles the channel, so it counts against `maxRelayChannels`. */
  kind: 'relay' | 'module';
  /** When it was last written, by the store's clock (ms). */
  writtenAt: number;
};

/** One item of a channel. */
type ItemBody = StoreValue & {
  stream: string;
  /** The channel, so a prune finds the head of the item's life; items of older versions lack it. */
  channel?: string;
  seq: number;
  data: unknown;
};

/** The cursor of a shared-poll group of a channel. */
type GroupBody = StoreValue & {
  stream: string;
  channel: string;
  group: string;
  cursor: number;
  /** When it was last polled, by the store's clock (ms). */
  seenAt: number;
};

/** A collection as the clean-up uses it, whatever its records are. */
type Removable = Pick<RecordCollection, 'find' | 'remove'>;

/** What a prune reads of an item or a group to find the life it belongs to. */
type StreamOwner = StoreValue & { stream: string; channel?: string };

const log = logger.named('leyyo.playbook.hook.RecordsHookChannelStore');

/** How often an append whose channel changed under it (dropped, or trimmed past it) starts again. */
const APPEND_TRIES = 5;
/** How often a read by group that lost the race for its cursor reads again. */
const CLAIM_TRIES = 8;
/** A group's `seenAt` is written again only after this share of `groupIdleMs`. */
const TOUCH_SHARE = 4;

const eq = (path: string, value: string): StoreCondition => ({ path, op: 'eq', values: [value] });

/** A key of one form and length whatever the names are. */
const keyOf = (...parts: readonly (string | number)[]): string =>
  createHash('sha256').update(parts.join('\n')).digest('hex');

/**
 * The channels on the system records of `@leyyo/record`, shared by the replicas of the server
 * (`docs/design.md`, section 3): the collections `playbook_hook.channels` (the heads),
 * `playbook_hook.channel_items` and `playbook_hook.channel_groups` on any record store.
 *
 * - **Sequence numbers without holes.** An item of number `n` is the record of the key
 *   `(stream, n)`, written with `insertIfAbsent`: a writer starts one above the head's `next` and
 *   goes up until its insert wins. So `n` is written only when `n - 1` was, and the item existing
 *   is the commit: a read never sees `n + 1` while `n` is still to come. The head's `next` is
 *   raised afterwards and only saves the writers the steps; a writer that dies in between leaves
 *   it one behind, nothing more.
 * - **The cursor of a group moves by compare-and-set.** A read by group reads the cursor with its
 *   revision, reads the items after it and writes the new cursor at that revision before it
 *   answers; the replica that loses the write gives its items up and reads again. Each item
 *   reaches one poll of the group, at most once, and none is passed over.
 * - **A read gives only an unbroken run.** A query that misses an item in the middle (an index
 *   that lags on some stores) is cut before the hole; the rest comes with the next poll.
 */
export class RecordsHookChannelStore implements HookChannelStore {
  readonly name: string;
  readonly isShared = true;
  /** The heads, one record per channel. */
  readonly heads: RecordCollection<HeadBody>;
  /** The items, one record per channel life and sequence number. */
  readonly items: RecordCollection<ItemBody>;
  /** The cursors, one record per channel life and group. */
  readonly groups: RecordCollection<GroupBody>;
  private readonly _shouldCreateCollections: boolean;
  private _droppedChannels = 0;
  private _droppedGroups = 0;

  constructor(options: RecordsHookStoreOptions = {}) {
    const store = options.store ?? 'main';
    this.name = `records:${store}`;
    this._shouldCreateCollections = options.shouldCreateCollections ?? false;
    const base = {
      namespace: HOOK_RECORDS_NAMESPACE,
      store,
      ...(options.clockRefreshMs === undefined ? {} : { clockRefreshMs: options.clockRefreshMs }),
    };
    this.heads = RecordCollection.define<HeadBody>({
      ...base,
      name: 'channels',
      indexes: [
        { name: 'relay', fields: ['kind', 'writtenAt'] },
        { name: 'name', fields: ['kind', 'channel'] },
      ],
    });
    this.items = RecordCollection.define<ItemBody>({
      ...base,
      name: 'channel_items',
      indexes: [{ name: 'seq', fields: ['stream', 'seq'] }],
    });
    this.groups = RecordCollection.define<GroupBody>({
      ...base,
      name: 'channel_groups',
      indexes: [{ name: 'seen', fields: ['stream', 'seenAt'] }],
    });
  }

  /**
   * Finds the record store and checks the collections; with `shouldCreateCollections`, creates
   * them first.
   * @throws {DeveloperError} `leyyo.record.missing-collection`, `leyyo.record.store.not-found`.
   */
  async open(): Promise<void> {
    for (const records of [this.heads, this.items, this.groups]) {
      if (this._shouldCreateCollections) {
        await records.ensure();
      }
      await records.start();
    }
  }

  /**
   * Writes the item at the first free number above the head's `next`, then raises `next` and the
   * `floor` of retention on the head. When the head is another life of the channel by then (it
   * was dropped as a relay channel and made anew), or retention already passed the number (the
   * writer read a head long out of date), the item is taken back and the append starts again.
   * @throws {RecordConflictError} when the channel changed under five tries in a row.
   */
  async append(
    channel: string,
    data: unknown,
    limits: ChannelLogLimits,
    isRelay = false,
  ): Promise<number> {
    const key = keyOf(channel);
    const retention = Math.max(1, limits.retention);
    for (let attempt = 0; attempt < APPEND_TRIES; attempt++) {
      const { head, isNew } = await this._headOf(key, channel, isRelay);
      const { stream } = head;
      let seq = head.next;
      for (;;) {
        seq += 1;
        const inserted = await this.items.insertIfAbsent(keyOf(stream, seq), {
          stream,
          channel,
          seq,
          data,
        });
        if (inserted.isInserted) {
          break;
        }
      }
      const at = await this.heads.now();
      const written = await this.heads.modify(key, (current) => {
        if (current?.stream !== stream) {
          return current;
        }
        const next = Math.max(current.next, seq);
        return {
          ...current,
          next,
          floor: Math.max(current.floor, next - retention),
          // A channel a module writes or handles is no longer a relay one.
          kind: current.kind === 'relay' && isRelay ? 'relay' : 'module',
          writtenAt: at,
        };
      });
      const now = written?.value;
      if (now?.stream !== stream || seq <= now.floor) {
        await this._drop(this.items, keyOf(stream, seq));
        continue;
      }
      if (now.floor > head.floor) {
        await this._trim(stream, now.floor);
      }
      if (isNew && now.kind === 'relay') {
        await this._capRelays(limits);
      }
      return seq;
    }
    throw new RecordConflictError({ key, collection: this.heads.table });
  }

  /**
   *
   */
  async read(
    channel: string,
    how: ChannelRead,
    limits: ChannelLogLimits,
  ): Promise<HookPollResponse> {
    const key = keyOf(channel);
    const head = (await this.heads.get(key))?.value;
    if (how.by === 'group') {
      return head === undefined
        ? { items: [], cursor: '0' }
        : this._claim(key, head, how.group, limits);
    }
    const asked = this._cursorOf(how.after);
    if (head === undefined) {
      return { items: [], cursor: String(asked) };
    }
    // A cursor ahead of the channel (the channel was dropped and made anew) reads from the start;
    // `next` may be a step behind, so the item itself settles it.
    const isAhead =
      asked > head.next && (await this.items.get(keyOf(head.stream, asked))) === undefined;
    const after = isAhead ? 0 : asked;
    const items = await this._after(key, head, after, limits.maxPollItems);
    return { items: items.map((i) => i.data), cursor: String(items.at(-1)?.seq ?? after) };
  }

  /**
   * Drops the idle groups of every channel, then the records of lives that have no head
   * (`_dropOrphans`).
   */
  async prune(limits: ChannelLogLimits): Promise<void> {
    const idleMs = Math.max(1, limits.groupIdleMs);
    const before = (await this.groups.now()) - idleMs;
    for (const head of await this._heads()) {
      const idle = await this.groups.find({
        where: [eq('stream', head.stream), { path: 'seenAt', op: 'lte', values: [before] }],
        limit: RECORD_MAX_LIMIT,
      });
      for (const group of idle) {
        await this._drop(this.groups, group.key);
      }
      if (idle.length > 0) {
        this._droppedGroups += idle.length;
        log.info('idle groups dropped after HOOK_GROUP_IDLE_MS', {
          channel: head.channel,
          dropped: idle.length,
          groupIdleMs: limits.groupIdleMs,
        });
      }
    }
    await this._dropOrphans();
  }

  /**
   *
   */
  async channels(): Promise<Readonly<Record<string, number>>> {
    const heads = await this._heads();
    return Object.fromEntries(
      heads.filter((h) => h.next > h.floor).map((h) => [h.channel, h.next - h.floor]),
    );
  }

  /**
   *
   */
  async groupCount(channel: string): Promise<number> {
    const head = (await this.heads.get(keyOf(channel)))?.value;
    return head === undefined ? 0 : this.groups.count([eq('stream', head.stream)]);
  }

  /**
   *
   */
  get dropped(): ChannelLogDropped {
    return { channels: this._droppedChannels, groups: this._droppedGroups };
  }

  /**
   * A read by group: the cursor with its revision, the items after it, then the cursor written
   * at that revision (a new group is inserted unless another replica made it meanwhile). A lost
   * write means another poll of the group took those items: this one reads again from the new
   * cursor. After `CLAIM_TRIES` lost races the poll answers nothing; the next one goes on.
   */
  private async _claim(
    key: string,
    head: HeadBody,
    group: string,
    limits: ChannelLogLimits,
  ): Promise<HookPollResponse> {
    const { stream, channel } = head;
    const groupKey = keyOf(stream, group);
    let cursor = 0;
    for (let attempt = 0; attempt < CLAIM_TRIES; attempt++) {
      const kept = await this.groups.get(groupKey);
      // A new group starts where a first broadcast poll would: at the oldest item kept.
      cursor = kept?.value.cursor ?? 0;
      const items = await this._after(key, head, cursor, limits.maxPollItems);
      const last = items.at(-1)?.seq ?? cursor;
      const seenAt = await this.groups.now();
      const body: GroupBody = { stream, channel, group, cursor: last, seenAt };
      if (kept === undefined) {
        const inserted = await this.groups.insertIfAbsent(groupKey, body);
        if (!inserted.isInserted) {
          continue;
        }
        await this._capGroups(head, groupKey, limits);
      } else if (last !== cursor || this._isStale(kept.value, seenAt, limits)) {
        try {
          // Moved before the answer: the items reach this poll only, at most once.
          await this.groups.update(groupKey, body, kept.revision);
        } catch (e) {
          if (!(e instanceof RecordConflictError)) {
            throw e;
          }
          if (items.length > 0) {
            continue;
          }
        }
      }
      return { items: items.map((i) => i.data), cursor: String(last) };
    }
    return { items: [], cursor: String(cursor) };
  }

  /** Whether a group's `seenAt` is old enough to write again, though its cursor stays. */
  private _isStale(group: GroupBody, now: number, limits: ChannelLogLimits): boolean {
    return now - group.seenAt >= Math.max(1, limits.groupIdleMs) / TOUCH_SHARE;
  }

  /**
   * The items after a sequence number, at most `max`, as an unbroken run from the first number
   * that may be read: one above `after`, or above the floor of retention when that is higher. A
   * first number further on is taken only when the head, read again, says retention moved there.
   */
  private async _after(
    key: string,
    head: HeadBody,
    after: number,
    max: number,
  ): Promise<readonly ItemBody[]> {
    const from = Math.max(after, head.floor);
    const found = await this.items.find({
      where: [eq('stream', head.stream), { path: 'seq', op: 'gt', values: [from] }],
      orderBy: [{ path: 'seq', direction: 'asc' }],
      limit: Math.min(RECORD_MAX_LIMIT, Math.max(1, Math.floor(max))),
    });
    const first = found[0]?.value.seq;
    if (first === undefined) {
      return [];
    }
    let expected = from + 1;
    if (first !== expected) {
      const fresh = (await this.heads.get(key))?.value;
      if (fresh?.stream !== head.stream) {
        return [];
      }
      expected = Math.max(after, fresh.floor) + 1;
    }
    const run: ItemBody[] = [];
    for (const { value } of found) {
      if (value.seq < expected) {
        continue;
      }
      if (value.seq !== expected) {
        break;
      }
      run.push(value);
      expected += 1;
    }
    return run;
  }

  /** The head of a channel, made when missing (by this replica or by another at once). */
  private async _headOf(
    key: string,
    channel: string,
    isRelay: boolean,
  ): Promise<{ readonly head: HeadBody; readonly isNew: boolean }> {
    const found = await this.heads.get(key);
    if (found !== undefined) {
      return { head: found.value, isNew: false };
    }
    const inserted = await this.heads.insertIfAbsent(key, {
      channel,
      stream: randomUUID(),
      next: 0,
      floor: 0,
      kind: isRelay ? 'relay' : 'module',
      writtenAt: await this.heads.now(),
    });
    return { head: inserted.record.value, isNew: inserted.isInserted };
  }

  /** Every head, by kind and name. */
  private async _heads(): Promise<readonly HeadBody[]> {
    const heads: HeadBody[] = [];
    for (const kind of ['module', 'relay'] as const) {
      for (let offset = 0; ; offset += RECORD_MAX_LIMIT) {
        const page = await this.heads.find({
          where: [eq('kind', kind)],
          orderBy: [{ path: 'channel', direction: 'asc' }],
          limit: RECORD_MAX_LIMIT,
          offset,
        });
        heads.push(...page.map((r) => r.value));
        if (page.length < RECORD_MAX_LIMIT) {
          break;
        }
      }
    }
    return heads;
  }

  /** Removes the items retention passed; the reads leave them out already (`floor`). */
  private async _trim(stream: string, floor: number): Promise<void> {
    const old = await this.items.find({
      where: [eq('stream', stream), { path: 'seq', op: 'lte', values: [floor] }],
      limit: RECORD_MAX_LIMIT,
      select: ['seq'],
    });
    for (const item of old) {
      await this._drop(this.items, item.key);
    }
  }

  /**
   * Drops the least recently written relay channels over `maxRelayChannels`: the head first, at
   * the revision read (one written meanwhile stays), then its items and groups.
   */
  private async _capRelays(limits: ChannelLogLimits): Promise<void> {
    const relays = await this.heads.find({
      where: [eq('kind', 'relay')],
      orderBy: [{ path: 'writtenAt', direction: 'asc' }],
      limit: RECORD_MAX_LIMIT,
    });
    const excess = relays.length - Math.max(1, limits.maxRelayChannels);
    if (excess <= 0) {
      return;
    }
    const dropped: string[] = [];
    for (const relay of relays.slice(0, excess)) {
      if (await this._dropChannel(relay)) {
        dropped.push(relay.value.channel);
      }
    }
    if (dropped.length > 0) {
      this._droppedChannels += dropped.length;
      log.warn('relay channels dropped over HOOK_MAX_RELAY_CHANNELS', {
        dropped: dropped.length,
        channels: dropped,
        maxRelayChannels: limits.maxRelayChannels,
      });
    }
  }

  /** Removes a head as it was read, then what its life kept; `false` when it changed meanwhile. */
  private async _dropChannel(head: SystemRecord<HeadBody>): Promise<boolean> {
    try {
      await this.heads.remove(head.key, head.revision);
    } catch (e) {
      if (e instanceof RecordConflictError) {
        return false;
      }
      throw e;
    }
    // A replica that dies here leaves the items and groups; a prune removes them (`_dropOrphans`).
    for (const records of [this.items, this.groups]) {
      await this._dropStream(records, head.value.stream);
    }
    return true;
  }

  /** Removes every record of a life from a collection; gives how many it found. */
  private async _dropStream(records: Removable, stream: string): Promise<number> {
    let found = 0;
    for (;;) {
      const page = await records.find({
        where: [eq('stream', stream)],
        limit: RECORD_MAX_LIMIT,
        select: ['stream'],
      });
      for (const record of page) {
        await this._drop(records, record.key);
      }
      found += page.length;
      if (page.length < RECORD_MAX_LIMIT) {
        return found;
      }
    }
  }

  /**
   * Removes the items and groups whose life has no head: what a replica left that died between
   * removing a relay channel's head and its records, and an item a stale writer could not take
   * back. Each collection is walked life by life (the first record above the last `stream`
   * seen, so a query per life, not per record); a life is over when the head of its channel,
   * read by key, is gone or names another `stream`. A head is written before the first record of
   * its life and a `stream` is never used twice, so a life found over stays over. Records of
   * older versions that name no channel are checked against every head, read after them.
   */
  private async _dropOrphans(): Promise<void> {
    let known: ReadonlySet<string> | undefined;
    const kept: readonly (readonly [string, Removable])[] = [
      ['items', this.items],
      ['groups', this.groups],
    ];
    for (const [what, records] of kept) {
      let last: string | undefined;
      for (;;) {
        const [first] = (await records.find({
          where: last === undefined ? [] : [{ path: 'stream', op: 'gt', values: [last] }],
          orderBy: [{ path: 'stream', direction: 'asc' }],
          limit: 1,
          select: ['stream', 'channel'],
        })) as SystemRecord<StreamOwner>[];
        if (first === undefined) {
          break;
        }
        const { stream, channel } = first.value;
        last = stream;
        let isAlive: boolean;
        if (channel === undefined) {
          known ??= new Set((await this._heads()).map((h) => h.stream));
          isAlive = known.has(stream);
        } else {
          isAlive = (await this.heads.get(keyOf(channel)))?.value.stream === stream;
        }
        if (!isAlive) {
          const dropped = await this._dropStream(records, stream);
          log.info('records of a channel without a head removed', { what, stream, dropped });
        }
      }
    }
  }

  /** Drops the least recently polled groups of a channel over `maxGroups`, never the new one. */
  private async _capGroups(
    head: HeadBody,
    newKey: string,
    limits: ChannelLogLimits,
  ): Promise<void> {
    const where = [eq('stream', head.stream)];
    const excess = (await this.groups.count(where)) - Math.max(1, limits.maxGroups);
    if (excess <= 0) {
      return;
    }
    const oldest = await this.groups.find({
      where,
      orderBy: [{ path: 'seenAt', direction: 'asc' }],
      limit: Math.min(RECORD_MAX_LIMIT, excess + 1),
    });
    const victims = oldest.filter((g) => g.key !== newKey).slice(0, excess);
    for (const group of victims) {
      await this._drop(this.groups, group.key);
    }
    this._droppedGroups += victims.length;
    log.warn('groups dropped over HOOK_MAX_GROUPS', {
      channel: head.channel,
      dropped: victims.length,
      maxGroups: limits.maxGroups,
    });
  }

  /** Removes a record whether or not it is still there. */
  private async _drop(records: Removable, key: string): Promise<void> {
    try {
      await records.remove(key);
    } catch (e) {
      if (!(e instanceof RecordConflictError)) {
        throw e;
      }
    }
  }

  /** A cursor as a sequence number; a missing or malformed one reads from the start. */
  private _cursorOf(after: string | undefined): number {
    const value = after === undefined ? Number.NaN : Number(after);
    return Number.isSafeInteger(value) && value >= 0 ? value : 0;
  }
}
