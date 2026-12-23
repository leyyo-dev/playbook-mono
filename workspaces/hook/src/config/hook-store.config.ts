import { Config, Field } from '@leyyo/core';
import { FQN } from '../namespace.ts';
import type { HookStoreDriver } from '../hook-store-driver.ts';

/**
 * Where the server keeps its state (`HOOK_STORE_*`): `memory` by default (one process; a restart
 * forgets everything), or the system records of `@leyyo/record` on a database, shared by every
 * replica. The driver reads its own keys (`SQL_POSTGRES_*`).
 */
@Config(FQN.of('HookStoreConfig'), { prefix: 'HOOK_STORE' })
export class HookStoreConfig {
  /** `HOOK_STORE_DRIVER`: `memory` or `postgres`. */
  @Field('leyyo.playbook.hook.HookStoreDriver')
  driver: HookStoreDriver = 'memory';
  /**
   * `HOOK_STORE_MEMORY_REASON`: why memory is fine outside `development` and `test` (one pod, a
   * demo); without it, and without the option of `hookStores.attachMemory`, the start fails there
   * with `leyyo.playbook.hook.store.memory-refused`.
   */
  @Field('leyyo.core.PlainText | undefined')
  memoryReason: string | undefined;
  /**
   * `HOOK_STORE_REFRESH_MS`: how often a replica builds the copies of its modules again from a
   * shared store (2 seconds), so it sees what the other replicas wrote; clamped to at least 1.
   */
  @Field('leyyo.core.Integer')
  refreshMs = 2000;
  /**
   * `HOOK_STORE_SCHEMA`: the PostgreSQL schema the tables of `HOOK_STORE_DRIVER=postgres` live
   * in, made when missing; `public` when unset.
   */
  @Field('leyyo.core.PlainText | undefined')
  schema: string | undefined;
}
