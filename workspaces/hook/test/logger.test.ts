import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  BadRequestError,
  hub,
  logger,
  systemInfo,
  UnprocessableContentError,
  ValidationError,
} from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { hubAreas } from '@leyyo/app-hub';
import { logLevels } from '@leyyo/log-levels';
import { hookChannels, loggerRegistry } from '../src/index.ts';
import type { LoggerLevelChange } from '../src/logger/logger-registry.ts';
import { startServer, until, type TestServer } from './server.ts';

const ORDER_SERVICE = 'velo.orders.OrderService';
const own = systemInfo.serviceName ?? '';
let server: TestServer;

beforeAll(async () => {
  server = await startServer({ HUB_LOGGER_CAN_SET_LEVELS: 'true', REGISTRY_MAX_RULES: '4' });
  // The process is also a service of Velo: the logger area of `@leyyo/app-hub` feeding
  // `@leyyo/log-levels`, on the HTTP hook transport, as card 24 shows it.
  // A logger is declared once it was used.
  logger.named(ORDER_SERVICE).info('the order service is ready');
  logLevels.install();
  hub.use(server.transport(own));
  hubAreas.logger(logLevels);
  await hub.start();
});

afterAll(async () => {
  await hub.stop();
  hub.$testReset();
  hubAreas.$testReset();
  logLevels.$testReset();
  await server.close();
  hookChannels.$testReset();
  loggerRegistry.$testReset();
});

const levelOf = (name: string): string => logLevels.match(name).level;

describe('debugging one class in production, now', () => {
  test('[playbook-t77] the pods declare their logger names, for the operator to choose from', async () => {
    await until(() => loggerRegistry.declarations().some((d) => d.service === own));
    const declared = loggerRegistry.declarations().find((d) => d.service === own);
    assert.ok(declared?.loggers.includes(ORDER_SERVICE));
  });

  test('[playbook-t78] a level an operator sets reaches every pod of the service', async () => {
    assert.notEqual(levelOf(ORDER_SERVICE), 'debug');
    const change = await server.client().put<LoggerLevelChange>('/registry/logger/levels', {
      key: ORDER_SERVICE,
      level: 'debug',
      service: own,
      reason: 'ticket 4711',
      by: 'ops',
    });
    assert.equal(change.status, 202);
    testMatch.like(change.body, {
      level: { key: ORDER_SERVICE, level: 'debug', service: own, by: 'ops' },
      commands: [
        {
          channel: 'logger.levels-changed',
          service: own,
          levels: { [ORDER_SERVICE]: 'debug' },
          reason: 'ticket 4711',
        },
      ],
    });
    await until(() => levelOf(ORDER_SERVICE) === 'debug');
    assert.equal(logLevels.match(ORDER_SERVICE).source, 'ota');
  });

  test('[playbook-t79] a pod that restarts takes the level again (HUB_LOGGER_SHOULD_FETCH_ON_START)', async () => {
    await hub.stop();
    logLevels.resetLevels('ota');
    hubAreas.$testReset();
    assert.notEqual(levelOf(ORDER_SERVICE), 'debug');
    await hub.start();
    await until(() => levelOf(ORDER_SERVICE) === 'debug');
    const state = await server
      .transport('panel')
      .request<{ version: number; levels: Record<string, string> }>('logger.levels', {
        service: own,
      });
    testMatch.same(state.levels, { [ORDER_SERVICE]: 'debug' });
  });

  test('[playbook-t80] a level with an until is removed from every pod when it comes', async () => {
    const untilAt = new Date(Date.now() + 300).toISOString();
    await server.client().put('/registry/logger/levels', {
      key: 'velo.billing.*',
      level: 'trace',
      until: untilAt,
    });
    await until(() => levelOf('velo.billing.InvoiceService') === 'trace');
    await until(() => levelOf('velo.billing.InvoiceService') !== 'trace');
    assert.equal(
      loggerRegistry.levels().some((l) => l.key === 'velo.billing.*'),
      false,
    );
    assert.equal(loggerRegistry.dropped.expired, 1);
  });

  test('[playbook-t81] removing a level removes it from the pods', async () => {
    const change = await server.client().delete<LoggerLevelChange>('/registry/logger/levels', {
      query: { key: ORDER_SERVICE, service: own },
    });
    testMatch.like(change.body.commands, [{ service: own, levels: { [ORDER_SERVICE]: null } }]);
    await until(() => levelOf(ORDER_SERVICE) !== 'debug');
  });

  test('[playbook-t82] a key the pods would skip, an until in the past and an unknown level are refused', async () => {
    const put = (body: object): Promise<unknown> =>
      server.client().put('/registry/logger/levels', body);
    await assert.rejects(put({ key: 'velo..x', level: 'debug' }), BadRequestError);
    await assert.rejects(
      put({ key: ORDER_SERVICE, level: 'debug', until: '2020-01-01T00:00:00Z' }),
      BadRequestError,
    );
    await assert.rejects(put({ key: ORDER_SERVICE, level: 'loud' }), ValidationError);
  });
});

describe('levels for every service and for one', () => {
  test('[playbook-t83] the level of a service wins on its pods; removing it brings back the one for every service', async () => {
    const all = await loggerRegistry.set({ key: 'velo.*', level: 'info' });
    testMatch.like(all.commands, [{ levels: { 'velo.*': 'info' } }]);
    await loggerRegistry.set({ key: 'velo.*', level: 'debug', service: 'velo-orders' });
    testMatch.same(loggerRegistry.stateOf('velo-orders').levels, { 'velo.*': 'debug' });
    testMatch.same(loggerRegistry.stateOf('velo-billing').levels, { 'velo.*': 'info' });
    // A change for every service is sent again for the service that keeps its own.
    const changed = await loggerRegistry.set({ key: 'velo.*', level: 'warn' });
    testMatch.like(changed.commands, [
      { levels: { 'velo.*': 'warn' } },
      { service: 'velo-orders', levels: { 'velo.*': 'debug' } },
    ]);
    const removed = await loggerRegistry.remove('velo.*', 'velo-orders');
    testMatch.like(removed.commands, [{ service: 'velo-orders', levels: { 'velo.*': 'warn' } }]);
    const versions = [...all.commands, ...changed.commands, ...removed.commands].map(
      (c) => c.version,
    );
    testMatch.same(
      versions,
      [...versions].sort((a, b) => a - b),
    );
  });

  test('[playbook-t84] a new level past REGISTRY_MAX_RULES is refused, a change of a kept one is not', async () => {
    for (const key of ['a.*', 'b.*', 'c.*']) {
      await loggerRegistry.set({ key, level: 'debug' });
    }
    await assert.rejects(
      server.client().put('/registry/logger/levels', { key: 'd.*', level: 'debug' }),
      UnprocessableContentError,
    );
    await loggerRegistry.set({ key: 'a.*', level: 'info' });
    assert.equal(loggerRegistry.stateOf().levels['a.*'], 'info');
  });

  test('[playbook-t85] a malformed declaration is dropped', async () => {
    const before = loggerRegistry.declarations().length;
    await loggerRegistry.declared({ loggers: 'x' }, { transport: 'http' });
    assert.equal(loggerRegistry.declarations().length, before);
  });
});
