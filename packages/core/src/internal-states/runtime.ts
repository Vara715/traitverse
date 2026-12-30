import type { AgentId, FeatureChange, RunId, TransientState } from '@traitverse/schema/index'
import { assertUnit, normalizeZero } from '../personality/state'
import { PERSONALITY_DIMENSIONS } from '../personality/types'
import type { DimensionVector, PersonalityDimension, TemporaryState } from '../personality/types'
import {
  assertNonNegativeInt,
  assertPositiveInt,
  createInternalStateValues,
  normalizeDimensions,
  resolveInternalStateConfig,
  resolvePersonalitySensitivity,
} from './config'
import {
  classifyAllBands,
  generateInternalStateSignals,
  toFeatureStateChange,
} from './signals'
import {
  computeDecayStep,
  computeEventTransition,
  computeStateDeltas,
  freezeValues,
  validateInternalStateEvent,
} from './transitions'
import {
  DEFAULT_INTERNAL_STATE_VALUES,
  INTERNAL_STATE_BANDS,
  INTERNAL_STATE_CAUSE_KINDS,
  INTERNAL_STATE_KEYS,
  INTERNAL_STATE_LIMITS,
  INTERNAL_STATE_SIGNAL_DIRECTIONS,
  INTERNAL_STATE_SIGNAL_KINDS,
  INTERNAL_STATE_SIGNAL_SEVERITIES,
  INTERNAL_STATE_VERSION,
  READINESS_STATE_KEYS,
  STRAIN_STATE_KEYS,
} from './types'
import type {
  InternalStateBand,
  InternalStateCauseKind,
  InternalStateConfig,
  InternalStateConfigOverrides,
  InternalStateCooldowns,
  InternalStateDeadlineState,
  InternalStateEvent,
  InternalStateKey,
  InternalStateReport,
  InternalStateRuntime,
  InternalStateSignal,
  InternalStateSnapshot,
  InternalStateStats,
  InternalStateStreaks,
  InternalStateTransitionResult,
  InternalStateValues,
  ReadinessStateKey,
  SerializedInternalStates,
  StrainStateKey,
} from './types'

const RUN_ID_PATTERN = /^run:[a-zA-Z0-9_-]{1,64}$/
const AGENT_ID_PATTERN = /^agent:[a-z][a-z0-9_-]{0,47}$/
const SIGNAL_GATE_KEY_PATTERN = /^(?:confidence|morale|frustration|focus|mentalFatigue|perceivedUrgency|goalCommitment):(?:stateShift|cooldownActivated)$/
const BAND_SET = new Set<string>(INTERNAL_STATE_BANDS)
const CAUSE_SET = new Set<string>(INTERNAL_STATE_CAUSE_KINDS)
const KEY_SET = new Set<string>(INTERNAL_STATE_KEYS)
const SIGNAL_KIND_SET = new Set<string>(INTERNAL_STATE_SIGNAL_KINDS)
const SEVERITY_SET = new Set<string>(INTERNAL_STATE_SIGNAL_SEVERITIES)
const DIRECTION_SET = new Set<string>(INTERNAL_STATE_SIGNAL_DIRECTIONS)

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function assertExactKeys(obj: Record<string, unknown>, allowed: readonly string[], label: string): void {
  const allowedSet = new Set(allowed)
  for (const key of Object.keys(obj)) {
    if (!allowedSet.has(key)) {
      throw new Error(`Unexpected key "${key}" in ${label}`)
    }
  }
  for (const key of allowed) {
    if (!Object.hasOwn(obj, key)) {
      throw new Error(`Missing required key "${key}" in ${label}`)
    }
  }
}

function assertRunId(value: unknown, label: string): RunId {
  if (typeof value !== 'string' || !RUN_ID_PATTERN.test(value)) {
    throw new RangeError(`${label} must match run:<id>`)
  }
  return value as RunId
}

function assertAgentId(value: unknown, label: string): AgentId {
  if (typeof value !== 'string' || !AGENT_ID_PATTERN.test(value)) {
    throw new RangeError(`${label} must match agent:<templateId>`)
  }
  return value as AgentId
}

function emptyCauseCounts(): Readonly<Record<InternalStateCauseKind, number>> {
  return Object.freeze({
    success: 0,
    discovery: 0,
    failure: 0,
    inactivity: 0,
    deadline: 0,
    recovery: 0,
    decay: 0,
    reset: 0,
  })
}

function initialCooldowns(): InternalStateCooldowns {
  return Object.freeze({
    failureBurstUntilTick: 0,
    failureBurstCount: 0,
    recoveryReadyAtTick: 0,
    recoveryRepeatCount: 0,
    signalReadyAtTick: Object.freeze({}),
  })
}

function initialDeadline(): InternalStateDeadlineState {
  return Object.freeze({
    targetTick: null,
    totalWindowTicks: null,
    subjectId: null,
    lastObservedTick: null,
  })
}

function initialStreaks(): InternalStateStreaks {
  return Object.freeze({
    consecutiveSuccesses: 0,
    consecutiveFailures: 0,
    consecutiveDiscoveries: 0,
    peakFailureStreak: 0,
    peakSuccessStreak: 0,
  })
}

function initialStats(values: InternalStateValues): InternalStateStats {
  return Object.freeze({
    minValues: values,
    maxValues: values,
    totalTransitions: 0,
    totalDecaySteps: 0,
    totalSignalsEmitted: 0,
    duplicatesIgnored: 0,
    cooldownAttenuations: 0,
    suppressedSignals: 0,
    causeCounts: emptyCauseCounts(),
  })
}

function updateMinMax(
  stats: InternalStateStats,
  values: InternalStateValues,
): { readonly minValues: InternalStateValues; readonly maxValues: InternalStateValues } {
  const minNext = {} as Record<InternalStateKey, number>
  const maxNext = {} as Record<InternalStateKey, number>
  for (const key of INTERNAL_STATE_KEYS) {
    minNext[key] = Math.min(stats.minValues[key], values[key])
    maxNext[key] = Math.max(stats.maxValues[key], values[key])
  }
  return {
    minValues: freezeValues(minNext),
    maxValues: freezeValues(maxNext),
  }
}

function appendBounded<T>(existing: readonly T[], added: readonly T[], max: number): readonly T[] {
  if (added.length === 0) return existing
  const merged = existing.concat(added)
  return Object.freeze(merged.length > max ? merged.slice(merged.length - max) : merged)
}

