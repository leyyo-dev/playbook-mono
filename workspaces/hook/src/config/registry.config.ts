import { Config, Field } from '@leyyo/core';
import { FQN } from '../fqn.ts';

/**
 * How much the registries keep (`REGISTRY_*`): pod names change on every deployment, so the pods,
 * connections and runs they learn of are forgotten by age and by count, never kept for the life
 * of the server. What is forgotten is logged and counted (`dropped` of each registry). The values
 * are clamped to at least 1.
 */
@Config(FQN.of('RegistryConfig'), { prefix: 'REGISTRY' })
export class RegistryConfig {
  /** `REGISTRY_DRAINED_POD_TTL_MS`: how long a drained pod stays listed after its drain (10 minutes). */
  @Field('integer') drainedPodTtlMs = 600_000;
  /** `REGISTRY_SILENT_POD_TTL_MS`: a pod not heard of (announcement, beat, drain) for this long is forgotten (15 minutes). */
  @Field('integer') silentPodTtlMs = 900_000;
  /** `REGISTRY_MAX_PODS`: pods kept over every service; the least recently heard of go first. */
  @Field('integer') maxPods = 10_000;
  /** `REGISTRY_MAX_RUNS`: scheduler runs kept; the oldest go first. */
  @Field('integer') maxRuns = 1000;
  /** `REGISTRY_CLOSED_CONNECTION_TTL_MS`: how long a closed connection stays listed (1 hour). */
  @Field('integer') closedConnectionTtlMs = 3_600_000;
  /** `REGISTRY_MAX_CONNECTIONS`: connections kept; the oldest closed ones go first, then the oldest open ones. */
  @Field('integer') maxConnections = 10_000;
  /** `REGISTRY_PRUNE_INTERVAL_MS`: how often the registries and the channels forget what aged out (1 minute). */
  @Field('integer') pruneIntervalMs = 60_000;
}
