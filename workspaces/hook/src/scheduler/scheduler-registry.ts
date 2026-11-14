import { logger } from '@leyyo/core';
// Importing the package starts no scheduler: without a job and a timing provider
// (`scheduler.isConfigured`) its host starts nothing.
import {
  SCHEDULER_COMMAND_CHANNELS,
  type AllJobsCommand,
  type CancelRunCommand,
  type ClearRunCommand,
  type JobControl,
  type JobDeclaration,
  type PauseJobCommand,
  type ResumeJobCommand,
  type ScheduleChangeCommand,
  type SchedulerCommandTarget,
  type SwitchJobCommand,
  type TriggerJobCommand,
  type UnscheduleChangeCommand,
} from '@leyyo/scheduler';
import { hookChannels, type HookSender } from '../hooks/hook-channels.ts';

/** The scheduler's event channels: `scheduler.{event}` in kebab-case. */
const SCHEDULER_EVENT_CHANNELS = {
  announced: 'scheduler.announced',
  started: 'scheduler.started',
  progressed: 'scheduler.progressed',
  finished: 'scheduler.finished',
  beat: 'scheduler.beat',
  controlChanged: 'scheduler.control-changed',
  drained: 'scheduler.drained',
} as const;

/** A process that runs a scheduler. */
interface SchedulerPod {
  readonly pod: string;
  readonly announcedAt?: string;
  readonly lastBeatAt?: string;
  /** The runs going on at its last beat. */
  readonly runIds: readonly string[];
  readonly drainedAt?: string;
}

/** A job as its service declared it, with its control as last reported. */
export interface SchedulerJob extends JobDeclaration {
  readonly service: string;
  readonly control?: JobControl;
  readonly controlChangedAt?: string;
}

/** A service that runs a scheduler. */
export interface SchedulerService {
  readonly service: string;
  readonly version: string;
  readonly pods: readonly SchedulerPod[];
  readonly jobs: readonly SchedulerJob[];
}

/** A run as its events told it; times are ISO 8601 as they came. */
export interface SchedulerRun {
  readonly service: string;
  readonly runId: string;
  readonly job: string;
  readonly pod: string;
  readonly status: string;
  readonly trigger?: string;
  readonly startedAt?: string;
  readonly finishedAt?: string;
  readonly durationMs?: number;
  readonly progress?: unknown;
  readonly error?: unknown;
  readonly triggeredBy?: string;
  readonly cancelledBy?: string;
  readonly isDryRun: boolean;
  /** The event that told it last: `started`, `progressed` or `finished`. */
  readonly lastEvent: string;
}

/** A command the server queued for the schedulers. */
export interface QueuedCommand {
  readonly channel: string;
  /** The service that runs it; every service that consumes the channel when missing. */
  readonly service?: string;
  readonly queuedAt: string;
}

/** What `runs` filters by. */
interface RunFilter {
  readonly service?: string | undefined;
  readonly job?: string | undefined;
}

/** The runs kept, newest last; older ones are dropped. */
const MAX_RUNS = 1000;

/** The service of a scheduler that does not know its name (its announcement has an empty one). */
const UNKNOWN_SERVICE = 'unknown';

const log = logger.named('leyyo.playbook.hook.scheduler');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

const textOf = (value: unknown): string | undefined => (isText(value) ? value : undefined);

/** Whether version `a` is older than `b` (dotted numbers; a prerelease part compares as text). */
const isOlder = (a: string, b: string): boolean => {
  const pa = a.split(/[.-]/);
  const pb = b.split(/[.-]/);
  for (let index = 0; index < Math.max(pa.length, pb.length); index++) {
    const x = pa[index] ?? '';
    const y = pb[index] ?? '';
    if (x === y) {
      continue;
    }
    const nx = Number(x);
    const ny = Number(y);
    return Number.isNaN(nx) || Number.isNaN(ny) ? x < y : nx < ny;
  }
  return false;
};

/** A service as kept, before it is shown. */
interface ServiceState {
  version: string;
  readonly pods: Map<string, SchedulerPod>;
  readonly jobs: Map<string, SchedulerJob>;
}

