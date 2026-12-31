import { AgentIdSchema, ContentIdSchema, LIMITS } from '@traitverse/schema/index'
import type { AgentId } from '@traitverse/schema/index'
import {
  applyPacingToPracticeConfig,
  applyPacingToTraitDriftConfig,
} from '../evolution/pacing'
import type { EvolutionPacingProfile } from '../evolution/pacing'
import { EPISODE_OUTCOMES } from '../memory/episodic/types'
import type { EpisodeOutcome } from '../memory/episodic/types'
import { recordRuntimeTraitChange, resolveEffectiveTraits } from '../personality/config'
import {
  applyCapabilityDeltas,
  assertFinite,
  assertUnit,
  clamp,
  clampSigned,
  clampUnit,
  normalizeZero,
} from '../personality/state'
import { CAPABILITY_KEYS } from '../personality/types'
import type {
  Capabilities,
  CapabilityKey,
  CharacterPersonalityConfig,
  RuntimeTraitChanges,
} from '../personality/types'
import { LEARNING_LIMITS } from './types'
import type {
  AllianceConfig,
  AllianceRelation,
  AllianceSnapshot,
  AllianceState,
  AllianceUpdateInput,
  AllianceUpdateResult,
  CapabilityPracticeRecord,
  PracticeBlockReason,
  PracticeConfig,
  PracticeSnapshot,
  PracticeState,
  PracticeUpdateInput,
  PracticeUpdateResult,
  SerializedAgentLearningState,
  TraitDriftBlockReason,
  TraitDriftConfig,
  TraitDriftOutcome,
  TraitDriftProgress,
  TraitDriftSnapshot,
  TraitDriftState,
  TraitEvidenceEntry,
  TraitEvidenceInput,
  TraitEvidenceState,
} from './types'

const MAX_DRIFT_CONSUMED_IDS = 256
const CAPABILITY_SET = new Set<string>(CAPABILITY_KEYS)
const EPSILON = 1e-12

function byLexical(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function assertTick(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0 || value > LIMITS.tick) {
    throw new RangeError(`${label} must be an integer within [0, ${LIMITS.tick}], received ${String(value)}`)
  }
  return value
}

function assertPositiveInt(value: number, label: string, max: number): number {
  if (!Number.isInteger(value) || value < 1 || value > max) {
    throw new RangeError(`${label} must be an integer within [1, ${max}], received ${String(value)}`)
  }
  return value
}

function assertCapabilityKey(key: string): CapabilityKey {
  if (!CAPABILITY_SET.has(key)) {
    throw new RangeError(`Unknown capability key: ${key}`)
  }
  return key as CapabilityKey
}

// ---------- Bounded practice gains ----------

const DEFAULT_OUTCOME_FACTORS: Readonly<Record<EpisodeOutcome, number>> = Object.freeze({
  success: 1,
  partial: 0.5,
  failure: 0.2,
  neutral: 0.1,
})

export function defaultPracticeConfig(overrides?: Partial<PracticeConfig>): PracticeConfig {
  const baseRate = assertFinite(overrides?.baseRate ?? 0.008, 'practice.baseRate')
  if (baseRate < 0 || baseRate > 0.1) {
    throw new RangeError('practice.baseRate must be within [0, 0.1]')
  }
  const maxStepGain = assertFinite(overrides?.maxStepGain ?? 0.01, 'practice.maxStepGain')
  if (maxStepGain <= 0 || maxStepGain > 0.1) {
    throw new RangeError('practice.maxStepGain must be within (0, 0.1]')
  }
  const maxRunGainPerCapability = assertFinite(
    overrides?.maxRunGainPerCapability ?? 0.15,
    'practice.maxRunGainPerCapability',
  )
  if (maxRunGainPerCapability < 0 || maxRunGainPerCapability > 0.5) {
    throw new RangeError('practice.maxRunGainPerCapability must be within [0, 0.5]')
  }
  const maxTotalRunGain = assertFinite(overrides?.maxTotalRunGain ?? 0.6, 'practice.maxTotalRunGain')
  if (maxTotalRunGain < 0 || maxTotalRunGain > 4) {
    throw new RangeError('practice.maxTotalRunGain must be within [0, 4]')
  }
  const minIntervalTicks = assertTick(overrides?.minIntervalTicks ?? 6, 'practice.minIntervalTicks')
  const learningRateDimensionFactor = assertFinite(
    overrides?.learningRateDimensionFactor ?? 0.25,
    'practice.learningRateDimensionFactor',
  )
  if (learningRateDimensionFactor < 0 || learningRateDimensionFactor > 0.5) {
    throw new RangeError('practice.learningRateDimensionFactor must be within [0, 0.5]')
  }
  const outcomeFactors = {} as Record<EpisodeOutcome, number>
  for (const outcome of EPISODE_OUTCOMES) {
    const val = overrides?.outcomeFactors?.[outcome] ?? DEFAULT_OUTCOME_FACTORS[outcome]
    outcomeFactors[outcome] = assertUnit(val, `practice.outcomeFactors.${outcome}`)
  }
  return Object.freeze({
    baseRate,
    maxStepGain,
    maxRunGainPerCapability,
    maxTotalRunGain,
    minIntervalTicks,
    learningRateDimensionFactor,
    outcomeFactors: Object.freeze(outcomeFactors),
  })
}

export function createPracticeState(
  overrides?: Partial<PracticeConfig>,
  pacing?: EvolutionPacingProfile | null,
): PracticeState {
  return {
    config: defaultPracticeConfig(overrides),
    pacing: pacing ?? null,
    deltas: {},
    counts: {},
    lastTicks: {},
    lastEpisodeIds: {},
    lastDeltas: {},
    totalGain: 0,
    totalEvents: 0,
    lastUpdateTick: 0,
  }
}

export function getCapabilityPracticeSummary(
  practice: PracticeState,
  baseCapabilities: Capabilities,
): readonly CapabilityPracticeRecord[] {
  return Object.freeze(
    CAPABILITY_KEYS.map((key) => buildCapabilityRecord(key, baseCapabilities, practice)),
  )
}

export function getEffectiveCapabilities(
  baseCapabilities: Capabilities,
  practice: PracticeState,
): Capabilities {
  return applyCapabilityDeltas(baseCapabilities, practice.deltas)
}

