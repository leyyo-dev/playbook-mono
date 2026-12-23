import { vi } from 'vitest';
import { config, provider } from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import { HttpClient, httpHookTransport } from '@leyyo/http';
import { AxiosProvider } from '@leyyo/http-axios';
import type { HookTransport } from '@leyyo/core';
import { httpServer } from '@leyyo/server';
import { NodeHttpProvider } from '@leyyo/server-node';
import {
  ErrorWatchController,
  HooksController,
  LoggerController,
  MaintenanceController,
  SchedulerJobsController,
  SchedulerRegistryController,
  SourcesController,
} from '../src/index.ts';

/** The server of a test file: every controller of the application on a free port. */
export interface TestServer {
  /** The address below the context path: `http://127.0.0.1:<port>/playbook-hook`. */
  readonly baseUrl: string;
  /** A client, with a token or an API key when given. */
  client(auth?: { token?: string; apiKey?: string }): HttpClient;
  /** The HTTP transport of an instance of a service (its group), polling every 20 ms. */
  transport(service?: string, instance?: string): HookTransport;
  /** Closes the server and forgets the providers. */
  close(): Promise<void>;
}

/**
 * Loads the config and starts the server with every controller; a developer machine
 * (`IS_LOCAL=true`) unless the keys say otherwise.
 */
export async function startServer(
  keys: Readonly<Record<string, string>> = {},
): Promise<TestServer> {
  config.load({ sources: [testTool.source({ IS_LOCAL: 'true', ...keys })] });
  AxiosProvider.create().client({ timeoutMs: 5_000 }).attach();
  const server = NodeHttpProvider.create()
    .http({ port: 0, host: '127.0.0.1', contextPath: 'playbook-hook' })
    .attach();
  httpServer.mount({
    controllers: [
      HooksController,
      SourcesController,
      SchedulerRegistryController,
      SchedulerJobsController,
      ErrorWatchController,
      LoggerController,
      MaintenanceController,
    ],
  });
  const address = await server.listen();
  const baseUrl = `http://127.0.0.1:${String(address.port)}/playbook-hook`;
  const client = (auth: { token?: string; apiKey?: string } = {}): HttpClient =>
    new HttpClient({
      baseUrl,
      // A service of the same system: its errors are revived as their own classes.
      audience: 'internal',
      shouldSendCorrelationId: false,
      headers: auth.apiKey === undefined ? {} : { 'Api-Key': auth.apiKey },
      ...(auth.token === undefined ? {} : { tokenProvider: () => auth.token }),
    });
  return {
    baseUrl,
    client,
    transport: (service, instance = 'pod-1') =>
      httpHookTransport(client(), {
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
export const until = (check: () => boolean | Promise<boolean>): Promise<boolean> =>
  vi.waitUntil(check, { timeout: 1_000, interval: 10 });
