import { config, logger } from '@leyyo/core';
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
import { RegistryConfig } from '../config/registry.config.ts';
import { hookChannels, type HookSender } from '../hooks/hook-channels.ts';
import { hookStores } from '../store/hook-stores.ts';
import { RegistryMirror } from '../store/registry-mirror.ts';
import { SchedulerTargetUnknownError } from './errors/scheduler-target-unknown.error.ts';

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
export interface SchedulerPod {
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

/**
 * A run as its events told it; times are ISO 8601 as they came.
 * @see ISO 8601
 */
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

/** Where a pod is kept and when the server last heard of it (server time, ms). */
interface PodSeen {
  readonly service: string;
  readonly seenAt: number;
  /** When the server took its drain; cleared by a new announcement. */
  readonly drainedAt?: number;
}

/** What the registry forgot since the start, by why. */
interface SchedulerDropped {
  /** Pods forgotten `REGISTRY_DRAINED_POD_TTL_MS` after their drain. */
  readonly drainedPods: number;
  /** Pods forgotten after `REGISTRY_SILENT_POD_TTL_MS` without an event. */
  readonly silentPods: number;
  /** Pods forgotten over `REGISTRY_MAX_PODS`. */
  readonly cappedPods: number;
  /** Services forgotten with their last pod. */
  readonly services: number;
  /** Runs dropped over `REGISTRY_MAX_RUNS`. */
  readonly runs: number;
}

/** The service of a scheduler that does not know its name (its announcement has an empty one). */
const UNKNOWN_SERVICE = 'unknown';

const log = logger.named('leyyo.playbook.hook.SchedulerRegistry');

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
 * `progressed`, `finished`), written through to the registry store (the kinds
 * `scheduler-service`, `scheduler-pod` and `scheduler-run`), and the commands queued for them on the command
 * channels (`scheduler.trigger-job`, ...), which the schedulers consume. It registers on the hook
 * plumbing with `register()` and answers the request `scheduler.jobs`.
 */
class SchedulerRegistry {
  private readonly _services = new Map<string, ServiceState>();
  /** Every pod with its service; least recently heard of first. */
  private readonly _pods = new Map<string, PodSeen>();
  private readonly _runs = new Map<string, SchedulerRun>();
  private _isRegistered = false;
  private _dropped: SchedulerDropped = {
    drainedPods: 0,
    silentPods: 0,
    cappedPods: 0,
    services: 0,
    runs: 0,
  };
  /** The services first: the pods are put back into them. */
  private readonly _mirror = new RegistryMirror('scheduler', {
    'scheduler-service': {
      read: (key) => {
        const state = this._services.get(key);
        return state === undefined
          ? undefined
          : { version: state.version, jobs: [...state.jobs.values()] };
      },
      restore: (entries) => {
        this._services.clear();
        for (const { key, value } of entries) {
          const kept = value as unknown as { version: string; jobs: SchedulerJob[] };
          this._services.set(key, {
            version: kept.version,
            pods: new Map(),
            jobs: new Map(kept.jobs.map((j) => [j.job, j])),
          });
        }
      },
    },
    'scheduler-pod': {
      read: (key) => {
        const seen = this._pods.get(key);
        return seen === undefined
          ? undefined
          : {
              seen: { ...seen },
              view: {
                ...(this._services.get(seen.service)?.pods.get(key) ?? { pod: key, runIds: [] }),
              },
            };
      },
      restore: (entries) => {
        this._pods.clear();
        for (const state of this._services.values()) {
          state.pods.clear();
        }
        for (const { key, value } of entries) {
          const kept = value as unknown as { seen: PodSeen; view: SchedulerPod };
          this._pods.set(key, kept.seen);
          this._stateOf(kept.seen.service, false).pods.set(key, kept.view);
        }
      },
    },
    'scheduler-run': {
      read: (key) => {
        const run = this._runs.get(key);
        return run === undefined ? undefined : { ...run };
      },
      restore: (entries) => {
        this._runs.clear();
        for (const { key, value } of entries) {
          this._runs.set(key, value as unknown as SchedulerRun);
        }
      },
    },
  });

