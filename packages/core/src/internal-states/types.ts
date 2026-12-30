import type { AgentId, FeatureChange, RunId, TransientState } from '@traitverse/schema/index'
import type { ActionKind } from '../actions/registry'
import type {
  DimensionVector,
  PersonalityDimension,
  TemporaryState,
  TemporaryStateKey,
} from '../personality/types'

export const INTERNAL_STATE_VERSION = 1 as const

/**
 * Seven fictional transient simulation states tracked per agent.
 * Every state is bounded to the closed unit interval `[0, 1]`.
 *
 * - `confidence`: perceived self-efficacy from recent observed outcomes (baseline `0.5`).
 * - `morale`: outlook/encouragement across progress and setbacks (baseline `0.5`).
 * - `frustration`: accumulated friction from failures, stalls, or unproductive inactivity (baseline `0`).
 * - `focus`: attentional steadiness across actions, deadlines, and fatigue (baseline `0.5`).
 * - `mentalFatigue`: cognitive load from sustained effort, urgency, and setbacks (baseline `0`).
 * - `perceivedUrgency`: time/deadline pressure derived from remaining window ticks (baseline `0`).
 * - `goalCommitment`: persistence toward the active objective (baseline `0.5`).
 */
export const INTERNAL_STATE_KEYS = [
  'confidence',
  'morale',
  'frustration',
  'focus',
  'mentalFatigue',
  'perceivedUrgency',
  'goalCommitment',
] as const

export type InternalStateKey = (typeof INTERNAL_STATE_KEYS)[number]

/** States whose higher values represent increased strain rather than positive readiness. */
export const STRAIN_STATE_KEYS = ['frustration', 'mentalFatigue', 'perceivedUrgency'] as const
export type StrainStateKey = (typeof STRAIN_STATE_KEYS)[number]

/** States centered at `0.5` where lower values indicate depleted readiness. */
export const READINESS_STATE_KEYS = ['confidence', 'morale', 'focus', 'goalCommitment'] as const
export type ReadinessStateKey = (typeof READINESS_STATE_KEYS)[number]

/** Compile-time alignment check confirming shared readiness/frustration names with `TemporaryState`. */
type SharedLegacyKey = Extract<InternalStateKey, TemporaryStateKey>
type AssertIncludes<T, U> = [U] extends [T] ? true : never
export type TemporaryStateOverlapCheck = AssertIncludes<
  SharedLegacyKey,
  'confidence' | 'morale' | 'frustration' | 'focus'
>
export type V3TransientStateOverlapCheck = AssertIncludes<
  keyof TransientState,
  'confidence' | 'morale' | 'frustration' | 'focus' | 'commitment'
>
export type DimensionKeyCheck = AssertIncludes<keyof DimensionVector, PersonalityDimension>

export type InternalStateValues = Readonly<Record<InternalStateKey, number>>

export interface InternalStateRangeSpec {
  readonly key: InternalStateKey
  readonly min: 0
  readonly max: 1
  readonly baseline: number
  readonly polarity: 'positive' | 'strain'
  readonly description: string
}

export const INTERNAL_STATE_RANGES: Readonly<Record<InternalStateKey, InternalStateRangeSpec>> = Object.freeze({
  confidence: Object.freeze({
    key: 'confidence',
    min: 0,
    max: 1,
    baseline: 0.5,
    polarity: 'positive',
    description: 'Perceived self-efficacy updated by observed successes, discoveries, failures, and recovery.',
  }),
  morale: Object.freeze({
    key: 'morale',
    min: 0,
    max: 1,
    baseline: 0.5,
    polarity: 'positive',
    description: 'Outlook/encouragement responding to progress, milestones, setbacks, and social support.',
  }),
  frustration: Object.freeze({
    key: 'frustration',
    min: 0,
    max: 1,
    baseline: 0,
    polarity: 'strain',
    description: 'Accumulated friction from failures, stalls, or unproductive inactivity; decays and recovers.',
  }),
  focus: Object.freeze({
    key: 'focus',
    min: 0,
    max: 1,
    baseline: 0.5,
    polarity: 'positive',
    description: 'Attentional steadiness shaped by discoveries, recovery, deadlines, fatigue, and inactivity.',
  }),
  mentalFatigue: Object.freeze({
    key: 'mentalFatigue',
    min: 0,
    max: 1,
    baseline: 0,
    polarity: 'strain',
    description: 'Cognitive load accumulated over sustained effort, urgency, and setbacks; relieved by recovery.',
  }),
  perceivedUrgency: Object.freeze({
    key: 'perceivedUrgency',
    min: 0,
    max: 1,
    baseline: 0,
    polarity: 'strain',
    description: 'Deadline pressure scaled by remaining ticks relative to the agent sensitivity horizon.',
  }),
  goalCommitment: Object.freeze({
    key: 'goalCommitment',
    min: 0,
    max: 1,
    baseline: 0.5,
    polarity: 'positive',
    description: 'Persistence toward the active objective; protected from irreversible collapse by soft floors.',
  }),
})

