import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { BadRequestError } from '@leyyo/core';
import { sourceHookTool, systemInfo, type DigestKey, type SourceOpened } from '@leyyo/core';
import { sqls } from '@leyyo/sql';
import { SqlSqlite } from '@leyyo/sql-sqlite';
import { hookChannels, sourceRegistry } from '../src/index.ts';
import type { SharedDigest, SourceConnection } from '../src/sources/source-registry.ts';
import { startServer, until, type TestServer } from './server.ts';

const digestKey: DigestKey = { id: 'k1', secret: 'the key every service shares' };

let server: TestServer;

beforeAll(async () => {
  server = await startServer();
});

afterAll(async () => {
  await server.close();
  sqls.$testReset();
  hookChannels.$testReset();
  sourceRegistry.$testReset();
});

/** An opened event of a Postgres connection of a service, with its password digested. */
const postgresOpened = (service: string, name: string, password: string): SourceOpened => ({
  service,
  pod: `${service}-pod-1`,
  area: 'sql',
  tech: 'postgres',
  name,
  driver: 'leyyo.sql.postgres.SqlPostgres',
  given: 'config',
  config: { fqn: 'leyyo.sql.postgres.SqlPostgresConfig', prefix: 'SQL_POSTGRES', keys: [] },
  fields: { host: 'db', port: 5432, password: sourceHookTool.digest(password, digestKey) },
  omitted: [],
  hasNative: false,
  openedAt: '2026-11-08T10:00:00.000Z',
});

describe('the data-source module', () => {
  test('[playbook-t106] sqls.hook over the HTTP transport: SQLite opens and closes in the registry', async () => {
    sqls.hook(server.transport('billing'), { digestKey });
    const sqlite = SqlSqlite.create('reports').configure({ file: ':memory:' }).attach();
    await sqlite.connect();
    // The event names its service and pod: this test process's.
    const service = systemInfo.serviceName ?? '';
    const of = (): SourceConnection | undefined =>
      sourceRegistry.connections({ service, area: 'sql' })[0];
    await until(() => of() !== undefined);
    testMatch.like(of(), {
      service,
      pod: systemInfo.instance,
      area: 'sql',
      tech: 'sqlite',
      name: 'reports',
      given: 'options',
      fields: { file: ':memory:' },
      isOpen: true,
    });
    await sqlite.close();
    await until(() => of()?.isOpen === false);
    assert.ok((of()?.openMs ?? NaN) >= 0);
  });

  test('[playbook-t107] equal digests show which services share a secret, without the secret', async () => {
    const transport = server.transport('billing');
    await transport.send('sql.opened', postgresOpened('billing', 'main', 'pw-shared'));
    await transport.send('sql.opened', postgresOpened('orders', 'main', 'pw-shared'));
    await transport.send('sql.opened', postgresOpened('audit', 'main', 'pw-own'));
    const secrets = (
      await server.client().get<{ items: SharedDigest[] }>('/registry/sources/secrets')
    ).body.items;
    assert.equal(secrets.length, 2);
    testMatch.like(secrets[0], {
      keyId: 'k1',
      services: ['billing', 'orders'],
      isShared: true,
    });
    testMatch.like(secrets[1], { services: ['audit'], isShared: false });
    assert.ok(!JSON.stringify(secrets).includes('pw-shared'));
  });

  test('[playbook-t108] the connections are listed by service, a page at a time', async () => {
    await server
      .transport('billing')
      .send('sql.opened', postgresOpened('billing', 'reports', 'pw-reports'));
    const page = (
      await server.client().post<{
        items: SourceConnection[];
        pagination: { limit: number; offset: number; total: number };
      }>('/registry/sources/connections/filter', { where: [{ name: 'service', op: 'eq', values: ['billing'] }] }, { query: { limit: 1 } })
    ).body;
    testMatch.same(page.pagination, { limit: 1, offset: 0, total: 2 });
    testMatch.same(
      page.items.map((c) => `${c.area}.${c.name}`),
      ['sql.main'],
    );
  });
});

describe('the lists follow pag', () => {
  interface Page {
    items: SourceConnection[];
    pagination: { total: number };
  }

  test('[playbook-t109] GET takes only the paging; a search, filters and a sort go to POST .../filter', async () => {
    const all = (
      await server
        .client()
        .get<Page>('/registry/sources/connections', { query: { service: 'audit', limit: 100 } })
    ).body;
    // A filter in the query is no filter: every connection is listed.
    assert.ok(all.items.map((c) => c.service).includes('billing'));
    const found = (
      await server.client().post<Page>('/registry/sources/connections/filter', {
        query: 'AUD',
        where: [
          { name: 'area', op: 'in', values: ['sql', 'cache'] },
          { name: 'isOpen', op: 'true' },
        ],
        orderBy: [{ name: 'name', direction: 'desc' }],
      })
    ).body;
    testMatch.same(
      found.items.map((c) => `${c.service}.${c.name}`),
      ['audit.main'],
    );
    const sorted = (
      await server.client().post<Page>('/registry/sources/connections/filter', {
        where: [{ name: 'service', op: 'eq', values: ['billing'] }],
        orderBy: [{ name: 'name', direction: 'desc' }],
      })
    ).body;
    testMatch.same(
      sorted.items.map((c) => c.name),
      ['reports', 'main'],
    );
  });

  test('[playbook-t110] a field, an operator or values the list does not take are a 400', async () => {
    const filter = (body: object): Promise<unknown> =>
      server.client().post('/registry/sources/connections/filter', body);
    await assert.rejects(
      filter({ where: [{ name: 'fields.password', op: 'eq', values: ['x'] }] }),
      BadRequestError,
    );
    await assert.rejects(
      filter({ where: [{ name: 'service', op: 'matches', values: ['(a+)+$'] }] }),
      BadRequestError,
    );
    await assert.rejects(
      filter({ where: [{ name: 'isOpen', op: 'eq', values: ['yes'] }] }),
      BadRequestError,
    );
    await assert.rejects(
      filter({ where: [{ name: 'service', op: 'between', values: ['a'] }] }),
      BadRequestError,
    );
    await assert.rejects(
      filter({ orderBy: [{ name: 'service', direction: 'up' }] }),
      BadRequestError,
    );
  });
});
