import { Config, Field } from '@leyyo/core';
import { FQN } from '../namespace.ts';

/**
 * How much the registries keep (`REGISTRY_*`): pod names change on every deployment, so the pods,
 * connections and runs they learn of are forgotten by age and by count, never kept for the life
 * of the server. What is forgotten is logged and counted (`dropped` of each registry);
 * a run over `REGISTRY_MAX_RUNS` is only counted. The values
 * are clamped to at least 1.
 */
@Config(FQN.of('RegistryConfig'), { prefix: 'REGISTRY' })
export class RegistryConfig {
  /** `REGISTRY_DRAINED_POD_TTL_MS`: how long a drained pod stays listed after its drain (10 minutes). */
  @Field('leyyo.core.Integer')
  drainedPodTtlMs = 600_000;
  /** `REGISTRY_SILENT_POD_TTL_MS`: a pod not heard of (announcement, beat, drain) for this long is forgotten (15 minutes). */
  @Field('leyyo.core.Integer')
  silentPodTtlMs = 900_000;
  /** `REGISTRY_MAX_PODS`: pods kept over every service; the least recently heard of go first. */
  @Field('leyyo.core.Integer')
  maxPods = 10_000;
  /** `REGISTRY_MAX_RUNS`: scheduler runs kept; the oldest go first. */
  @Field('leyyo.core.Integer')
  maxRuns = 1000;
  /** `REGISTRY_CLOSED_CONNECTION_TTL_MS`: how long a closed connection stays listed (1 hour). */
  @Field('leyyo.core.Integer')
  closedConnectionTtlMs = 3_600_000;
  /** `REGISTRY_MAX_CONNECTIONS`: connections kept; the oldest closed ones go first, then the oldest open ones. */
  @Field('leyyo.core.Integer')
  maxConnections = 10_000;
  /**
   * `REGISTRY_MAX_ERROR_COUNTS`: counts of raised errors kept, one per service and error name; the
   * least recently raised go first.
   */
  @Field('leyyo.core.Integer')
  maxErrorCounts = 10_000;
  /**
   * `REGISTRY_MAX_RULES`: rules an operator may set per module (the watched errors, the logger
   * levels); a new one past it is refused (`HookLimitReachedError`), a change of a kept one never.
   */
  @Field('leyyo.core.Integer')
  maxRules = 1000;
  /**
   * `REGISTRY_MAX_LOGGER_NAMES`: logger names kept from `logger.declared`, over every service; the
   * service that declared least recently goes first.
   */
  @Field('leyyo.core.Integer')
  maxLoggerNames = 10_000;
  /** `REGISTRY_PRUNE_INTERVAL_MS`: how often the registries and the channels forget what aged out (1 minute). */
  @Field('leyyo.core.Integer')
  pruneIntervalMs = 60_000;
}