export const DEFAULT_INTERNAL_STATE_VALUES: InternalStateValues = Object.freeze({
  confidence: 0.5,
  morale: 0.5,
  frustration: 0,
  focus: 0.5,
  mentalFatigue: 0,
  perceivedUrgency: 0,
  goalCommitment: 0.5,
})

export const INTERNAL_STATE_EVENT_KINDS = [
  'success',
  'discovery',
  'failure',
  'inactivity',
  'deadline',
  'recovery',
] as const
export type InternalStateEventKind = (typeof INTERNAL_STATE_EVENT_KINDS)[number]

export const INTERNAL_STATE_CAUSE_KINDS = [
  'success',
  'discovery',
  'failure',
  'inactivity',
  'deadline',
  'recovery',
  'decay',
  'reset',
] as const
export type InternalStateCauseKind = (typeof INTERNAL_STATE_CAUSE_KINDS)[number]

export const INTERNAL_STATE_SOURCES = [
  'self',
  'observation',
  'objective',
  'social',
  'timer',
] as const
export type InternalStateEventSource = (typeof INTERNAL_STATE_SOURCES)[number]

export const RECOVERY_KINDS = ['rest', 'relief', 'replan', 'socialSupport'] as const
export type RecoveryKind = (typeof RECOVERY_KINDS)[number]

export const INTERNAL_STATE_BANDS = ['low', 'neutral', 'elevated', 'high'] as const
export type InternalStateBand = (typeof INTERNAL_STATE_BANDS)[number]

export const INTERNAL_STATE_SIGNAL_KINDS = [
  'stateShift',
  'thresholdCrossed',
  'thresholdCleared',
  'recoveryStarted',
  'setbackStreak',
  'deadlineEscalation',
  'cooldownActivated',
  'stateReset',
] as const
export type InternalStateSignalKind = (typeof INTERNAL_STATE_SIGNAL_KINDS)[number]

export const INTERNAL_STATE_SIGNAL_SEVERITIES = ['info', 'notable', 'warning'] as const
export type InternalStateSignalSeverity = (typeof INTERNAL_STATE_SIGNAL_SEVERITIES)[number]

export const INTERNAL_STATE_SIGNAL_DIRECTIONS = ['up', 'down', 'neutral'] as const
export type InternalStateSignalDirection = (typeof INTERNAL_STATE_SIGNAL_DIRECTIONS)[number]

export const INTERNAL_STATE_LIMITS = Object.freeze({
  maxSignalHistory: 256,
  maxPendingSignals: 256,
  maxRecentEventIds: 256,
  maxEventIdLength: 128,
  maxDetailLength: 200,
  maxSummaryLength: 160,
  maxTick: 2_147_483_647,
  maxDecisionContribution: 0.5,
  maxContextEffect: 0.5,
  maxStepDelta: 0.5,
  maxHalfLifeTicks: 100_000,
  maxCooldownTicks: 10_000,
  maxDeadlineHorizonTicks: 100_000,
  maxStreakCount: 100_000,
  maxInactivityTicks: 10_000,
})