export interface CreateInternalStateRuntimeInput {
  readonly runId: RunId
  readonly agentId: AgentId
  readonly dimensions?: Readonly<Partial<DimensionVector>> | undefined
  readonly characterId?: string | null | undefined
  readonly initialValues?: Readonly<Partial<InternalStateValues>> | undefined
  readonly config?: InternalStateConfigOverrides | undefined
}

/**
 * Create a fresh, isolated transient internal-state runtime for one simulation run and agent.
 * Never mutates input dimensions, initial values, or configuration objects.
 */
export function createInternalStateRuntime(
  input: CreateInternalStateRuntimeInput,
): InternalStateRuntime {
  const runId = assertRunId(input.runId, 'runId')
  const agentId = assertAgentId(input.agentId, 'agentId')
  let characterId: string | null = null
  if (input.characterId !== undefined && input.characterId !== null) {
    const trimmed = input.characterId.trim()
    if (trimmed.length > 64) {
      throw new RangeError('characterId must be at most 64 characters')
    }
    characterId = trimmed.length > 0 ? trimmed : null
  }
  const config = resolveInternalStateConfig(input.config)
  const dimensions = normalizeDimensions(input.dimensions)
  const sensitivity = resolvePersonalitySensitivity(dimensions, config.personalitySensitivityScale)
  const values = createInternalStateValues(input.initialValues)
  const bands = classifyAllBands(values, config)

  return Object.freeze({
    kind: 'internalStates',
    version: INTERNAL_STATE_VERSION,
    runId,
    agentId,
    characterId,
    config,
    dimensions,
    sensitivity,
    values,
    bands,
    cooldowns: initialCooldowns(),
    deadline: initialDeadline(),
    streaks: initialStreaks(),
    stats: initialStats(values),
    lastUpdateTick: 0,
    recentEventIds: Object.freeze([]),
    signalSequence: 0,
    signalHistory: Object.freeze([]),
    pendingSignals: Object.freeze([]),
  })
}

/**
 * Reset transient state for a new independent simulation run.
 * Requires a fresh `runId` so stale signals, cooldowns, streaks, and event IDs never leak across runs.
 */
export function resetInternalStateRuntime(
  runtime: InternalStateRuntime,
  newRunId: RunId,
  options?: {
    readonly initialValues?: Readonly<Partial<InternalStateValues>> | undefined
    readonly dimensions?: Readonly<Partial<DimensionVector>> | undefined
    readonly config?: InternalStateConfigOverrides | undefined
    readonly emitResetSignal?: boolean | undefined
  },
): InternalStateRuntime {
  const runId = assertRunId(newRunId, 'newRunId')
  if (runId === runtime.runId) {
    throw new Error('Reset requires a fresh run ID')
  }
  const config = options?.config ? resolveInternalStateConfig(options.config) : runtime.config
  const dimensions = options?.dimensions ? normalizeDimensions(options.dimensions) : runtime.dimensions
  const sensitivity = resolvePersonalitySensitivity(dimensions, config.personalitySensitivityScale)
  const values = createInternalStateValues(options?.initialValues)
  const bands = classifyAllBands(values, config)

  let signalSequence = 0
  let signalHistory: readonly InternalStateSignal[] = Object.freeze([])
  let pendingSignals: readonly InternalStateSignal[] = Object.freeze([])
  let stats = initialStats(values)

  if (options?.emitResetSignal) {
    const generated = generateInternalStateSignals({
      runId,
      agentId: runtime.agentId,
      tick: 0,
      cause: 'reset',
      eventId: null,
      eventSequence: null,
      actionId: null,
      subjectId: null,
      before: runtime.values,
      after: values,
      previousBands: runtime.bands,
      nextBands: bands,
      previousSequence: 0,
      signalReadyAtTick: {},
      config,
      consecutiveFailures: 0,
      previousConsecutiveFailures: runtime.streaks.consecutiveFailures,
      cooldownActivated: false,
      resetRequested: true,
    })
    signalSequence = generated.nextSequence
    signalHistory = appendBounded([], generated.signals, config.maxSignalHistory)
    pendingSignals = appendBounded([], generated.signals, config.maxPendingSignals)
    stats = Object.freeze({
      ...stats,
      totalSignalsEmitted: generated.signals.length,
      causeCounts: Object.freeze({
        ...stats.causeCounts,
        reset: 1,
      }),
    })
  }

  return Object.freeze({
    kind: 'internalStates',
    version: INTERNAL_STATE_VERSION,
    runId,
    agentId: runtime.agentId,
    characterId: runtime.characterId,
    config,
    dimensions,
    sensitivity,
    values,
    bands,
    cooldowns: initialCooldowns(),
    deadline: initialDeadline(),
    streaks: initialStreaks(),
    stats,
    lastUpdateTick: 0,
    recentEventIds: Object.freeze([]),
    signalSequence,
    signalHistory,
    pendingSignals,
  })
}

export interface StepDecayResult {
  readonly runtime: InternalStateRuntime
  readonly result: InternalStateTransitionResult
}

/**
 * Advance passive bounded decay from `runtime.lastUpdateTick` to `tick` without mutating `runtime`.
 */
