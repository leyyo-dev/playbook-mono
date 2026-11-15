import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

describe('[6.1] the data-source module', () => {
  it('[6.1.1] sqls.hook over the HTTP transport: SQLite opens and closes in the registry', async () => {
    sqls.hook(server.transport('billing'), { digestKey });
    const sqlite = SqlSqlite.create('reports').configure({ file: ':memory:' }).attach();
    await sqlite.connect();
    // The event names its service and pod: this test process's.
    const service = systemInfo.serviceName ?? '';
    const of = (): SourceConnection | undefined =>
      sourceRegistry.connections({ service, area: 'sql' })[0];
    await until(() => of() !== undefined);
    expect(of()).toMatchObject({
      service,
      pod: systemInfo.hostname,
      area: 'sql',
      tech: 'sqlite',
      name: 'reports',
      given: 'options',
      fields: { file: ':memory:' },
      isOpen: true,
    });
    await sqlite.close();
    await until(() => of()?.isOpen === false);
    expect(of()?.openMs).toBeGreaterThanOrEqual(0);
  });

  it('[6.1.2] equal digests show which services share a secret, without the secret', async () => {
    const transport = server.transport('billing');
    await transport.send('sql.opened', postgresOpened('billing', 'main', 'pw-shared'));
    await transport.send('sql.opened', postgresOpened('orders', 'main', 'pw-shared'));
    await transport.send('sql.opened', postgresOpened('audit', 'main', 'pw-own'));
    const secrets = (
      await server.client().get<{ items: SharedDigest[] }>('/registry/sources/secrets')
    ).body.items;
    expect(secrets).toHaveLength(2);
    expect(secrets[0]).toMatchObject({
      keyId: 'k1',
      services: ['billing', 'orders'],
      isShared: true,
    });
    expect(secrets[1]).toMatchObject({ services: ['audit'], isShared: false });
    expect(JSON.stringify(secrets)).not.toContain('pw-shared');
  });

  it('[6.1.3] the connections are listed by service, a page at a time', async () => {
    await server
      .transport('billing')
      .send('sql.opened', postgresOpened('billing', 'reports', 'pw-reports'));
    const page = (
      await server.client().post<{
        items: SourceConnection[];
        pagination: { limit: number; offset: number; total: number };
      }>('/registry/sources/connections/filter', { where: [{ name: 'service', op: 'eq', values: ['billing'] }] }, { query: { limit: 1 } })
    ).body;
    expect(page.pagination).toEqual({ limit: 1, offset: 0, total: 2 });
    expect(page.items.map((c) => `${c.area}.${c.name}`)).toEqual(['sql.main']);
  });
});

describe('[6.2] the lists follow pag', () => {
  interface Page {
    items: SourceConnection[];
    pagination: { total: number };
  }

  it('[6.2.1] GET takes only the paging; a search, filters and a sort go to POST .../filter', async () => {
    const all = (
      await server
        .client()
        .get<Page>('/registry/sources/connections', { query: { service: 'audit', limit: 100 } })
    ).body;
    // A filter in the query is no filter: every connection is listed.
    expect(all.items.map((c) => c.service)).toContain('billing');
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
    expect(found.items.map((c) => `${c.service}.${c.name}`)).toEqual(['audit.main']);
    const sorted = (
      await server.client().post<Page>('/registry/sources/connections/filter', {
        where: [{ name: 'service', op: 'eq', values: ['billing'] }],
        orderBy: [{ name: 'name', direction: 'desc' }],
      })
    ).body;
    expect(sorted.items.map((c) => c.name)).toEqual(['reports', 'main']);
  });

  it('[6.2.2] a field, an operator or values the list does not take are a 400', async () => {
    const filter = (body: object): Promise<unknown> =>
      server.client().post('/registry/sources/connections/filter', body);
    await expect(
      filter({ where: [{ name: 'fields.password', op: 'eq', values: ['x'] }] }),
    ).rejects.toBeInstanceOf(BadRequestError);
    await expect(
      filter({ where: [{ name: 'service', op: 'matches', values: ['(a+)+$'] }] }),
    ).rejects.toBeInstanceOf(BadRequestError);
    await expect(
      filter({ where: [{ name: 'isOpen', op: 'eq', values: ['yes'] }] }),
    ).rejects.toBeInstanceOf(BadRequestError);
    await expect(
      filter({ where: [{ name: 'service', op: 'between', values: ['a'] }] }),
    ).rejects.toBeInstanceOf(BadRequestError);
    await expect(
      filter({ orderBy: [{ name: 'service', direction: 'up' }] }),
    ).rejects.toBeInstanceOf(BadRequestError);
  });
});
