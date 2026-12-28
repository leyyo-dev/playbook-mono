import { logger } from '@leyyo/core';
// Importing the package starts no scheduler: without a job and a timing provider
// (`scheduler.isConfigured`) its host starts nothing.
import { SCHEDULER_COMMAND_CHANNELS, type TriggerJobCommand } from '@leyyo/scheduler';
import { hookChannels } from '../hooks/hook-channels.ts';
import { FQN } from '../leyyo/namespace.ts';

const log = logger.named(FQN.of('SchedulerReceiver'));

/** The fields of an event that go into its log line, when it has them. */
const LOGGED = ['service', 'pod', 'job', 'runId', 'status', 'durationMs'] as const;

/**
 * The sample of one area: what a real server does for every area it takes. It hears the
 * schedulers of every service (`scheduler.announced`, `scheduler.finished`) and logs them, where a
 * real server would keep them and show them on a panel; and it sends one command back,
 * `scheduler.trigger-job`.
 */
class SchedulerReceiver {
  /** Takes the events and reserves the command channels, so no service posts a command. */
  register(): void {
    for (const event of ['announced', 'finished']) {
      hookChannels.onEvent(`scheduler.${event}`, (data) => {
        this._logEvent(event, data);
      });
    }
    for (const channel of Object.values(SCHEDULER_COMMAND_CHANNELS)) {
      hookChannels.reserve(channel);
    }
  }

  /** Sends `scheduler.trigger-job`; a pod of the service runs the job at its next poll. */
  trigger(command: TriggerJobCommand): Promise<void> {
    return hookChannels.write(SCHEDULER_COMMAND_CHANNELS.triggerJob, command);
  }

  /** Logs the known fields only: what a service sends is not trusted to be small or free of data. */
  private _logEvent(event: string, data: unknown): void {
    if (typeof data !== 'object' || data === null) {
      log.warn('a malformed scheduler event is dropped', { event });
      return;
    }
    const given = data as Readonly<Record<string, unknown>>;
    log.info('scheduler event', {
      event,
      ...Object.fromEntries(LOGGED.filter((f) => f in given).map((f) => [f, given[f]])),
    });
  }
}

/** The scheduler sample of the server. */
export const schedulerReceiver = new SchedulerReceiver();
