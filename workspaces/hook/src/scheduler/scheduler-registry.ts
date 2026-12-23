import { config, logger } from '@leyyo/core';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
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
import type { HookRegistryStore, HookRegistryValue } from '../store/hook-registry-store.ts';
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
  /** Whether the store has an entry of it (it announced); else it is only named by its pods. */
  hasEntry: boolean;
}

/** A service in the store. */
interface ServiceEntry {
  readonly version: string;
  readonly jobs: readonly SchedulerJob[];
  /** Changes with every announcement, so a service is only forgotten as it was read. */
  readonly stamp?: string;
}

/** A pod in the store. */
interface PodEntry {
  readonly seen: PodSeen;
  readonly view: SchedulerPod;
}

/** The kinds of the registry store. */
const KIND = { service: 'scheduler-service', pod: 'scheduler-pod', run: 'scheduler-run' } as const;

/** The order of the events of a run: one never replaces a later one. */
const RUN_EVENT_RANK: Readonly<Record<string, number>> = { started: 0, progressed: 1, finished: 2 };

const serviceEntryOf = (value: HookRegistryValue | undefined): ServiceEntry | undefined =>
  value as unknown as ServiceEntry | undefined;

const podEntryOf = (value: HookRegistryValue | undefined): PodEntry | undefined =>
  value as unknown as PodEntry | undefined;

const runEntryOf = (value: HookRegistryValue | undefined): SchedulerRun | undefined =>
  value as unknown as SchedulerRun | undefined;

const valueOf = (entry: object): HookRegistryValue => entry as HookRegistryValue;

/**
 * The module of the scheduler area (`docs/hooks.md`, section 5): the services, their jobs and
 * pods (`scheduler.announced`, `beat`, `control-changed`, `drained`) and their runs (`started`,
 * `progressed`, `finished`), and the commands queued for them on the command channels
 * (`scheduler.trigger-job`, ...), which the schedulers consume. It registers on the hook plumbing
 * with `register()` and answers the request `scheduler.jobs`.
 *
 * Every event changes its entity in the registry store with an atomic read-modify-write (the
 * kinds `scheduler-service`, `scheduler-pod` and `scheduler-run`; `docs/design.md`, section 4.3),
 * so replicas that take the events of one pod agree; the maps here are the copy the reads are
 * answered from, set to what the store holds after each change and at every load.
 */
class SchedulerRegistry {
  private readonly _services = new Map<string, ServiceState>();
  /** Every pod with its service. */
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
  private readonly _mirror: RegistryMirror;

  /** @param store The registry store of this copy; the server's unless a test plays a replica. */
  constructor(store?: () => HookRegistryStore) {
    // The services first: the pods are put back into them.
    this._mirror = new RegistryMirror(
      'scheduler',
      {
        [KIND.service]: {
          restore: (entries) => {
            this._services.clear();
            for (const { key, value } of entries) {
              this._setService(key, serviceEntryOf(value));
            }
          },
        },
        [KIND.pod]: {
          restore: (entries) => {
            this._pods.clear();
            for (const [name, state] of this._services) {
              state.pods.clear();
              if (!state.hasEntry) {
                this._services.delete(name);
              }
            }
            for (const { key, value } of entries) {
              this._setPod(key, podEntryOf(value));
            }
          },
        },
        [KIND.run]: {
          restore: (entries) => {
            this._runs.clear();
            for (const { key, value } of entries) {
              this._runs.set(key, value as unknown as SchedulerRun);
            }
          },
        },
      },
      store,
    );
  }

