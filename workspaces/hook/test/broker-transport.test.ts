import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  config,
  DeveloperError,
  InternalServerError,
  NotFoundError,
  type HookTransport,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { brokers, brokerHookTransport, type BrokerBase } from '@leyyo/broker';
import { BrokerMemory } from '@leyyo/broker/testing';
import { HookBroker, hookChannels, sourceRegistry } from '../src/index.ts';
import { until } from './server.ts';

let broker: BrokerBase;
let transport: HookTransport;
const host = new HookBroker();

beforeAll(async () => {
  config.load({ sources: [testTool.source({ HOOK_BROKER_GROUP: 'hook-test' })] });
  // Channels a test module adds, before the server subscribes.
  hookChannels.onRequest('demo.refuse', () => {
    throw new NotFoundError({ what: 'demo' });
  });
  hookChannels.onRequest('demo.break', () => {
    throw new DeveloperError('demo.broken', { secret: 'kept inside' });
  });
  broker = BrokerMemory.create().configure({ retries: 0 }).attach();
  await broker.connect();
  await host.attach(broker, { instance: 'server' });
  transport = brokerHookTransport(broker, {
    group: 'billing',
    instance: 'client',
    timeoutMs: 2_000,
  });
});

afterAll(async () => {
  await host.stop();
  await broker.close();
  brokers.$testReset();
  hookChannels.$testReset();
  sourceRegistry.$testReset();
  config.$testReset();
});

describe('the broker transport', () => {
  test('[playbook-t25] an event on leyyo.{channel} reaches its module, with its own service and pod', async () => {
    await transport.send('cache.opened', {
      service: 'billing',
      pod: 'billing-7d9f-x2k',
      area: 'cache',
      tech: 'memory',
      name: 'main',
      driver: 'CacheMemory',
      given: 'options',
      fields: {},
      omitted: [],
      hasNative: false,
      openedAt: '2026-11-08T10:00:00.000Z',
    });
    await until(() => sourceRegistry.connections({ area: 'cache' }).length === 1);
    testMatch.like(sourceRegistry.connections({ area: 'cache' })[0], {
      service: 'billing',
      pod: 'billing-7d9f-x2k',
      tech: 'memory',
      isOpen: true,
    });
  });

  test('[playbook-t26] a request is answered on leyyo.{channel}.reply with a HookReply', async () => {
    const answer = await transport.request<unknown[]>('sources.connections', { area: 'cache' });
    testMatch.like(answer, [{ area: 'cache', name: 'main' }]);
  });

  test('[playbook-t27] a refusal is revived as its class on the client', async () => {
    const refused = transport.request('demo.refuse', {});
    await assert.rejects(refused, NotFoundError);
    await assert.rejects(refused, testMatch.error({ params: { what: 'demo' } }));
  });

  test('[playbook-t28] a failure of the server is a bare InternalServerError (hookReplyTool.fail)', async () => {
    const refused = transport.request('demo.break', {});
    await assert.rejects(refused, InternalServerError);
    await assert.rejects(
      refused,
      (e: unknown) =>
        (e as { params?: Record<string, unknown> }).params?.['secret'] !== 'kept inside',
    );
  });

  test('[playbook-t29] what a module writes is published to leyyo.{channel}', async () => {
    const seen: unknown[] = [];
    const stop = await transport.consume('scheduler.trigger-job', (data) => {
      seen.push(data);
      return Promise.resolve();
    });
    await hookChannels.write('scheduler.trigger-job', { job: 'InvoiceScheduler' });
    await until(() => seen.length === 1);
    await stop();
    testMatch.same(seen, [{ job: 'InvoiceScheduler' }]);
  });
});
