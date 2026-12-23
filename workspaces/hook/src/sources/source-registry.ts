import { config, logger, type SecretDigest } from '@leyyo/core';
import { RegistryConfig } from '../config/registry.config.ts';
import { hookChannels, type HookSender } from '../hooks/hook-channels.ts';
import { hookStores } from '../store/hook-stores.ts';
import { RegistryMirror } from '../store/registry-mirror.ts';

/**
 * The data-source areas whose connections report `{area}.opened` and `{area}.closed`
 * (leyyo/common-mono `docs/hooks.md`, section 2).
 */
const SOURCE_AREAS: readonly string[] = [
  'sql',
  'newsql',
  'document',
  'cache',
  'broker',
  'queue',
  'pubsub',
  'timeseries',
  'graphdb',
  'vector',
  'widecolumn',
  'columnar',
  'bucket',
  'search',
  'legacy',
  'mqtt',
];

/** The config a connection was read from. */
export interface SourceConfigRef {
  readonly fqn: string;
  readonly prefix: string | undefined;
}

/** The connection of another area whose connection one shares. */
export interface SourceShare {
  readonly area: string;
  readonly name: string;
}

/** A connection of a service, as its events told. */
export interface SourceConnection {
  readonly service: string;
  /** The process that opened it: the pod in Kubernetes. */
  readonly pod: string;
  readonly area: string;
  readonly tech: string;
  readonly name: string;
  readonly driver: string;
  /** How `.configure(...)` was given (`given` of `SourceOpened`). */
  readonly given: 'options' | 'config';
  /** The FQN and the prefix of its config, when it was read from one. */
  readonly config?: SourceConfigRef;
  /** Its resolved options; secrets as digests. */
  readonly fields: Readonly<Record<string, unknown>>;
  readonly omitted: readonly string[];
  readonly hasNative: boolean;
  readonly sharedWith?: SourceShare;
  readonly isOpen: boolean;
  readonly openedAt: string;
  readonly closedAt?: string;
  readonly openMs?: number;
}

/** A user of a secret digest: a field of a connection. */
export interface DigestUser {
  readonly service: string;
  readonly pod: string;
  readonly area: string;
  readonly name: string;
  readonly field: string;
}

/** A secret, by its digest, and who uses it. */
export interface SharedDigest {
  readonly keyId: string;
  readonly value: string;
  readonly users: readonly DigestUser[];
  /** The services among the users, each once. */
  readonly services: readonly string[];
  /** Whether more than one service uses it. */
  readonly isShared: boolean;
}

/** What `sources.connections` and the registry API filter by. */
interface ConnectionFilter {
  readonly service?: string | undefined;
  readonly area?: string | undefined;
}

/** The fields every data-source event names its connection by. */
interface SourceIdentity {
  readonly service: string;
  readonly pod: string;
  readonly area: string;
  readonly name: string;
}

/** A connection as kept: its view and when the server took its close (server time, ms). */
interface KeptConnection {
  readonly view: SourceConnection;
  readonly closedSeenAt?: number;
}

/** What the registry forgot since the start, by why. */
interface SourcesDropped {
  /** Closed connections forgotten after `REGISTRY_CLOSED_CONNECTION_TTL_MS`. */
  readonly closed: number;
  /** Connections forgotten over `REGISTRY_MAX_CONNECTIONS`. */
  readonly capped: number;
}

const log = logger.named('leyyo.playbook.hook.SourceRegistry');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

/** A text of wire data, or `''`. */
const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');

const isDigest = (value: unknown): value is SecretDigest =>
  isRecord(value) &&
  value['algorithm'] === 'hmac-sha256' &&
  isText(value['keyId']) &&
  isText(value['value']);

/** The service, pod, area and name of an event, or `undefined` when one is missing. */
const identityOf = (data: Record<string, unknown>): SourceIdentity | undefined =>
  isText(data['service']) && isText(data['pod']) && isText(data['area']) && isText(data['name'])
    ? { service: data['service'], pod: data['pod'], area: data['area'], name: data['name'] }
    : undefined;

