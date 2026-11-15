import { Fqn } from '@leyyo/core';
import {
  HttpList,
  httpListFilter,
  type HttpFilterFields,
  type HttpFilterRequest,
  type PageQuery,
} from '@leyyo/common-http';
import { Controller } from '@leyyo/server';
import { HookAuth } from '../hooks/hook-auth.ts';
import { sourceRegistry, type SharedDigest, type SourceConnection } from './source-registry.ts';
import { SourcesApi } from './sources.api.ts';

/** The fields `POST /registry/sources/connections/filter` filters and sorts by. */
const CONNECTION_FIELDS: HttpFilterFields<SourceConnection> = {
  service: { type: 'text', of: (c) => c.service },
  pod: { type: 'text', of: (c) => c.pod },
  area: { type: 'text', of: (c) => c.area },
  tech: { type: 'text', of: (c) => c.tech },
  name: { type: 'text', of: (c) => c.name },
  driver: { type: 'text', of: (c) => c.driver },
  openedAt: { type: 'text', of: (c) => c.openedAt },
  closedAt: { type: 'text', of: (c) => c.closedAt },
  isOpen: { type: 'boolean', of: (c) => c.isOpen },
};

/** Serves `SourcesApi` from the data-source module; a filter is checked by `httpListFilter`. */
@Fqn('leyyo.playbook.hook.sources.SourcesController')
@Controller()
@HookAuth()
export class SourcesController extends SourcesApi {
  /**
   *
   */
  override connections(input: PageQuery): Promise<HttpList<SourceConnection>> {
    return Promise.resolve(httpListFilter.page(sourceRegistry.connections(), input));
  }

  /**
   *
   */
  override filterConnections(input: HttpFilterRequest): Promise<HttpList<SourceConnection>> {
    return Promise.try(() =>
      httpListFilter.page(
        httpListFilter.apply(sourceRegistry.connections(), input, CONNECTION_FIELDS),
        input,
      ),
    );
  }

  /**
   *
   */
  override secrets(): Promise<HttpList<SharedDigest>> {
    return Promise.resolve(HttpList.of(sourceRegistry.digests()));
  }
}