export function stepInternalStateDecay(
  runtime: InternalStateRuntime,
  tick: number,
): StepDecayResult {
  const safeTick = assertNonNegativeInt(tick, 'tick', INTERNAL_STATE_LIMITS.maxTick)
  const decay = computeDecayStep(
    runtime.values,
    runtime.lastUpdateTick,
    safeTick,
    runtime.sensitivity,
    runtime.config,
    runtime.deadline,
    runtime.cooldowns,
  )

  if (safeTick === runtime.lastUpdateTick) {
    return Object.freeze({
      runtime,
      result: Object.freeze({
        applied: false,
        duplicate: false,
        tick: safeTick,
        cause: 'decay',
        eventId: null,
        before: runtime.values,
        after: runtime.values,
        deltas: computeStateDeltas(runtime.values, runtime.values),
        clampedKeys: Object.freeze([]),
        cooldownAttenuated: false,
        dampingFactor: 1,
        signals: Object.freeze([]),
      }),
    })
  }

  const nextBands = classifyAllBands(decay.values, runtime.config, runtime.bands)
  const generated = generateInternalStateSignals({
    runId: runtime.runId,
    agentId: runtime.agentId,
    tick: safeTick,
    cause: 'decay',
    eventId: null,
    eventSequence: null,
    actionId: null,
    subjectId: runtime.deadline.subjectId,
    before: runtime.values,
    after: decay.values,
    previousBands: runtime.bands,
    nextBands,
    previousSequence: runtime.signalSequence,
    signalReadyAtTick: decay.cooldowns.signalReadyAtTick,
    config: runtime.config,
    consecutiveFailures: runtime.streaks.consecutiveFailures,
    previousConsecutiveFailures: runtime.streaks.consecutiveFailures,
    cooldownActivated: false,
    hasActiveDeadline: decay.deadline.targetTick !== null,
  })

  const minMax = updateMinMax(runtime.stats, decay.values)
  const nextCooldowns: InternalStateCooldowns = Object.freeze({
    ...decay.cooldowns,
    signalReadyAtTick: generated.nextSignalReadyAtTick,
  })
  const nextStats: InternalStateStats = Object.freeze({
    minValues: minMax.minValues,
    maxValues: minMax.maxValues,
    totalTransitions: runtime.stats.totalTransitions,
    totalDecaySteps: runtime.stats.totalDecaySteps + 1,
    totalSignalsEmitted: runtime.stats.totalSignalsEmitted + generated.signals.length,
    duplicatesIgnored: runtime.stats.duplicatesIgnored,
    cooldownAttenuations: runtime.stats.cooldownAttenuations,
    suppressedSignals: runtime.stats.suppressedSignals + generated.suppressedCount,
    causeCounts: Object.freeze({
      ...runtime.stats.causeCounts,
      decay: runtime.stats.causeCounts.decay + 1,
    }),
  })

  const nextRuntime: InternalStateRuntime = Object.freeze({
    ...runtime,
    values: decay.values,
    bands: nextBands,
    cooldowns: nextCooldowns,
    deadline: decay.deadline,
    stats: nextStats,
    lastUpdateTick: safeTick,
    signalSequence: generated.nextSequence,
    signalHistory: appendBounded(runtime.signalHistory, generated.signals, runtime.config.maxSignalHistory),
    pendingSignals: appendBounded(runtime.pendingSignals, generated.signals, runtime.config.maxPendingSignals),
  })

  return Object.freeze({
    runtime: nextRuntime,
    result: Object.freeze({
      applied: decay.changed,
      duplicate: false,
      tick: safeTick,
      cause: 'decay',
      eventId: null,
      before: runtime.values,
      after: decay.values,
      deltas: computeStateDeltas(runtime.values, decay.values),
      clampedKeys: Object.freeze([]),
      cooldownAttenuated: false,
      dampingFactor: 1,
      signals: generated.signals,
    }),
  })
}

export interface ApplyEventResult {
  readonly runtime: InternalStateRuntime
  readonly result: InternalStateTransitionResult
}

/**
 * Apply one attributable simulation event to the runtime, returning a new frozen runtime
 * and detailed transition + signal outcome. Auto-decays elapsed ticks first when `tick > lastUpdateTick`
 * so sparse-event callers and tick-by-tick callers stay consistent.
 */
export function applyInternalStateEvent(
  runtime: InternalStateRuntime,
  event: InternalStateEvent,
): ApplyEventResult {
  const meta = validateInternalStateEvent(event, runtime.lastUpdateTick)

  if (runtime.recentEventIds.includes(meta.eventId)) {
    const nextStats: InternalStateStats = Object.freeze({
      ...runtime.stats,
      duplicatesIgnored: runtime.stats.duplicatesIgnored + 1,
    })
    return Object.freeze({
      runtime: Object.freeze({ ...runtime, stats: nextStats }),
      result: Object.freeze({
        applied: false,
        duplicate: true,
        tick: meta.tick,
        cause: meta.kind,
        eventId: meta.eventId,
        before: runtime.values,
        after: runtime.values,
        deltas: computeStateDeltas(runtime.values, runtime.values),
        clampedKeys: Object.freeze([]),
        cooldownAttenuated: false,
        dampingFactor: 1,
        signals: Object.freeze([]),
      }),
    })
  }

  // First advance passive decay to the event tick when time has elapsed.
  const base = meta.tick > runtime.lastUpdateTick
    ? stepInternalStateDecay(runtime, meta.tick).runtime
    : runtime

  const normalizedEvent: InternalStateEvent = {
    ...event,
    eventId: meta.eventId,
    tick: meta.tick,
    actionId: meta.actionId,
    subjectId: meta.subjectId,
    eventSequence: meta.eventSequence,
    ...(meta.detail !== null ? { detail: meta.detail } : {}),
  }

  const transition = computeEventTransition(
    base.values,
    normalizedEvent,
    base.sensitivity,
    base.config,
    base.cooldowns,
    base.deadline,
    base.streaks,
  )
  const nextBands = classifyAllBands(transition.values, base.config, base.bands)
  const generated = generateInternalStateSignals({
    runId: base.runId,
    agentId: base.agentId,
    tick: meta.tick,
    cause: meta.kind,
    eventId: meta.eventId,
    eventSequence: meta.eventSequence,
    actionId: meta.actionId,
    subjectId: meta.subjectId,
    before: base.values,
    after: transition.values,
    previousBands: base.bands,
    nextBands,
    previousSequence: base.signalSequence,
    signalReadyAtTick: transition.cooldowns.signalReadyAtTick,
    config: base.config,
    consecutiveFailures: transition.streaks.consecutiveFailures,
    previousConsecutiveFailures: base.streaks.consecutiveFailures,
    cooldownActivated: transition.cooldownActivated,
    hasActiveDeadline: transition.deadline.targetTick !== null,
  })

  const minMax = updateMinMax(base.stats, transition.values)
  const nextCooldowns: InternalStateCooldowns = Object.freeze({
    ...transition.cooldowns,
    signalReadyAtTick: generated.nextSignalReadyAtTick,
  })
  const nextStats: InternalStateStats = Object.freeze({
    minValues: minMax.minValues,
    maxValues: minMax.maxValues,
    totalTransitions: base.stats.totalTransitions + 1,
    totalDecaySteps: base.stats.totalDecaySteps,
    totalSignalsEmitted: base.stats.totalSignalsEmitted + generated.signals.length,
    duplicatesIgnored: base.stats.duplicatesIgnored,
    cooldownAttenuations: base.stats.cooldownAttenuations + (transition.cooldownAttenuated ? 1 : 0),
    suppressedSignals: base.stats.suppressedSignals + generated.suppressedCount,
    causeCounts: Object.freeze({
      ...base.stats.causeCounts,
      [meta.kind]: base.stats.causeCounts[meta.kind] + 1,
    }),
  })
  const nextRecentEventIds = appendBounded(base.recentEventIds, [meta.eventId], base.config.maxRecentEventIds)

  const nextRuntime: InternalStateRuntime = Object.freeze({
    ...base,
    values: transition.values,
    bands: nextBands,
    cooldowns: nextCooldowns,
    deadline: transition.deadline,
    streaks: transition.streaks,
    stats: nextStats,
    lastUpdateTick: meta.tick,
    recentEventIds: nextRecentEventIds,
    signalSequence: generated.nextSequence,
    signalHistory: appendBounded(base.signalHistory, generated.signals, base.config.maxSignalHistory),
    pendingSignals: appendBounded(base.pendingSignals, generated.signals, base.config.maxPendingSignals),
  })

  const deltas = computeStateDeltas(base.values, transition.values)
  const applied = INTERNAL_STATE_KEYS.some((key) => deltas[key] !== 0)

  return Object.freeze({
    runtime: nextRuntime,
    result: Object.freeze({
      applied,
      duplicate: false,
      tick: meta.tick,
      cause: meta.kind,
      eventId: meta.eventId,
      before: base.values,
      after: transition.values,
      deltas,
      clampedKeys: transition.clampedKeys,
      cooldownAttenuated: transition.cooldownAttenuated,
      dampingFactor: transition.dampingFactor,
      signals: generated.signals,
    }),
  })
}