/**
 * The module of the scheduler area (`docs/hooks.md`, section 5): the services, their jobs and
 * pods (`scheduler.announced`, `beat`, `control-changed`, `drained`) and their runs (`started`,
 * `progressed`, `finished`), kept in memory, and the commands queued for them on the command
 * channels (`scheduler.trigger-job`, ...), which the schedulers consume. It registers on the hook
 * plumbing with `register()` and answers the request `scheduler.jobs`.
 */
class SchedulerRegistry {
  private readonly _services = new Map<string, ServiceState>();
  private readonly _serviceOfPod = new Map<string, string>();
  private readonly _runs = new Map<string, SchedulerRun>();
  private _isRegistered = false;

  /** Registers the scheduler's channels on the plumbing; once. */
  register(): void {
    if (this._isRegistered) {
      return;
    }
    this._isRegistered = true;
    const ch = SCHEDULER_EVENT_CHANNELS;
    hookChannels.onEvent(ch.announced, (data, sender) => {
      this.announced(data, sender);
    });
    hookChannels.onEvent(ch.beat, (data) => {
      this.beat(data);
    });
    hookChannels.onEvent(ch.controlChanged, (data) => {
      this.controlChanged(data);
    });
    hookChannels.onEvent(ch.drained, (data) => {
      this.drained(data);
    });
    for (const event of ['started', 'progressed', 'finished'] as const) {
      hookChannels.onEvent(ch[event], (data, sender) => {
        this.run(event, data, sender);
      });
    }
    hookChannels.onRequest('scheduler.jobs', (data) =>
      this.jobs(isRecord(data) ? textOf(data['service']) : undefined),
    );
  }

  /**
   * Takes `scheduler.announced`; an older version of a service than the known one is ignored.
   * Wire data: a job that is not an object with a `job` name is left out, before anything changes.
   */
  announced(data: unknown, sender: HookSender): void {
    if (!isRecord(data) || !isText(data['pod']) || !Array.isArray(data['jobs'])) {
      log.warn('malformed announcement dropped', { transport: sender.transport });
      return;
    }
    const jobs = (data['jobs'] as unknown[]).filter(
      (j): j is JobDeclaration => isRecord(j) && isText(j['job']),
    );
    if (jobs.length < data['jobs'].length) {
      log.warn('malformed jobs of an announcement dropped', {
        transport: sender.transport,
        dropped: data['jobs'].length - jobs.length,
      });
    }
    const service = textOf(data['service']) ?? UNKNOWN_SERVICE;
    const version = textOf(data['version']) ?? '';
    const pod = data['pod'];
    const state = this._stateOf(service);
    if (state.version !== '' && version !== '' && isOlder(version, state.version)) {
      log.info('older announcement ignored', { service, version, known: state.version });
      return;
    }
    if (version !== state.version) {
      // A new version declares its jobs anew.
      state.jobs.clear();
      state.version = version;
    }
    for (const job of jobs) {
      const known = state.jobs.get(job.job);
      state.jobs.set(job.job, {
        ...job,
        service,
        ...(known?.control === undefined ? {} : { control: known.control }),
        ...(known?.controlChangedAt === undefined
          ? {}
          : { controlChangedAt: known.controlChangedAt }),
      });
    }
    const at = textOf(data['at']);
    state.pods.set(pod, { pod, runIds: [], ...(at === undefined ? {} : { announcedAt: at }) });
    this._serviceOfPod.set(pod, service);
  }

  /** Takes `scheduler.beat`. */
  beat(data: unknown): void {
    if (!isRecord(data) || !isText(data['pod'])) {
      return;
    }
    const pod = data['pod'];
    const service = textOf(data['service']) ?? this._serviceOfPod.get(pod) ?? UNKNOWN_SERVICE;
    const state = this._stateOf(service);
    const known = state.pods.get(pod);
    const at = textOf(data['at']);
    const runIds = Array.isArray(data['runIds']) ? data['runIds'].filter(isText) : [];
    state.pods.set(pod, { ...known, pod, runIds, ...(at === undefined ? {} : { lastBeatAt: at }) });
    this._serviceOfPod.set(pod, service);
  }

