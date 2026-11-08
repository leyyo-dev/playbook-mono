import { Fqn } from '@leyyo/core';
import { HttpList } from '@leyyo/common-http';
import { Controller } from '@leyyo/server';
import { HookAuth } from '../hooks/hook-auth.ts';
import { sourceRegistry, type SharedDigest, type SourceConnection } from './source-registry.ts';
import { SourcesApi, type ConnectionsQuery } from './sources.api.ts';

/** Serves `SourcesApi` from the data-source module. */
@Fqn('leyyo.playbook.hook.sources.SourcesController')
@Controller()
@HookAuth()
export class SourcesController extends SourcesApi {
  /**
   *
   */
  override connections(input: ConnectionsQuery): Promise<HttpList<SourceConnection>> {
    const all = sourceRegistry.connections({ service: input.service, area: input.area });
    const items = all.slice(input.offset, input.offset + input.limit);
    return Promise.resolve(
      HttpList.of(items, { limit: input.limit, offset: input.offset, total: all.length }),
    );
  }

  /**
   *
   */
  override secrets(): Promise<HttpList<SharedDigest>> {
    return Promise.resolve(HttpList.of(sourceRegistry.digests()));
  }
}
