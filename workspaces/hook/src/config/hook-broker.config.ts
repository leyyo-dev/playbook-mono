import { Config, Field } from '@leyyo/core';
import { FQN } from '../namespace.ts';
import type { HookBrokerDriver } from '../hook-broker-driver.ts';

/**
 * The broker side (`HOOK_BROKER_*`): off (`none`) by default. With a driver, the server also
 * consumes the `leyyo.{channel}` topics, answers requests on `leyyo.{channel}.reply` and
 * publishes the commands; the driver reads its own keys (`BROKER_NATS_*`, `BROKER_RABBITMQ_*`).
 */
@Config(FQN.of('HookBrokerConfig'), { prefix: 'HOOK_BROKER' })
export class HookBrokerConfig {
  /** `HOOK_BROKER_DRIVER`: `none`, `nats` or `rabbitmq`. */
  @Field('leyyo.playbook.hook.HookBrokerDriver')
  driver: HookBrokerDriver = 'none';
  /** `HOOK_BROKER_GROUP`: the first part of the server's consumer groups. */
  @Field('leyyo.core.PlainText')
  group = 'playbook-hook';
}
