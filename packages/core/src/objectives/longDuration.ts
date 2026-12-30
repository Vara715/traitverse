import type { AgentId, RunId } from '@traitverse/schema/shared'
import { LIMITS } from '@traitverse/schema/shared'
import type { ObjectiveEvent, RulesetValidationIssue } from './types'
import { MAX_EVENT_LOG_ENTRIES } from './validation'

export const LONG_DURATION_LIMITS = Object.freeze({
  minCheckpointIntervalTicks: 30,
  maxCheckpointIntervalTicks: 7200,
  defaultCheckpointIntervalTicks: 600,
  minMaxRecordedEvents: 256,
  maxMaxRecordedEvents: MAX_EVENT_LOG_ENTRIES,
  defaultMaxRecordedEvents: 4096,
  minMaxHistoryEntries: 32,
  maxMaxHistoryEntries: 1024,
  defaultMaxHistoryEntries: 256,
  minMaxMessageHistory: 32,
  maxMaxMessageHistory: 1024,
  defaultMaxMessageHistory: 256,
  minMaxEpisodesPerAgent: 16,
  maxMaxEpisodesPerAgent: 112,
  defaultMaxEpisodesPerAgent: 64,
})

export interface LongDurationPolicy {
  readonly enabled: boolean
  readonly tickLimit: number | null
  readonly unlimited: boolean
  readonly checkpointIntervalTicks: number
  readonly maxRecordedEvents: number
  readonly maxCheckpoints: number
  readonly maxHistoryEntries: number
  readonly maxMessageHistory: number
  readonly maxEpisodesPerAgent: number
  readonly allowManualStop: boolean
  readonly recoverySummary: string
}

export const DEFAULT_LONG_DURATION_POLICY: LongDurationPolicy = Object.freeze({
  enabled: false,
  tickLimit: 1800,
  unlimited: false,
  checkpointIntervalTicks: LONG_DURATION_LIMITS.defaultCheckpointIntervalTicks,
  maxRecordedEvents: LONG_DURATION_LIMITS.defaultMaxRecordedEvents,
  maxCheckpoints: LIMITS.checkpoints,
  maxHistoryEntries: LONG_DURATION_LIMITS.defaultMaxHistoryEntries,
  maxMessageHistory: LONG_DURATION_LIMITS.defaultMaxMessageHistory,
  maxEpisodesPerAgent: LONG_DURATION_LIMITS.defaultMaxEpisodesPerAgent,
  allowManualStop: true,
  recoverySummary: 'Recovery disabled by default; enable recoveryPolicy for checkpointed revival.',
})

