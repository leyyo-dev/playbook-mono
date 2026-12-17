import { BaseError, config, Injectable, logger, OnDrain, OnReady } from '@leyyo/core';
import { brokerHookReplier, brokerHookTransport, brokers, type BrokerBase } from '@leyyo/broker';
import { HookBrokerConfig } from '../config/hook-broker.config.ts';
import { hookChannels, type HookSender } from './hook-channels.ts';

const log = logger.named('leyyo.playbook.hook.HookBroker');

const SENDER: HookSender = { transport: 'broker' };

/**
 * The broker side of the hooks, when a broker is attached (`HOOK_BROKER_DRIVER`), built on the
 * two halves `@leyyo/broker` gives a server: `brokerHookTransport` consumes `leyyo.{channel}` for
 * every event channel a module handles (`shared`, in the groups of `HOOK_BROKER_GROUP`) and
 * publishes what the modules write (the commands); `brokerHookReplier` answers the request
 * channels on `leyyo.{channel}.reply` with a `HookReply` (`hookReplyTool` of `@leyyo/core`: a 4xx
 * Leyyo error goes as it is, anything else as a bare `InternalServerError`).
 */
@Injectable()
export class HookBroker {
  private readonly _stops: (() => Promise<void>)[] = [];
  private _removeWriter: (() => void) | undefined;

  /** Subscribes to the channels and starts publishing what the modules write. */
  @OnReady()
  async start(): Promise<void> {
    const broker = brokers.find();
    if (broker === undefined) {
      return;
    }
    // Attached at bootstrap by the application; opening twice leaves it as it is.
    await broker.connect();
    await this.attach(broker);
  }

  /** Subscribes on a broker; `start` calls it with the main broker, tests with their own. */
  async attach(broker: BrokerBase, options: { readonly instance?: string } = {}): Promise<void> {
    const { group } = config.get(HookBrokerConfig);
    const transport = brokerHookTransport(broker, { group, ...options });
    const replier = brokerHookReplier(broker, { group, ...options });
    // All at once: a consumer of Kafka waits for its group to settle (seconds each), so one after
    // the other the subscriptions would outlast the time of a ready hook.
    const subscribed = await Promise.allSettled([
      ...hookChannels.eventChannels.map((channel) =>
        transport.consume(channel, (data) => hookChannels.take(channel, data, SENDER)),
      ),
      ...hookChannels.requestChannels.map((channel) =>
        replier.answer(channel, (data) => this._answer(channel, data)),
      ),
    ]);
    for (const result of subscribed) {
      if (result.status === 'fulfilled') {
        this._stops.push(result.value);
      }
    }
    const failed = subscribed.find((r) => r.status === 'rejected');
    if (failed !== undefined) {
      throw failed.reason;
    }
    this._removeWriter = hookChannels.addWriter((channel, data) => transport.send(channel, data));
    log.info('hook channels on the broker', {
      broker: broker.name,
      events: hookChannels.eventChannels.length,
      requests: hookChannels.requestChannels.length,
    });
  }

  /** Stops the subscriptions and the publishing. */
  @OnDrain()
  async stop(): Promise<void> {
    this._removeWriter?.();
    this._removeWriter = undefined;
    const stops = this._stops.splice(0);
    await Promise.allSettled(stops.map((s) => s()));
  }

  /**
   * Answers a request. What it throws goes to the replier as it is; `hookReplyTool.fail` sends a
   * 4xx Leyyo error as it is and anything else as a bare `InternalServerError`. The replier logs a
   * foreign error itself; a Leyyo error that is not the caller's fault (a 5xx, a developer error)
   * is logged here, so its cause is not lost.
   */
  private async _answer(channel: string, data: unknown): Promise<unknown> {
    try {
      return await hookChannels.answer(channel, data, SENDER);
    } catch (e) {
      const status = e instanceof BaseError ? e.params['$status'] : undefined;
      if (e instanceof BaseError && !(typeof status === 'number' && status < 500)) {
        log.error('a hook request failed', e, { channel });
      }
      throw e;
    }
  }
}