export interface InternalStateEventBase {
  /** Unique non-empty identifier used for attribution and idempotent duplicate suppression. */
  readonly eventId: string
  /** Non-negative simulation tick; must be monotonically non-decreasing relative to runtime clock. */
  readonly tick: number
  /** Attribution source for reporting and auditing. */
  readonly source: InternalStateEventSource
  /** Optional content action ID linked to this event. */
  readonly actionId?: string | null | undefined
  /** Optional subject identifier (e.g. `object:*`, `agent:*`, or objective ID). */
  readonly subjectId?: string | null | undefined
  /** Optional positive V1 event sequence number if tied to an emitted core event. */
  readonly eventSequence?: number | null | undefined
  /** Optional short inert diagnostic note (truncated/validated to `<= 200` chars). */
  readonly detail?: string | undefined
}

export interface SuccessStateEvent extends InternalStateEventBase {
  readonly kind: 'success'
  /** Normalized strength of the observed success in `[0, 1]`. */
  readonly magnitude: number
  readonly isMilestone?: boolean | undefined
  readonly isCooperative?: boolean | undefined
}

export interface DiscoveryStateEvent extends InternalStateEventBase {
  readonly kind: 'discovery'
  /** Normalized discovery weight in `[0, 1]`. */
  readonly magnitude: number
  /** Optional novelty factor in `[0, 1]` (defaults to `1`). */
  readonly novelty?: number | undefined
}

export interface FailureStateEvent extends InternalStateEventBase {
  readonly kind: 'failure'
  /** Normalized setback intensity in `[0, 1]`. */
  readonly magnitude: number
  readonly reason?: string | undefined
}

export interface InactivityStateEvent extends InternalStateEventBase {
  readonly kind: 'inactivity'
  /** Positive integer count of idle/unproductive ticks observed (`1..10_000`). */
  readonly elapsedTicks: number
  /** When `true`, passive rest/pacing is treated gently instead of causing idle friction. */
  readonly intentional?: boolean | undefined
}

export interface DeadlineStateEvent extends InternalStateEventBase {
  /** Non-negative ticks remaining until the observed deadline (`0` = due now). */
  readonly kind: 'deadline'
  readonly remainingTicks: number
  /** Optional total deadline window in ticks used when calibrating proximity. */
  readonly totalWindowTicks?: number | undefined
  /** Set `true` when the deadline has been satisfied or cancelled to release pressure. */
  readonly cleared?: boolean | undefined
}

export interface RecoveryStateEvent extends InternalStateEventBase {
  readonly kind: 'recovery'
  readonly recoveryKind: RecoveryKind
  /** Normalized recovery strength in `[0, 1]`. */
  readonly magnitude: number
}

export type InternalStateEvent =
  | SuccessStateEvent
  | DiscoveryStateEvent
  | FailureStateEvent
  | InactivityStateEvent
  | DeadlineStateEvent
  | RecoveryStateEvent

export interface InternalStateDecayHalfLives {
  readonly confidence: number
  readonly morale: number
  readonly frustration: number
  readonly focus: number
  readonly mentalFatigue: number
  readonly perceivedUrgency: number
  readonly goalCommitment: number
}

export interface InternalStateBandThresholds {
  readonly lowEnter: number
  readonly lowExit: number
  readonly elevatedEnter: number
  readonly elevatedExit: number
  readonly highEnter: number
  readonly highExit: number
}

export interface InternalStateCooldownConfig {
  readonly failureBurstWindowTicks: number
  readonly failureBurstDampingStep: number
  readonly failureMinMultiplier: number
  readonly recoveryCooldownTicks: number
  readonly recoveryMinEffectiveness: number
  readonly signalCooldownTicks: number
}

export interface InternalStateSoftFloors {
  readonly confidence: number
  readonly morale: number
  readonly focus: number
  readonly goalCommitment: number
  readonly maxOrganicFrustration: number
  readonly maxOrganicFatigue: number
  readonly maxInactivityFrustration: number
}

export interface InternalStateConfig {
  readonly maxStepDelta: number
  readonly decayHalfLives: InternalStateDecayHalfLives
  readonly cooldowns: InternalStateCooldownConfig
  readonly softFloors: InternalStateSoftFloors
  readonly deadlineHorizonTicks: number
  readonly minSignalDelta: number
  readonly maxSignalHistory: number
  readonly maxPendingSignals: number
  readonly maxRecentEventIds: number
  readonly maxDecisionContribution: number
  readonly maxContextEffect: number
  readonly personalitySensitivityScale: number
  readonly bands: Readonly<Record<InternalStateKey, InternalStateBandThresholds>>
}

