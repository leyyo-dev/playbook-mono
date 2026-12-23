import { afterAll, beforeAll, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  BadRequestError,
  ErrorDef,
  ForbiddenError,
  hub,
  logger,
  systemInfo,
  UnprocessableContentError,
  ValidationError,
  defineNamespace,
} from '@leyyo/core';
import { testMatch } from '@leyyo/core/testing';
import { errorHub, hubAreas } from '@leyyo/app-hub';
import { errorWatchRegistry, hookChannels } from '../src/index.ts';
import type {
  ErrorCount,
  ErrorRuleChange,
  ErrorWatchCommand,
} from '../src/error-watch/error-watch-registry.ts';
import { startServer, until, type TestServer } from './server.ts';

/** The FQN prefix of the errors of this test file. */
const FQN = defineNamespace('velo.orders');

/** An error of Velo's orders service, the one the operator watches. */
@ErrorDef(FQN, {
  message: 'the payment of {{orderId}} was declined',
})
class PaymentDeclinedError extends UnprocessableContentError {
  constructor(orderId: string) {
    super({ orderId });
  }
}

/** An error of Velo's invoices, watched by a prefix. */
@ErrorDef({ message: 'the invoice {{invoiceId}} is overdue', fqn: 'velo.invoices.OverdueError' })
class InvoiceOverdueError extends UnprocessableContentError {
  constructor(invoiceId: string) {
    super({ invoiceId });
  }
}

const DECLINED = 'velo.orders.PaymentDeclinedError';
const own = systemInfo.serviceName ?? '';
let server: TestServer;

beforeAll(async () => {
  server = await startServer({
    HUB_ERRORS_CAN_WATCH: 'true',
    HUB_ERRORS_WINDOW_MS: '100',
    REGISTRY_MAX_RULES: '4',
  });
  // The process is also a service of Velo: the errors area of `@leyyo/app-hub` on the HTTP hook
  // transport, as card 23 shows it.
  hub.use(server.transport(own));
  hubAreas.errors();
  await hub.start();
});

afterAll(async () => {
  await hub.stop();
  hub.$testReset();
  errorHub.$testReset();
  await server.close();
  hookChannels.$testReset();
  errorWatchRegistry.$testReset();
});

const countOf = (name: string): ErrorCount | undefined =>
  errorWatchRegistry.counts().find((c) => c.name === name && c.service === own);

/** What the server wrote to a channel, oldest first. */
const written = async <T>(channel: string): Promise<T[]> =>
  (await hookChannels.poll(channel, { mode: 'broadcast' })).items as T[];

