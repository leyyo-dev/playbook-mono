import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { BadRequestError, hub, NotFoundError, systemInfo, ValidationError } from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { httpMaintenance } from '@leyyo/server';
import { hookChannels, maintenanceRegistry } from '../src/index.ts';
import type { Maintenance, MaintenanceChange } from '../src/maintenance/maintenance-registry.ts';
import { startServer, until, type TestServer } from './server.ts';

const own = systemInfo.serviceName ?? '';
const PATH = '/orders-api/orders/:orderId';
let server: TestServer;

beforeAll(async () => {
  server = await startServer({ SERVER_MAINTENANCE_CAN_SWITCH_FROM_HUB: 'true' });
  // The process is also a service of Velo: the maintenance area of `@leyyo/server` on the HTTP
  // hook transport takes the commands.
  hub.use(server.transport(own));
  await hub.start();
});

afterAll(async () => {
  await hub.stop();
  hub.$testReset();
  httpMaintenance.$testReset();
  await server.close();
  hookChannels.$testReset();
  maintenanceRegistry.$testReset();
});

const isOff = (): boolean => httpMaintenance.commands.some((c) => c.path === PATH);

describe('turning routes off for maintenance, from the central application', () => {
  test('[playbook-t135] an operator turns a route of a service off and every pod of it takes it', async () => {
    const change = await server.client().post<MaintenanceChange>('/registry/maintenance', {
      service: own,
      method: 'PATCH',
      path: PATH,
      reason: 'migrating the orders',
      by: 'ops',
    });
    assert.equal(change.status, 202);
    testMatch.like(change.body, {
      maintenance: { service: own, method: 'PATCH', path: PATH, by: 'ops' },
      command: { channel: 'http.maintenance-on', command: { path: PATH } },
    });
    await until(isOff);
    const listed = await server.client().get<{ items: Maintenance[] }>('/registry/maintenance');
    assert.equal(listed.body.items.length, 1);
  });

  test('[playbook-t136] a pod that starts takes the maintenances that hold for its service', async () => {
    await hub.stop();
    httpMaintenance.$testReset();
    assert.equal(isOff(), false);
    await hub.start();
    await until(isOff);
    const answer = await server
      .transport('panel')
      .request<{ commands: unknown[] }>('http.maintenances', { service: 'velo-billing' });
    assert.deepEqual(answer.commands, []);
  });

  test('[playbook-t137] removing a maintenance turns its routes on again on the pods', async () => {
    const id = maintenanceRegistry.list()[0]?.id ?? '';
    const change = await server
      .client()
      .delete<MaintenanceChange>(`/registry/maintenance/${id}`, { query: { reason: 'done' } });
    testMatch.like(change.body.command, {
      channel: 'http.maintenance-off',
      command: { service: own, method: 'PATCH', path: PATH, reason: 'done' },
    });
    await until(() => !isOff());
    assert.equal(maintenanceRegistry.list().length, 0);
  });

  test('[playbook-t138] an until in the past, an unknown method and an unknown id are refused', async () => {
    const post = (body: object): Promise<unknown> =>
      server.client().post('/registry/maintenance', body);
    await assert.rejects(post({ path: PATH, until: '2020-01-01T00:00:00Z' }), BadRequestError);
    await assert.rejects(post({ path: PATH, method: 'TRACE' }), ValidationError);
    await assert.rejects(server.client().delete('/registry/maintenance/m404'), NotFoundError);
  });
});