  /** Registers the scheduler's channels on the plumbing; once. */
  register(): void {
    if (this._isRegistered) {
      return;
    }
    this._isRegistered = true;
    const ch = SCHEDULER_EVENT_CHANNELS;
    // Each event answers once what it changed is in the registry store.
    hookChannels.onEvent(ch.announced, (data, sender) => {
      this.announced(data, sender);
      return this._mirror.settled();
    });
    hookChannels.onEvent(ch.beat, (data) => {
      this.beat(data);
      return this._mirror.settled();
    });
    hookChannels.onEvent(ch.controlChanged, (data) => {
      this.controlChanged(data);
      return this._mirror.settled();
    });
    hookChannels.onEvent(ch.drained, (data) => {
      this.drained(data);
      return this._mirror.settled();
    });
    for (const event of ['started', 'progressed', 'finished'] as const) {
      hookChannels.onEvent(ch[event], (data, sender) => {
        this.run(event, data, sender);
        return this._mirror.settled();
      });
    }
    hookChannels.onRequest('scheduler.jobs', (data) =>
      this.jobs(isRecord(data) ? textOf(data['service']) : undefined),
    );
    // Only the server writes the commands: a service's post to them is refused.
    for (const channel of Object.values(SCHEDULER_COMMAND_CHANNELS)) {
      hookChannels.reserve(channel);
    }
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
    this._mirror.touch('scheduler-service', service);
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
    this._hear(pod, service, 'undrained');
  }

  /** Takes `scheduler.beat`. */
  beat(data: unknown): void {
    if (!isRecord(data) || !isText(data['pod'])) {
      return;
    }
    const pod = data['pod'];
    const service = this._serviceOf(data);
    const state = this._stateOf(service);
    const known = state.pods.get(pod);
    const at = textOf(data['at']);
    const runIds = Array.isArray(data['runIds']) ? data['runIds'].filter(isText) : [];
    state.pods.set(pod, { ...known, pod, runIds, ...(at === undefined ? {} : { lastBeatAt: at }) });
    this._hear(pod, service, 'as-is');
  }

  /** Takes `scheduler.control-changed`. */
  controlChanged(data: unknown): void {
    if (!isRecord(data) || !isText(data['job'])) {
      return;
    }
    const service = this._serviceOf(data);
    // Read without making the service: a change of an unknown service keeps nothing.
    const known = this._services.get(service)?.jobs.get(data['job']);
    if (known === undefined) {
      return;
    }
    const at = textOf(data['at']);
    this._stateOf(service).jobs.set(known.job, {
      ...known,
      ...(isRecord(data['control']) ? { control: data['control'] } : {}),
      ...(at === undefined ? {} : { controlChangedAt: at }),
    });
    this._mirror.touch('scheduler-service', service);
  }

  /** Takes `scheduler.drained`. */
  drained(data: unknown): void {
    if (!isRecord(data) || !isText(data['pod'])) {
      return;
    }
    const pod = data['pod'];
    const service = this._serviceOf(data);
    const state = this._stateOf(service);
    const at = textOf(data['at']);
    state.pods.set(pod, {
      ...(state.pods.get(pod) ?? { pod }),
      runIds: [],
      ...(at === undefined ? {} : { drainedAt: at }),
    });
    this._hear(pod, service, 'drained');
  }

  /** Takes `scheduler.started`, `progressed` and `finished`: the run as its record says. */
  run(event: string, data: unknown, sender: HookSender): void {
    if (!isRecord(data) || !isText(data['runId']) || !isText(data['job'])) {
      log.warn('malformed run dropped', { event, transport: sender.transport });
      return;
    }
    // A run record names its pod, not its service: the service is the one the pod announced.
    const pod = textOf(data['pod']) ?? '';
    const service = this._pods.get(pod)?.service ?? UNKNOWN_SERVICE;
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
    this._mirror.touch('scheduler-run', run.runId);
    const maxRuns = Math.max(1, this._limits().maxRuns);
    while (this._runs.size > maxRuns) {
      const oldest = this._runs.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      this._runs.delete(oldest);
      this._mirror.touch('scheduler-run', oldest);
      this._count({ runs: 1 });
    }
  }

