/**
 * Shared decision policy interface exposing both the offline heuristic default
 * and optional validated learned policies with bounded history and deterministic
 * FIFO eviction. Zero Node/browser globals; pure ES2022.
 */

import type { DecisionRecord } from '@traitverse/schema/index'
import type { DecisionEvidence } from '../../decision/evidence'
import {
  HEURISTIC_POLICY_ID,
  HEURISTIC_POLICY_METADATA_REF,
  HEURISTIC_POLICY_VERSION,
  POLICY_LIMITS,
} from './types'
import type {
  PolicyHistorySnapshot,
  PolicyInferenceStats,
  PolicyMetadataRef,
  TabularQInferenceOptions,
  TabularQPolicyArtifact,
} from './types'
import {
  clonePolicyInferenceStats,
  createPolicyInferenceStats,
  createTabularQLearningHook,
} from './tabular-q'
import { createBoundedPolicyHistory } from './history'
import { policyMetadataRefFromArtifact } from './metadata'

export interface DecisionPolicy {
  readonly ref: PolicyMetadataRef
  readonly isHeuristicDefault: boolean
  select(record: Readonly<DecisionRecord>, evidence: Readonly<DecisionEvidence>): string | null
  getStats(): PolicyInferenceStats
  getHistory(): PolicyHistorySnapshot
  resetHistory(): void
  toHook(): ((record: Readonly<DecisionRecord>, evidence: Readonly<DecisionEvidence>) => string | null) | undefined
}

export interface PolicyRegistry {
  readonly maxPolicies: number
  register(policy: DecisionPolicy): { readonly registered: string; readonly evicted: string | null }
  resolve(policyKey?: string | null): DecisionPolicy
  list(): readonly PolicyMetadataRef[]
  evictedCount(): number
}

export { createBoundedPolicyHistory } from './history'

function byLexical(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

export function policyKeyOf(ref: Pick<PolicyMetadataRef, 'id' | 'version'>): string {
  return `${ref.id}@${ref.version}`
}

/**
 * Create the offline heuristic default policy behind the shared `DecisionPolicy` interface.
 * Requires no training artifact, performs zero RNG draws, and keeps `toHook()` returning
 * `undefined` so callers can preserve the zero-overhead core simulation path.
 */
export function createHeuristicPolicy(options?: {
  readonly maxHistoryEntries?: number | undefined
}): DecisionPolicy {
  const stats = createPolicyInferenceStats()
  const history = createBoundedPolicyHistory(options?.maxHistoryEntries)

  return Object.freeze({
    ref: HEURISTIC_POLICY_METADATA_REF,
    isHeuristicDefault: true,
    select(record: Readonly<DecisionRecord>, _evidence: Readonly<DecisionEvidence>): string | null {
      stats.decisions += 1
      if (record.selected === null) stats.nullSelections += 1
      history.record({
        tick: record.tick,
        agentId: record.agentId,
        policyId: HEURISTIC_POLICY_ID,
        policyVersion: HEURISTIC_POLICY_VERSION,
        stateKey: null,
        selectedActionId: record.selected,
        selectedActionClass: null,
        usedPolicy: false,
        usedFallback: false,
        stateSeen: false,
      })
      return record.selected
    },
    getStats: () => clonePolicyInferenceStats(stats),
    getHistory: () => history.snapshot(),
    resetHistory: () => {
      history.clear()
    },
    toHook: () => undefined,
  })
}

/**
 * Expose a validated learned tabular Q-learning policy through the shared `DecisionPolicy`
 * interface with deterministic heuristic fallback and bounded decision history.
 */
export function createLearnedPolicy(
  artifact: Readonly<TabularQPolicyArtifact>,
  options?: TabularQInferenceOptions | undefined,
): DecisionPolicy {
  const ref = policyMetadataRefFromArtifact(artifact)
  const runner = createTabularQLearningHook(artifact, options)
  return Object.freeze({
    ref,
    isHeuristicDefault: false,
    select: runner.hook,
    getStats: () => clonePolicyInferenceStats(runner.stats),
    getHistory: runner.history.snapshot,
    resetHistory: runner.history.clear,
    toHook: () => runner.hook,
  })
}

/**
 * Create a bounded registry mapping policy keys (`<id>@<version>`) to shared
 * `DecisionPolicy` instances. Always includes offline `heuristic-utility@1.0.0`
 * as the non-evictable fallback default.
 */
export function createPolicyRegistry(options?: {
  readonly maxPolicies?: number | undefined
  readonly heuristicMaxHistoryEntries?: number | undefined
}): PolicyRegistry {
  const maxPolicies = options?.maxPolicies ?? POLICY_LIMITS.maxRegisteredPolicies
  if (!Number.isInteger(maxPolicies) || maxPolicies < 1 || maxPolicies > POLICY_LIMITS.maxRegisteredPolicies) {
    throw new RangeError(
      `policy registry maxPolicies must be within [1, ${POLICY_LIMITS.maxRegisteredPolicies}], received ${String(maxPolicies)}`,
    )
  }
  const defaultPolicy = createHeuristicPolicy({ maxHistoryEntries: options?.heuristicMaxHistoryEntries })
  const defaultKey = policyKeyOf(defaultPolicy.ref)
  const policies = new Map<string, { policy: DecisionPolicy; insertedOrder: number }>()
  policies.set(defaultKey, { policy: defaultPolicy, insertedOrder: 0 })
  let nextOrder = 1
  let evicted = 0

  return Object.freeze({
    maxPolicies,
    register(policy: DecisionPolicy) {
      const key = policyKeyOf(policy.ref)
      if (key === defaultKey) throw new RangeError('The default heuristic policy is reserved')
      let evictedKey: string | null = null
      if (!policies.has(key) && policies.size >= maxPolicies) {
        let victimKey: string | null = null
        let victimOrder = Infinity
        for (const [candidateKey, entry] of policies.entries()) {
          if (candidateKey === defaultKey) continue
          if (
            entry.insertedOrder < victimOrder ||
            (entry.insertedOrder === victimOrder && byLexical(candidateKey, victimKey!) < 0)
          ) {
            victimKey = candidateKey
            victimOrder = entry.insertedOrder
          }
        }
        if (victimKey !== null) {
          policies.delete(victimKey)
          evictedKey = victimKey
          evicted += 1
        } else {
          throw new RangeError(
            `Cannot register "${key}" because policy registry maxPolicies (${maxPolicies}) is reserved by the default heuristic policy`,
          )
        }
      }
      policies.set(key, { policy, insertedOrder: nextOrder++ })
      return Object.freeze({ registered: key, evicted: evictedKey })
    },
    resolve(policyKey?: string | null): DecisionPolicy {
      if (!policyKey) return defaultPolicy
      return policies.get(policyKey)?.policy ?? defaultPolicy
    },
    list(): readonly PolicyMetadataRef[] {
      return Object.freeze(
        [...policies.keys()]
          .sort(byLexical)
          .map((key) => policies.get(key)!.policy.ref),
      )
    },
    evictedCount: () => evicted,
  })
}
