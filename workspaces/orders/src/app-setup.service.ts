import { config, Injectable, OnBootstrap } from '@leyyo/core';
import { OpenApiProvider } from '@leyyo/doc-openapi';
import { NodeHttpProvider } from '@leyyo/server-node';
import { PrjConfig } from './config/prj.config.ts';

/**
 * Attaches what the application runs on once its config is loaded: the HTTP server on `PRJ_PORT`
 * under `PRJ_CONTEXT_PATH`, and the OpenAPI document of its routes, served at
 * `/infra/openapi.json` and shown by Swagger UI at `/infra/openapi`. The hosts of the document and
 * of Swagger UI add their routes when the application gets ready, after this hook.
 */
@Injectable()
export class OrdersAppSetup {
  /** Attaches the HTTP server and the OpenAPI document. */
  @OnBootstrap()
  attach(): void {
    const prj = config.get(PrjConfig);
    NodeHttpProvider.create()
      .http({ port: prj.port, host: prj.host, contextPath: prj.contextPath })
      .attach();
    OpenApiProvider.create()
      .doc({ title: 'Orders', description: 'The orders of a shop, an example of Leyyo' })
      .attach();
  }
}
