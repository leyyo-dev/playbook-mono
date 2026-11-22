import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch } from '@leyyo/core/testing';
import { isPortTaken, runEach, startOnFreePort } from '../../../test/support.ts';

/** A failure of a start whose port another process took, as Leyyo wraps it. */
const portTaken = (): Error =>
  Object.assign(new Error('ready hook HttpServerHost.start failed'), {
    sensitive: { code: 'EADDRINUSE' },
  });

describe('the shared test helpers', () => {
  test('[playbook-t124] runEach runs every step when one fails, then throws the first failure', async () => {
    const ran: number[] = [];
    const first = new Error('first');
    await assert.rejects(
      runEach([
        () => {
          ran.push(1);
          throw first;
        },
        () => {
          ran.push(2);
          throw new Error('second');
        },
        () => {
          ran.push(3);
        },
      ]),
      (e: unknown) => {
        assert.equal(e, first);
        return true;
      },
    );
    testMatch.same(ran, [1, 2, 3]);
  });

  test('[playbook-t125] startOnFreePort tries another port when the port was taken in between', async () => {
    const ports: number[] = [];
    let resets = 0;
    const port = await startOnFreePort(
      (free) => {
        ports.push(free);
        return ports.length < 3 ? Promise.reject(portTaken()) : Promise.resolve(free);
      },
      () => {
        resets += 1;
      },
    );
    assert.equal(ports.length, 3);
    assert.equal(port, ports[2]);
    assert.equal(resets, 2);
  });

  test('[playbook-t126] startOnFreePort throws any other failure at once, and gives up after its attempts', async () => {
    const other = new Error('config');
    await assert.rejects(
      startOnFreePort(
        () => Promise.reject(other),
        () => undefined,
      ),
      (e: unknown) => {
        assert.equal(e, other);
        return true;
      },
    );
    let tries = 0;
    await assert.rejects(
      startOnFreePort(
        () => {
          tries += 1;
          return Promise.reject(portTaken());
        },
        () => undefined,
        2,
      ),
      testMatch.error({ sensitive: { code: 'EADDRINUSE' } }),
    );
    assert.equal(tries, 2);
    assert.equal(isPortTaken({ cause: { code: 'EADDRINUSE' } }), true);
    assert.equal(isPortTaken(other), false);
  });
});