/**
 * Drain unread pending signals in emission order, returning a detached runtime with an empty queue.
 * Preserves `signalHistory`, `signalSequence`, and all signal cooldown gates.
 */
export function drainInternalStateSignals(runtime: InternalStateRuntime): {
  readonly runtime: InternalStateRuntime
  readonly signals: readonly InternalStateSignal[]
} {
  if (runtime.pendingSignals.length === 0) {
    return Object.freeze({ runtime, signals: Object.freeze([]) })
  }
  const signals = Object.freeze(runtime.pendingSignals.map((sig) => Object.freeze({ ...sig })))
  const nextRuntime: InternalStateRuntime = Object.freeze({
    ...runtime,
    pendingSignals: Object.freeze([]),
  })
  return Object.freeze({ runtime: nextRuntime, signals })
}

/** Project the seven internal states onto core's existing six-field `TemporaryState`. */
export function toTemporaryState(values: InternalStateValues, energy = 1): TemporaryState {
  return Object.freeze({
    kind: 'temporaryState',
    energy: assertUnit(energy, 'energy'),
    morale: assertUnit(values.morale, 'internalStates.morale'),
    focus: assertUnit(values.focus, 'internalStates.focus'),
    frustration: assertUnit(values.frustration, 'internalStates.frustration'),
    confidence: assertUnit(values.confidence, 'internalStates.confidence'),
    commitment: assertUnit(values.goalCommitment, 'internalStates.goalCommitment'),
  })
}

/** Project the seven internal states onto `@traitverse/schema` V3's six-field `TransientState`. */
export function toTransientState(values: InternalStateValues, energy = 1): TransientState {
  return Object.freeze({
    energy: assertUnit(energy, 'energy'),
    morale: assertUnit(values.morale, 'internalStates.morale'),
    focus: assertUnit(values.focus, 'internalStates.focus'),
    frustration: assertUnit(values.frustration, 'internalStates.frustration'),
    confidence: assertUnit(values.confidence, 'internalStates.confidence'),
    commitment: assertUnit(values.goalCommitment, 'internalStates.goalCommitment'),
  })
}

/** Bridge an existing `TemporaryState` into seven-state values without aliasing physical energy to fatigue. */
export function fromTemporaryState(
  state: Pick<TemporaryState, 'confidence' | 'morale' | 'frustration' | 'focus' | 'commitment'>,
  extras?: { readonly mentalFatigue?: number | undefined; readonly perceivedUrgency?: number | undefined },
): InternalStateValues {
  return createInternalStateValues({
    confidence: state.confidence,
    morale: state.morale,
    frustration: state.frustration,
    focus: state.focus,
    mentalFatigue: extras?.mentalFatigue ?? 0,
    perceivedUrgency: extras?.perceivedUrgency ?? 0,
    goalCommitment: state.commitment,
  })
}

/** Build a detached read-only snapshot suitable for presentation, inspection, and telemetry. */
export function snapshotInternalStates(
  runtime: InternalStateRuntime,
  energy = 1,
): InternalStateSnapshot {
  const baselineDeltas = computeStateDeltas(DEFAULT_INTERNAL_STATE_VALUES, runtime.values)
  return Object.freeze({
    kind: 'internalStatesSnapshot',
    version: runtime.version,
    runId: runtime.runId,
    agentId: runtime.agentId,
    characterId: runtime.characterId,
    tick: runtime.lastUpdateTick,
    values: Object.freeze({ ...runtime.values }),
    baselines: DEFAULT_INTERNAL_STATE_VALUES,
    baselineDeltas,
    bands: Object.freeze({ ...runtime.bands }),
    temporaryState: toTemporaryState(runtime.values, energy),
    transientState: toTransientState(runtime.values, energy),
    cooldowns: Object.freeze({
      ...runtime.cooldowns,
      signalReadyAtTick: Object.freeze({ ...runtime.cooldowns.signalReadyAtTick }),
    }),
    deadline: Object.freeze({ ...runtime.deadline }),
    streaks: Object.freeze({ ...runtime.streaks }),
    stats: Object.freeze({
      ...runtime.stats,
      minValues: Object.freeze({ ...runtime.stats.minValues }),
      maxValues: Object.freeze({ ...runtime.stats.maxValues }),
      causeCounts: Object.freeze({ ...runtime.stats.causeCounts }),
    }),
    signalSequence: runtime.signalSequence,
    pendingSignalCount: runtime.pendingSignals.length,
    signalHistory: Object.freeze(runtime.signalHistory.map((sig) => Object.freeze({ ...sig }))),
  })
}

