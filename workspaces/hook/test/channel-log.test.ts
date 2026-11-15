import { afterEach, describe, expect, it, vi } from 'vitest';
import { ChannelLog } from '../src/hooks/channel-log.ts';

const limits = {
  retention: 3,
  maxPollItems: 2,
  maxRelayChannels: 2,
  maxGroups: 2,
  groupIdleMs: 1_000,
};

describe('[9.1] ChannelLog', () => {
  it('[9.1.1] keeps the newest items of a channel and gives a poll at most maxPollItems', () => {
    const log = new ChannelLog();
    for (const n of [1, 2, 3, 4, 5]) {
      log.append('demo.x', n, limits);
    }
    const first = log.read('demo.x', { by: 'cursor' }, limits);
    expect(first).toEqual({ items: [3, 4], cursor: '4' });
    expect(log.read('demo.x', { by: 'cursor', after: first.cursor }, limits)).toEqual({
      items: [5],
      cursor: '5',
    });
    expect(log.channels()).toEqual({ 'demo.x': 3 });
  });

  it('[9.1.2] a malformed cursor reads from the start; a cursor at the end gives nothing', () => {
    const log = new ChannelLog();
    log.append('demo.x', 'a', limits);
    expect(log.read('demo.x', { by: 'cursor', after: 'nope' }, limits).items).toEqual(['a']);
    expect(log.read('demo.x', { by: 'cursor', after: '1' }, limits)).toEqual({
      items: [],
      cursor: '1',
    });
  });

  it('[9.1.3] a shared group starts at the oldest item and reads each item once', () => {
    const log = new ChannelLog();
    for (const n of [1, 2, 3]) {
      log.append('demo.x', n, limits);
    }
    expect(log.read('demo.x', { by: 'group', group: 'g' }, limits).items).toEqual([1, 2]);
    expect(log.read('demo.x', { by: 'group', group: 'g' }, limits).items).toEqual([3]);
    expect(log.read('demo.x', { by: 'group', group: 'g' }, limits).items).toEqual([]);
  });
});

describe('[9.2] ChannelLog bounds', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('[9.2.1] keeps at most maxRelayChannels relay channels, dropping the least recently written', () => {
    const log = new ChannelLog();
    log.append('scheduler.trigger-job', 'own', limits);
    for (let n = 0; n < 50; n++) {
      log.append(`demo.relay-${String(n)}`, n, limits, true);
    }
    // Written again: kept over the older ones.
    log.append('demo.relay-48', 'again', limits, true);
    log.append('demo.relay-50', 50, limits, true);
    expect(Object.keys(log.channels()).sort()).toEqual([
      'demo.relay-48',
      'demo.relay-50',
      'scheduler.trigger-job',
    ]);
    expect(log.dropped.channels).toBe(49);
  });

  it('[9.2.2] a poll never makes a channel, by cursor or by group', () => {
    const log = new ChannelLog();
    for (let n = 0; n < 50; n++) {
      log.read(`demo.poll-${String(n)}`, { by: 'cursor' }, limits);
      log.read(`demo.poll-${String(n)}`, { by: 'group', group: 'g' }, limits);
    }
    expect(log.channels()).toEqual({});
  });

  it('[9.2.3] keeps at most maxGroups groups per channel, dropping the least recently polled', () => {
    const log = new ChannelLog();
    log.append('demo.x', 1, limits);
    for (let n = 0; n < 50; n++) {
      log.read('demo.x', { by: 'group', group: `g-${String(n)}` }, limits);
    }
    expect(log.groupCount('demo.x')).toBe(2);
    expect(log.dropped.groups).toBe(48);
    // A dropped group starts again at the oldest item kept.
    expect(log.read('demo.x', { by: 'group', group: 'g-0' }, limits).items).toEqual([1]);
  });

  it('[9.2.4] drops a group not polled for groupIdleMs, on a poll of its channel and on prune', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const log = new ChannelLog();
    log.append('demo.x', 1, limits);
    log.append('demo.y', 1, limits);
    log.read('demo.x', { by: 'group', group: 'old' }, limits);
    log.read('demo.y', { by: 'group', group: 'old' }, limits);
    vi.advanceTimersByTime(1_000);
    log.read('demo.x', { by: 'group', group: 'new' }, limits);
    expect(log.groupCount('demo.x')).toBe(1);
    expect(log.groupCount('demo.y')).toBe(1);
    log.prune(limits);
    expect(log.groupCount('demo.y')).toBe(0);
    expect(log.dropped.groups).toBe(2);
  });

  it('[9.2.5] a cursor ahead of the channel reads from the start', () => {
    const log = new ChannelLog();
    log.append('demo.x', 'a', limits);
    expect(log.read('demo.x', { by: 'cursor', after: '500' }, limits)).toEqual({
      items: ['a'],
      cursor: '1',
    });
  });
});