export type InternalStateConfigOverrides = {
  readonly maxStepDelta?: number | undefined
  readonly decayHalfLives?: Readonly<Partial<InternalStateDecayHalfLives>> | undefined
  readonly cooldowns?: Readonly<Partial<InternalStateCooldownConfig>> | undefined
  readonly softFloors?: Readonly<Partial<InternalStateSoftFloors>> | undefined
  readonly deadlineHorizonTicks?: number | undefined
  readonly minSignalDelta?: number | undefined
  readonly maxSignalHistory?: number | undefined
  readonly maxPendingSignals?: number | undefined
  readonly maxRecentEventIds?: number | undefined
  readonly maxDecisionContribution?: number | undefined
  readonly maxContextEffect?: number | undefined
  readonly personalitySensitivityScale?: number | undefined
  readonly bands?: Readonly<Partial<Record<InternalStateKey, Readonly<Partial<InternalStateBandThresholds>>>>> | undefined
}

/**
 * Bounded, strictly positive personality multipliers derived from a frozen `DimensionVector`.
 * No trait profile can invert event polarity or permanently disable recovery.
 */
export interface PersonalitySensitivity {
  readonly failureImpact: number
  readonly frustrationGain: number
  readonly frustrationDecay: number
  readonly successGain: number
  readonly discoveryGain: number
  readonly inactivityFriction: number
  readonly deadlineSensitivity: number
  readonly fatigueBuildup: number
  readonly recoveryGain: number
  readonly socialSupportGain: number
  readonly commitmentResilience: number
  readonly replanRelief: number
  readonly focusRetention: number
}

export interface InternalStateCooldowns {
  readonly failureBurstUntilTick: number
  readonly failureBurstCount: number
  readonly recoveryReadyAtTick: number
  readonly recoveryRepeatCount: number
  readonly signalReadyAtTick: Readonly<Partial<Record<string, number>>>
}

export interface InternalStateDeadlineState {
  readonly targetTick: number | null
  readonly totalWindowTicks: number | null
  readonly subjectId: string | null
  readonly lastObservedTick: number | null
}

export interface InternalStateStreaks {
  readonly consecutiveSuccesses: number
  readonly consecutiveFailures: number
  readonly consecutiveDiscoveries: number
  readonly peakFailureStreak: number
  readonly peakSuccessStreak: number
}

export interface InternalStateStats {
  readonly minValues: InternalStateValues
  readonly maxValues: InternalStateValues
  readonly totalTransitions: number
  readonly totalDecaySteps: number
  readonly totalSignalsEmitted: number
  readonly duplicatesIgnored: number
  readonly cooldownAttenuations: number
  readonly suppressedSignals: number
  readonly causeCounts: Readonly<Record<InternalStateCauseKind, number>>
}

export interface InternalStateSignal {
  readonly runId: RunId
  readonly agentId: AgentId
  readonly sequence: number
  readonly tick: number
  readonly kind: InternalStateSignalKind
  readonly state: InternalStateKey
  readonly severity: InternalStateSignalSeverity
  readonly direction: InternalStateSignalDirection
  readonly before: number
  readonly after: number
  readonly delta: number
  readonly band: InternalStateBand
  readonly cause: InternalStateCauseKind
  readonly eventId: string | null
  readonly eventSequence: number | null
  readonly actionId: string | null
  readonly subjectId: string | null
  readonly summary: string
}

export interface InternalStateTransitionResult {
  readonly applied: boolean
  readonly duplicate: boolean
  readonly tick: number
  readonly cause: InternalStateCauseKind
  readonly eventId: string | null
  readonly before: InternalStateValues
  readonly after: InternalStateValues
  readonly deltas: InternalStateValues
  readonly clampedKeys: readonly InternalStateKey[]
  readonly cooldownAttenuated: boolean
  readonly dampingFactor: number
  readonly signals: readonly InternalStateSignal[]
}

export interface InternalStateDecisionContext {
  readonly actionKind: ActionKind
  readonly actionId?: string | undefined
  readonly targetKind?: string | null | undefined
  readonly hasActiveDeadline?: boolean | undefined
  readonly energy?: number | undefined
  readonly consecutiveFailures?: number | undefined
  readonly isContinuing?: boolean | undefined
  readonly isCooperative?: boolean | undefined
  readonly maxContribution?: number | undefined
}

