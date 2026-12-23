import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { ForbiddenError, UnauthorizedError } from '@leyyo/core';
import { errorWatchRegistry, hookChannels, loggerRegistry } from '../src/index.ts';
import { startServer, type TestServer } from './server.ts';

let server: TestServer;

beforeAll(async () => {
  server = await startServer({ HOOK_TOKENS: 'service-1', HOOK_OPERATOR_TOKENS: 'operator-1' });
});

afterAll(async () => {
  await server.close();
  hookChannels.$testReset();
  errorWatchRegistry.$testReset();
  loggerRegistry.$testReset();
});

describe('the command channels of the errors, logger and maintenance modules', () => {
  test('[playbook-t38] are reserved: a post to one is refused, whoever sends it', async () => {
    const channels = [
      'errors.watch-changed',
      'errors.alerted',
      'logger.levels-changed',
      'http.maintenance-on',
      'http.maintenance-off',
    ];
    for (const channel of channels) {
      assert.ok(hookChannels.reservedChannels.includes(channel), channel);
      for (const token of ['service-1', 'operator-1']) {
        await assert.rejects(
          server.client({ token }).post(`/leyyo/hooks/${channel}`, {}),
          ForbiddenError,
        );
      }
    }
  });

  test('[playbook-t39] only an operator sets a rule or a level; a service reads them', async () => {
    const service = server.client({ token: 'service-1' });
    await service.get('/registry/errors/rules');
    await service.get('/registry/logger/levels');
    await assert.rejects(
      service.put('/registry/errors/rules', { name: 'velo.orders.*' }),
      UnauthorizedError,
    );
    await assert.rejects(
      service.put('/registry/logger/levels', { key: '*', level: 'silent' }),
      UnauthorizedError,
    );
    await assert.rejects(
      service.delete('/registry/logger/levels', { query: { key: '*' } }),
      UnauthorizedError,
    );
    const operator = server.client({ token: 'operator-1' });
    await operator.put('/registry/errors/rules', { name: 'velo.orders.*' });
    await operator.put('/registry/logger/levels', { key: 'velo.orders.*', level: 'debug' });
    const channels = await hookChannels.channels();
    assert.equal(channels['errors.watch-changed'], 1);
    assert.equal(channels['logger.levels-changed'], 1);
  });
});
