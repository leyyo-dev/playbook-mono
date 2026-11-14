// Helpers the tests of both applications share; each test file imports what it needs.
import { createServer } from 'node:net';

/** A port nobody listens on: `PRJ_PORT` takes 1-65535, not 0. */
export function freePort(): Promise<number> {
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
