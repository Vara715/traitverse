import type { AgentId, FeatureChange, RunId } from '@traitverse/schema/index'
import { normalizeZero } from '../personality/state'
import { INTERNAL_STATE_KEYS, INTERNAL_STATE_LIMITS, INTERNAL_STATE_RANGES } from './types'
import type {
  InternalStateBand,
  InternalStateBandThresholds,
  InternalStateCauseKind,
  InternalStateConfig,
  InternalStateKey,
  InternalStateSignal,
  InternalStateSignalDirection,
  InternalStateSignalKind,
  InternalStateSignalSeverity,
  InternalStateValues,
} from './types'

const STATE_LABELS: Readonly<Record<InternalStateKey, string>> = Object.freeze({
  confidence: 'confidence',
  morale: 'morale',
  frustration: 'frustration',
  focus: 'focus',
  mentalFatigue: 'mental fatigue',
  perceivedUrgency: 'perceived urgency',
  goalCommitment: 'goal commitment',
})

function trimSummary(text: string): string {
  const cleaned = text.trim()
  return cleaned.length <= INTERNAL_STATE_LIMITS.maxSummaryLength
    ? cleaned
    : cleaned.slice(0, INTERNAL_STATE_LIMITS.maxSummaryLength)
}

function directionOf(delta: number): InternalStateSignalDirection {
  if (delta > 0) return 'up'
  if (delta < 0) return 'down'
  return 'neutral'
}

/**
 * Evaluate the semantic band for one state using hysteresis when a previous band is supplied.
 * Prevents signal chatter when a value oscillates slightly across a boundary.
 */
export function classifyBand(
  key: InternalStateKey,
  value: number,
  thresholds: InternalStateBandThresholds,
  previousBand?: InternalStateBand | undefined,
): InternalStateBand {
  const polarity = INTERNAL_STATE_RANGES[key].polarity
  if (polarity === 'strain') {
    if (previousBand === 'high') {
      if (value >= thresholds.highExit) return 'high'
      if (value >= thresholds.elevatedExit) return 'elevated'
      return 'neutral'
    }
    if (previousBand === 'elevated') {
      if (value >= thresholds.highEnter) return 'high'
      if (value >= thresholds.elevatedExit) return 'elevated'
      return 'neutral'
    }
    if (value >= thresholds.highEnter) return 'high'
    if (value >= thresholds.elevatedEnter) return 'elevated'
    return 'neutral'
  }

  // Positive readiness states: low, neutral, elevated, high.
  if (previousBand === 'low') {
    if (value <= thresholds.lowExit) return 'low'
    if (value >= thresholds.highEnter) return 'high'
    if (value >= thresholds.elevatedEnter) return 'elevated'
    return 'neutral'
  }
  if (previousBand === 'high') {
    if (value >= thresholds.highExit) return 'high'
    if (value >= thresholds.elevatedExit) return 'elevated'
    if (value <= thresholds.lowEnter) return 'low'
    return 'neutral'
  }
  if (previousBand === 'elevated') {
    if (value >= thresholds.highEnter) return 'high'
    if (value >= thresholds.elevatedExit) return 'elevated'
    if (value <= thresholds.lowEnter) return 'low'
    return 'neutral'
  }
  if (value <= thresholds.lowEnter) return 'low'
  if (value >= thresholds.highEnter) return 'high'
  if (value >= thresholds.elevatedEnter) return 'elevated'
  return 'neutral'
}

export function classifyAllBands(
  values: InternalStateValues,
  config: InternalStateConfig,
  previous?: Readonly<Record<InternalStateKey, InternalStateBand>> | undefined,
): Readonly<Record<InternalStateKey, InternalStateBand>> {
  const result = {} as Record<InternalStateKey, InternalStateBand>
  for (const key of INTERNAL_STATE_KEYS) {
    result[key] = classifyBand(key, values[key], config.bands[key], previous?.[key])
  }
  return Object.freeze(result)
}

function bandSeverity(key: InternalStateKey, band: InternalStateBand): InternalStateSignalSeverity {
  if (INTERNAL_STATE_RANGES[key].polarity === 'strain') {
    if (band === 'high') return 'warning'
    if (band === 'elevated') return 'notable'
    return 'info'
  }
  if (band === 'low') return 'warning'
  if (band === 'high') return 'notable'
  return 'info'
}

function isWorseBand(key: InternalStateKey, next: InternalStateBand, prev: InternalStateBand): boolean {
  if (INTERNAL_STATE_RANGES[key].polarity === 'strain') {
    const rank: Readonly<Record<InternalStateBand, number>> = { low: 0, neutral: 0, elevated: 1, high: 2 }
    return rank[next] > rank[prev]
  }
  const rank: Readonly<Record<InternalStateBand, number>> = { low: 2, neutral: 0, elevated: 0, high: 0 }
  return rank[next] > rank[prev]
}