  /** Takes `scheduler.control-changed`. */
  controlChanged(data: unknown): void {
    if (!isRecord(data) || !isText(data['job'])) {
      return;
    }
    const service = this._serviceOf(data);
    const known = this._stateOf(service).jobs.get(data['job']);
    if (known === undefined) {
      return;
    }
    const at = textOf(data['at']);
    this._stateOf(service).jobs.set(known.job, {
      ...known,
      ...(isRecord(data['control']) ? { control: data['control'] } : {}),
      ...(at === undefined ? {} : { controlChangedAt: at }),
    });
  }

  /** Takes `scheduler.drained`. */
  drained(data: unknown): void {
    if (!isRecord(data) || !isText(data['pod'])) {
      return;
    }
    const pod = data['pod'];
    const state = this._stateOf(this._serviceOf(data));
    const at = textOf(data['at']);
    state.pods.set(pod, {
      ...(state.pods.get(pod) ?? { pod }),
      runIds: [],
      ...(at === undefined ? {} : { drainedAt: at }),
    });
  }

  /** Takes `scheduler.started`, `progressed` and `finished`: the run as its record says. */
  run(event: string, data: unknown, sender: HookSender): void {
    if (!isRecord(data) || !isText(data['runId']) || !isText(data['job'])) {
      log.warn('malformed run dropped', { event, transport: sender.transport });
      return;
    }
    // A run record names its pod, not its service: the service is the one the pod announced.
    const pod = textOf(data['pod']) ?? '';
    const service = this._serviceOfPod.get(pod) ?? UNKNOWN_SERVICE;
    const pick = (key: string): Record<string, unknown> =>
      data[key] === undefined ? {} : { [key]: data[key] };
    const run: SchedulerRun = {
      service,
      runId: data['runId'],
      job: data['job'],
      pod,
      status: textOf(data['status']) ?? 'unknown',
      isDryRun: data['isDryRun'] === true,
      lastEvent: event,
      ...pick('trigger'),
      ...pick('startedAt'),
      ...pick('finishedAt'),
      ...pick('durationMs'),
      ...pick('progress'),
      ...pick('error'),
      ...pick('triggeredBy'),
      ...pick('cancelledBy'),
    };
    // Re-inserted, so the map keeps the newest last.
    this._runs.delete(run.runId);
    this._runs.set(run.runId, run);
    if (this._runs.size > MAX_RUNS) {
      const oldest = this._runs.keys().next().value;
      if (oldest !== undefined) {
        this._runs.delete(oldest);
      }
    }
  }

  /** Every service with its pods and jobs. */
  services(): readonly SchedulerService[] {
    return [...this._services.keys()].sort().map((s) => this._serviceView(s));
  }

  /** The jobs of a service, or of every service. */
  jobs(service?: string): readonly SchedulerJob[] {
    const services = service === undefined ? [...this._services.keys()] : [service];
    return services.flatMap((s) => [...(this._services.get(s)?.jobs.values() ?? [])]);
  }

  /** The runs, newest first. */
  runs(filter: RunFilter = {}): readonly SchedulerRun[] {
    return [...this._runs.values()]
      .filter(
        (r) =>
          (filter.service === undefined || r.service === filter.service) &&
          (filter.job === undefined || r.job === filter.job),
      )
      .reverse();
  }

  /**
   * Queues `scheduler.trigger-job`. Without a `service`, the only known service that declares
   * the job is the target (`_jobTarget`); every service that has the job otherwise.
   */
  trigger(command: TriggerJobCommand): Promise<QueuedCommand> {
    return this._queue(SCHEDULER_COMMAND_CHANNELS.triggerJob, this._jobTarget(command));
  }

  /** Queues `scheduler.pause-job`; the target as in `trigger`. */
  pause(command: PauseJobCommand): Promise<QueuedCommand> {
    return this._queue(SCHEDULER_COMMAND_CHANNELS.pauseJob, this._jobTarget(command));
  }

  /** Queues `scheduler.resume-job`; the target as in `trigger`. */
  resume(command: ResumeJobCommand): Promise<QueuedCommand> {
    return this._queue(SCHEDULER_COMMAND_CHANNELS.resumeJob, this._jobTarget(command));
  }

  /** Queues `scheduler.enable-job`; the target as in `trigger`. */
  enable(command: SwitchJobCommand): Promise<QueuedCommand> {
    return this._queue(SCHEDULER_COMMAND_CHANNELS.enableJob, this._jobTarget(command));
  }

