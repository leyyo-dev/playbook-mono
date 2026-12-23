import { BadRequestError, config, logger, NotFoundError } from '@leyyo/core';
import type { HttpMethod } from '@leyyo/common-http';
import { RegistryConfig } from '../config/registry.config.ts';
import { HookLimitReachedError } from '../hooks/errors/hook-limit-reached.error.ts';
import { hookChannels } from '../hooks/hook-channels.ts';
import { hookStores } from '../store/hook-stores.ts';
import { RegistryMirror } from '../store/registry-mirror.ts';

/**
 * The channels of the HTTP maintenance of `@leyyo/server` (`HttpMaintenanceCommand`): the server
 * writes the commands, a pod that starts asks for the ones that hold.
 */
const MAINTENANCE_CHANNELS = {
  /** Down, every pod: a command that turns the routes it names off; written by the server only. */
  on: 'http.maintenance-on',
  /** Down, every pod: the routes it names are on again; written by the server only. */
  off: 'http.maintenance-off',
  /** Request: `{ service, pod }`, answered with `{ commands }`, the ones that hold for it. */
  commands: 'http.maintenances',
} as const;

/** What an operator gives to turn routes off: the fields of `HttpMaintenanceCommand`. */
export interface MaintenanceInput {
  /** The service; every service without it. */
  readonly service?: string;
  /** One pod of the service; every pod without it. */
  readonly pod?: string;
  /** The controller: its FQN, or its class name without one. */
  readonly controller?: string;
  /** The method of the route. */
  readonly method?: HttpMethod;
  /** The path template of the route, context path included: `/orders-api/orders/:orderId`. */
  readonly path?: string;
  /** Why, in a few words; it goes into the answer's params. */
  readonly reason?: string;
  /**
   * When it ends, ISO 8601, in the future; the routes are on again from then on.
   * @see ISO 8601
   */
  readonly until?: string;
  /** Who sent it. */
  readonly by?: string;
  /** The HTML page a `@Render` route answers while it is off. */
  readonly page?: string;
}

/** A maintenance the server keeps: the command and when it was set. */
export interface Maintenance extends MaintenanceInput {
  /** Its id, for removing it. */
  readonly id: string;
  /**
   * When it was set, ISO 8601.
   * @see ISO 8601
   */
  readonly setAt: string;
}

/** A command the server wrote for the pods. */
export interface MaintenanceCommand {
  readonly channel: string;
  readonly command: MaintenanceInput;
  readonly queuedAt: string;
}

/** What a change did: the maintenance set or removed and the command written. */
export interface MaintenanceChange {
  readonly maintenance: Maintenance;
  readonly command: MaintenanceCommand;
}

/** The largest `page` a command may carry, in characters, as the pods take it. */
const MAX_PAGE_LENGTH = 64 * 1024;

/** The route fields an `off` compares, as a pod does. */
const ROUTE_FIELDS = ['controller', 'method', 'path'] as const;

const log = logger.named('leyyo.playbook.hook.MaintenanceRegistry');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const textOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

/**
 * The module of the HTTP maintenance: an operator turns routes of every service, of one or of one
 * pod off (`http.maintenance-on`) and on again (`http.maintenance-off`), and a pod that starts
 * takes the ones that still hold (`http.maintenances`). The server keeps them in the registry
 * store (the kind `maintenance`, by id; the ids come from the counter `maintenance-id`), so they
 * outlive a restart and every replica answers with the same ones; one whose `until` passed is
 * dropped when they are read, as the pods drop it on their own.
 */
class MaintenanceRegistry {
  private _isRegistered = false;
  private _maintenances: Maintenance[] = [];
  private readonly _mirror = new RegistryMirror('maintenance', {
    maintenance: {
      read: (key) => {
        const kept = this._maintenances.find((m) => m.id === key);
        return kept === undefined ? undefined : { ...kept };
      },
      restore: (entries) => {
        this._maintenances = entries.map((e) => e.value as unknown as Maintenance);
      },
    },
  });

  /** Plugs the module into the plumbing: the request of the pods, the reserved channels; once. */
  register(): void {
    if (this._isRegistered) {
      return;
    }
    this._isRegistered = true;
    hookChannels.onRequest(MAINTENANCE_CHANNELS.commands, async (data) => {
      // Another replica may have set or lifted one since this one last read the store.
      await this._mirror.sync();
      return this.commandsOf(
        isRecord(data) ? textOf(data['service']) : undefined,
        isRecord(data) ? textOf(data['pod']) : undefined,
      );
    });
    // Only the server writes them: a service with a hook token never turns off the routes of all.
    hookChannels.reserve(MAINTENANCE_CHANNELS.on);
    hookChannels.reserve(MAINTENANCE_CHANNELS.off);
  }

  /** The maintenances that hold, the oldest first. */
  list(): readonly Maintenance[] {
    const now = Date.now();
    const holds = (m: Maintenance): boolean => m.until === undefined || Date.parse(m.until) > now;
    for (const past of this._maintenances.filter((m) => !holds(m))) {
      this._mirror.touch('maintenance', past.id);
    }
    this._maintenances = this._maintenances.filter(holds);
    return this._maintenances;
  }