function isRecoveryShift(key: InternalStateKey, before: number, after: number): boolean {
  if (INTERNAL_STATE_RANGES[key].polarity === 'strain') {
    return before >= 0.42 && after < before
  }
  return before <= 0.36 && after > before
}

function formatSignalSummary(
  kind: InternalStateSignalKind,
  key: InternalStateKey,
  band: InternalStateBand,
  cause: InternalStateCauseKind,
  delta: number,
  after: number,
): string {
  const label = STATE_LABELS[key]
  const pct = `${Math.round(after * 100)}%`
  const sign = delta > 0 ? `+${Math.round(delta * 100)}` : `${Math.round(delta * 100)}`
  switch (kind) {
    case 'thresholdCrossed':
      return trimSummary(`${label} entered ${band} band (${pct}) after ${cause}`)
    case 'thresholdCleared':
      return trimSummary(`${label} returned to ${band} band (${pct}) after ${cause}`)
    case 'recoveryStarted':
      return trimSummary(`${label} recovering (${sign} pts to ${pct}) via ${cause}`)
    case 'deadlineEscalation':
      return trimSummary(`deadline pressure raised ${label} to ${band} (${pct})`)
    case 'setbackStreak':
      return trimSummary(`repeated setbacks elevated ${label} (${pct})`)
    case 'cooldownActivated':
      return trimSummary(`damping cooldown engaged after ${cause} on ${label}`)
    case 'stateReset':
      return trimSummary(`${label} reset to baseline (${pct})`)
    case 'stateShift':
      return trimSummary(`${label} shifted ${sign} pts to ${pct} (${cause})`)
  }
}

export interface SignalGenerationInput {
  readonly runId: RunId
  readonly agentId: AgentId
  readonly tick: number
  readonly cause: InternalStateCauseKind
  readonly eventId: string | null
  readonly eventSequence: number | null
  readonly actionId: string | null
  readonly subjectId: string | null
  readonly before: InternalStateValues
  readonly after: InternalStateValues
  readonly previousBands: Readonly<Record<InternalStateKey, InternalStateBand>>
  readonly nextBands: Readonly<Record<InternalStateKey, InternalStateBand>>
  readonly previousSequence: number
  readonly signalReadyAtTick: Readonly<Partial<Record<string, number>>>
  readonly config: InternalStateConfig
  readonly consecutiveFailures: number
  readonly previousConsecutiveFailures: number
  readonly cooldownActivated: boolean
  readonly hasActiveDeadline?: boolean | undefined
  readonly resetRequested?: boolean | undefined
}

export interface SignalGenerationResult {
  readonly signals: readonly InternalStateSignal[]
  readonly nextSequence: number
  readonly nextSignalReadyAtTick: Readonly<Partial<Record<string, number>>>
  readonly suppressedCount: number
}

/**
 * Emit meaningful, cooldown-gated state-change signals for presentation and reporting.
 * Threshold crossings, recovery onset, deadline escalations, setback streaks, cooldown
 * activations, and resets bypass the routine `stateShift` cooldown.
 */