function buildCapabilityRecord(
  capability: CapabilityKey,
  baseCapabilities: Capabilities,
  practice: PracticeState,
): CapabilityPracticeRecord {
  const baseValue = baseCapabilities.values[capability]
  const cumulativeGain = normalizeZero(practice.deltas[capability] ?? 0)
  const effectiveValue = clampUnit(baseValue + cumulativeGain, `capabilities.${capability}`)
  const runCapProgress = practice.config.maxRunGainPerCapability > 0
    ? clampUnit(cumulativeGain / practice.config.maxRunGainPerCapability, 'practice.runCapProgress')
    : 1
  return Object.freeze({
    capability,
    baseValue,
    cumulativeGain,
    effectiveValue,
    practiceCount: practice.counts[capability] ?? 0,
    lastTick: practice.lastTicks[capability] ?? null,
    lastEpisodeId: practice.lastEpisodeIds[capability] ?? null,
    lastDelta: normalizeZero(practice.lastDeltas[capability] ?? 0),
    runCapProgress,
  })
}

/**
 * Apply a single bounded, diminishing-returns practice gain without mutating
 * the authored `baseCapabilities`.
 */
export function applyPracticeGain(
  practice: PracticeState,
  baseCapabilities: Capabilities,
  input: PracticeUpdateInput,
): PracticeUpdateResult {
  const { config } = practice
  const effectivePractice = applyPacingToPracticeConfig(config, practice.pacing ?? null)
  const tick = assertTick(input.tick, 'practice.tick')
  const capability = assertCapabilityKey(input.capability)
  const intensity = assertUnit(input.intensity ?? 1, 'practice.intensity')
  const outcomeFactor = config.outcomeFactors[input.outcome]
  if (outcomeFactor === undefined) {
    throw new RangeError(`Invalid practice outcome: ${String(input.outcome)}`)
  }

  const cumulativeGain = normalizeZero(practice.deltas[capability] ?? 0)
  const previousValue = clampUnit(baseCapabilities.values[capability] + cumulativeGain, `capabilities.${capability}`)
  const lastTick = practice.lastTicks[capability]

  let blockedReason: PracticeBlockReason | null = null
  if (!effectivePractice.enabled) {
    blockedReason = 'disabled'
  } else if (outcomeFactor <= 0 || intensity <= 0) {
    blockedReason = 'ineligibleOutcome'
  } else if (lastTick !== undefined && tick - lastTick < effectivePractice.minIntervalTicks) {
    blockedReason = 'cooldown'
  } else if (previousValue >= 1 - EPSILON) {
    blockedReason = 'capabilityAtMax'
  } else if (cumulativeGain >= config.maxRunGainPerCapability - EPSILON) {
    blockedReason = 'runCapReached'
  } else if (practice.totalGain >= config.maxTotalRunGain - EPSILON) {
    blockedReason = 'totalRunCapReached'
  }

  if (blockedReason !== null) {
    if (tick > practice.lastUpdateTick) practice.lastUpdateTick = tick
    return Object.freeze({
      capability,
      applied: false,
      previousValue,
      nextValue: previousValue,
      delta: 0,
      cumulativeGain,
      blockedReason,
      record: buildCapabilityRecord(capability, baseCapabilities, practice),
    })
  }

  const learningRateDim = clampSigned(input.learningRateDimension ?? 0, 'practice.learningRateDimension')
  const effectiveLearningCap = input.learningCapacity !== undefined
    ? assertUnit(input.learningCapacity, 'practice.learningCapacity')
    : clampUnit(
        baseCapabilities.values.learningCapacity + (practice.deltas.learningCapacity ?? 0),
        'capabilities.learningCapacity',
      )
  const dimMultiplier = 1 + config.learningRateDimensionFactor * learningRateDim
  const capMultiplier = 0.5 + effectiveLearningCap
  const headroom = Math.max(0, 1 - previousValue)
  const capHeadroom = config.maxRunGainPerCapability > 0
    ? Math.max(0, 1 - cumulativeGain / config.maxRunGainPerCapability)
    : 0
  const rawGain = effectivePractice.baseRate * outcomeFactor * intensity * dimMultiplier * capMultiplier * headroom * capHeadroom
  const maxAllowed = Math.min(
    effectivePractice.maxStepGain,
    headroom,
    Math.max(0, config.maxRunGainPerCapability - cumulativeGain),
    Math.max(0, config.maxTotalRunGain - practice.totalGain),
  )
  const delta = normalizeZero(clamp(rawGain, 0, maxAllowed, 'practice.delta'))
  if (delta <= 0) {
    if (tick > practice.lastUpdateTick) practice.lastUpdateTick = tick
    return Object.freeze({
      capability,
      applied: false,
      previousValue,
      nextValue: previousValue,
      delta: 0,
      cumulativeGain,
      blockedReason: 'zeroGain',
      record: buildCapabilityRecord(capability, baseCapabilities, practice),
    })
  }

  const nextCumulative = normalizeZero(
    Math.min(config.maxRunGainPerCapability, cumulativeGain + delta),
  )
  const nextValue = clampUnit(baseCapabilities.values[capability] + nextCumulative, `capabilities.${capability}`)
  const appliedDelta = normalizeZero(
    clamp(nextValue - previousValue, 0, maxAllowed, 'practice.appliedDelta'),
  )

  practice.deltas[capability] = nextCumulative
  practice.counts[capability] = (practice.counts[capability] ?? 0) + 1
  practice.lastTicks[capability] = tick
  if (input.episodeId) practice.lastEpisodeIds[capability] = input.episodeId
  practice.lastDeltas[capability] = appliedDelta
  practice.totalGain = normalizeZero(Math.min(config.maxTotalRunGain, practice.totalGain + appliedDelta))
  practice.totalEvents += 1
  if (tick > practice.lastUpdateTick) practice.lastUpdateTick = tick

  return Object.freeze({
    capability,
    applied: appliedDelta > 0,
    previousValue,
    nextValue,
    delta: appliedDelta,
    cumulativeGain: nextCumulative,
    blockedReason: appliedDelta > 0 ? null : 'zeroGain',
    record: buildCapabilityRecord(capability, baseCapabilities, practice),
  })
}

