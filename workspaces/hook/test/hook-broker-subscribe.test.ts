import { afterAll, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { brokers, type BrokerBase } from '@leyyo/broker';
import { BrokerMemory } from '@leyyo/broker/testing';
import { HookBroker, hookChannels, sourceRegistry } from '../src/index.ts';

let broker: BrokerBase;

beforeAll(async () => {
  config.load({ sources: [testTool.source({ HOOK_BROKER_GROUP: 'hook-test' })] });
  hookChannels.onRequest('demo.fail', () => Promise.resolve('never'));
  broker = BrokerMemory.create().configure({ retries: 0 }).attach();
  await broker.connect();
});

afterAll(async () => {
  await broker.close();
  brokers.$testReset();
  hookChannels.$testReset();
  sourceRegistry.$testReset();
  config.$testReset();
});

describe('the subscriptions of the broker side', () => {
  test('[playbook-t142] are made at once; one that fails fails the start and the others are stopped', async () => {
    const subscribe = broker.$leyyo.subscribe.bind(broker.$leyyo);
    let pending = 0;
    let maxPending = 0;
    let stopped = 0;
    const spy = vi.spyOn(broker.$leyyo, 'subscribe').mockImplementation(async (...args) => {
      pending++;
      maxPending = Math.max(maxPending, pending);
      await new Promise((resolve) => setTimeout(resolve, 5));
      pending--;
      if (JSON.stringify(args[0].topics).includes('demo.fail')) {
        // Stands in for a broker library that refuses the subscription.
        throw new Error('subscription refused');
      }
      const subscription = await subscribe(...args);
      const stop = subscription.stop.bind(subscription);
      subscription.stop = async () => {
        stopped++;
        await stop();
      };
      return subscription;
    });
    const host = new HookBroker();
    try {
      await assert.rejects(host.attach(broker, { instance: 'server' }), /subscription refused/);
      const made = spy.mock.calls.length - 1;
      assert.ok(made > 1);
      assert.equal(maxPending, spy.mock.calls.length);
      await host.stop();
      assert.equal(stopped, made);
    } finally {
      spy.mockRestore();
    }
  });
});
