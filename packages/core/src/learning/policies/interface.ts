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
  BoundedPolicyHistory,
  PolicyDecisionHistoryEntry,
  PolicyHistorySnapshot,
  PolicyInferenceStats,
  PolicyMetadataRef,
  PolicySelectionResult,
  TabularQInferenceOptions,
  TabularQPolicyArtifact,
} from './types'
import {
  clonePolicyInferenceStats,
  createPolicyInferenceStats,
  createTabularQLearningHook,
} from './tabular-q'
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

const DEFAULT_HISTORY_ENTRIES = 128

function byLexical(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

export function policyKeyOf(ref: Pick<PolicyMetadataRef, 'id' | 'version'>): string {
  return `${ref.id}@${ref.version}`
}

/**
 * Create a bounded FIFO policy decision history buffer with strict capacity
 * enforcement and deterministic oldest-first eviction.
 */
export function createBoundedPolicyHistory(
  maxEntries = DEFAULT_HISTORY_ENTRIES,
): BoundedPolicyHistory {
  if (!Number.isInteger(maxEntries) || maxEntries < 1 || maxEntries > POLICY_LIMITS.maxHistoryEntries) {
    throw new RangeError(
      `policy history maxEntries must be an integer within [1, ${POLICY_LIMITS.maxHistoryEntries}], received ${String(maxEntries)}`,
    )
  }
  const entries: PolicyDecisionHistoryEntry[] = []
  let nextSeq = 1
  let totalRecorded = 0
  let evictedEntries = 0

  return Object.freeze({
    maxEntries,
    record(entry: Omit<PolicyDecisionHistoryEntry, 'sequence'>): PolicyDecisionHistoryEntry {
      const full: PolicyDecisionHistoryEntry = Object.freeze({
        ...entry,
        sequence: nextSeq++,
      })
      entries.push(full)
      totalRecorded += 1
      if (entries.length > maxEntries) {
        const overflow = entries.length - maxEntries
        entries.splice(0, overflow)
        evictedEntries += overflow
      }
      return full
    },
    snapshot(): PolicyHistorySnapshot {
      return Object.freeze({
        kind: 'policyHistorySnapshot',
        maxEntries,
        count: entries.length,
        totalRecorded,
        evictedEntries,
        entries: Object.freeze(entries.map((item) => Object.freeze({ ...item }))),
      })
    },
    clear(): void {
      entries.splice(0, entries.length)
      nextSeq = 1
      totalRecorded = 0
      evictedEntries = 0
    },
  })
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
  const history = createBoundedPolicyHistory(options?.maxHistoryEntries ?? DEFAULT_HISTORY_ENTRIES)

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
  const history = createBoundedPolicyHistory(options?.maxHistoryEntries ?? DEFAULT_HISTORY_ENTRIES)

  const select = (
    record: Readonly<DecisionRecord>,
    evidence: Readonly<DecisionEvidence>,
  ): string | null => {
    const capture: { selection: PolicySelectionResult | null } = { selection: null }
    const selected = runner.hook(record, evidence, (selection) => {
      capture.selection = selection
    })
    const seen = capture.selection
    history.record({
      tick: record.tick,
      agentId: record.agentId,
      policyId: ref.id,
      policyVersion: ref.version,
      stateKey: seen ? seen.stateKey : null,
      selectedActionId: selected,
      selectedActionClass: seen ? seen.selectedActionClass : null,
      usedPolicy: seen ? seen.usedPolicy : false,
      usedFallback: seen ? seen.usedFallback : false,
      stateSeen: seen ? seen.stateSeen : false,
    })
    return selected
  }

  return Object.freeze({
    ref,
    isHeuristicDefault: false,
    select,
    getStats: () => clonePolicyInferenceStats(runner.stats),
    getHistory: () => history.snapshot(),
    resetHistory: () => {
      history.clear()
    },
    toHook: () => select,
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
