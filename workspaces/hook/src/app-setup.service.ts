import {
  CommonConfig,
  config,
  deployment,
  DeveloperError,
  Injectable,
  logger,
  OnBootstrap,
} from '@leyyo/core';
// The hosts of the SQL connections and the record stores join the lifecycle when their packages
// are imported before the start; the drivers below are loaded inside a hook, which is too late
// for a host. With them the database and the store attached here are opened, checked and closed
// by their hosts, as one attached before the start is.
import '@leyyo/record';
import '@leyyo/sql';
import { NodeHttpProvider } from '@leyyo/server-node';
import { HookBrokerConfig } from './config/hook-broker.config.ts';
import { HookStoreConfig } from './config/hook-store.config.ts';
import { PrjConfig } from './config/prj.config.ts';
import { hookAuthPolicy } from './hooks/hook-auth.ts';
import { hookStores } from './store/hook-stores.ts';

const log = logger.named('leyyo.playbook.hook.HookAppSetup');

/**
 * Checks that the routes are not open outside a developer machine (`hookAuthPolicy.check`), then
 * attaches what the application runs on once its config is loaded: the HTTP server on
 * `PORT` under `PRJ_CONTEXT_PATH`, the stores of `HOOK_STORE_DRIVER` (memory, or the system
 * records on a database; the driver's packages are loaded only then and read their own
 * `SQL_POSTGRES_*` keys; `SqlHost` and `RecordStoreHost` open the database and the store, fail
 * the start when they cannot, and close them at shutdown) and the broker of `HOOK_BROKER_DRIVER`
 * (its package is loaded only then; it reads its own `BROKER_*` keys).
 */
@Injectable()
export class HookAppSetup {
  /**
   * Attaches the HTTP server, the stores and the broker.
   * @throws {DeveloperError} `leyyo.playbook.hook.no-credentials` without `HOOK_TOKENS` and
   * `HOOK_API_KEYS` outside a developer machine; `leyyo.playbook.hook.store.memory-refused` for
   * memory stores outside a developer machine, `development` and `test` without a reason.
   */
  @OnBootstrap()
  async attach(): Promise<void> {
    hookAuthPolicy.check();
    const prj = config.get(PrjConfig);
    NodeHttpProvider.create().http({ host: prj.host, contextPath: prj.contextPath }).attach();
    await this._attachStores();
    const { driver } = config.get(HookBrokerConfig);
    switch (driver) {
      case 'none':
        return;
      case 'nats': {
        const { BrokerNats, BROKER_NATS_CONFIG } = await import('@leyyo/broker-nats');
        BrokerNats.create().configure(BROKER_NATS_CONFIG).attach();
        break;
      }
      case 'rabbitmq': {
        const { BrokerRabbitmq, BROKER_RABBITMQ_CONFIG } = await import('@leyyo/broker-rabbitmq');
        BrokerRabbitmq.create().configure(BROKER_RABBITMQ_CONFIG).attach();
        break;
      }
      case 'kafka': {
        const { BrokerKafka, BROKER_KAFKA_CONFIG } = await import('@leyyo/broker-kafka');
        BrokerKafka.create().configure(BROKER_KAFKA_CONFIG).attach();
        break;
      }
    }
    log.info('hook broker attached', { driver });
  }

  /**
   * Attaches the stores of `HOOK_STORE_DRIVER`, unless the application attached its own before
   * the start. Memory keeps everything in this process: fine on a developer machine and in
   * `development` and `test`, elsewhere only with a stated reason (`HOOK_STORE_MEMORY_REASON`).
   */
  private async _attachStores(): Promise<void> {
    if (hookStores.isAttached) {
      return;
    }
    const { driver, memoryReason, schema } = config.get(HookStoreConfig);
    if (driver === 'postgres') {
      const { SqlPostgres, SQL_POSTGRES_CONFIG } = await import('@leyyo/sql-postgres');
      const { PostgresRecordStore } = await import('@leyyo/record-postgres');
      const { HookStoreRecords } = await import('./store/hook-store-records.ts');
      SqlPostgres.create('main').configure(SQL_POSTGRES_CONFIG).attach();
      const records = PostgresRecordStore.create().database('main');
      (schema === undefined ? records : records.schema(schema)).attach();
      HookStoreRecords.create().configure({ store: 'main' }).attach();
      // Attached during the start (the config says which driver): `RecordStoreHost` opens the
      // store as it is attached, on the database its first statement opens, and `HookStoreHost`
      // waits for that open; a server that cannot be reached fails the start there.
      log.info('hook stores attached', { driver });
      return;
    }
    const environment = deployment.environment;
    const isRelaxed =
      config.get(CommonConfig).isLocal || environment === 'development' || environment === 'test';
    const reason = memoryReason?.trim() ?? '';
    if (!isRelaxed && reason === '') {
      throw new DeveloperError(
        'leyyo.playbook.hook.store.memory-refused',
        `The hook server would keep its state in memory in ${environment}`,
        {
          environment,
          hint: 'Memory stores lose every channel item, cursor, rule, level and maintenance when the pod dies, and a second replica sees none of them; outside a developer machine, development and test that needs a stated reason.',
          fix: "For one pod whose state may be lost, state why; one line is enough:\nHOOK_STORE_MEMORY_REASON='one pod, a demo'\nWith several replicas or state to keep, use a shared store: HOOK_STORE_DRIVER=postgres with the SQL_POSTGRES_* keys.",
        },
      );
    }
    hookStores.attachMemory();
    if (!isRelaxed) {
      log.warn('the hook server keeps its state in memory', { environment, reason });
    }
  }
}