  /** Every service with its pods and jobs; what aged out is forgotten first. */
  services(): readonly SchedulerService[] {
    this.prune();
    return [...this._services.keys()].sort().map((s) => this._serviceView(s));
  }

  /** The jobs of a service, or of every service; what aged out is forgotten first. */
  jobs(service?: string): readonly SchedulerJob[] {
    this.prune();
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
   * the job is the target (`_jobTarget`); without such a service it is refused, since a scheduler
   * drops a trigger that names no service (it would run in every service that has the job).
   * @throws {SchedulerTargetUnknownError}
   */
  trigger(command: TriggerJobCommand): Promise<QueuedCommand> {
    const channel = SCHEDULER_COMMAND_CHANNELS.triggerJob;
    const targeted = this._jobTarget(command);
    if (targeted.service === undefined) {
      return Promise.reject(new SchedulerTargetUnknownError(channel, command.job));
    }
    return this._queue(channel, targeted);
  }

  /**
   * Queues `scheduler.pause-job`. Without a `service`, the only known service that declares the
   * job is the target; every service that has the job otherwise.
   */
  pause(command: PauseJobCommand): Promise<QueuedCommand> {
    return this._queue(SCHEDULER_COMMAND_CHANNELS.pauseJob, this._jobTarget(command));
  }

  /**
   * Queues `scheduler.resume-job`. Without a `service`, the only known service that declares the
   * job is the target; every service that has the job otherwise.
   */
  resume(command: ResumeJobCommand): Promise<QueuedCommand> {
    return this._queue(SCHEDULER_COMMAND_CHANNELS.resumeJob, this._jobTarget(command));
  }

  /**
   * Queues `scheduler.enable-job`. Without a `service`, the only known service that declares the
   * job is the target; every service that has the job otherwise.
   */
  enable(command: SwitchJobCommand): Promise<QueuedCommand> {
    return this._queue(SCHEDULER_COMMAND_CHANNELS.enableJob, this._jobTarget(command));
  }

  /**
   * Queues `scheduler.disable-job`. Without a `service`, the only known service that declares the
   * job is the target; every service that has the job otherwise.
   */
  disable(command: SwitchJobCommand): Promise<QueuedCommand> {
    return this._queue(SCHEDULER_COMMAND_CHANNELS.disableJob, this._jobTarget(command));
  }

  /**
   * Queues `scheduler.schedule-change`. Without a `service`, the only known service that declares the
   * job is the target; every service that has the job otherwise.
   */
  schedule(command: ScheduleChangeCommand): Promise<QueuedCommand> {
    return this._queue(SCHEDULER_COMMAND_CHANNELS.scheduleChange, this._jobTarget(command));
  }

  /**
   * Queues `scheduler.unschedule-change`. Without a `service`, the only known service that declares the
   * job is the target; every service that has the job otherwise.
   */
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

  /**
   * Forgets the pods that aged out: a drained pod `REGISTRY_DRAINED_POD_TTL_MS` after its drain,
   * any pod not heard of for `REGISTRY_SILENT_POD_TTL_MS`; a service is forgotten with its last
   * pod (a new announcement declares it again). Logged and counted (`dropped`). The pruner calls
   * it on a timer; the reads call it too.
   */
  prune(): void {
    const { drainedPodTtlMs, silentPodTtlMs } = this._limits();
    const now = Date.now();
    let drained = 0;
    let silent = 0;
    for (const [pod, seen] of this._pods) {
      if (seen.drainedAt !== undefined && now - seen.drainedAt >= Math.max(1, drainedPodTtlMs)) {
        this._forgetPod(pod, seen);
        drained += 1;
      } else if (now - seen.seenAt >= Math.max(1, silentPodTtlMs)) {
        this._forgetPod(pod, seen);
        silent += 1;
      }
    }
    const services = this._forgetEmptyServices();
    if (drained + silent + services.length > 0) {
      this._count({ drainedPods: drained, silentPods: silent, services: services.length });
      log.info('scheduler pods forgotten', { drained, silent, services });
    }
  }

  /** Builds the services, pods and runs again from the registry store; the application does at its start. */
  load(): Promise<void> {
    return this._mirror.load();
  }

  /** `load` when replicas share the store: what the others took since this one last read it. */
  sync(): Promise<void> {
    return this._mirror.sync();
  }

  /** Resolves when everything changed so far (also by a prune) is in the registry store. */
  settled(): Promise<void> {
    return this._mirror.settled();
  }

  /** What was forgotten since the start. */
  get dropped(): SchedulerDropped {
    return this._dropped;
  }

  /**
   * Forgets every service, pod and run, and the counts: this copy, and the store's entries when
   * they are kept in memory (an attached store keeps them, as a restart does). Only for tests.
   */
  $testReset(): void {
    this._mirror.$testReset();
    hookStores.$testResetRegistry();
    this._services.clear();
    this._pods.clear();
    this._runs.clear();
    this._dropped = { drainedPods: 0, silentPods: 0, cappedPods: 0, services: 0, runs: 0 };
  }

  /**
   * Notes that the server heard of a pod now, puts it last and forgets the least recently heard
   * of over `REGISTRY_MAX_PODS`. `drained` starts its drain time, `undrained` clears it.
   */
  private _hear(pod: string, service: string, drain: 'drained' | 'undrained' | 'as-is'): void {
    const now = Date.now();
    const known = this._pods.get(pod);
    if (known !== undefined && known.service !== service) {
      // The pod now names another service: it is listed only there.
      this._services.get(known.service)?.pods.delete(pod);
    }
    const drainedAt =
      drain === 'drained' ? now : drain === 'undrained' ? undefined : known?.drainedAt;
    this._pods.delete(pod);
    this._pods.set(pod, {
      service,
      seenAt: now,
      ...(drainedAt === undefined ? {} : { drainedAt }),
    });
    this._mirror.touch('scheduler-pod', pod);
    const excess = this._pods.size - Math.max(1, this._limits().maxPods);
    if (excess <= 0) {
      return;
    }
    const capped = [...this._pods].slice(0, excess);
    for (const [name, seen] of capped) {
      this._forgetPod(name, seen);
    }
    const services = this._forgetEmptyServices();
    this._count({ cappedPods: capped.length, services: services.length });
    log.warn('scheduler pods forgotten over REGISTRY_MAX_PODS', {
      dropped: capped.length,
      services,
      maxPods: this._limits().maxPods,
    });
  }

  private _forgetPod(pod: string, seen: PodSeen): void {
    this._pods.delete(pod);
    this._services.get(seen.service)?.pods.delete(pod);
    this._mirror.touch('scheduler-pod', pod);
  }

  /** Forgets the services left without a pod; gives their names. */
  private _forgetEmptyServices(): string[] {
    const empty = [...this._services].filter(([, s]) => s.pods.size === 0).map(([name]) => name);
    for (const name of empty) {
      this._services.delete(name);
      this._mirror.touch('scheduler-service', name);
    }
    return empty;
  }

  private _count(add: Partial<SchedulerDropped>): void {
    const d = this._dropped;
    this._dropped = {
      drainedPods: d.drainedPods + (add.drainedPods ?? 0),
      silentPods: d.silentPods + (add.silentPods ?? 0),
      cappedPods: d.cappedPods + (add.cappedPods ?? 0),
      services: d.services + (add.services ?? 0),
      runs: d.runs + (add.runs ?? 0),
    };
  }

  private _limits(): RegistryConfig {
    return config.get(RegistryConfig);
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
      this._pods.get(textOf(data['pod']) ?? '')?.service ??
      UNKNOWN_SERVICE
    );
  }

  /** The state of a service, made when missing; a new one is noted for the store unless it is being restored. */
  private _stateOf(service: string, shouldTouch = true): ServiceState {
    let state = this._services.get(service);
    if (state === undefined) {
      state = { version: '', pods: new Map(), jobs: new Map() };
      this._services.set(service, state);
      if (shouldTouch) {
        this._mirror.touch('scheduler-service', service);
      }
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
