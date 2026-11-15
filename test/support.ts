// Helpers the tests of both applications share; each test file imports what it needs.
import { createServer } from 'node:net';

/**
 * A port nobody listens on right now: `PRJ_PORT` takes 1-65535, not 0, so an application started
 * through its lifecycle cannot listen on port 0 and report the port it got. Another process may
 * take the port before the application listens; start through `startOnFreePort`, which tries
 * again then.
 */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      probe.close(() => {
        resolve(port);
      });
    });
  });
}

/** Whether an error, or one it wraps (`cause`, `sensitive` of a Leyyo error), is `EADDRINUSE`. */
export function isPortTaken(e: unknown, depth = 0): boolean {
  if (typeof e !== 'object' || e === null || depth > 5) {
    return false;
  }
  const error = e as { code?: unknown; cause?: unknown; sensitive?: unknown };
  return (
    error.code === 'EADDRINUSE' ||
    isPortTaken(error.cause, depth + 1) ||
    isPortTaken(error.sensitive, depth + 1)
  );
}

/**
 * Starts an application on a free port: `start(port)` loads the config with the port and starts
 * the lifecycle. When another process took the port in between (`EADDRINUSE`), `reset()` undoes
 * the failed start and it tries again with another port, up to `attempts` times; any other
 * failure is thrown as it is.
 */
export async function startOnFreePort<T>(
  start: (port: number) => Promise<T>,
  reset: () => Promise<void> | void,
  attempts = 5,
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const port = await freePort();
    try {
      return await start(port);
    } catch (e) {
      if (!isPortTaken(e) || attempt >= attempts) {
        throw e;
      }
      await reset();
    }
  }
}

/**
 * Runs every cleanup step, each on its own: a step that fails does not skip the ones after it.
 * The first failure is thrown once all have run.
 */
export async function runEach(steps: readonly (() => unknown)[]): Promise<void> {
  let failure: { readonly error: unknown } | undefined;
  for (const step of steps) {
    try {
      await step();
    } catch (e) {
      failure ??= { error: e };
    }
  }
  if (failure !== undefined) {
    throw failure.error;
  }
}