export function generateInternalStateSignals(input: SignalGenerationInput): SignalGenerationResult {
  const signals: InternalStateSignal[] = []
  const readyAt: Partial<Record<string, number>> = { ...input.signalReadyAtTick }
  let seq = input.previousSequence
  let suppressedCount = 0

  const emit = (
    key: InternalStateKey,
    kind: InternalStateSignalKind,
    severity: InternalStateSignalSeverity,
    summaryOverride?: string,
  ) => {
    const before = input.before[key]
    const after = input.after[key]
    const delta = normalizeZero(after - before)
    seq += 1
    signals.push(
      Object.freeze({
        runId: input.runId,
        agentId: input.agentId,
        sequence: seq,
        tick: input.tick,
        kind,
        state: key,
        severity,
        direction: kind === 'stateReset' ? 'neutral' : directionOf(delta),
        before,
        after,
        delta,
        band: input.nextBands[key],
        cause: input.cause,
        eventId: input.eventId,
        eventSequence: input.eventSequence,
        actionId: input.actionId,
        subjectId: input.subjectId,
        summary: trimSummary(summaryOverride ?? formatSignalSummary(kind, key, input.nextBands[key], input.cause, delta, after)),
      }),
    )
  }

  if (input.resetRequested) {
    for (const key of INTERNAL_STATE_KEYS) {
      emit(key, 'stateReset', 'info')
    }
    return Object.freeze({
      signals: Object.freeze(signals),
      nextSequence: seq,
      nextSignalReadyAtTick: Object.freeze({}),
      suppressedCount: 0,
    })
  }

  for (const key of INTERNAL_STATE_KEYS) {
    const before = input.before[key]
    const after = input.after[key]
    const delta = normalizeZero(after - before)
    const absDelta = Math.abs(delta)
    const prevBand = input.previousBands[key]
    const nextBand = input.nextBands[key]

    let emittedStructural = false

    if (nextBand !== prevBand) {
      if (
        key === 'perceivedUrgency' &&
        (input.cause === 'deadline' || (input.cause === 'decay' && input.hasActiveDeadline)) &&
        isWorseBand(key, nextBand, prevBand)
      ) {
        emit(key, 'deadlineEscalation', nextBand === 'high' ? 'warning' : 'notable')
        emittedStructural = true
      } else if (isWorseBand(key, nextBand, prevBand)) {
        emit(key, 'thresholdCrossed', bandSeverity(key, nextBand))
        emittedStructural = true
      } else if (nextBand === 'neutral' && (prevBand === 'low' || prevBand === 'high' || prevBand === 'elevated')) {
        emit(key, 'thresholdCleared', 'info')
        emittedStructural = true
      } else if (prevBand === 'high' && nextBand === 'elevated') {
        emit(key, 'thresholdCleared', 'info')
        emittedStructural = true
      } else {
        emit(key, 'thresholdCrossed', bandSeverity(key, nextBand))
        emittedStructural = true
      }
    }

    if (
      !emittedStructural &&
      input.cause === 'recovery' &&
      absDelta >= input.config.minSignalDelta &&
      isRecoveryShift(key, before, after)
    ) {
      emit(key, 'recoveryStarted', 'info')
      emittedStructural = true
    }

    if (!emittedStructural && absDelta >= input.config.minSignalDelta) {
      const gateKey = `${key}:stateShift`
      const readyTick = readyAt[gateKey] ?? 0
      if (input.tick >= readyTick) {
        emit(key, 'stateShift', absDelta >= input.config.maxStepDelta * 0.65 ? 'notable' : 'info')
        readyAt[gateKey] = input.tick + input.config.cooldowns.signalCooldownTicks
      } else {
        suppressedCount += 1
      }
    }
  }

  // Emit setback streak milestones (2, 3, 5, 8...) when failures accumulate consecutively.
  if (
    input.cause === 'failure' &&
    input.consecutiveFailures > input.previousConsecutiveFailures &&
    (input.consecutiveFailures === 2 ||
      input.consecutiveFailures === 3 ||
      input.consecutiveFailures === 5 ||
      (input.consecutiveFailures >= 8 && input.consecutiveFailures % 4 === 0))
  ) {
    emit(
      'frustration',
      'setbackStreak',
      input.consecutiveFailures >= 5 ? 'warning' : 'notable',
      `setback streak reached ${input.consecutiveFailures} failures; frustration at ${Math.round(input.after.frustration * 100)}%`,
    )
  }

  if (input.cooldownActivated) {
    const cooldownKey: InternalStateKey = input.cause === 'recovery' ? 'mentalFatigue' : 'frustration'
    const gateKey = `${cooldownKey}:cooldownActivated`
    const readyTick = readyAt[gateKey] ?? 0
    if (input.tick >= readyTick) {
      emit(cooldownKey, 'cooldownActivated', 'info')
      readyAt[gateKey] = input.tick + Math.max(1, input.config.cooldowns.signalCooldownTicks)
    } else {
      suppressedCount += 1
    }
  }

  // Prune expired cooldown gate keys so serialized state remains tightly bounded.
  const prunedReadyAt: Partial<Record<string, number>> = {}
  for (const key of Object.keys(readyAt).sort()) {
    const value = readyAt[key]
    if (value !== undefined && value > input.tick) {
      prunedReadyAt[key] = value
    }
  }

  return Object.freeze({
    signals: Object.freeze(signals),
    nextSequence: seq,
    nextSignalReadyAtTick: Object.freeze(prunedReadyAt),
    suppressedCount,
  })
}

/**
 * Map a signal onto the existing V3 wire `FeatureChange` union when the state key has a
 * corresponding field in `@traitverse/schema`'s six-field `TransientState`.
 * Returns `null` for `mentalFatigue`, `perceivedUrgency`, and non-value reset metadata.
 */
export function toFeatureStateChange(
  signal: InternalStateSignal,
): Extract<FeatureChange, { type: 'stateChanged' }> | null {
  if (signal.kind === 'cooldownActivated' || signal.kind === 'setbackStreak') return null
  switch (signal.state) {
    case 'confidence':
    case 'morale':
    case 'frustration':
    case 'focus':
      return Object.freeze({
        type: 'stateChanged',
        state: signal.state,
        before: signal.before,
        after: signal.after,
      })
    case 'goalCommitment':
      return Object.freeze({
        type: 'stateChanged',
        state: 'commitment',
        before: signal.before,
        after: signal.after,
      })
    case 'mentalFatigue':
    case 'perceivedUrgency':
      return null
  }
}
