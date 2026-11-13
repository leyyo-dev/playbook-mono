import { Config, Field, Host, Port } from '@leyyo/core';
import { FQN } from '../fqn.ts';

/** The project's place on the network (`PRJ_*`): its port and context path. */
@Config(FQN.of('PrjConfig'), { prefix: 'PRJ' })
export class PrjConfig {
  /** `PRJ_CONTEXT_PATH`: the prefix of every route, the application's basic name. */
  @Field('text') contextPath = 'playbook-orders';
  /** `PRJ_SUB_DOMAIN`: the subdomain of the application, when it has one. */
  @Field('text | undefined') subDomain: string | undefined;
  /** `PRJ_HOST`: the address the server listens on. */
  @Field('text') @Host() host = '0.0.0.0';
  /** `PRJ_PORT`: the port the server listens on (7251, free in the Docker catalog). */
  @Field('integer') @Port() port = 7251;
}