export interface InternalStateDecisionContribution {
  readonly kind: 'internalStateDecisionContribution'
  readonly actionKind: ActionKind
  readonly actionId: string | null
  readonly rawTotal: number
  readonly total: number
  readonly clamped: boolean
  readonly maxContribution: number
  readonly terms: InternalStateValues
  readonly dominantState: InternalStateKey | null
  readonly rationale: string
}

export interface CandidateActionContext {
  readonly actionId: string
  readonly context: InternalStateDecisionContext
}

export interface InternalStateRuntime {
  readonly kind: 'internalStates'
  readonly version: typeof INTERNAL_STATE_VERSION
  readonly runId: RunId
  readonly agentId: AgentId
  readonly characterId: string | null
  readonly config: InternalStateConfig
  readonly dimensions: DimensionVector
  readonly sensitivity: PersonalitySensitivity
  readonly values: InternalStateValues
  readonly bands: Readonly<Record<InternalStateKey, InternalStateBand>>
  readonly cooldowns: InternalStateCooldowns
  readonly deadline: InternalStateDeadlineState
  readonly streaks: InternalStateStreaks
  readonly stats: InternalStateStats
  readonly lastUpdateTick: number
  readonly recentEventIds: readonly string[]
  readonly signalSequence: number
  readonly signalHistory: readonly InternalStateSignal[]
  readonly pendingSignals: readonly InternalStateSignal[]
}

export interface InternalStateSnapshot {
  readonly kind: 'internalStatesSnapshot'
  readonly version: typeof INTERNAL_STATE_VERSION
  readonly runId: RunId
  readonly agentId: AgentId
  readonly characterId: string | null
  readonly tick: number
  readonly values: InternalStateValues
  readonly baselines: InternalStateValues
  readonly baselineDeltas: InternalStateValues
  readonly bands: Readonly<Record<InternalStateKey, InternalStateBand>>
  readonly temporaryState: TemporaryState
  readonly transientState: TransientState
  readonly cooldowns: InternalStateCooldowns
  readonly deadline: InternalStateDeadlineState
  readonly streaks: InternalStateStreaks
  readonly stats: InternalStateStats
  readonly signalSequence: number
  readonly pendingSignalCount: number
  readonly signalHistory: readonly InternalStateSignal[]
}

export interface InternalStateReport {
  readonly kind: 'internalStateReport'
  readonly version: typeof INTERNAL_STATE_VERSION
  readonly runId: RunId
  readonly agentId: AgentId
  readonly characterId: string | null
  readonly tick: number
  readonly values: InternalStateValues
  readonly baselineDeltas: InternalStateValues
  readonly bands: Readonly<Record<InternalStateKey, InternalStateBand>>
  readonly activeStrains: readonly StrainStateKey[]
  readonly lowReadiness: readonly ReadinessStateKey[]
  readonly cooldownRemaining: {
    readonly failureBurstTicks: number
    readonly recoveryTicks: number
  }
  readonly deadlineRemainingTicks: number | null
  readonly streaks: InternalStateStreaks
  readonly stats: InternalStateStats
  readonly recentSignals: readonly InternalStateSignal[]
  readonly featureChanges: readonly Extract<FeatureChange, { type: 'stateChanged' }>[]
}

export interface SerializedInternalStates {
  readonly kind: 'serializedInternalStates'
  readonly version: typeof INTERNAL_STATE_VERSION
  readonly runId: RunId
  readonly agentId: AgentId
  readonly characterId: string | null
  readonly config: InternalStateConfig
  readonly dimensions: DimensionVector
  readonly values: InternalStateValues
  readonly bands: Readonly<Record<InternalStateKey, InternalStateBand>>
  readonly cooldowns: InternalStateCooldowns
  readonly deadline: InternalStateDeadlineState
  readonly streaks: InternalStateStreaks
  readonly stats: InternalStateStats
  readonly lastUpdateTick: number
  readonly recentEventIds: readonly string[]
  readonly signalSequence: number
  readonly signalHistory: readonly InternalStateSignal[]
  readonly pendingSignals: readonly InternalStateSignal[]
}