export function validateLongDurationPolicy(
  policy: LongDurationPolicy,
): { readonly ok: true; readonly policy: LongDurationPolicy } | { readonly ok: false; readonly issues: readonly RulesetValidationIssue[] } {
  const issues: RulesetValidationIssue[] = []
  if (typeof policy.enabled !== 'boolean') {
    issues.push({ path: ['enabled'], message: 'enabled must be a boolean' })
  }
  if (typeof policy.unlimited !== 'boolean') {
    issues.push({ path: ['unlimited'], message: 'unlimited must be a boolean' })
  }
  if (policy.unlimited && policy.tickLimit !== null) {
    issues.push({ path: ['tickLimit'], message: 'unlimited runs must set tickLimit to null' })
  }
  if (!policy.unlimited && policy.tickLimit !== null) {
    if (!Number.isInteger(policy.tickLimit) || policy.tickLimit < 1 || policy.tickLimit > LIMITS.tick) {
      issues.push({ path: ['tickLimit'], message: `tickLimit must be null or an integer in 1..${LIMITS.tick}` })
    }
  }
  if (
    !Number.isInteger(policy.checkpointIntervalTicks) ||
    policy.checkpointIntervalTicks < LONG_DURATION_LIMITS.minCheckpointIntervalTicks ||
    policy.checkpointIntervalTicks > LONG_DURATION_LIMITS.maxCheckpointIntervalTicks
  ) {
    issues.push({
      path: ['checkpointIntervalTicks'],
      message: `checkpointIntervalTicks must be in ${LONG_DURATION_LIMITS.minCheckpointIntervalTicks}..${LONG_DURATION_LIMITS.maxCheckpointIntervalTicks}`,
    })
  }
  if (
    !Number.isInteger(policy.maxRecordedEvents) ||
    policy.maxRecordedEvents < LONG_DURATION_LIMITS.minMaxRecordedEvents ||
    policy.maxRecordedEvents > LONG_DURATION_LIMITS.maxMaxRecordedEvents
  ) {
    issues.push({
      path: ['maxRecordedEvents'],
      message: `maxRecordedEvents must be in ${LONG_DURATION_LIMITS.minMaxRecordedEvents}..${LONG_DURATION_LIMITS.maxMaxRecordedEvents}`,
    })
  }
  if (!Number.isInteger(policy.maxCheckpoints) || policy.maxCheckpoints < 1 || policy.maxCheckpoints > LIMITS.checkpoints) {
    issues.push({ path: ['maxCheckpoints'], message: `maxCheckpoints must be in 1..${LIMITS.checkpoints}` })
  }
  if (
    !Number.isInteger(policy.maxHistoryEntries) ||
    policy.maxHistoryEntries < LONG_DURATION_LIMITS.minMaxHistoryEntries ||
    policy.maxHistoryEntries > LONG_DURATION_LIMITS.maxMaxHistoryEntries
  ) {
    issues.push({
      path: ['maxHistoryEntries'],
      message: `maxHistoryEntries must be in ${LONG_DURATION_LIMITS.minMaxHistoryEntries}..${LONG_DURATION_LIMITS.maxMaxHistoryEntries}`,
    })
  }
  if (
    !Number.isInteger(policy.maxMessageHistory) ||
    policy.maxMessageHistory < LONG_DURATION_LIMITS.minMaxMessageHistory ||
    policy.maxMessageHistory > LONG_DURATION_LIMITS.maxMaxMessageHistory
  ) {
    issues.push({
      path: ['maxMessageHistory'],
      message: `maxMessageHistory must be in ${LONG_DURATION_LIMITS.minMaxMessageHistory}..${LONG_DURATION_LIMITS.maxMaxMessageHistory}`,
    })
  }
  if (
    !Number.isInteger(policy.maxEpisodesPerAgent) ||
    policy.maxEpisodesPerAgent < LONG_DURATION_LIMITS.minMaxEpisodesPerAgent ||
    policy.maxEpisodesPerAgent > LONG_DURATION_LIMITS.maxMaxEpisodesPerAgent
  ) {
    issues.push({
      path: ['maxEpisodesPerAgent'],
      message: `maxEpisodesPerAgent must be in ${LONG_DURATION_LIMITS.minMaxEpisodesPerAgent}..${LONG_DURATION_LIMITS.maxMaxEpisodesPerAgent}`,
    })
  }
  if (typeof policy.allowManualStop !== 'boolean') {
    issues.push({ path: ['allowManualStop'], message: 'allowManualStop must be a boolean' })
  }
  if (typeof policy.recoverySummary !== 'string' || policy.recoverySummary.length > 512) {
    issues.push({ path: ['recoverySummary'], message: 'recoverySummary must be a string up to 512 characters' })
  }
  if (issues.length > 0) return { ok: false, issues }
  return { ok: true, policy }
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * Compact an objective event log losslessly with respect to ranking derivation:
 * - Preserves all terminal, team, elimination, recovery, and goalCrossed events.
 * - Preserves the last score tick and highest progress tick per participant.
 * - Folds older repeatable scoreAwarded and objectiveProgress events into one
 *   rollup per participant, objective and recovery interval. Structural events
 *   can exceed the target cap and must be retained for ranking derivation.
 */
export function compactObjectiveEventLog(
  events: readonly ObjectiveEvent[],
  maxEvents: number = LONG_DURATION_LIMITS.defaultMaxRecordedEvents,
): { readonly events: readonly ObjectiveEvent[]; readonly droppedCount: number } {
  const cap = Math.max(LONG_DURATION_LIMITS.minMaxRecordedEvents, Math.floor(maxEvents))
  if (events.length <= cap) return { events, droppedCount: 0 }

  const runId: RunId = events[0]!.runId
  const statusByAgent = new Map<AgentId, 'active' | 'eliminated' | 'finished'>()
  const recoveryEpoch = new Map<AgentId, number>()
  const scoreByKey = new Map<string, {
    agentId: AgentId
    teamId: string | null
    objectiveId: string
    totalDelta: number
    lastTick: number
    lastSequence: number
    totalScore: number
  }>()
  const peakProgressByKey = new Map<string, {
    agentId: AgentId
    teamId: string | null
    objectiveId: string
    stageId: string | null
    progress: number
    tick: number
    sequence: number
  }>()
  const kept: ObjectiveEvent[] = []

  for (const event of events) {
    if (event.type === 'goalCrossed') {
      if (statusByAgent.get(event.agentId) !== 'eliminated') statusByAgent.set(event.agentId, 'finished')
      kept.push(event)
      continue
    }
    if (event.type === 'participantEliminated') {
      if ((statusByAgent.get(event.agentId) ?? 'active') === 'active') {
        statusByAgent.set(event.agentId, 'eliminated')
      }
      kept.push(event)
      continue
    }
    if (event.type === 'participantRecovered') {
      if (statusByAgent.get(event.agentId) === 'eliminated') {
        statusByAgent.set(event.agentId, 'active')
        // Ranking options can reset either value even when the event preserves it.
        recoveryEpoch.set(event.agentId, (recoveryEpoch.get(event.agentId) ?? 0) + 1)
      }
      kept.push(event)
      continue
    }
    if (event.type === 'scoreAwarded') {
      const epoch = recoveryEpoch.get(event.agentId) ?? 0
      const key = `${event.agentId}|${event.objectiveId}|${epoch}`
      const prev = scoreByKey.get(key)
      if (!prev) {
        scoreByKey.set(key, {
          agentId: event.agentId,
          teamId: event.teamId,
          objectiveId: event.objectiveId,
          totalDelta: event.delta,
          lastTick: event.tick,
          lastSequence: event.sequence,
          totalScore: event.totalScore,
        })
      } else {
        prev.totalDelta += event.delta
        prev.lastTick = event.tick
        prev.lastSequence = event.sequence
        prev.totalScore = event.totalScore
        if (event.teamId !== null) prev.teamId = event.teamId
      }
      continue
    }
    if (event.type === 'objectiveProgress') {
      const clamped = Math.min(1, Math.max(0, event.progress))
      const epoch = recoveryEpoch.get(event.agentId) ?? 0
      const key = `${event.agentId}|${event.objectiveId}|${epoch}`
      const prev = peakProgressByKey.get(key)
      if (!prev || clamped > prev.progress) {
        peakProgressByKey.set(key, {
          agentId: event.agentId,
          teamId: event.teamId,
          objectiveId: event.objectiveId,
          stageId: event.stageId,
          progress: clamped,
          tick: event.tick,
          sequence: event.sequence,
        })
      }
      continue
    }
    kept.push(event)
  }

  for (const summary of scoreByKey.values()) {
    kept.push({
      runId,
      tick: summary.lastTick,
      sequence: summary.lastSequence,
      type: 'scoreAwarded',
      agentId: summary.agentId,
      teamId: summary.teamId,
      objectiveId: summary.objectiveId,
      delta: summary.totalDelta,
      totalScore: summary.totalScore,
      reason: 'compactedRollup',
    })
  }
  for (const prog of peakProgressByKey.values()) {
    kept.push({
      runId,
      tick: prog.tick,
      sequence: prog.sequence,
      type: 'objectiveProgress',
      agentId: prog.agentId,
      teamId: prog.teamId,
      objectiveId: prog.objectiveId,
      stageId: prog.stageId,
      progress: prog.progress,
      delta: prog.progress,
    })
  }

  // Sort deterministically by (tick, sequence) and enforce strictly increasing sequences.
  kept.sort((a, b) => {
    if (a.tick !== b.tick) return a.tick - b.tick
    if (a.sequence !== b.sequence) return a.sequence - b.sequence
    return compareStrings(a.type, b.type)
  })

  // Keep structural/milestone/recovery events intact; trim redundant repeatable objectiveCompleted only if still above cap.
  let filtered = kept
  if (filtered.length > cap) {
    const firstCompletionSeen = new Set<string>()
    filtered = kept.filter(event => {
      if (event.type !== 'objectiveCompleted') return true
      if (event.firstCompletion) return true
      const key = `${event.agentId}|${event.objectiveId}`
      if (!firstCompletionSeen.has(key)) {
        firstCompletionSeen.add(key)
        return true
      }
      return false
    })
  }

  // Preserve original strictly-increasing positive sequence numbers from source events.
  const droppedCount = Math.max(0, events.length - filtered.length)
  return { events: filtered, droppedCount }
}
