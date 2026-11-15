import { describe, expect, it } from 'vitest';
import { isPortTaken, runEach, startOnFreePort } from '../../../test/support.ts';

/** A failure of a start whose port another process took, as Leyyo wraps it. */
const portTaken = (): Error =>
  Object.assign(new Error('ready hook HttpServerHost.start failed'), {
    sensitive: { code: 'EADDRINUSE' },
  });

describe('[3.1] the shared test helpers', () => {
  it('[3.1.1] runEach runs every step when one fails, then throws the first failure', async () => {
    const ran: number[] = [];
    const first = new Error('first');
    await expect(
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
    ).rejects.toBe(first);
    expect(ran).toEqual([1, 2, 3]);
  });

  it('[3.1.2] startOnFreePort tries another port when the port was taken in between', async () => {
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
    expect(ports).toHaveLength(3);
    expect(port).toBe(ports[2]);
    expect(resets).toBe(2);
  });

  it('[3.1.3] startOnFreePort throws any other failure at once, and gives up after its attempts', async () => {
    const other = new Error('config');
    await expect(
      startOnFreePort(
        () => Promise.reject(other),
        () => undefined,
      ),
    ).rejects.toBe(other);
    let tries = 0;
    await expect(
      startOnFreePort(
        () => {
          tries += 1;
          return Promise.reject(portTaken());
        },
        () => undefined,
        2,
      ),
    ).rejects.toMatchObject({ sensitive: { code: 'EADDRINUSE' } });
    expect(tries).toBe(2);
    expect(isPortTaken({ cause: { code: 'EADDRINUSE' } })).toBe(true);
    expect(isPortTaken(other)).toBe(false);
  });
});
