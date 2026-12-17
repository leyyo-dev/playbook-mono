import { Field, Fqn, Input } from '@leyyo/core';
import type { HttpList, HttpMethod } from '@leyyo/common-http';
import {
  Body,
  contract,
  Delete,
  Get,
  HttpApi,
  Path,
  Post,
  Query,
  Status,
} from '@leyyo/common-http';
import type { Maintenance, MaintenanceChange } from './maintenance-registry.ts';
import { FQN } from '../namespace.ts';

/** Turns routes off: the fields of `HttpMaintenanceCommand` of `@leyyo/server`. */
@Fqn(FQN)
export class SetMaintenanceInput {
  /** The service; every service without it. */
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  service?: string;
  /** One pod of the service; every pod without it. */
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  pod?: string;
  /** The controller: its FQN, or its class name without one. */
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  controller?: string;
  /** The method of the route. */
  @Body()
  @Field("'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | undefined")
  method?: HttpMethod;
  /** The path template of the route, context path included: `/orders-api/orders/:orderId`. */
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  path?: string;
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  reason?: string;
  /**
   * When it ends, ISO 8601, in the future; until it is removed without it.
   * @see ISO 8601
   */
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  until?: string;
  @Body()
  @Field('leyyo.core.PlainText | undefined')
  by?: string;
  /** The HTML page a `@Render` route answers while it is off, at most 64 KiB. */
  @Body()
  @Field('string | undefined')
  page?: string;
}

/** Turns the routes of a maintenance on again; the reason in the query: a `DELETE` has no body. */
@Fqn(FQN)
export class RemoveMaintenanceInput {
  @Path()
  @Field('leyyo.core.PlainText')
  id!: string;
  @Query()
  @Field('leyyo.core.PlainText | undefined')
  reason?: string;
}

/**
 * The HTTP maintenance of the services (not under `/leyyo/`, the application's own API): routes
 * turned off here answer 503 on every pod they name (`http.maintenance-on`) until they are on again
 * (`http.maintenance-off`) or their `until` comes, and a pod that starts takes the ones that hold
 * (`http.maintenances`). Lists follow the `pag` rule.
 */
@Fqn('leyyo.playbook.hook.maintenance.MaintenanceApi')
@HttpApi('/registry/maintenance')
export class MaintenanceApi {
  /** The maintenances that hold, the oldest first. Not paged. */
  @Get()
  list(): Promise<HttpList<Maintenance>> {
    return contract(undefined);
  }

  /** Turns routes off (202: the pods apply it when they take the command). */
  @Post()
  @Input(SetMaintenanceInput)
  @Status(202)
  set(input: SetMaintenanceInput): Promise<MaintenanceChange> {
    return contract(input);
  }

  /** Turns the routes of a maintenance on again (202). */
  @Delete('/:id')
  @Input(RemoveMaintenanceInput)
  @Status(202)
  remove(input: RemoveMaintenanceInput): Promise<MaintenanceChange> {
    return contract(input);
  }
}