  /** Registers the scheduler's channels on the plumbing; once. */
  register(): void {
    if (this._isRegistered) {
      return;
    }
    this._isRegistered = true;
    const ch = SCHEDULER_EVENT_CHANNELS;
    // Each event answers once what it changed is in the registry store.
    hookChannels.onEvent(ch.announced, (data, sender) => this.announced(data, sender));
    hookChannels.onEvent(ch.beat, (data) => this.beat(data));
    hookChannels.onEvent(ch.controlChanged, (data) => this.controlChanged(data));
    hookChannels.onEvent(ch.drained, (data) => this.drained(data));
    for (const event of ['started', 'progressed', 'finished'] as const) {
      hookChannels.onEvent(ch[event], (data, sender) => this.run(event, data, sender));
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
   * Takes `scheduler.announced`; an older version of a service than the one the store knows is
   * ignored. Wire data: a job that is not an object with a `job` name is left out, before
   * anything changes. Resolves once the service and the pod are in the store.
   */
  announced(data: unknown, sender: HookSender): Promise<void> {
    if (!isRecord(data) || !isText(data['pod']) || !Array.isArray(data['jobs'])) {
      log.warn('malformed announcement dropped', { transport: sender.transport });
      return Promise.resolve();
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
    const at = textOf(data['at']);
    return this._mirror.change(async (store) => {
      const older: { known?: string } = {};
      const declared = await store.modify(KIND.service, service, (current) => {
        const kept = serviceEntryOf(current);
        delete older.known;
        if (
          kept !== undefined &&
          kept.version !== '' &&
          version !== '' &&
          isOlder(version, kept.version)
        ) {
          older.known = kept.version;
          return current;
        }
        // A new version declares its jobs anew; the same one keeps the controls of its jobs.
        const before = new Map(
          (kept?.version === version ? kept.jobs : []).map((j) => [j.job, j] as const),
        );
        for (const job of jobs) {
          const old = before.get(job.job);
          before.set(job.job, {
            ...job,
            service,
            ...(old?.control === undefined ? {} : { control: old.control }),
            ...(old?.controlChangedAt === undefined
              ? {}
              : { controlChangedAt: old.controlChangedAt }),
          });
        }
        return valueOf({ version, jobs: [...before.values()], stamp: randomUUID() });
      });
      if (older.known !== undefined) {
        log.info('older announcement ignored', { service, version, known: older.known });
        this._setService(service, serviceEntryOf(declared));
        return;
      }
      const was = { isNew: false };
      const entry = await store.modify(KIND.pod, pod, (current) => {
        was.isNew = current === undefined;
        return valueOf({
          seen: { service, seenAt: Date.now() },
          view: { pod, runIds: [], ...(at === undefined ? {} : { announcedAt: at }) },
        });
      });
      this._setPod(pod, podEntryOf(entry));
      // Stamped again now that the pod is there: a replica that found the service without a pod
      // and forgets it at the stamp it read either sees this pod or loses to this write; when it
      // already forgot the service, it is declared again.
      const stamped = await store.modify(KIND.service, service, (current) =>
        current === undefined ? declared : { ...current, stamp: randomUUID() },
      );
      this._setService(service, serviceEntryOf(stamped));
      if (was.isNew) {
        await this._boundPods(store);
      }
    });
  }

  /** Takes `scheduler.beat`: the pod as the store has it, with its runs and the time of the beat. */
  beat(data: unknown): Promise<void> {
    if (!isRecord(data) || !isText(data['pod'])) {
      return Promise.resolve();
    }
    const pod = data['pod'];
    const given = textOf(data['service']);
    const at = textOf(data['at']);
    const runIds = Array.isArray(data['runIds']) ? data['runIds'].filter(isText) : [];
    return this._changePod(pod, (kept) => ({
      seen: {
        service: given ?? kept?.seen.service ?? UNKNOWN_SERVICE,
        seenAt: Date.now(),
        ...(kept?.seen.drainedAt === undefined ? {} : { drainedAt: kept.seen.drainedAt }),
      },
      view: { ...kept?.view, pod, runIds, ...(at === undefined ? {} : { lastBeatAt: at }) },
    }));
  }

  /** Takes `scheduler.control-changed`; a change of a job the store does not know keeps nothing. */
  controlChanged(data: unknown): Promise<void> {
    if (!isRecord(data) || !isText(data['job'])) {
      return Promise.resolve();
    }
    const job = data['job'];
    const at = textOf(data['at']);
    const control = isRecord(data['control']) ? (data['control'] as JobControl) : undefined;
    return this._mirror.change(async (store) => {
      const service =
        textOf(data['service']) ?? (await this._serviceOfPod(store, textOf(data['pod']) ?? ''));
      const entry = await store.modify(KIND.service, service, (current) => {
        const kept = serviceEntryOf(current);
        if (kept?.jobs.some((j) => j.job === job) !== true) {
          return current;
        }
        return valueOf({
          ...kept,
          jobs: kept.jobs.map((j) =>
            j.job === job
              ? {
                  ...j,
                  ...(control === undefined ? {} : { control }),
                  ...(at === undefined ? {} : { controlChangedAt: at }),
                }
              : j,
          ),
        });
      });
      if (entry !== undefined) {
        this._setService(service, serviceEntryOf(entry));
      }
    });
  }

  /** Takes `scheduler.drained`. */
  drained(data: unknown): Promise<void> {
    if (!isRecord(data) || !isText(data['pod'])) {
      return Promise.resolve();
    }
    const pod = data['pod'];
    const given = textOf(data['service']);
    const at = textOf(data['at']);
    return this._changePod(pod, (kept) => {
      const now = Date.now();
      return {
        seen: {
          service: given ?? kept?.seen.service ?? UNKNOWN_SERVICE,
          seenAt: now,
          drainedAt: now,
        },
        view: {
          ...(kept?.view ?? { pod }),
          runIds: [],
          ...(at === undefined ? {} : { drainedAt: at }),
        },
      };
    });
  }

  /**
   * Takes `scheduler.started`, `progressed` and `finished`: the run as its record says, under the
   * service its pod has in the store. An event never replaces a later one of its run (a
   * `progressed` that another replica takes after the `finished`).
   */
  run(event: string, data: unknown, sender: HookSender): Promise<void> {
    if (!isRecord(data) || !isText(data['runId']) || !isText(data['job'])) {
      log.warn('malformed run dropped', { event, transport: sender.transport });
      return Promise.resolve();
    }
    const pod = textOf(data['pod']) ?? '';
    const pick = (key: string): Record<string, unknown> =>
      data[key] === undefined ? {} : { [key]: data[key] };
    const told: Omit<SchedulerRun, 'service'> = {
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
    return this._mirror.change(async (store) => {
      // A run record names its pod, not its service: the service is the one the pod announced.
      const service = await this._serviceOfPod(store, pod);
      const was = { isNew: false };
      const entry = await store.modify(KIND.run, told.runId, (current) => {
        const kept = runEntryOf(current);
        was.isNew = kept === undefined;
        if (
          kept !== undefined &&
          (RUN_EVENT_RANK[kept.lastEvent] ?? 0) > (RUN_EVENT_RANK[event] ?? 0)
        ) {
          return current;
        }
        return valueOf({
          ...told,
          service: service === UNKNOWN_SERVICE ? (kept?.service ?? service) : service,
        });
      });
      this._setRun(told.runId, runEntryOf(entry));
      if (was.isNew) {
        await this._boundRuns(store);
      }
    });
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
   * pod (a new announcement declares it again). The copy forgets them at once; in the store a pod
   * goes only while it is still aged out there (another replica may have heard of it since) and a
   * service only while the store has no pod of it, and what the store keeps comes back into the
   * copy. Logged and counted (`dropped`) once the store answered (`settled`). The pruner calls it
   * on a timer; the reads call it too.
   */
  prune(): void {
    const now = Date.now();
    const expired = [...this._pods]
      .filter(([, seen]) => this._expiryOf(seen, now) !== undefined)
      .map(([pod]) => pod);
    for (const pod of expired) {
      this._setPod(pod, undefined);
    }
    const empty = [...this._services].filter(([, s]) => s.pods.size === 0).map(([name]) => name);
    for (const name of empty) {
      this._services.delete(name);
    }
    if (expired.length + empty.length === 0) {
      return;
    }
    void this._mirror.change(async (store) => {
      let drained = 0;
      let silent = 0;
      const left = new Set(empty);
      for (const pod of expired) {
        const gone: { why?: 'drained' | 'silent'; service?: string } = {};
        const entry = await store.modify(KIND.pod, pod, (current) => {
          const kept = podEntryOf(current);
          const why = kept === undefined ? undefined : this._expiryOf(kept.seen, Date.now());
          delete gone.why;
          if (kept === undefined || why === undefined) {
            return current;
          }
          gone.why = why;
          gone.service = kept.seen.service;
          return undefined;
        });
        this._setPod(pod, podEntryOf(entry));
        if (gone.why !== undefined) {
          left.add(gone.service ?? '');
          drained += gone.why === 'drained' ? 1 : 0;
          silent += gone.why === 'silent' ? 1 : 0;
        }
      }
      const services = await this._forgetEmpty(store, [...left]);
      if (drained + silent + services.length > 0) {
        this._count({ drainedPods: drained, silentPods: silent, services: services.length });
        log.info('scheduler pods forgotten', { drained, silent, services });
      }
    });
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

  /** What this process forgot since its start. */
  get dropped(): SchedulerDropped {
    return this._dropped;
  }

  /** Another replica of the module: its own copy on a registry store. Only for tests. */
  $testReplica(store: HookRegistryStore): SchedulerRegistry {
    return new SchedulerRegistry(() => store);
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

  /** Why a pod aged out, or `undefined` while it has not. */
  private _expiryOf(seen: PodSeen, now: number): 'drained' | 'silent' | undefined {
    const { drainedPodTtlMs, silentPodTtlMs } = this._limits();
    if (seen.drainedAt !== undefined && now - seen.drainedAt >= Math.max(1, drainedPodTtlMs)) {
      return 'drained';
    }
    return now - seen.seenAt >= Math.max(1, silentPodTtlMs) ? 'silent' : undefined;
  }

  /** Changes a pod in the store from what the store has of it, then the copy; a new pod is bounded. */
  private _changePod(pod: string, next: (kept: PodEntry | undefined) => PodEntry): Promise<void> {
    return this._mirror.change(async (store) => {
      const was = { isNew: false };
      const entry = await store.modify(KIND.pod, pod, (current) => {
        was.isNew = current === undefined;
        return valueOf(next(podEntryOf(current)));
      });
      this._setPod(pod, podEntryOf(entry));
      if (was.isNew) {
        await this._boundPods(store);
      }
    });
  }

  /**
   * Forgets the least recently heard of pods the store has over `REGISTRY_MAX_PODS`: counted in
   * the store, so every replica drops against the same number. A pod heard of since it was
   * listed stays.
   */
  private async _boundPods(store: HookRegistryStore): Promise<void> {
    const maxPods = Math.max(1, this._limits().maxPods);
    const excess = (await store.count(KIND.pod)) - maxPods;
    if (excess <= 0) {
      return;
    }
    let capped = 0;
    const left = new Set<string>();
    for (const { key, value } of await store.list(KIND.pod, excess)) {
      const was = { isDropped: false };
      const entry = await store.modify(KIND.pod, key, (current) => {
        was.isDropped = current !== undefined && isDeepStrictEqual(current, value);
        return was.isDropped ? undefined : current;
      });
      this._setPod(key, podEntryOf(entry));
      if (was.isDropped) {
        capped += 1;
        left.add(podEntryOf(value)?.seen.service ?? '');
      }
    }
    const services = await this._forgetEmpty(store, [...left]);
    if (capped > 0) {
      this._count({ cappedPods: capped, services: services.length });
      log.warn('scheduler pods forgotten over REGISTRY_MAX_PODS', {
        dropped: capped,
        services,
        maxPods,
      });
    }
  }

  /** Drops the least recently told runs the store has over `REGISTRY_MAX_RUNS`; as `_boundPods`. */
  private async _boundRuns(store: HookRegistryStore): Promise<void> {
    const excess = (await store.count(KIND.run)) - Math.max(1, this._limits().maxRuns);
    if (excess <= 0) {
      return;
    }
    for (const { key, value } of await store.list(KIND.run, excess)) {
      const was = { isDropped: false };
      const entry = await store.modify(KIND.run, key, (current) => {
        was.isDropped = current !== undefined && isDeepStrictEqual(current, value);
        return was.isDropped ? undefined : current;
      });
      this._setRun(key, runEntryOf(entry));
      if (was.isDropped) {
        this._count({ runs: 1 });
      }
    }
  }

  /**
   * Forgets the services the store has no pod of; gives their names. A service goes only at the
   * stamp it was read with before the pods were listed: an announcement that came in between
   * stamps it again (after its pod is written), so it either shows its pod here or keeps the
   * service.
   */
  private async _forgetEmpty(
    store: HookRegistryStore,
    names: readonly string[],
  ): Promise<string[]> {
    const read = new Map<string, ServiceEntry>();
    for (const name of names) {
      const kept = serviceEntryOf(await store.get(KIND.service, name));
      if (kept === undefined) {
        this._setService(name, undefined);
      } else {
        read.set(name, kept);
      }
    }
    if (read.size === 0) {
      return [];
    }
    const forgotten: string[] = [];
    const kept = new Set<string>();
    let pods = await store.list(KIND.pod);
    const alive = new Set(pods.map((e) => podEntryOf(e.value)?.seen.service));
    for (const [name, entry] of read) {
      let now: ServiceEntry | undefined = entry;
      if (!alive.has(name)) {
        now = serviceEntryOf(
          await store.modify(KIND.service, name, (current) =>
            serviceEntryOf(current)?.stamp === entry.stamp ? undefined : current,
          ),
        );
        if (now !== undefined) {
          // Announced again meanwhile: its pods came after the list.
          pods = await store.list(KIND.pod);
        }
      }
      this._setService(name, now);
      if (now === undefined) {
        forgotten.push(name);
      } else {
        kept.add(name);
      }
    }
    // The copy had no pod of a service that stays: it takes the ones the store has.
    for (const { key, value } of pods) {
      const pod = podEntryOf(value);
      if (pod !== undefined && kept.has(pod.seen.service) && !this._pods.has(key)) {
        this._setPod(key, pod);
      }
    }
    return forgotten;
  }

  /** Sets a service of the copy to what the store holds; `undefined` when it holds none. */
  private _setService(name: string, entry: ServiceEntry | undefined): void {
    if (entry === undefined) {
      const state = this._services.get(name);
      if (state === undefined) {
        return;
      }
      if (state.pods.size === 0) {
        this._services.delete(name);
        return;
      }
      state.hasEntry = false;
      state.version = '';
      state.jobs.clear();
      return;
    }
    const state = this._stateOf(name);
    state.hasEntry = true;
    state.version = entry.version;
    state.jobs.clear();
    for (const job of entry.jobs) {
      state.jobs.set(job.job, job);
    }
  }

  /** Sets a pod of the copy to what the store holds; `undefined` when it holds none. */
  private _setPod(pod: string, entry: PodEntry | undefined): void {
    const old = this._pods.get(pod);
    if (old !== undefined && old.service !== entry?.seen.service) {
      // The pod is gone or names another service: it is listed only there.
      const state = this._services.get(old.service);
      state?.pods.delete(pod);
      if (state?.pods.size === 0 && !state.hasEntry) {
        this._services.delete(old.service);
      }
    }
    this._pods.delete(pod);
    if (entry !== undefined) {
      this._pods.set(pod, entry.seen);
      this._stateOf(entry.seen.service).pods.set(pod, entry.view);
    }
  }

  /** Sets a run of the copy to what the store holds, the newest last. */
  private _setRun(runId: string, run: SchedulerRun | undefined): void {
    this._runs.delete(runId);
    if (run !== undefined) {
      this._runs.set(runId, run);
    }
  }

  /** The service a pod has: in the copy, else in the store (a replica that has not loaded it yet). */
  private async _serviceOfPod(store: HookRegistryStore, pod: string): Promise<string> {
    if (pod === '') {
      return UNKNOWN_SERVICE;
    }
    return (
      this._pods.get(pod)?.service ??
      podEntryOf(await store.get(KIND.pod, pod))?.seen.service ??
      UNKNOWN_SERVICE
    );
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

  /** The state of a service in the copy, made when missing. */
  private _stateOf(service: string): ServiceState {
    let state = this._services.get(service);
    if (state === undefined) {
      state = { version: '', pods: new Map(), jobs: new Map(), hasEntry: false };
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
