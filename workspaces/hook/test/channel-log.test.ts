import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { ChannelLog } from '../src/hooks/channel-log.ts';

const limits = {
  retention: 3,
  maxPollItems: 2,
  maxRelayChannels: 2,
  maxGroups: 2,
  groupIdleMs: 1_000,
};

describe('ChannelLog', () => {
  test('[playbook-t30] keeps the newest items of a channel and gives a poll at most maxPollItems', () => {
    const log = new ChannelLog();
    for (const n of [1, 2, 3, 4, 5]) {
      log.append('demo.x', n, limits);
    }
    const first = log.read('demo.x', { by: 'cursor' }, limits);
    testMatch.same(first, { items: [3, 4], cursor: '4' });
    testMatch.same(log.read('demo.x', { by: 'cursor', after: first.cursor }, limits), {
      items: [5],
      cursor: '5',
    });
    testMatch.same(log.channels(), { 'demo.x': 3 });
  });

  test('[playbook-t31] a malformed cursor reads from the start; a cursor at the end gives nothing', () => {
    const log = new ChannelLog();
    log.append('demo.x', 'a', limits);
    testMatch.same(log.read('demo.x', { by: 'cursor', after: 'nope' }, limits).items, ['a']);
    testMatch.same(log.read('demo.x', { by: 'cursor', after: '1' }, limits), {
      items: [],
      cursor: '1',
    });
  });

  test('[playbook-t32] a shared group starts at the oldest item and reads each item once', () => {
    const log = new ChannelLog();
    for (const n of [1, 2, 3]) {
      log.append('demo.x', n, limits);
    }
    testMatch.same(log.read('demo.x', { by: 'group', group: 'g' }, limits).items, [1, 2]);
    testMatch.same(log.read('demo.x', { by: 'group', group: 'g' }, limits).items, [3]);
    testMatch.same(log.read('demo.x', { by: 'group', group: 'g' }, limits).items, []);
  });
});

describe('ChannelLog bounds', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test('[playbook-t33] keeps at most maxRelayChannels relay channels, dropping the least recently written', () => {
    const log = new ChannelLog();
    log.append('scheduler.trigger-job', 'own', limits);
    for (let n = 0; n < 50; n++) {
      log.append(`demo.relay-${String(n)}`, n, limits, true);
    }
    // Written again: kept over the older ones.
    log.append('demo.relay-48', 'again', limits, true);
    log.append('demo.relay-50', 50, limits, true);
    testMatch.same(Object.keys(log.channels()).sort(), [
      'demo.relay-48',
      'demo.relay-50',
      'scheduler.trigger-job',
    ]);
    assert.equal(log.dropped.channels, 49);
  });

  test('[playbook-t34] a poll never makes a channel, by cursor or by group', () => {
    const log = new ChannelLog();
    for (let n = 0; n < 50; n++) {
      log.read(`demo.poll-${String(n)}`, { by: 'cursor' }, limits);
      log.read(`demo.poll-${String(n)}`, { by: 'group', group: 'g' }, limits);
    }
    testMatch.same(log.channels(), {});
  });

  test('[playbook-t35] keeps at most maxGroups groups per channel, dropping the least recently polled', () => {
    const log = new ChannelLog();
    log.append('demo.x', 1, limits);
    for (let n = 0; n < 50; n++) {
      log.read('demo.x', { by: 'group', group: `g-${String(n)}` }, limits);
    }
    assert.equal(log.groupCount('demo.x'), 2);
    assert.equal(log.dropped.groups, 48);
    // A dropped group starts again at the oldest item kept.
    testMatch.same(log.read('demo.x', { by: 'group', group: 'g-0' }, limits).items, [1]);
  });

  test('[playbook-t36] drops a group not polled for groupIdleMs, on a poll of its channel and on prune', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const log = new ChannelLog();
    log.append('demo.x', 1, limits);
    log.append('demo.y', 1, limits);
    log.read('demo.x', { by: 'group', group: 'old' }, limits);
    log.read('demo.y', { by: 'group', group: 'old' }, limits);
    vi.advanceTimersByTime(1_000);
    log.read('demo.x', { by: 'group', group: 'new' }, limits);
    assert.equal(log.groupCount('demo.x'), 1);
    assert.equal(log.groupCount('demo.y'), 1);
    log.prune(limits);
    assert.equal(log.groupCount('demo.y'), 0);
    assert.equal(log.dropped.groups, 2);
  });

  test('[playbook-t37] a cursor ahead of the channel reads from the start', () => {
    const log = new ChannelLog();
    log.append('demo.x', 'a', limits);
    testMatch.same(log.read('demo.x', { by: 'cursor', after: '500' }, limits), {
      items: ['a'],
      cursor: '1',
    });
  });
});