/**
 * The module of the data-source areas: the connections of every service from `{area}.opened` and
 * `{area}.closed` (each event names its service and pod), kept in memory, and which services use the same secret (equal digests). It
 * registers its channels on the hook plumbing with `register()` and answers the request
 * `sources.connections`.
 *
 * Bounded: a closed connection is forgotten `REGISTRY_CLOSED_CONNECTION_TTL_MS` after its close,
 * and at most `REGISTRY_MAX_CONNECTIONS` are kept (the oldest closed ones go first, then the oldest
 * open ones: a pod that died without closing leaves open ones behind). Logged and counted
 * (`dropped`).
 */
class SourceRegistry {
  /** Least recently opened or closed first. */
  private readonly _connections = new Map<string, KeptConnection>();
  private _isRegistered = false;
  private _dropped: SourcesDropped = { closed: 0, capped: 0 };
  /** The connections are written through to the registry store (the kind `source-connection`). */
  private readonly _mirror = new RegistryMirror('sources', {
    'source-connection': {
      read: (key) => {
        const kept = this._connections.get(key);
        return kept === undefined ? undefined : { ...kept };
      },
      restore: (entries) => {
        this._connections.clear();
        for (const { key, value } of entries) {
          this._connections.set(key, value as unknown as KeptConnection);
        }
      },
    },
  });

  /** Registers the channels of every data-source area on the plumbing; once. */
  register(): void {
    if (this._isRegistered) {
      return;
    }
    this._isRegistered = true;
    for (const area of SOURCE_AREAS) {
      // Each event answers once what it changed is in the registry store.
      hookChannels.onEvent(`${area}.opened`, (data, sender) => {
        this.opened(data, sender);
        return this._mirror.settled();
      });
      hookChannels.onEvent(`${area}.closed`, (data, sender) => {
        this.closed(data, sender);
        return this._mirror.settled();
      });
    }
    hookChannels.onRequest('sources.connections', (data) =>
      this.connections(isRecord(data) ? this._filterOf(data) : {}),
    );
  }

  /** Takes `{area}.opened`; malformed data (no service, pod, area or name) is dropped with a warning. */
  opened(data: unknown, sender: HookSender): void {
    const id = isRecord(data) ? identityOf(data) : undefined;
    if (!isRecord(data) || id === undefined) {
      log.warn('malformed opened event dropped', { transport: sender.transport });
      return;
    }
    // Wire data: every field is checked, nothing is taken on trust from the type.
    const section = data['config'];
    const sharedWith = data['sharedWith'];
    this._keep(this._keyOf(id), {
      ...id,
      tech: textOf(data['tech']),
      driver: textOf(data['driver']),
      given: data['given'] === 'config' ? 'config' : 'options',
      ...(isRecord(section) && isText(section['fqn'])
        ? {
            config: {
              fqn: section['fqn'],
              prefix: isText(section['prefix']) ? section['prefix'] : undefined,
            },
          }
        : {}),
      fields: isRecord(data['fields']) ? data['fields'] : {},
      omitted: Array.isArray(data['omitted']) ? data['omitted'].filter(isText) : [],
      hasNative: data['hasNative'] === true,
      ...(isRecord(sharedWith) && isText(sharedWith['area']) && isText(sharedWith['name'])
        ? { sharedWith: { area: sharedWith['area'], name: sharedWith['name'] } }
        : {}),
      isOpen: true,
      openedAt: textOf(data['openedAt']),
    });
  }

  /** Takes `{area}.closed`; a connection never seen open is dropped. */
  closed(data: unknown, sender: HookSender): void {
    const id = isRecord(data) ? identityOf(data) : undefined;
    if (!isRecord(data) || id === undefined) {
      log.warn('malformed closed event dropped', { transport: sender.transport });
      return;
    }
    const key = this._keyOf(id);
    const known = this._connections.get(key)?.view;
    if (known !== undefined) {
      this._keep(
        key,
        {
          ...known,
          isOpen: false,
          closedAt: textOf(data['closedAt']),
          openMs: typeof data['openMs'] === 'number' ? data['openMs'] : 0,
        },
        Date.now(),
      );
    }
  }

  /** The connections, by service, pod, area and name; what aged out is forgotten first. */
  connections(filter: ConnectionFilter = {}): readonly SourceConnection[] {
    this.prune();
    return [...this._connections.values()]
      .map((k) => k.view)
      .filter(
        (c) =>
          (filter.service === undefined || c.service === filter.service) &&
          (filter.area === undefined || c.area === filter.area),
      )
      .sort((a, b) => this._keyOf(a).localeCompare(this._keyOf(b)));
  }