describe('acting on an error, without a deploy', () => {
  test('[playbook-t40] a rule an operator sets reaches every pod as the watched name', async () => {
    const change = await server
      .client()
      .put<ErrorRuleChange>('/registry/errors/rules', { name: DECLINED, by: 'ops' });
    assert.equal(change.status, 200);
    testMatch.like(change.body, {
      rule: { name: DECLINED, level: 'warn', by: 'ops' },
      commands: [{ channel: 'errors.watch-changed', on: [DECLINED], off: [] }],
    });
    await until(() => errorHub.watched.includes(DECLINED));
  });

  test('[playbook-t41] a watched error the service creates is counted and logged at its rule level', async () => {
    const lines = logger.$testCapture();
    try {
      new PaymentDeclinedError('o-1');
      await until(() => countOf(DECLINED)?.count === 1);
      testMatch.like(countOf(DECLINED), {
        rule: DECLINED,
        messages: 1,
        pods: [systemInfo.instance],
        last: { message: 'the payment of o-1 was declined', params: { orderId: 'o-1' } },
      });
      const line = lines.find((l) => l.message === 'error raised in a service');
      assert.equal(line?.level, 'warn');
      testMatch.like(line.fields, { service: own, name: DECLINED, count: 1, total: 1 });
    } finally {
      logger.$testReset();
    }
  });

  test('[playbook-t42] a flood is folded by the pods and counted in full by the server', async () => {
    for (let n = 2; n <= 6; n++) {
      new PaymentDeclinedError(`o-${String(n)}`);
    }
    await until(() => countOf(DECLINED)?.count === 6);
    assert.ok((countOf(DECLINED)?.messages ?? 0) < 6);
  });

  test('[playbook-t43] a rule with an alert writes errors.alerted once its count is reached in time', async () => {
    await server.client().put('/registry/errors/rules', {
      name: 'velo.invoices.*',
      service: own,
      level: 'error',
      alertCount: 3,
      alertWithinMs: 60_000,
    });
    await until(() => errorHub.watched.includes('velo.invoices.*'));
    for (const id of ['i-1', 'i-2', 'i-3']) {
      new InvoiceOverdueError(id);
    }
    await until(async () => (await written('errors.alerted')).length === 1);
    testMatch.like((await written('errors.alerted'))[0], {
      service: own,
      name: 'velo.invoices.OverdueError',
      rule: 'velo.invoices.*',
      count: 3,
      withinMs: 60_000,
    });
    // Polled by a notifier like any channel.
    const polled = await server
      .client()
      .get<{ items: unknown[] }>('/leyyo/hooks/errors.alerted', { query: { mode: 'broadcast' } });
    assert.equal(polled.body.items.length, 1);
  });

  test('[playbook-t44] a pod that starts asks for the whole watch of its service', async () => {
    const watch = await server
      .transport('panel')
      .request<{ version: number; on: string[]; off: string[] }>('errors.watched', {
        service: own,
      });
    const last = (await written<ErrorWatchCommand>('errors.watch-changed')).at(-1);
    testMatch.same(watch, { version: last?.version, on: ['velo.invoices.*', DECLINED], off: [] });
    const other = await server
      .transport('panel')
      .request<{ on: string[] }>('errors.watched', { service: 'velo-billing' });
    testMatch.same(other.on, [DECLINED]);
  });

  test('[playbook-t45] the counts are listed and filtered by the pag rule', async () => {
    const page = (
      await server
        .client()
        .post<{ items: ErrorCount[]; pagination: { total: number } }>(
          '/registry/errors/counts/filter',
          { where: [{ name: 'rule', op: 'eq', values: ['velo.invoices.*'] }] },
          { query: { limit: 10 } },
        )
    ).body;
    assert.equal(page.pagination.total, 1);
    testMatch.like(page.items[0], { name: 'velo.invoices.OverdueError', count: 3 });
    const all = (
      await server
        .client()
        .get<{ pagination: unknown }>('/registry/errors/counts', { query: { limit: 10 } })
    ).body;
    testMatch.same(all.pagination, { limit: 10, offset: 0, total: 2 });
  });

  test('[playbook-t46] removing a rule turns the name off on the pods', async () => {
    const change = await server
      .client()
      .delete<ErrorRuleChange>('/registry/errors/rules', { query: { name: DECLINED } });
    testMatch.like(change.body.commands, [{ on: [], off: [DECLINED] }]);
    await until(() => !errorHub.watched.includes(DECLINED));
    assert.ok(errorHub.watched.includes('velo.invoices.*'));
  });

  test('[playbook-t47] a name the services would skip, a half alert and an unknown level are refused; so is a service post to the commands', async () => {
    await assert.rejects(
      server.client().put('/registry/errors/rules', { name: 'velo..x' }),
      BadRequestError,
    );
    await assert.rejects(
      server.client().put('/registry/errors/rules', { name: DECLINED, alertCount: 3 }),
      BadRequestError,
    );
    await assert.rejects(
      server.client().put('/registry/errors/rules', { name: DECLINED, level: 'loud' }),
      ValidationError,
    );
    for (const channel of ['errors.watch-changed', 'errors.alerted']) {
      await assert.rejects(
        server.client().post(`/leyyo/hooks/${channel}`, { on: ['*'] }),
        ForbiddenError,
      );
    }
  });
});

describe('rules for every service and for one', () => {
  test('[playbook-t48] the rule of a service wins over the one for every service; the best name wins within them', async () => {
    await errorWatchRegistry.setRule({ name: '*', level: 'info' });
    await errorWatchRegistry.setRule({ name: 'velo.*', level: 'debug' });
    assert.equal(errorWatchRegistry.ruleOf('velo-billing', 'velo.billing.X')?.name, 'velo.*');
    assert.equal(errorWatchRegistry.ruleOf('velo-billing', 'acme.Y')?.name, '*');
    assert.equal(errorWatchRegistry.ruleOf(own, 'velo.invoices.Z')?.name, 'velo.invoices.*');
  });

  test('[playbook-t49] removing a rule for every service turns it on again for a service with its own', async () => {
    await errorWatchRegistry.setRule({ name: 'velo.invoices.*', level: 'warn' });
    const change = await errorWatchRegistry.removeRule('velo.invoices.*');
    testMatch.like(change.commands, [
      { off: ['velo.invoices.*'] },
      { service: own, on: ['velo.invoices.*'] },
    ]);
    const versions = change.commands.map((c) => c.version);
    assert.ok((versions[1] ?? 0) > (versions[0] ?? 0));
    // A rule of a service whose name is watched for every service sends nothing.
    assert.equal(
      (await errorWatchRegistry.setRule({ name: '*', service: own })).commands.length,
      0,
    );
  });

  test('[playbook-t50] a new rule past REGISTRY_MAX_RULES is refused, a change of a kept one is not', async () => {
    await assert.rejects(
      server.client().put('/registry/errors/rules', { name: 'velo.extra.*' }),
      UnprocessableContentError,
    );
    await server.client().put('/registry/errors/rules', { name: 'velo.*', level: 'warn' });
    assert.equal(errorWatchRegistry.ruleOf('x', 'velo.y.Z')?.level, 'warn');
  });

  test('[playbook-t51] a malformed raised error is dropped and counted', async () => {
    await errorWatchRegistry.raised({ message: 'no name' }, { transport: 'http' });
    assert.equal(errorWatchRegistry.dropped.malformed, 1);
  });
});