export function snapshotPractice(
  practice: PracticeState,
  baseCapabilities: Capabilities,
  currentTick = practice.lastUpdateTick,
): PracticeSnapshot {
  const safeTick = assertTick(currentTick, 'practice.snapshotTick')
  return Object.freeze({
    kind: 'practiceSnapshot',
    tick: safeTick,
    baseCapabilities,
    effectiveCapabilities: getEffectiveCapabilities(baseCapabilities, practice),
    totalGain: practice.totalGain,
    maxTotalRunGain: practice.config.maxTotalRunGain,
    maxRunGainPerCapability: practice.config.maxRunGainPerCapability,
    totalEvents: practice.totalEvents,
    capabilities: Object.freeze(
      CAPABILITY_KEYS.map((key) => buildCapabilityRecord(key, baseCapabilities, practice)),
    ),
  })
}

export function clearPracticeState(practice: PracticeState): void {
  for (const key of CAPABILITY_KEYS) {
    delete practice.deltas[key]
    delete practice.counts[key]
    delete practice.lastTicks[key]
    delete practice.lastEpisodeIds[key]
    delete practice.lastDeltas[key]
  }
  practice.totalGain = 0
  practice.totalEvents = 0
  practice.lastUpdateTick = 0
}

export function serializePracticeState(practice: PracticeState) {
  return Object.freeze({
    config: Object.freeze({
      ...practice.config,
      outcomeFactors: Object.freeze({ ...practice.config.outcomeFactors }),
    }),
    deltas: Object.freeze({ ...practice.deltas }),
    counts: Object.freeze({ ...practice.counts }),
    lastTicks: Object.freeze({ ...practice.lastTicks }),
    lastEpisodeIds: Object.freeze({ ...practice.lastEpisodeIds }),
    lastDeltas: Object.freeze({ ...practice.lastDeltas }),
    totalGain: practice.totalGain,
    totalEvents: practice.totalEvents,
    lastUpdateTick: practice.lastUpdateTick,
  })
}

export function restorePracticeState(
  data: ReturnType<typeof serializePracticeState>,
  pacing?: EvolutionPacingProfile | null,
): PracticeState {
  const config = defaultPracticeConfig(data.config)
  const effectivePractice = applyPacingToPracticeConfig(config, pacing ?? null)
  const maxAllowedStep = Math.max(config.maxStepGain, effectivePractice.maxStepGain)
  const deltas: Partial<Record<CapabilityKey, number>> = {}
  const counts: Partial<Record<CapabilityKey, number>> = {}
  const lastTicks: Partial<Record<CapabilityKey, number>> = {}
  const lastEpisodeIds: Partial<Record<CapabilityKey, string>> = {}
  const lastDeltas: Partial<Record<CapabilityKey, number>> = {}
  let sumGain = 0

  for (const key of CAPABILITY_KEYS) {
    const delta = data.deltas[key]
    if (delta !== undefined) {
      const safe = assertFinite(delta, `practice.deltas.${key}`)
      if (safe < 0 || safe > config.maxRunGainPerCapability + 1e-9) {
        throw new RangeError(`Serialized practice delta out of bounds for ${key}: ${safe}`)
      }
      deltas[key] = clamp(safe, 0, config.maxRunGainPerCapability, `practice.deltas.${key}`)
      sumGain += deltas[key]!
    }
    const count = data.counts[key]
    if (count !== undefined) counts[key] = assertTick(count, `practice.counts.${key}`)
    const lastTick = data.lastTicks[key]
    if (lastTick !== undefined) lastTicks[key] = assertTick(lastTick, `practice.lastTicks.${key}`)
    const lastEp = data.lastEpisodeIds[key]
    if (lastEp !== undefined) lastEpisodeIds[key] = lastEp
    const lastDelta = data.lastDeltas[key]
    if (lastDelta !== undefined) {
      const safeLast = assertFinite(lastDelta, `practice.lastDeltas.${key}`)
      if (safeLast < 0 || safeLast > maxAllowedStep + 1e-9) {
        throw new RangeError(`Serialized practice lastDelta out of bounds for ${key}: ${safeLast}`)
      }
      lastDeltas[key] = safeLast
    }
  }
  const totalGain = assertFinite(data.totalGain, 'practice.totalGain')
  if (totalGain < 0 || totalGain > config.maxTotalRunGain + 1e-9 || Math.abs(totalGain - sumGain) > 1e-6) {
    throw new RangeError('Serialized practice totalGain is inconsistent or out of bounds')
  }
  return {
    config,
    pacing: pacing ?? null,
    deltas,
    counts,
    lastTicks,
    lastEpisodeIds,
    lastDeltas,
    totalGain: clamp(totalGain, 0, config.maxTotalRunGain, 'practice.totalGain'),
    totalEvents: assertTick(data.totalEvents, 'practice.totalEvents'),
    lastUpdateTick: assertTick(data.lastUpdateTick, 'practice.lastUpdateTick'),
  }
}

// ---------- Slow evidence-based trait drift ----------

