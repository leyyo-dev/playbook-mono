import { config, Injectable, logger, OnBootstrap } from '@leyyo/core';
import { NodeHttpProvider } from '@leyyo/server-node';
import { HookBrokerConfig } from './config/hook-broker.config.ts';
import { PrjConfig } from './config/prj.config.ts';

const log = logger.named('leyyo.playbook.hook.setup');

/**
 * Attaches what the application runs on once its config is loaded: the HTTP server on
 * `PRJ_PORT` under `PRJ_CONTEXT_PATH`, and the broker of `HOOK_BROKER_DRIVER` (its package is
 * loaded only then; it reads its own `BROKER_*` keys).
 */
@Injectable()
export class HookAppSetup {
  /** Attaches the HTTP server and the broker. */
  @OnBootstrap()
  async attach(): Promise<void> {
    const prj = config.get(PrjConfig);
    NodeHttpProvider.create()
      .http({ port: prj.port, host: prj.host, contextPath: prj.contextPath })
      .attach();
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
    }
    log.info('hook broker attached', { driver });
  }
}
