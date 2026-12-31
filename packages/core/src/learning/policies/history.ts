import { POLICY_LIMITS } from './types'
import type { BoundedPolicyHistory, PolicyDecisionHistoryEntry, PolicyHistorySnapshot } from './types'

const DEFAULT_HISTORY_ENTRIES = 128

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