export function defaultTraitDriftConfig(overrides?: Partial<TraitDriftConfig>): TraitDriftConfig {
  const minEvidenceCount = assertPositiveInt(
    overrides?.minEvidenceCount ?? 5,
    'traitDrift.minEvidenceCount',
    LEARNING_LIMITS.hardMaxEvidenceRefs,
  )
  if (minEvidenceCount < 2) {
    throw new RangeError('traitDrift.minEvidenceCount must be >= 2 for multi-event evidence')
  }
  const minDistinctTicks = assertPositiveInt(
    overrides?.minDistinctTicks ?? 3,
    'traitDrift.minDistinctTicks',
    LEARNING_LIMITS.hardMaxEvidenceRefs,
  )
  if (minDistinctTicks < 2) {
    throw new RangeError('traitDrift.minDistinctTicks must be >= 2 for repeated evidence over time')
  }
  const minSpanTicks = assertPositiveInt(overrides?.minSpanTicks ?? 60, 'traitDrift.minSpanTicks', LIMITS.tick)
  const driftThreshold = assertFinite(overrides?.driftThreshold ?? 1.5, 'traitDrift.driftThreshold')
  if (driftThreshold <= 0 || driftThreshold > 32) {
    throw new RangeError('traitDrift.driftThreshold must be within (0, 32]')
  }
  const maxStepDelta = assertFinite(overrides?.maxStepDelta ?? 0.02, 'traitDrift.maxStepDelta')
  if (maxStepDelta <= 0 || maxStepDelta > 0.1) {
    throw new RangeError('traitDrift.maxStepDelta must be within (0, 0.1]')
  }
  const maxDeltaPerTraitPerRun = assertFinite(
    overrides?.maxDeltaPerTraitPerRun ?? 0.15,
    'traitDrift.maxDeltaPerTraitPerRun',
  )
  if (maxDeltaPerTraitPerRun < 0 || maxDeltaPerTraitPerRun > 0.5) {
    throw new RangeError('traitDrift.maxDeltaPerTraitPerRun must be within [0, 0.5]')
  }
  const maxTotalDeltaPerRun = assertFinite(
    overrides?.maxTotalDeltaPerRun ?? 0.6,
    'traitDrift.maxTotalDeltaPerRun',
  )
  if (maxTotalDeltaPerRun < 0 || maxTotalDeltaPerRun > 4) {
    throw new RangeError('traitDrift.maxTotalDeltaPerRun must be within [0, 4]')
  }
  const maxChangesPerRun = assertPositiveInt(overrides?.maxChangesPerRun ?? 12, 'traitDrift.maxChangesPerRun', 256)
  const cooldownTicks = assertTick(overrides?.cooldownTicks ?? 120, 'traitDrift.cooldownTicks')
  const maxEvidenceRefs = assertPositiveInt(
    overrides?.maxEvidenceRefs ?? 32,
    'traitDrift.maxEvidenceRefs',
    LEARNING_LIMITS.hardMaxEvidenceRefs,
  )
  if (maxEvidenceRefs < minEvidenceCount) {
    throw new RangeError('traitDrift.maxEvidenceRefs must be >= minEvidenceCount')
  }
  return Object.freeze({
    minEvidenceCount,
    minDistinctTicks,
    minSpanTicks,
    driftThreshold,
    maxStepDelta,
    maxDeltaPerTraitPerRun,
    maxTotalDeltaPerRun,
    maxChangesPerRun,
    cooldownTicks,
    maxEvidenceRefs,
  })
}

export function createTraitDriftState(
  overrides?: Partial<TraitDriftConfig>,
  pacing?: EvolutionPacingProfile | null,
): TraitDriftState {
  return {
    config: defaultTraitDriftConfig(overrides),
    pacing: pacing ?? null,
    traits: new Map(),
    totalAbsDelta: 0,
    totalChanges: 0,
    lastUpdateTick: 0,
  }
}

function getOrCreateTraitEvidence(state: TraitDriftState, traitId: string): TraitEvidenceState {
  let existing = state.traits.get(traitId)
  if (!existing) {
    if (state.traits.size >= LEARNING_LIMITS.hardMaxTraitDriftRules) {
      throw new RangeError('Trait drift rule limit reached')
    }
    existing = {
      traitId,
      buffer: [],
      consumedEpisodeIds: [],
      positiveCount: 0,
      negativeCount: 0,
      netScore: 0,
      cumulativeDelta: 0,
      totalAbsDelta: 0,
      driftCount: 0,
      lastDriftTick: null,
      lastAppliedEpisodeIds: Object.freeze([]),
    }
    state.traits.set(traitId, existing)
  }
  return existing
}

function recomputeBufferMetrics(entry: TraitEvidenceState): {
  positiveCount: number
  negativeCount: number
  netScore: number
  distinctTicks: number
  spanTicks: number
} {
  let positiveCount = 0
  let negativeCount = 0
  let netScore = 0
  const ticks = new Set<number>()
  let minTick = Infinity
  let maxTick = -Infinity
  for (const item of entry.buffer) {
    if (item.signedStrength > 0) positiveCount += 1
    else if (item.signedStrength < 0) negativeCount += 1
    netScore += item.signedStrength
    ticks.add(item.tick)
    if (item.tick < minTick) minTick = item.tick
    if (item.tick > maxTick) maxTick = item.tick
  }
  const spanTicks = entry.buffer.length > 0 ? maxTick - minTick : 0
  return {
    positiveCount,
    negativeCount,
    netScore: normalizeZero(netScore),
    distinctTicks: ticks.size,
    spanTicks,
  }
}

function buildTraitDriftProgress(
  entry: TraitEvidenceState,
  config: TraitDriftConfig,
  currentTick: number,
  state: TraitDriftState,
): TraitDriftProgress {
  const effective = applyPacingToTraitDriftConfig(config, state.pacing ?? null)
  const metrics = recomputeBufferMetrics(entry)
  const cooldownRemainingTicks = entry.lastDriftTick === null
    ? 0
    : Math.max(0, effective.cooldownTicks - (currentTick - entry.lastDriftTick))
  const blockedReasons: TraitDriftBlockReason[] = []
  if (!effective.enabled) blockedReasons.push('disabled')
  if (effective.enabled && currentTick < effective.minElapsedTick) {
    blockedReasons.push('beforeMinElapsedTick')
  }
  if (entry.buffer.length < effective.minEvidenceCount) blockedReasons.push('insufficientCount')
  if (metrics.distinctTicks < effective.minDistinctTicks) blockedReasons.push('insufficientDistinctTicks')
  if (metrics.spanTicks < effective.minSpanTicks) blockedReasons.push('insufficientSpan')
  if (Math.abs(metrics.netScore) < effective.driftThreshold) blockedReasons.push('belowThreshold')
  if (cooldownRemainingTicks > 0) blockedReasons.push('cooldown')
  if (entry.totalAbsDelta >= config.maxDeltaPerTraitPerRun - EPSILON) blockedReasons.push('traitCapReached')
  if (state.totalAbsDelta >= config.maxTotalDeltaPerRun - EPSILON) blockedReasons.push('totalCapReached')
  if (state.totalChanges >= config.maxChangesPerRun) blockedReasons.push('changeCountCapReached')

  const progress = effective.enabled
    ? Math.min(
        clampUnit(entry.buffer.length / effective.minEvidenceCount),
        clampUnit(metrics.distinctTicks / effective.minDistinctTicks),
        clampUnit(metrics.spanTicks / effective.minSpanTicks),
        clampUnit(Math.abs(metrics.netScore) / effective.driftThreshold),
      )
    : 0
  return Object.freeze({
    traitId: entry.traitId,
    bufferedCount: entry.buffer.length,
    minEvidenceCount: effective.minEvidenceCount,
    distinctTickCount: metrics.distinctTicks,
    minDistinctTicks: effective.minDistinctTicks,
    spanTicks: metrics.spanTicks,
    minSpanTicks: effective.minSpanTicks,
    netScore: metrics.netScore,
    driftThreshold: effective.driftThreshold,
    progress,
    cooldownRemainingTicks,
    cumulativeDelta: entry.cumulativeDelta,
    maxDeltaPerTraitPerRun: config.maxDeltaPerTraitPerRun,
    driftCount: entry.driftCount,
    evidenceEpisodeIds: Object.freeze(entry.buffer.map((item) => item.episodeId)),
    lastAppliedEpisodeIds: Object.freeze([...entry.lastAppliedEpisodeIds]),
    blockedReasons: Object.freeze(blockedReasons),
  })
}

