import { Fqn, Input } from '@leyyo/core';
import type { HttpList } from '@leyyo/common-http';
import {
  contract,
  Get,
  HttpApi,
  HttpFilterRequest,
  PageQuery,
  Post,
  Status,
} from '@leyyo/common-http';
import type { SharedDigest, SourceConnection } from './source-registry.ts';

/**
 * What the server learned of the data sources (not under `/leyyo/`, the application's own API):
 * the connections of every service and the secrets they share. Lists follow the `pag` rule:
 * `GET` takes only `limit` and `offset`; a search, filters and a sort go in the body of
 * `POST .../filter?limit=&offset=` (`HttpFilterRequest`).
 */
@Fqn('leyyo.playbook.hook.sources.SourcesApi')
@HttpApi('/registry/sources')
export class SourcesApi {
  /** The connections, by service, pod, area and name (`limit`, `offset`). */
  @Get('/connections')
  @Input(PageQuery)
  connections(input: PageQuery): Promise<HttpList<SourceConnection>> {
    return contract(input);
  }

  /**
   * The connections that match a filter on `service`, `pod`, `area`, `tech`, `name`, `driver`,
   * `openedAt`, `closedAt` or `isOpen`; by service, pod, area and name unless sorted
   * (`limit`, `offset`).
   */
  @Post('/connections/filter')
  @Input(HttpFilterRequest)
  @Status(200)
  filterConnections(input: HttpFilterRequest): Promise<HttpList<SourceConnection>> {
    return contract(input);
  }

  /** Every secret digest with the connections that use it; the shared ones first. Not paged. */
  @Get('/secrets')
  secrets(): Promise<HttpList<SharedDigest>> {
    return contract(undefined);
  }
}
