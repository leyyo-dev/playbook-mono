import { Field, Input } from '@leyyo/core';
import type { HttpList } from '@leyyo/common-http';
import { contract, Get, HttpApi, PageQuery } from '@leyyo/common-http';
import type { SharedDigest, SourceConnection } from './source-registry.ts';

/** The connections of a service or an area, a page at a time. */
export class ConnectionsQuery extends PageQuery {
  @Field('text | undefined') service?: string;
  @Field('text | undefined') area?: string;
}

/**
 * What the server learned of the data sources (not under `/leyyo/`, the application's own API):
 * the connections of every service and the secrets they share.
 */
@HttpApi('/registry/sources')
export class SourcesApi {
  /** The connections, by service, pod, area and name (`limit`, `offset`). */
  @Get('/connections')
  @Input(ConnectionsQuery)
  connections(input: ConnectionsQuery): Promise<HttpList<SourceConnection>> {
    return contract(input);
  }

  /** Every secret digest with the connections that use it; the shared ones first. Not paged. */
  @Get('/secrets')
  secrets(): Promise<HttpList<SharedDigest>> {
    return contract(undefined);
  }
}