/**
 * Accumulate one signed evidence item for a catalog trait and apply a slow,
 * bounded `RuntimeTraitChanges` step only when multi-event count, distinct ticks,
 * span, threshold, cooldown, and per-run caps all pass.
 */
export function recordTraitEvidence(
  state: TraitDriftState,
  input: TraitEvidenceInput,
  runtimeConfig: CharacterPersonalityConfig,
  currentTraitChanges: RuntimeTraitChanges,
): TraitDriftOutcome {
  const { config } = state
  const tick = assertTick(input.tick, 'traitEvidence.tick')
  const traitId = ContentIdSchema.parse(input.traitId)
  if (!runtimeConfig.catalog.some((trait) => trait.id === traitId)) {
    throw new Error(`Unknown trait reference for trait drift evidence: ${traitId}`)
  }
  const signedStrength = clampSigned(input.signedStrength, `traitEvidence.strength(${traitId})`)
  const episodeId = input.episodeId.trim()
  if (episodeId.length === 0 || episodeId.length > 128) {
    throw new RangeError('traitEvidence.episodeId must be 1..128 characters')
  }
  const reason = input.reason.trim()
  if (reason.length === 0 || reason.length > 180) {
    throw new RangeError('traitEvidence.reason must be 1..180 characters')
  }
  const eventSequence = input.eventSequence === undefined || input.eventSequence === null
    ? null
    : assertPositiveInt(input.eventSequence, 'traitEvidence.eventSequence', LIMITS.tick)

  const entry = getOrCreateTraitEvidence(state, traitId)
  // Ignore duplicate episode IDs in both active buffer and previously applied drift history
  // so a single event can never inflate evidence count across drift cycles.
  const isDuplicate =
    entry.buffer.some((item) => item.episodeId === episodeId) ||
    entry.consumedEpisodeIds.includes(episodeId)
  if (!isDuplicate && signedStrength !== 0) {
    entry.buffer.push(
      Object.freeze({ episodeId, tick, eventSequence, signedStrength, reason }),
    )
    if (entry.buffer.length > config.maxEvidenceRefs) {
      entry.buffer.splice(0, entry.buffer.length - config.maxEvidenceRefs)
    }
  }
  const updatedMetrics = recomputeBufferMetrics(entry)
  const mutable = entry as {
    positiveCount: number
    negativeCount: number
    netScore: number
    cumulativeDelta: number
    totalAbsDelta: number
    driftCount: number
    lastDriftTick: number | null
    lastAppliedEpisodeIds: readonly string[]
  }
  mutable.positiveCount = updatedMetrics.positiveCount
  mutable.negativeCount = updatedMetrics.negativeCount
  mutable.netScore = updatedMetrics.netScore
  if (tick > state.lastUpdateTick) state.lastUpdateTick = tick

  const effective = resolveEffectiveTraits(runtimeConfig, currentTraitChanges)
  const currentIntensity = effective.find((item) => item.traitId === traitId)?.effectiveIntensity ?? 0
  const progress = buildTraitDriftProgress(entry, config, tick, state)
  if (progress.blockedReasons.length > 0) {
    return Object.freeze({
      traitId,
      applied: false,
      delta: 0,
      previousIntensity: currentIntensity,
      nextIntensity: currentIntensity,
      evidenceEpisodeIds: progress.evidenceEpisodeIds,
      eventSequences: Object.freeze(
        entry.buffer.map((e) => e.eventSequence).filter((seq): seq is number => seq !== null),
      ),
      blockedReasons: progress.blockedReasons,
      nextTraitChanges: currentTraitChanges,
    })
  }

  const effectiveDrift = applyPacingToTraitDriftConfig(config, state.pacing ?? null)
  const direction = Math.sign(updatedMetrics.netScore)
  const remainingTraitBudget = Math.max(0, config.maxDeltaPerTraitPerRun - entry.totalAbsDelta)
  const remainingRunBudget = Math.max(0, config.maxTotalDeltaPerRun - state.totalAbsDelta)
  const scaledStep = effectiveDrift.maxStepDelta * (Math.abs(updatedMetrics.netScore) / effectiveDrift.driftThreshold)
  const magnitude = Math.min(effectiveDrift.maxStepDelta, scaledStep, remainingTraitBudget, remainingRunBudget)
  const targetIntensity = clampUnit(currentIntensity + direction * magnitude, `traits.${traitId}`)
  const appliedDelta = normalizeZero(targetIntensity - currentIntensity)

  if (Math.abs(appliedDelta) <= EPSILON) {
    return Object.freeze({
      traitId,
      applied: false,
      delta: 0,
      previousIntensity: currentIntensity,
      nextIntensity: currentIntensity,
      evidenceEpisodeIds: progress.evidenceEpisodeIds,
      eventSequences: Object.freeze(
        entry.buffer.map((e) => e.eventSequence).filter((seq): seq is number => seq !== null),
      ),
      blockedReasons: Object.freeze(['intensityBoundReached'] as const),
      nextTraitChanges: currentTraitChanges,
    })
  }

  const evidenceEpisodeIds = Object.freeze(entry.buffer.map((e) => e.episodeId))
  const eventSequences = Object.freeze(
    entry.buffer.map((e) => e.eventSequence).filter((seq): seq is number => seq !== null),
  )
  const changeReason = `drift(${evidenceEpisodeIds.length}ev,${updatedMetrics.spanTicks}t): ${evidenceEpisodeIds.slice(0, 3).join(',')}`
    .slice(0, 240)
  const nextTraitChanges = recordRuntimeTraitChange(
    currentTraitChanges,
    { tick, traitId, delta: appliedDelta, reason: changeReason },
    runtimeConfig,
  )

  mutable.cumulativeDelta = normalizeZero(entry.cumulativeDelta + appliedDelta)
  mutable.totalAbsDelta = normalizeZero(entry.totalAbsDelta + Math.abs(appliedDelta))
  mutable.driftCount += 1
  mutable.lastDriftTick = tick
  mutable.lastAppliedEpisodeIds = evidenceEpisodeIds
  for (const id of evidenceEpisodeIds) {
    if (!entry.consumedEpisodeIds.includes(id)) entry.consumedEpisodeIds.push(id)
  }
  if (entry.consumedEpisodeIds.length > MAX_DRIFT_CONSUMED_IDS) {
    entry.consumedEpisodeIds.splice(0, entry.consumedEpisodeIds.length - MAX_DRIFT_CONSUMED_IDS)
  }
  entry.buffer.splice(0, entry.buffer.length)
  mutable.positiveCount = 0
  mutable.negativeCount = 0
  mutable.netScore = 0
  state.totalAbsDelta = normalizeZero(state.totalAbsDelta + Math.abs(appliedDelta))
  state.totalChanges += 1

  return Object.freeze({
    traitId,
    applied: true,
    delta: appliedDelta,
    previousIntensity: currentIntensity,
    nextIntensity: targetIntensity,
    evidenceEpisodeIds,
    eventSequences,
    blockedReasons: Object.freeze([]),
    nextTraitChanges,
  })
}