  /** Builds the list again from the registry store; the application does at its start. */
  load(): Promise<void> {
    return this._mirror.load();
  }

  /** `load` when replicas share the store. */
  sync(): Promise<void> {
    return this._mirror.sync();
  }

  /** The answer of `http.maintenances` for a pod: the commands that hold for its service. */
  commandsOf(
    service: string | undefined,
    pod: string | undefined,
  ): { commands: MaintenanceInput[] } {
    return {
      commands: this.list()
        .filter(
          (m) =>
            (m.service === undefined || m.service === service) &&
            (m.pod === undefined || m.pod === pod),
        )
        .map((m) => this._commandOf(m)),
    };
  }

  /**
   * Turns the routes it names off on the pods it names.
   * @throws {BadRequestError} for an `until` that is no time or is past, or a page over 64 KiB; {HookLimitReachedError} past `REGISTRY_MAX_RULES`.
   */
  async set(input: MaintenanceInput): Promise<MaintenanceChange> {
    if (input.until !== undefined) {
      const untilMs = Date.parse(input.until);
      if (Number.isNaN(untilMs) || untilMs <= Date.now()) {
        throw new BadRequestError({ field: 'until', value: input.until });
      }
    }
    if (input.page !== undefined && input.page.length > MAX_PAGE_LENGTH) {
      throw new BadRequestError({ field: 'page', length: input.page.length });
    }
    await this._mirror.sync();
    const max = Math.max(1, config.get(RegistryConfig).maxRules);
    if (this.list().length >= max) {
      throw new HookLimitReachedError('maintenances', max);
    }
    // From the store's counter: two replicas never give one id.
    const next = await this._mirror.advance('maintenance-id');
    const { until, ...rest } = input;
    const maintenance: Maintenance = {
      ...rest,
      ...(until === undefined ? {} : { until: new Date(until).toISOString() }),
      id: `m${String(next)}`,
      setAt: new Date().toISOString(),
    };
    this._maintenances.push(maintenance);
    this._mirror.touch('maintenance', maintenance.id);
    // In the store before the command goes out: a pod that asks right after it gets it.
    await this._mirror.settled();
    const { page, ...shown } = maintenance;
    log.warn('routes turned off for maintenance', {
      ...shown,
      ...(page === undefined ? {} : { pageLength: page.length }),
    });
    const command = await this._write(MAINTENANCE_CHANNELS.on, this._commandOf(maintenance));
    return { maintenance, command };
  }

  /**
   * Turns the routes of a maintenance on again. The pods lift every command of theirs whose route
   * fields the `off` covers, so the server forgets those of the same pods too.
   * @throws {NotFoundError} for an id it does not keep.
   */
  async remove(id: string, reason?: string): Promise<MaintenanceChange> {
    await this._mirror.sync();
    const maintenance = this.list().find((m) => m.id === id);
    if (maintenance === undefined) {
      throw new NotFoundError({ entity: 'maintenance', id });
    }
    const covers = (m: Maintenance): boolean =>
      m.service === maintenance.service &&
      m.pod === maintenance.pod &&
      ROUTE_FIELDS.every((f) => maintenance[f] === undefined || maintenance[f] === m[f]);
    for (const lifted of this._maintenances.filter(covers)) {
      this._mirror.touch('maintenance', lifted.id);
    }
    this._maintenances = this._maintenances.filter((m) => !covers(m));
    await this._mirror.settled();
    log.warn('routes on again after maintenance', {
      id,
      ...(reason === undefined ? {} : { reason }),
    });
    const off: MaintenanceInput = {
      ...(maintenance.service === undefined ? {} : { service: maintenance.service }),
      ...(maintenance.pod === undefined ? {} : { pod: maintenance.pod }),
      ...(maintenance.controller === undefined ? {} : { controller: maintenance.controller }),
      ...(maintenance.method === undefined ? {} : { method: maintenance.method }),
      ...(maintenance.path === undefined ? {} : { path: maintenance.path }),
      ...(reason === undefined ? {} : { reason }),
    };
    const command = await this._write(MAINTENANCE_CHANNELS.off, off);
    return { maintenance, command };
  }

  /**
   * Forgets every maintenance: this copy, and the store's entries when they are kept in memory
   * (an attached store keeps them, as a restart does). Only for tests.
   */
  $testReset(): void {
    this._maintenances = [];
    this._mirror.$testReset();
    hookStores.$testResetRegistry();
  }

  /** The command of a maintenance, as the pods take it: its fields without the id and the time. */
  private _commandOf(maintenance: Maintenance): MaintenanceInput {
    return Object.fromEntries(
      Object.entries(maintenance).filter(([key]) => key !== 'id' && key !== 'setAt'),
    );
  }

  /** Writes a command on its channel for every pod. */
  private async _write(channel: string, command: MaintenanceInput): Promise<MaintenanceCommand> {
    await hookChannels.write(channel, command);
    return { channel, command, queuedAt: new Date().toISOString() };
  }
}

/** The maintenance module of the server. */
export const maintenanceRegistry = new MaintenanceRegistry();
