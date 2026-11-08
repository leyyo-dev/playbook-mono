import { describe, expect, it } from 'vitest';
import { ChannelLog } from '../src/hooks/channel-log.ts';

const limits = { retention: 3, maxPollItems: 2 };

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