export function snapshotTraitDrift(
  state: TraitDriftState,
  currentTick = state.lastUpdateTick,
): TraitDriftSnapshot {
  const safeTick = assertTick(currentTick, 'traitDrift.snapshotTick')
  const traits = [...state.traits.entries()]
    .sort(([a], [b]) => byLexical(a, b))
    .map(([, entry]) => buildTraitDriftProgress(entry, state.config, safeTick, state))
  return Object.freeze({
    kind: 'traitDriftSnapshot',
    tick: safeTick,
    totalAbsDelta: state.totalAbsDelta,
    maxTotalDeltaPerRun: state.config.maxTotalDeltaPerRun,
    totalChanges: state.totalChanges,
    maxChangesPerRun: state.config.maxChangesPerRun,
    traits: Object.freeze(traits),
  })
}

export function clearTraitDriftState(state: TraitDriftState): void {
  state.traits.clear()
  state.totalAbsDelta = 0
  state.totalChanges = 0
  state.lastUpdateTick = 0
}

export function serializeTraitDriftState(state: TraitDriftState) {
  const traits = [...state.traits.entries()]
    .sort(([a], [b]) => byLexical(a, b))
    .map(([, entry]) =>
      Object.freeze({
        traitId: entry.traitId,
        buffer: Object.freeze(entry.buffer.map((e) => Object.freeze({ ...e }))),
        consumedEpisodeIds: Object.freeze([...entry.consumedEpisodeIds]),
        positiveCount: entry.positiveCount,
        negativeCount: entry.negativeCount,
        netScore: entry.netScore,
        cumulativeDelta: entry.cumulativeDelta,
        totalAbsDelta: entry.totalAbsDelta,
        driftCount: entry.driftCount,
        lastDriftTick: entry.lastDriftTick,
        lastAppliedEpisodeIds: Object.freeze([...entry.lastAppliedEpisodeIds]),
      }),
    )
  return Object.freeze({
    config: Object.freeze({ ...state.config }),
    traits: Object.freeze(traits),
    totalAbsDelta: state.totalAbsDelta,
    totalChanges: state.totalChanges,
    lastUpdateTick: state.lastUpdateTick,
  })
}

export function restoreTraitDriftState(
  data: SerializedAgentLearningState['traitDrift'],
  pacing?: EvolutionPacingProfile | null,
): TraitDriftState {
  const config = defaultTraitDriftConfig(data.config)
  const traits = new Map<string, TraitEvidenceState>()
  let totalAbsCheck = 0
  let totalChangesCheck = 0
  if (!Array.isArray(data.traits) || data.traits.length > LEARNING_LIMITS.hardMaxTraitDriftRules) {
    throw new RangeError('Serialized drift history exceeds trait limit')
  }
  for (const raw of data.traits) {
    const traitId = ContentIdSchema.parse(raw.traitId)
    if (traits.has(traitId)) throw new Error(`Duplicate trait drift state: ${traitId}`)
    if (!Array.isArray(raw.buffer) || raw.buffer.length > config.maxEvidenceRefs) {
      throw new RangeError(`Serialized trait drift buffer exceeds limit for ${traitId}`)
    }
    const buffer: TraitEvidenceEntry[] = raw.buffer.map((item: TraitEvidenceEntry) =>
      Object.freeze({
        episodeId: item.episodeId,
        tick: assertTick(item.tick, `traitDrift.${traitId}.tick`),
        eventSequence: item.eventSequence === null
          ? null
          : assertPositiveInt(item.eventSequence, `traitDrift.${traitId}.eventSequence`, LIMITS.tick),
        signedStrength: clampSigned(assertFinite(item.signedStrength, `traitDrift.${traitId}.strength`)),
        reason: item.reason,
      }),
    )
    const totalAbsDelta = assertFinite(raw.totalAbsDelta, `traitDrift.${traitId}.totalAbsDelta`)
    if (totalAbsDelta < 0 || totalAbsDelta > config.maxDeltaPerTraitPerRun + 1e-9) {
      throw new RangeError(`Serialized trait drift totalAbsDelta out of bounds for ${traitId}`)
    }
    const cumulativeDelta = assertFinite(raw.cumulativeDelta, `traitDrift.${traitId}.cumulativeDelta`)
    if (Math.abs(cumulativeDelta) > totalAbsDelta + 1e-9) {
      throw new RangeError(`Serialized trait drift cumulativeDelta exceeds totalAbsDelta for ${traitId}`)
    }
    const driftCount = assertTick(raw.driftCount, `traitDrift.${traitId}.driftCount`)
    totalAbsCheck += totalAbsDelta
    totalChangesCheck += driftCount
    const rawConsumed = raw.consumedEpisodeIds ?? raw.lastAppliedEpisodeIds
    if (!Array.isArray(raw.lastAppliedEpisodeIds) || raw.lastAppliedEpisodeIds.length > config.maxEvidenceRefs ||
        !Array.isArray(rawConsumed) || rawConsumed.length > MAX_DRIFT_CONSUMED_IDS ||
        [...rawConsumed, ...raw.lastAppliedEpisodeIds].some(id => typeof id !== 'string' || !id || id.length > 128)) {
      throw new RangeError(`Invalid serialized drift evidence IDs for ${traitId}`)
    }
    const consumedEpisodeIds = [...rawConsumed]
    const entry: TraitEvidenceState = {
      traitId,
      buffer,
      consumedEpisodeIds,
      positiveCount: assertTick(raw.positiveCount, `traitDrift.${traitId}.positiveCount`),
      negativeCount: assertTick(raw.negativeCount, `traitDrift.${traitId}.negativeCount`),
      netScore: assertFinite(raw.netScore, `traitDrift.${traitId}.netScore`),
      cumulativeDelta,
      totalAbsDelta,
      driftCount,
      lastDriftTick: raw.lastDriftTick === null ? null : assertTick(raw.lastDriftTick, `traitDrift.${traitId}.lastDriftTick`),
      lastAppliedEpisodeIds: Object.freeze([...raw.lastAppliedEpisodeIds]),
    }
    traits.set(traitId, entry)
  }
  const totalAbsDelta = assertFinite(data.totalAbsDelta, 'traitDrift.totalAbsDelta')
  const totalChanges = assertTick(data.totalChanges, 'traitDrift.totalChanges')
  if (
    totalAbsDelta < 0 ||
    totalAbsDelta > config.maxTotalDeltaPerRun + 1e-9 ||
    Math.abs(totalAbsDelta - totalAbsCheck) > 1e-6 ||
    totalChanges !== totalChangesCheck ||
    totalChanges > config.maxChangesPerRun
  ) {
    throw new RangeError('Serialized trait drift totals are inconsistent or out of bounds')
  }
  return {
    config,
    pacing: pacing ?? null,
    traits,
    totalAbsDelta,
    totalChanges,
    lastUpdateTick: assertTick(data.lastUpdateTick, 'traitDrift.lastUpdateTick'),
  }
}