  /** Queues `scheduler.disable-job`; the target as in `trigger`. */
  disable(command: SwitchJobCommand): Promise<QueuedCommand> {
    return this._queue(SCHEDULER_COMMAND_CHANNELS.disableJob, this._jobTarget(command));
  }

  /** Queues `scheduler.schedule-change`; the target as in `trigger`. */
  schedule(command: ScheduleChangeCommand): Promise<QueuedCommand> {
    return this._queue(SCHEDULER_COMMAND_CHANNELS.scheduleChange, this._jobTarget(command));
  }

  /** Queues `scheduler.unschedule-change`; the target as in `trigger`. */
  unschedule(command: UnscheduleChangeCommand): Promise<QueuedCommand> {
    return this._queue(SCHEDULER_COMMAND_CHANNELS.unscheduleChange, this._jobTarget(command));
  }

  /**
   * Queues `scheduler.cancel-run`. Without a `service`, the service of the known run is the
   * target (`_runTarget`); every service otherwise (the others do not have the run).
   */
  cancel(command: CancelRunCommand): Promise<QueuedCommand> {
    return this._queue(SCHEDULER_COMMAND_CHANNELS.cancelRun, this._runTarget(command));
  }

  /** Queues `scheduler.clear-run`; the target as in `cancel`. */
  clear(command: ClearRunCommand): Promise<QueuedCommand> {
    return this._queue(SCHEDULER_COMMAND_CHANNELS.clearRun, this._runTarget(command));
  }

  /** Queues `scheduler.stop-all` for one service: it names the jobs of no other. */
  stopAll(command: AllJobsCommand & Required<SchedulerCommandTarget>): Promise<QueuedCommand> {
    return this._queue(SCHEDULER_COMMAND_CHANNELS.stopAll, command);
  }

  /** Queues `scheduler.start-all` for one service. */
  startAll(command: AllJobsCommand & Required<SchedulerCommandTarget>): Promise<QueuedCommand> {
    return this._queue(SCHEDULER_COMMAND_CHANNELS.startAll, command);
  }

  /** Forgets every service and run. Only for tests. */
  $testReset(): void {
    this._services.clear();
    this._serviceOfPod.clear();
    this._runs.clear();
  }

  private async _queue(channel: string, command: SchedulerCommandTarget): Promise<QueuedCommand> {
    await hookChannels.write(channel, command);
    return {
      channel,
      ...(command.service === undefined ? {} : { service: command.service }),
      queuedAt: new Date().toISOString(),
    };
  }

  /**
   * A job command with its target: the given `service`, else the only known service that
   * declares the job; without one (or with several) the command reaches every service.
   */
  private _jobTarget<C extends SchedulerCommandTarget & { readonly job: string }>(command: C): C {
    if (command.service !== undefined) {
      return command;
    }
    const owners = [...this._services]
      .filter(([name, state]) => name !== UNKNOWN_SERVICE && state.jobs.has(command.job))
      .map(([name]) => name);
    return owners.length === 1 && owners[0] !== undefined
      ? { ...command, service: owners[0] }
      : command;
  }

  /** A run command with its target: the given `service`, else the service of the known run. */
  private _runTarget<C extends SchedulerCommandTarget & { readonly runId: string }>(command: C): C {
    if (command.service !== undefined) {
      return command;
    }
    const service = this._runs.get(command.runId)?.service;
    return service === undefined || service === UNKNOWN_SERVICE ? command : { ...command, service };
  }

  /** The service of an event: its own field, else the one its pod announced. */
  private _serviceOf(data: Record<string, unknown>): string {
    return (
      textOf(data['service']) ??
      this._serviceOfPod.get(textOf(data['pod']) ?? '') ??
      UNKNOWN_SERVICE
    );
  }

  private _stateOf(service: string): ServiceState {
    let state = this._services.get(service);
    if (state === undefined) {
      state = { version: '', pods: new Map(), jobs: new Map() };
      this._services.set(service, state);
    }
    return state;
  }

  private _serviceView(service: string): SchedulerService {
    const state = this._stateOf(service);
    return {
      service,
      version: state.version,
      pods: [...state.pods.values()],
      jobs: [...state.jobs.values()],
    };
  }
}

/** The scheduler module of the server. */
export const schedulerRegistry = new SchedulerRegistry();
