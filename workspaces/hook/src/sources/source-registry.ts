import { logger, type SecretDigest, type SourceOpened } from '@leyyo/core';
import { hookChannels, type HookSender } from '../hooks/hook-channels.ts';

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

/** A connection of a service, as its events told. */
export interface SourceConnection {
  readonly service: string;
  /** The process that opened it: the pod in Kubernetes. */
  readonly pod: string;
  readonly area: string;
  readonly tech: string;
  readonly name: string;
  readonly driver: string;
  readonly given: SourceOpened['given'];
  /** The FQN and the prefix of its config, when it was read from one. */
  readonly config?: { readonly fqn: string; readonly prefix: string | undefined };
  /** Its resolved options; secrets as digests. */
  readonly fields: Readonly<Record<string, unknown>>;
  readonly omitted: readonly string[];
  readonly hasNative: boolean;
  readonly sharedWith?: { readonly area: string; readonly name: string };
  readonly isOpen: boolean;
  readonly openedAt: string;
  readonly closedAt?: string;
  readonly openMs?: number;
}

/** A user of a secret digest: a field of a connection. */
interface DigestUser {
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

const log = logger.named('leyyo.playbook.hook.sources');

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
 */
class SourceRegistry {
  private readonly _connections = new Map<string, SourceConnection>();
  private _isRegistered = false;

  /** Registers the channels of every data-source area on the plumbing; once. */
  register(): void {
    if (this._isRegistered) {
      return;
    }
    this._isRegistered = true;
    for (const area of SOURCE_AREAS) {
      hookChannels.onEvent(`${area}.opened`, (data, sender) => {
        this.opened(data, sender);
      });
      hookChannels.onEvent(`${area}.closed`, (data, sender) => {
        this.closed(data, sender);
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
    this._connections.set(this._keyOf(id), {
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
    const known = this._connections.get(key);
    if (known !== undefined) {
      this._connections.set(key, {
        ...known,
        isOpen: false,
        closedAt: textOf(data['closedAt']),
        openMs: typeof data['openMs'] === 'number' ? data['openMs'] : 0,
      });
    }
  }

  /** The connections, by service, pod, area and name. */
  connections(filter: ConnectionFilter = {}): readonly SourceConnection[] {
    return [...this._connections.values()]
      .filter(
        (c) =>
          (filter.service === undefined || c.service === filter.service) &&
          (filter.area === undefined || c.area === filter.area),
      )
      .sort((a, b) => this._keyOf(a).localeCompare(this._keyOf(b)));
  }

  /** Every secret digest of the connections with its users; the shared ones first. */
  digests(): readonly SharedDigest[] {
    const byDigest = new Map<string, { keyId: string; value: string; users: DigestUser[] }>();
    for (const c of this._connections.values()) {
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

  /** Forgets every connection. Only for tests. */
  $testReset(): void {
    this._connections.clear();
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