// ---------- Run-scoped social alliances with hysteresis ----------

export function defaultAllianceConfig(overrides?: Partial<AllianceConfig>): AllianceConfig {
  const maxRelations = assertPositiveInt(
    overrides?.maxRelations ?? LIMITS.agents,
    'alliances.maxRelations',
    LEARNING_LIMITS.hardMaxRelations,
  )
  const formThreshold = assertFinite(overrides?.formThreshold ?? 0.45, 'alliances.formThreshold')
  const breakThreshold = assertFinite(overrides?.breakThreshold ?? 0.15, 'alliances.breakThreshold')
  if (breakThreshold < -1 || formThreshold > 1 || breakThreshold >= formThreshold) {
    throw new RangeError('alliances must satisfy -1 <= breakThreshold < formThreshold <= 1')
  }
  const trustAlpha = assertUnit(overrides?.trustAlpha ?? 0.2, 'alliances.trustAlpha')
  if (trustAlpha <= 0) throw new RangeError('alliances.trustAlpha must be > 0')
  const maxTrustStepDelta = assertFinite(overrides?.maxTrustStepDelta ?? 0.25, 'alliances.maxTrustStepDelta')
  if (maxTrustStepDelta <= 0 || maxTrustStepDelta > 1) {
    throw new RangeError('alliances.maxTrustStepDelta must be within (0, 1]')
  }
  const cooldownTicks = assertTick(overrides?.cooldownTicks ?? 60, 'alliances.cooldownTicks')
  const maxEvidenceRefs = assertPositiveInt(
    overrides?.maxEvidenceRefs ?? 24,
    'alliances.maxEvidenceRefs',
    LEARNING_LIMITS.hardMaxEvidenceRefs,
  )
  return Object.freeze({
    maxRelations,
    formThreshold,
    breakThreshold,
    trustAlpha,
    maxTrustStepDelta,
    cooldownTicks,
    maxEvidenceRefs,
  })
}

export function createAllianceState(overrides?: Partial<AllianceConfig>): AllianceState {
  return {
    config: defaultAllianceConfig(overrides),
    relations: new Map(),
    totalTransitions: 0,
    lastUpdateTick: 0,
  }
}

export function updateAllianceRelation(
  state: AllianceState,
  selfAgentId: AgentId,
  input: AllianceUpdateInput,
): AllianceUpdateResult {
  const { config } = state
  const tick = assertTick(input.tick, 'alliance.tick')
  const counterpartAgentId = AgentIdSchema.parse(input.counterpartAgentId)
  if (counterpartAgentId === selfAgentId) {
    throw new RangeError(`Agent ${selfAgentId} cannot form an alliance with itself`)
  }
  const reward = clampSigned(assertFinite(input.reward, 'alliance.reward'), 'alliance.reward')

  let evictedAgentId: AgentId | null = null
  const existing = state.relations.get(counterpartAgentId)
  if (!existing && state.relations.size >= config.maxRelations) {
    let worstId: AgentId | null = null
    let worst: AllianceRelation | null = null
    for (const [id, rel] of state.relations.entries()) {
      if (
        !worst ||
        rel.lastInteractionTick < worst.lastInteractionTick ||
        (rel.lastInteractionTick === worst.lastInteractionTick && byLexical(id, worstId!) < 0)
      ) {
        worstId = id
        worst = rel
      }
    }
    if (worstId !== null) {
      state.relations.delete(worstId)
      evictedAgentId = worstId
    }
  }

  const previousTrust = existing?.trust ?? 0
  const targetSignal = input.kind === 'cooperation'
    ? Math.max(0.25, Math.abs(reward))
    : input.kind === 'conflict'
      ? -Math.max(0.25, Math.abs(reward))
      : reward * 0.5
  const rawDelta = config.trustAlpha * (targetSignal - previousTrust)
  const delta = normalizeZero(clamp(rawDelta, -config.maxTrustStepDelta, config.maxTrustStepDelta, 'alliance.delta'))
  const nextTrust = normalizeZero(clampSigned(previousTrust + delta, 'alliance.trust'))

  const evidenceList = existing ? [...existing.evidenceEpisodeIds] : []
  if (!evidenceList.includes(input.episodeId)) {
    evidenceList.push(input.episodeId)
    if (evidenceList.length > config.maxEvidenceRefs) {
      evidenceList.splice(0, evidenceList.length - config.maxEvidenceRefs)
    }
  }

  const prevAllied = existing?.allied ?? false
  const canTransition = existing?.lastTransitionTick === null ||
    existing?.lastTransitionTick === undefined ||
    tick - existing.lastTransitionTick >= config.cooldownTicks
  let allied = prevAllied
  let transition: 'formed' | 'broken' | null = null
  let formedAtTick = existing?.formedAtTick ?? null
  let brokenAtTick = existing?.brokenAtTick ?? null
  let lastTransitionTick = existing?.lastTransitionTick ?? null

  if (!prevAllied && canTransition && nextTrust >= config.formThreshold) {
    allied = true
    transition = 'formed'
    formedAtTick = tick
    lastTransitionTick = tick
    state.totalTransitions += 1
  } else if (prevAllied && canTransition && nextTrust < config.breakThreshold) {
    allied = false
    transition = 'broken'
    brokenAtTick = tick
    lastTransitionTick = tick
    state.totalTransitions += 1
  }

  const relation: AllianceRelation = Object.freeze({
    counterpartAgentId,
    trust: nextTrust,
    allied,
    interactionCount: (existing?.interactionCount ?? 0) + 1,
    cooperationCount: (existing?.cooperationCount ?? 0) + (input.kind === 'cooperation' ? 1 : 0),
    conflictCount: (existing?.conflictCount ?? 0) + (input.kind === 'conflict' ? 1 : 0),
    formedAtTick,
    brokenAtTick,
    lastTransitionTick,
    lastInteractionTick: existing ? Math.max(existing.lastInteractionTick, tick) : tick,
    evidenceEpisodeIds: Object.freeze(evidenceList),
  })

  state.relations.set(counterpartAgentId, relation)
  if (tick > state.lastUpdateTick) state.lastUpdateTick = tick

  return Object.freeze({
    relation,
    previousTrust,
    nextTrust,
    delta,
    transition,
    evictedAgentId,
  })
}

