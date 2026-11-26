import { webhooks } from '@leyyo/webhook';
import type { ErrorAlert, ErrorAlertNotifier } from './error-watch-registry.ts';

/** The event type of an alert. */
export const ERROR_ALERT_TYPE = 'errors.error-alerted';

/** The options of `webhookErrorAlertNotifier`. */
export interface WebhookAlertOptions {
  /** The owner of the endpoints in `@leyyo/webhook` that get the alerts (the operators). */
  readonly owner: string;
}

/** Emits every alert as a message of `@leyyo/webhook`. */
class WebhookErrorAlertNotifier implements ErrorAlertNotifier {
  readonly name: string;
  private readonly _owner: string;

  constructor(options: WebhookAlertOptions) {
    this._owner = options.owner;
    this.name = `webhook:${options.owner}`;
  }

  async notify(alert: ErrorAlert): Promise<void> {
    await webhooks.emit({
      owner: this._owner,
      type: ERROR_ALERT_TYPE,
      data: alert,
      // One message per alert, also when the server writes it twice.
      key: `${alert.service}|${alert.name}|${alert.at}`,
    });
  }
}

/**
 * A notifier that sends every alert as a webhook (`errors.error-alerted`) to the endpoints of
 * `owner` in `@leyyo/webhook`: signed, kept and tried again until the endpoint answers:
 * `errorWatchRegistry.addNotifier(webhookErrorAlertNotifier({ owner: 'ops' }))`. A chat or a ticket
 * system that takes webhooks gets them there; others need a notifier of their own.
 */
export function webhookErrorAlertNotifier(options: WebhookAlertOptions): ErrorAlertNotifier {
  return new WebhookErrorAlertNotifier(options);
}
