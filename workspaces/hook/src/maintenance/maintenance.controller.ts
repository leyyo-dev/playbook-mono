import { Fqn } from '@leyyo/core';
import { HttpList } from '@leyyo/common-http';
import { Controller } from '@leyyo/server';
import { HookAuth, HookOperatorAuth } from '../hooks/hook-auth.ts';
import {
  maintenanceRegistry,
  type Maintenance,
  type MaintenanceChange,
} from './maintenance-registry.ts';
import {
  MaintenanceApi,
  type RemoveMaintenanceInput,
  type SetMaintenanceInput,
} from './maintenance.api.ts';

/** `{ key: value }` when the value is given, else nothing. */
const given = <K extends string, V>(key: K, value: V | undefined): Partial<Record<K, V>> =>
  (value === undefined ? {} : { [key]: value }) as Partial<Record<K, V>>;

/**
 * Serves `MaintenanceApi` from the maintenance module; turning routes off or on is a command to
 * every pod, so only an operator does it (`HookOperatorAuth`).
 */
@Fqn('leyyo.playbook.hook.maintenance.MaintenanceController')
@Controller()
@HookAuth()
export class MaintenanceController extends MaintenanceApi {
  /**
   *
   */
  override list(): Promise<HttpList<Maintenance>> {
    return Promise.resolve(HttpList.of([...maintenanceRegistry.list()]));
  }

  /**
   *
   */
  @HookOperatorAuth()
  override set(input: SetMaintenanceInput): Promise<MaintenanceChange> {
    return maintenanceRegistry.set({
      ...given('service', input.service),
      ...given('pod', input.pod),
      ...given('controller', input.controller),
      ...given('method', input.method),
      ...given('path', input.path),
      ...given('reason', input.reason),
      ...given('until', input.until),
      ...given('by', input.by),
      ...given('page', input.page),
    });
  }

  /**
   *
   */
  @HookOperatorAuth()
  override remove(input: RemoveMaintenanceInput): Promise<MaintenanceChange> {
    return maintenanceRegistry.remove(input.id, input.reason);
  }
}