  /** Every secret digest of the connections with its users; the shared ones first. */
  digests(): readonly SharedDigest[] {
    this.prune();
    const byDigest = new Map<string, { keyId: string; value: string; users: DigestUser[] }>();
    for (const { view: c } of this._connections.values()) {
      for (const [field, value] of Object.entries(c.fields)) {
        if (!isDigest(value)) {
          continue;
        }
        const key = `${value.keyId}:${value.value}`;
        const entry = byDigest.get(key) ?? { keyId: value.keyId, value: value.value, users: [] };
        entry.users.push({ service: c.service, pod: c.pod, area: c.area, name: c.name, field });
        byDigest.set(key, entry);
      }
    }
    return [...byDigest.values()]
      .map((d) => {
        const services = [...new Set(d.users.map((u) => u.service))].sort();
        return { ...d, services, isShared: services.length > 1 };
      })
      .sort((a, b) => Number(b.isShared) - Number(a.isShared) || a.value.localeCompare(b.value));
  }

  /**
   * Forgets the connections closed `REGISTRY_CLOSED_CONNECTION_TTL_MS` ago or earlier; logged and
   * counted. The pruner calls it on a timer; the reads call it too.
   */
  prune(): void {
    const ttl = Math.max(1, config.get(RegistryConfig).closedConnectionTtlMs);
    const now = Date.now();
    let closed = 0;
    for (const [key, kept] of this._connections) {
      if (kept.closedSeenAt !== undefined && now - kept.closedSeenAt >= ttl) {
        this._connections.delete(key);
        this._mirror.touch('source-connection', key);
        closed += 1;
      }
    }
    if (closed > 0) {
      this._dropped = { ...this._dropped, closed: this._dropped.closed + closed };
      log.info('closed connections forgotten', { dropped: closed, closedConnectionTtlMs: ttl });
    }
  }

  /** Builds the connections again from the registry store; the application does at its start. */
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
  get dropped(): SourcesDropped {
    return this._dropped;
  }

  /**
   * Forgets every connection and the counts: this copy, and the store's entries when they are
   * kept in memory (an attached store keeps them, as a restart does). Only for tests.
   */
  $testReset(): void {
    this._mirror.$testReset();
    hookStores.$testResetRegistry();
    this._connections.clear();
    this._dropped = { closed: 0, capped: 0 };
  }

  /**
   * Keeps a connection last and forgets the ones over `REGISTRY_MAX_CONNECTIONS`: the oldest
   * closed ones first, then the oldest open ones.
   */
  private _keep(key: string, view: SourceConnection, closedSeenAt?: number): void {
    this._connections.delete(key);
    this._connections.set(key, { view, ...(closedSeenAt === undefined ? {} : { closedSeenAt }) });
    this._mirror.touch('source-connection', key);
    const max = Math.max(1, config.get(RegistryConfig).maxConnections);
    let excess = this._connections.size - max;
    if (excess <= 0) {
      return;
    }
    const entries = [...this._connections];
    const victims = [
      ...entries.filter(([, k]) => !k.view.isOpen),
      ...entries.filter(([, k]) => k.view.isOpen),
    ];
    let open = 0;
    for (const [name, kept] of victims) {
      if (excess <= 0) {
        break;
      }
      this._connections.delete(name);
      this._mirror.touch('source-connection', name);
      open += kept.view.isOpen ? 1 : 0;
      excess -= 1;
    }
    const dropped = entries.length - this._connections.size;
    this._dropped = { ...this._dropped, capped: this._dropped.capped + dropped };
    log.warn('connections forgotten over REGISTRY_MAX_CONNECTIONS', {
      dropped,
      open,
      maxConnections: max,
    });
  }

  private _filterOf(data: Record<string, unknown>): ConnectionFilter {
    return {
      ...(isText(data['service']) ? { service: data['service'] } : {}),
      ...(isText(data['area']) ? { area: data['area'] } : {}),
    };
  }

  private _keyOf(id: SourceIdentity): string {
    return `${id.service}|${id.pod}|${id.area}|${id.name}`;
  }
}

/** The data-source module of the server. */
export const sourceRegistry = new SourceRegistry();
