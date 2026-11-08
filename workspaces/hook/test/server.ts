import { vi } from 'vitest';
import { config, provider, type ConfigSource } from '@leyyo/core';
import { HttpClient, httpHookTransport } from '@leyyo/http';
import { AxiosProvider } from '@leyyo/http-axios';
import type { HookTransport } from '@leyyo/core';
import { httpServer } from '@leyyo/server';
import { NodeHttpProvider } from '@leyyo/server-node';
import { HooksController, SchedulerRegistryController, SourcesController } from '../src/index.ts';

/** A config source of a test, from a map of keys. */
export const keysOf = (keys: Readonly<Record<string, string>>): ConfigSource => ({
  name: 'test',
  keys: () => Object.keys(keys),
  get: (key: string) => keys[key],
});

/** The server of a test file: every controller of the application on a free port. */
export interface TestServer {
  /** The address below the context path: `http://127.0.0.1:<port>/playbook-hook`. */
  readonly baseUrl: string;
  /** A client of a service, naming itself with `Hook-Service`. */
  client(service?: string, options?: { token?: string; apiKey?: string }): HttpClient;
  /** The HTTP transport of an instance of a service (its group), polling every 20 ms. */
  transport(service?: string, instance?: string): HookTransport;
  /** Closes the server and forgets the providers. */
  close(): Promise<void>;
}

/** Loads the config and starts the server with every controller. */
export async function startServer(
  keys: Readonly<Record<string, string>> = {},
): Promise<TestServer> {
  config.load({ sources: [keysOf(keys)] });
  AxiosProvider.create().client({ timeoutMs: 5_000 }).attach();
  const server = NodeHttpProvider.create()
    .http({ port: 0, host: '127.0.0.1', contextPath: 'playbook-hook' })
    .attach();
  httpServer.mount({
    controllers: [HooksController, SourcesController, SchedulerRegistryController],
  });
  const address = await server.listen();
  const baseUrl = `http://127.0.0.1:${String(address.port)}/playbook-hook`;
  const client = (service?: string, auth: { token?: string; apiKey?: string } = {}): HttpClient =>
    new HttpClient({
      baseUrl,
      shouldSendCorrelationId: false,
      headers: {
        ...(service === undefined ? {} : { 'Hook-Service': service }),
        ...(auth.apiKey === undefined ? {} : { 'Api-Key': auth.apiKey }),
      },
      ...(auth.token === undefined ? {} : { tokenProvider: () => auth.token }),
    });
  return {
    baseUrl,
    client,
    transport: (service, instance = 'pod-1') =>
      httpHookTransport(client(service), {
        pollMs: 20,
        ...(service === undefined ? {} : { group: service }),
        instance,
      }),
    close: async () => {
      await httpServer.close();
      httpServer.$testReset();
      provider.$testClear('http-server');
      provider.$testClear('http-client');
      config.$testReset();
    },
  };
}

/** Waits until a check holds, or fails after a second. */
export const until = (check: () => boolean): Promise<boolean> =>
  vi.waitUntil(check, { timeout: 1_000, interval: 10 });