export function snapshotAlliances(
  state: AllianceState,
  currentTick = state.lastUpdateTick,
): AllianceSnapshot {
  const safeTick = assertTick(currentTick, 'alliances.snapshotTick')
  const relations = [...state.relations.entries()]
    .sort(([a], [b]) => byLexical(a, b))
    .map(([, rel]) =>
      Object.freeze({ ...rel, evidenceEpisodeIds: Object.freeze([...rel.evidenceEpisodeIds]) }),
    )
  const activeAllyCount = relations.filter((rel) => rel.allied).length
  return Object.freeze({
    kind: 'allianceSnapshot',
    tick: safeTick,
    relationCount: relations.length,
    activeAllyCount,
    totalTransitions: state.totalTransitions,
    relations: Object.freeze(relations),
  })
}

export function clearAllianceState(state: AllianceState): void {
  state.relations.clear()
  state.totalTransitions = 0
  state.lastUpdateTick = 0
}

export function serializeAllianceState(state: AllianceState) {
  const relations = [...state.relations.entries()]
    .sort(([a], [b]) => byLexical(a, b))
    .map(([, rel]) =>
      Object.freeze({ ...rel, evidenceEpisodeIds: Object.freeze([...rel.evidenceEpisodeIds]) }),
    )
  return Object.freeze({
    config: Object.freeze({ ...state.config }),
    relations: Object.freeze(relations),
    totalTransitions: state.totalTransitions,
    lastUpdateTick: state.lastUpdateTick,
  })
}

export function restoreAllianceState(
  data: ReturnType<typeof serializeAllianceState>,
  selfAgentId: AgentId,
): AllianceState {
  const config = defaultAllianceConfig(data.config)
  if (!Array.isArray(data.relations) || data.relations.length > config.maxRelations) {
    throw new RangeError('Serialized alliance relations exceed maxRelations')
  }
  const relations = new Map<AgentId, AllianceRelation>()
  for (const raw of data.relations) {
    const counterpartAgentId = AgentIdSchema.parse(raw.counterpartAgentId)
    if (counterpartAgentId === selfAgentId) {
      throw new RangeError(`Serialized alliance references self: ${selfAgentId}`)
    }
    if (relations.has(counterpartAgentId)) {
      throw new Error(`Duplicate alliance relation: ${counterpartAgentId}`)
    }
    const trust = assertFinite(raw.trust, `alliance.${counterpartAgentId}.trust`)
    if (trust < -1 || trust > 1) {
      throw new RangeError(`Serialized alliance trust out of bounds for ${counterpartAgentId}`)
    }
    if (!Array.isArray(raw.evidenceEpisodeIds) || raw.evidenceEpisodeIds.length > config.maxEvidenceRefs) {
      throw new RangeError(`Serialized alliance evidence exceeds limit for ${counterpartAgentId}`)
    }
    relations.set(
      counterpartAgentId,
      Object.freeze({
        counterpartAgentId,
        trust,
        allied: Boolean(raw.allied),
        interactionCount: assertTick(raw.interactionCount, `alliance.${counterpartAgentId}.interactionCount`),
        cooperationCount: assertTick(raw.cooperationCount, `alliance.${counterpartAgentId}.cooperationCount`),
        conflictCount: assertTick(raw.conflictCount, `alliance.${counterpartAgentId}.conflictCount`),
        formedAtTick: raw.formedAtTick === null ? null : assertTick(raw.formedAtTick, `alliance.${counterpartAgentId}.formedAtTick`),
        brokenAtTick: raw.brokenAtTick === null ? null : assertTick(raw.brokenAtTick, `alliance.${counterpartAgentId}.brokenAtTick`),
        lastTransitionTick: raw.lastTransitionTick === null ? null : assertTick(raw.lastTransitionTick, `alliance.${counterpartAgentId}.lastTransitionTick`),
        lastInteractionTick: assertTick(raw.lastInteractionTick, `alliance.${counterpartAgentId}.lastInteractionTick`),
        evidenceEpisodeIds: Object.freeze([...raw.evidenceEpisodeIds]),
      }),
    )
  }
  return {
    config,
    relations,
    totalTransitions: assertTick(data.totalTransitions, 'alliances.totalTransitions'),
    lastUpdateTick: assertTick(data.lastUpdateTick, 'alliances.lastUpdateTick'),
  }
}