/** Build a presentation and reporting summary including active strains, cooldowns, and V3 changes. */
export function buildInternalStateReport(
  runtime: InternalStateRuntime,
  atTick = runtime.lastUpdateTick,
): InternalStateReport {
  const safeTick = assertNonNegativeInt(atTick, 'atTick', INTERNAL_STATE_LIMITS.maxTick)
  const activeStrains: StrainStateKey[] = []
  for (const key of STRAIN_STATE_KEYS) {
    if (runtime.bands[key] === 'elevated' || runtime.bands[key] === 'high') {
      activeStrains.push(key)
    }
  }
  const lowReadiness: ReadinessStateKey[] = []
  for (const key of READINESS_STATE_KEYS) {
    if (runtime.bands[key] === 'low') {
      lowReadiness.push(key)
    }
  }
  const featureChanges: Extract<FeatureChange, { type: 'stateChanged' }>[] = []
  for (const sig of runtime.signalHistory) {
    const projected = toFeatureStateChange(sig)
    if (projected) featureChanges.push(projected)
  }

  return Object.freeze({
    kind: 'internalStateReport',
    version: runtime.version,
    runId: runtime.runId,
    agentId: runtime.agentId,
    characterId: runtime.characterId,
    tick: safeTick,
    values: Object.freeze({ ...runtime.values }),
    baselineDeltas: computeStateDeltas(DEFAULT_INTERNAL_STATE_VALUES, runtime.values),
    bands: Object.freeze({ ...runtime.bands }),
    activeStrains: Object.freeze(activeStrains),
    lowReadiness: Object.freeze(lowReadiness),
    cooldownRemaining: Object.freeze({
      failureBurstTicks: runtime.cooldowns.failureBurstCount > 0
        ? Math.max(0, runtime.cooldowns.failureBurstUntilTick - safeTick)
        : 0,
      recoveryTicks: Math.max(0, runtime.cooldowns.recoveryReadyAtTick - safeTick),
    }),
    deadlineRemainingTicks: runtime.deadline.targetTick === null
      ? null
      : Math.max(0, runtime.deadline.targetTick - safeTick),
    streaks: Object.freeze({ ...runtime.streaks }),
    stats: Object.freeze({
      ...runtime.stats,
      minValues: Object.freeze({ ...runtime.stats.minValues }),
      maxValues: Object.freeze({ ...runtime.stats.maxValues }),
      causeCounts: Object.freeze({ ...runtime.stats.causeCounts }),
    }),
    recentSignals: Object.freeze(runtime.signalHistory.map((sig) => Object.freeze({ ...sig }))),
    featureChanges: Object.freeze(featureChanges),
  })
}

/**
 * Serialize full transient state, cooldowns, deadlines, streaks, deduplication IDs,
 * stats, pending signals, and signal history into canonical JSON-safe plain objects.
 */
export function serializeInternalStates(runtime: InternalStateRuntime): SerializedInternalStates {
  const sortedSignalReady: Record<string, number> = {}
  for (const key of Object.keys(runtime.cooldowns.signalReadyAtTick).sort()) {
    const value = runtime.cooldowns.signalReadyAtTick[key]
    if (value !== undefined) sortedSignalReady[key] = value
  }
  const sortedDimensions = {} as Record<PersonalityDimension, number>
  for (const dim of PERSONALITY_DIMENSIONS) {
    sortedDimensions[dim] = normalizeZero(runtime.dimensions[dim])
  }
  const cloneConfig = resolveInternalStateConfig(runtime.config)

  return Object.freeze({
    kind: 'serializedInternalStates',
    version: INTERNAL_STATE_VERSION,
    runId: runtime.runId,
    agentId: runtime.agentId,
    characterId: runtime.characterId,
    config: cloneConfig,
    dimensions: Object.freeze(sortedDimensions),
    values: Object.freeze({ ...runtime.values }),
    bands: Object.freeze({ ...runtime.bands }),
    cooldowns: Object.freeze({
      failureBurstUntilTick: runtime.cooldowns.failureBurstUntilTick,
      failureBurstCount: runtime.cooldowns.failureBurstCount,
      recoveryReadyAtTick: runtime.cooldowns.recoveryReadyAtTick,
      recoveryRepeatCount: runtime.cooldowns.recoveryRepeatCount,
      signalReadyAtTick: Object.freeze(sortedSignalReady),
    }),
    deadline: Object.freeze({
      targetTick: runtime.deadline.targetTick,
      totalWindowTicks: runtime.deadline.totalWindowTicks,
      subjectId: runtime.deadline.subjectId,
      lastObservedTick: runtime.deadline.lastObservedTick,
    }),
    streaks: Object.freeze({ ...runtime.streaks }),
    stats: Object.freeze({
      minValues: Object.freeze({ ...runtime.stats.minValues }),
      maxValues: Object.freeze({ ...runtime.stats.maxValues }),
      totalTransitions: runtime.stats.totalTransitions,
      totalDecaySteps: runtime.stats.totalDecaySteps,
      totalSignalsEmitted: runtime.stats.totalSignalsEmitted,
      duplicatesIgnored: runtime.stats.duplicatesIgnored,
      cooldownAttenuations: runtime.stats.cooldownAttenuations,
      suppressedSignals: runtime.stats.suppressedSignals,
      causeCounts: Object.freeze({ ...runtime.stats.causeCounts }),
    }),
    lastUpdateTick: runtime.lastUpdateTick,
    recentEventIds: Object.freeze([...runtime.recentEventIds]),
    signalSequence: runtime.signalSequence,
    signalHistory: Object.freeze(runtime.signalHistory.map((sig) => Object.freeze({ ...sig }))),
    pendingSignals: Object.freeze(runtime.pendingSignals.map((sig) => Object.freeze({ ...sig }))),
  })
}

function parseSignalRecord(
  raw: unknown,
  expectedRunId: RunId,
  expectedAgentId: AgentId,
  maxTick: number,
  label: string,
): InternalStateSignal {
  if (!isPlainRecord(raw)) throw new TypeError(`${label} must be a plain object`)
  assertExactKeys(raw, [
    'runId',
    'agentId',
    'sequence',
    'tick',
    'kind',
    'state',
    'severity',
    'direction',
    'before',
    'after',
    'delta',
    'band',
    'cause',
    'eventId',
    'eventSequence',
    'actionId',
    'subjectId',
    'summary',
  ], label)

  const runId = assertRunId(raw.runId, `${label}.runId`)
  const agentId = assertAgentId(raw.agentId, `${label}.agentId`)
  if (runId !== expectedRunId) throw new RangeError(`${label}.runId does not match container runId`)
  if (agentId !== expectedAgentId) throw new RangeError(`${label}.agentId does not match container agentId`)
  const sequence = assertPositiveInt(raw.sequence as number, `${label}.sequence`, INTERNAL_STATE_LIMITS.maxTick)
  const tick = assertNonNegativeInt(raw.tick as number, `${label}.tick`, maxTick)
  if (typeof raw.kind !== 'string' || !SIGNAL_KIND_SET.has(raw.kind)) {
    throw new RangeError(`${label}.kind is invalid`)
  }
  if (typeof raw.state !== 'string' || !KEY_SET.has(raw.state)) {
    throw new RangeError(`${label}.state is invalid`)
  }
  if (typeof raw.severity !== 'string' || !SEVERITY_SET.has(raw.severity)) {
    throw new RangeError(`${label}.severity is invalid`)
  }
  if (typeof raw.direction !== 'string' || !DIRECTION_SET.has(raw.direction)) {
    throw new RangeError(`${label}.direction is invalid`)
  }
  if (typeof raw.band !== 'string' || !BAND_SET.has(raw.band)) {
    throw new RangeError(`${label}.band is invalid`)
  }
  if (typeof raw.cause !== 'string' || !CAUSE_SET.has(raw.cause)) {
    throw new RangeError(`${label}.cause is invalid`)
  }

  const before = assertUnit(raw.before as number, `${label}.before`)
  const after = assertUnit(raw.after as number, `${label}.after`)
  if (typeof raw.delta !== 'number' || !Number.isFinite(raw.delta)) {
    throw new RangeError(`${label}.delta must be a finite number`)
  }
  const delta = normalizeZero(raw.delta)
  if (Math.abs(delta - (after - before)) > 1e-9) {
    throw new RangeError(`${label}.delta does not match after - before`)
  }

  let eventId: string | null = null
  if (raw.eventId !== null) {
    if (typeof raw.eventId !== 'string' || raw.eventId.length === 0 || raw.eventId.length > INTERNAL_STATE_LIMITS.maxEventIdLength) {
      throw new RangeError(`${label}.eventId is invalid`)
    }
    eventId = raw.eventId
  }
  let eventSequence: number | null = null
  if (raw.eventSequence !== null) {
    eventSequence = assertPositiveInt(raw.eventSequence as number, `${label}.eventSequence`, INTERNAL_STATE_LIMITS.maxTick)
  }
  let actionId: string | null = null
  if (raw.actionId !== null) {
    if (typeof raw.actionId !== 'string' || raw.actionId.length === 0 || raw.actionId.length > 64) {
      throw new RangeError(`${label}.actionId is invalid`)
    }
    actionId = raw.actionId
  }
  let subjectId: string | null = null
  if (raw.subjectId !== null) {
    if (typeof raw.subjectId !== 'string' || raw.subjectId.length === 0 || raw.subjectId.length > 80) {
      throw new RangeError(`${label}.subjectId is invalid`)
    }
    subjectId = raw.subjectId
  }
  if (typeof raw.summary !== 'string' || raw.summary.length > INTERNAL_STATE_LIMITS.maxSummaryLength) {
    throw new RangeError(`${label}.summary is invalid`)
  }

  return Object.freeze({
    runId,
    agentId,
    sequence,
    tick,
    kind: raw.kind as InternalStateSignal['kind'],
    state: raw.state as InternalStateKey,
    severity: raw.severity as InternalStateSignal['severity'],
    direction: raw.direction as InternalStateSignal['direction'],
    before,
    after,
    delta,
    band: raw.band as InternalStateBand,
    cause: raw.cause as InternalStateCauseKind,
    eventId,
    eventSequence,
    actionId,
    subjectId,
    summary: raw.summary,
  })
}

function parseValuesRecord(raw: unknown, label: string): InternalStateValues {
  if (!isPlainRecord(raw)) throw new TypeError(`${label} must be a plain object`)
  assertExactKeys(raw, INTERNAL_STATE_KEYS, label)
  const parsed = {} as Record<InternalStateKey, number>
  for (const key of INTERNAL_STATE_KEYS) {
    parsed[key] = assertUnit(raw[key] as number, `${label}.${key}`)
  }
  return Object.freeze(parsed)
}

function parseSignalList(
  raw: unknown,
  maxItems: number,
  runId: RunId,
  agentId: AgentId,
  lastUpdateTick: number,
  signalSequence: number,
  label: string,
): readonly InternalStateSignal[] {
  if (!Array.isArray(raw) || raw.length > maxItems) {
    throw new RangeError(`${label} must be an array of at most ${maxItems} signals`)
  }
  const parsed: InternalStateSignal[] = []
  let prevSeq = 0
  let prevTick = 0
  for (let i = 0; i < raw.length; i += 1) {
    const item = parseSignalRecord(raw[i], runId, agentId, lastUpdateTick, `${label}[${i}]`)
    if (item.sequence <= prevSeq || item.tick < prevTick || item.sequence > signalSequence) {
      throw new RangeError(`${label}[${i}] violates monotonic sequence/tick order`)
    }
    prevSeq = item.sequence
    prevTick = item.tick
    parsed.push(item)
  }
  return Object.freeze(parsed)
}

/**
 * Strictly validate and restore a serialized snapshot into a completely detached runtime,
 * preserving subsequent transitions, decay, cooldowns, deduplication, and emitted signals.
 */
export function restoreInternalStates(data: unknown): InternalStateRuntime {
  if (!isPlainRecord(data)) {
    throw new TypeError('Serialized internal states must be a plain object')
  }
  assertExactKeys(data, [
    'kind',
    'version',
    'runId',
    'agentId',
    'characterId',
    'config',
    'dimensions',
    'values',
    'bands',
    'cooldowns',
    'deadline',
    'streaks',
    'stats',
    'lastUpdateTick',
    'recentEventIds',
    'signalSequence',
    'signalHistory',
    'pendingSignals',
  ], 'serializedInternalStates')

  if (data.kind !== 'serializedInternalStates' || data.version !== INTERNAL_STATE_VERSION) {
    throw new Error('Unsupported serialized internal states kind or version')
  }
  const runId = assertRunId(data.runId, 'runId')
  const agentId = assertAgentId(data.agentId, 'agentId')
  let characterId: string | null = null
  if (data.characterId !== null) {
    if (typeof data.characterId !== 'string' || data.characterId.length === 0 || data.characterId.length > 64) {
      throw new RangeError('characterId is invalid')
    }
    characterId = data.characterId
  }

  if (!isPlainRecord(data.config)) throw new TypeError('config must be a plain object')
  assertExactKeys(data.config, [
    'maxStepDelta',
    'decayHalfLives',
    'cooldowns',
    'softFloors',
    'deadlineHorizonTicks',
    'minSignalDelta',
    'maxSignalHistory',
    'maxPendingSignals',
    'maxRecentEventIds',
    'maxDecisionContribution',
    'maxContextEffect',
    'personalitySensitivityScale',
    'bands',
  ], 'config')
  if (!isPlainRecord(data.config.decayHalfLives)) throw new TypeError('config.decayHalfLives must be a plain object')
  assertExactKeys(data.config.decayHalfLives, INTERNAL_STATE_KEYS, 'config.decayHalfLives')
  if (!isPlainRecord(data.config.cooldowns)) throw new TypeError('config.cooldowns must be a plain object')
  assertExactKeys(data.config.cooldowns, [
    'failureBurstWindowTicks',
    'failureBurstDampingStep',
    'failureMinMultiplier',
    'recoveryCooldownTicks',
    'recoveryMinEffectiveness',
    'signalCooldownTicks',
  ], 'config.cooldowns')
  if (!isPlainRecord(data.config.softFloors)) throw new TypeError('config.softFloors must be a plain object')
  assertExactKeys(data.config.softFloors, [
    'confidence',
    'morale',
    'focus',
    'goalCommitment',
    'maxOrganicFrustration',
    'maxOrganicFatigue',
    'maxInactivityFrustration',
  ], 'config.softFloors')
  if (!isPlainRecord(data.config.bands)) throw new TypeError('config.bands must be a plain object')
  assertExactKeys(data.config.bands, INTERNAL_STATE_KEYS, 'config.bands')
  for (const key of INTERNAL_STATE_KEYS) {
    const bandSpec = data.config.bands[key]
    if (!isPlainRecord(bandSpec)) throw new TypeError(`config.bands.${key} must be a plain object`)
    assertExactKeys(bandSpec, [
      'lowEnter',
      'lowExit',
      'elevatedEnter',
      'elevatedExit',
      'highEnter',
      'highExit',
    ], `config.bands.${key}`)
  }
  const config = resolveInternalStateConfig(data.config as unknown as InternalStateConfigOverrides)

  if (!isPlainRecord(data.dimensions)) throw new TypeError('dimensions must be a plain object')
  assertExactKeys(data.dimensions, PERSONALITY_DIMENSIONS, 'dimensions')
  const dimensions = normalizeDimensions(data.dimensions as Readonly<Partial<DimensionVector>>)
  const sensitivity = resolvePersonalitySensitivity(dimensions, config.personalitySensitivityScale)

  const values = parseValuesRecord(data.values, 'values')

  if (!isPlainRecord(data.bands)) throw new TypeError('bands must be a plain object')
  assertExactKeys(data.bands, INTERNAL_STATE_KEYS, 'bands')
  const bands = {} as Record<InternalStateKey, InternalStateBand>
  for (const key of INTERNAL_STATE_KEYS) {
    const band = data.bands[key]
    if (typeof band !== 'string' || !BAND_SET.has(band)) {
      throw new RangeError(`Invalid band for ${key}`)
    }
    bands[key] = band as InternalStateBand
  }

  const lastUpdateTick = assertNonNegativeInt(data.lastUpdateTick as number, 'lastUpdateTick', INTERNAL_STATE_LIMITS.maxTick)

  if (!isPlainRecord(data.cooldowns)) throw new TypeError('cooldowns must be a plain object')
  assertExactKeys(data.cooldowns, [
    'failureBurstUntilTick',
    'failureBurstCount',
    'recoveryReadyAtTick',
    'recoveryRepeatCount',
    'signalReadyAtTick',
  ], 'cooldowns')
  if (!isPlainRecord(data.cooldowns.signalReadyAtTick)) {
    throw new TypeError('cooldowns.signalReadyAtTick must be a plain object')
  }
  const signalReadyEntries = Object.keys(data.cooldowns.signalReadyAtTick)
  if (signalReadyEntries.length > INTERNAL_STATE_KEYS.length * 4) {
    throw new RangeError('cooldowns.signalReadyAtTick exceeds bound')
  }
  const signalReadyAtTick: Partial<Record<string, number>> = {}
  for (const key of signalReadyEntries.sort()) {
    if (!SIGNAL_GATE_KEY_PATTERN.test(key)) {
      throw new RangeError(`Invalid cooldowns.signalReadyAtTick key: ${key}`)
    }
    const value = data.cooldowns.signalReadyAtTick[key]
    signalReadyAtTick[key] = assertNonNegativeInt(
      value as number,
      `cooldowns.signalReadyAtTick.${key}`,
      INTERNAL_STATE_LIMITS.maxTick,
    )
  }
  const cooldowns: InternalStateCooldowns = Object.freeze({
    failureBurstUntilTick: assertNonNegativeInt(
      data.cooldowns.failureBurstUntilTick as number,
      'cooldowns.failureBurstUntilTick',
      INTERNAL_STATE_LIMITS.maxTick,
    ),
    failureBurstCount: assertNonNegativeInt(
      data.cooldowns.failureBurstCount as number,
      'cooldowns.failureBurstCount',
      INTERNAL_STATE_LIMITS.maxStreakCount,
    ),
    recoveryReadyAtTick: assertNonNegativeInt(
      data.cooldowns.recoveryReadyAtTick as number,
      'cooldowns.recoveryReadyAtTick',
      INTERNAL_STATE_LIMITS.maxTick,
    ),
    recoveryRepeatCount: assertNonNegativeInt(
      data.cooldowns.recoveryRepeatCount as number,
      'cooldowns.recoveryRepeatCount',
      INTERNAL_STATE_LIMITS.maxStreakCount,
    ),
    signalReadyAtTick: Object.freeze(signalReadyAtTick),
  })

  if (!isPlainRecord(data.deadline)) throw new TypeError('deadline must be a plain object')
  assertExactKeys(data.deadline, ['targetTick', 'totalWindowTicks', 'subjectId', 'lastObservedTick'], 'deadline')
  const deadline: InternalStateDeadlineState = Object.freeze({
    targetTick: data.deadline.targetTick === null
      ? null
      : assertNonNegativeInt(data.deadline.targetTick as number, 'deadline.targetTick', INTERNAL_STATE_LIMITS.maxTick),
    totalWindowTicks: data.deadline.totalWindowTicks === null
      ? null
      : assertPositiveInt(data.deadline.totalWindowTicks as number, 'deadline.totalWindowTicks', INTERNAL_STATE_LIMITS.maxTick),
    subjectId: data.deadline.subjectId === null
      ? null
      : (() => {
          if (typeof data.deadline.subjectId !== 'string' || data.deadline.subjectId.length === 0 || data.deadline.subjectId.length > 80) {
            throw new RangeError('deadline.subjectId is invalid')
          }
          return data.deadline.subjectId
        })(),
    lastObservedTick: data.deadline.lastObservedTick === null
      ? null
      : assertNonNegativeInt(data.deadline.lastObservedTick as number, 'deadline.lastObservedTick', lastUpdateTick),
  })

  if (!isPlainRecord(data.streaks)) throw new TypeError('streaks must be a plain object')
  assertExactKeys(data.streaks, [
    'consecutiveSuccesses',
    'consecutiveFailures',
    'consecutiveDiscoveries',
    'peakFailureStreak',
    'peakSuccessStreak',
  ], 'streaks')
  const streaks: InternalStateStreaks = Object.freeze({
    consecutiveSuccesses: assertNonNegativeInt(
      data.streaks.consecutiveSuccesses as number,
      'streaks.consecutiveSuccesses',
      INTERNAL_STATE_LIMITS.maxStreakCount,
    ),
    consecutiveFailures: assertNonNegativeInt(
      data.streaks.consecutiveFailures as number,
      'streaks.consecutiveFailures',
      INTERNAL_STATE_LIMITS.maxStreakCount,
    ),
    consecutiveDiscoveries: assertNonNegativeInt(
      data.streaks.consecutiveDiscoveries as number,
      'streaks.consecutiveDiscoveries',
      INTERNAL_STATE_LIMITS.maxStreakCount,
    ),
    peakFailureStreak: assertNonNegativeInt(
      data.streaks.peakFailureStreak as number,
      'streaks.peakFailureStreak',
      INTERNAL_STATE_LIMITS.maxStreakCount,
    ),
    peakSuccessStreak: assertNonNegativeInt(
      data.streaks.peakSuccessStreak as number,
      'streaks.peakSuccessStreak',
      INTERNAL_STATE_LIMITS.maxStreakCount,
    ),
  })
  if (
    streaks.peakFailureStreak < streaks.consecutiveFailures ||
    streaks.peakSuccessStreak < streaks.consecutiveSuccesses
  ) {
    throw new RangeError('streaks peak values cannot be lower than current streaks')
  }

  if (!isPlainRecord(data.stats)) throw new TypeError('stats must be a plain object')
  assertExactKeys(data.stats, [
    'minValues',
    'maxValues',
    'totalTransitions',
    'totalDecaySteps',
    'totalSignalsEmitted',
    'duplicatesIgnored',
    'cooldownAttenuations',
    'suppressedSignals',
    'causeCounts',
  ], 'stats')
  const minValues = parseValuesRecord(data.stats.minValues, 'stats.minValues')
  const maxValues = parseValuesRecord(data.stats.maxValues, 'stats.maxValues')
  for (const key of INTERNAL_STATE_KEYS) {
    if (minValues[key] > values[key] + 1e-12 || maxValues[key] + 1e-12 < values[key]) {
      throw new RangeError(`stats min/max inconsistent with current value for ${key}`)
    }
  }
  if (!isPlainRecord(data.stats.causeCounts)) throw new TypeError('stats.causeCounts must be a plain object')
  assertExactKeys(data.stats.causeCounts, INTERNAL_STATE_CAUSE_KINDS, 'stats.causeCounts')
  const causeCounts = {} as Record<InternalStateCauseKind, number>
  for (const cause of INTERNAL_STATE_CAUSE_KINDS) {
    causeCounts[cause] = assertNonNegativeInt(
      data.stats.causeCounts[cause] as number,
      `stats.causeCounts.${cause}`,
      INTERNAL_STATE_LIMITS.maxTick,
    )
  }
  const stats: InternalStateStats = Object.freeze({
    minValues,
    maxValues,
    totalTransitions: assertNonNegativeInt(
      data.stats.totalTransitions as number,
      'stats.totalTransitions',
      INTERNAL_STATE_LIMITS.maxTick,
    ),
    totalDecaySteps: assertNonNegativeInt(
      data.stats.totalDecaySteps as number,
      'stats.totalDecaySteps',
      INTERNAL_STATE_LIMITS.maxTick,
    ),
    totalSignalsEmitted: assertNonNegativeInt(
      data.stats.totalSignalsEmitted as number,
      'stats.totalSignalsEmitted',
      INTERNAL_STATE_LIMITS.maxTick,
    ),
    duplicatesIgnored: assertNonNegativeInt(
      data.stats.duplicatesIgnored as number,
      'stats.duplicatesIgnored',
      INTERNAL_STATE_LIMITS.maxTick,
    ),
    cooldownAttenuations: assertNonNegativeInt(
      data.stats.cooldownAttenuations as number,
      'stats.cooldownAttenuations',
      INTERNAL_STATE_LIMITS.maxTick,
    ),
    suppressedSignals: assertNonNegativeInt(
      data.stats.suppressedSignals as number,
      'stats.suppressedSignals',
      INTERNAL_STATE_LIMITS.maxTick,
    ),
    causeCounts: Object.freeze(causeCounts),
  })

  if (!Array.isArray(data.recentEventIds) || data.recentEventIds.length > config.maxRecentEventIds) {
    throw new RangeError('recentEventIds exceeds configured limit')
  }
  const seenEvents = new Set<string>()
  const recentEventIds: string[] = []
  for (let i = 0; i < data.recentEventIds.length; i += 1) {
    const id = data.recentEventIds[i]
    if (typeof id !== 'string' || id.length === 0 || id.length > INTERNAL_STATE_LIMITS.maxEventIdLength) {
      throw new RangeError(`recentEventIds[${i}] is invalid`)
    }
    if (seenEvents.has(id)) {
      throw new RangeError(`Duplicate recentEventIds entry: ${id}`)
    }
    seenEvents.add(id)
    recentEventIds.push(id)
  }

  const signalSequence = assertNonNegativeInt(data.signalSequence as number, 'signalSequence', INTERNAL_STATE_LIMITS.maxTick)
  const signalHistory = parseSignalList(
    data.signalHistory,
    config.maxSignalHistory,
    runId,
    agentId,
    lastUpdateTick,
    signalSequence,
    'signalHistory',
  )
  const pendingSignals = parseSignalList(
    data.pendingSignals,
    config.maxPendingSignals,
    runId,
    agentId,
    lastUpdateTick,
    signalSequence,
    'pendingSignals',
  )

  return Object.freeze({
    kind: 'internalStates',
    version: INTERNAL_STATE_VERSION,
    runId,
    agentId,
    characterId,
    config,
    dimensions,
    sensitivity,
    values,
    bands: Object.freeze(bands),
    cooldowns,
    deadline,
    streaks,
    stats,
    lastUpdateTick,
    recentEventIds: Object.freeze(recentEventIds),
    signalSequence,
    signalHistory,
    pendingSignals,
  })
}

export function getInternalStateConfigSummary(config: InternalStateConfig): Readonly<Record<string, number>> {
  return Object.freeze({
    maxStepDelta: config.maxStepDelta,
    deadlineHorizonTicks: config.deadlineHorizonTicks,
    minSignalDelta: config.minSignalDelta,
    maxSignalHistory: config.maxSignalHistory,
    maxPendingSignals: config.maxPendingSignals,
    maxRecentEventIds: config.maxRecentEventIds,
    maxDecisionContribution: config.maxDecisionContribution,
    maxContextEffect: config.maxContextEffect,
    personalitySensitivityScale: config.personalitySensitivityScale,
  })
}
