import {
  assertFinite,
  assertUnit,
  clamp,
  clampSigned,
  normalizeZero,
} from '../personality/state'
import { PERSONALITY_DIMENSIONS } from '../personality/types'
import type { DimensionVector, PersonalityDimension } from '../personality/types'
import {
  DEFAULT_INTERNAL_STATE_VALUES,
  INTERNAL_STATE_KEYS,
  INTERNAL_STATE_LIMITS,
} from './types'
import type {
  InternalStateBandThresholds,
  InternalStateConfig,
  InternalStateConfigOverrides,
  InternalStateCooldownConfig,
  InternalStateDecayHalfLives,
  InternalStateKey,
  InternalStateSoftFloors,
  InternalStateValues,
  PersonalitySensitivity,
} from './types'

const DEFAULT_POSITIVE_BANDS: InternalStateBandThresholds = Object.freeze({
  lowEnter: 0.28,
  lowExit: 0.36,
  elevatedEnter: 0.65,
  elevatedExit: 0.58,
  highEnter: 0.78,
  highExit: 0.68,
})

const DEFAULT_STRAIN_BANDS: InternalStateBandThresholds = Object.freeze({
  lowEnter: 0,
  lowExit: 0,
  elevatedEnter: 0.42,
  elevatedExit: 0.32,
  highEnter: 0.72,
  highExit: 0.62,
})

export const DEFAULT_DECAY_HALF_LIVES: InternalStateDecayHalfLives = Object.freeze({
  confidence: 360,
  morale: 300,
  frustration: 90,
  focus: 180,
  mentalFatigue: 240,
  perceivedUrgency: 90,
  goalCommitment: 420,
})

export const DEFAULT_COOLDOWN_CONFIG: InternalStateCooldownConfig = Object.freeze({
  failureBurstWindowTicks: 18,
  failureBurstDampingStep: 0.5,
  failureMinMultiplier: 0.25,
  recoveryCooldownTicks: 6,
  recoveryMinEffectiveness: 0.5,
  signalCooldownTicks: 6,
})

export const DEFAULT_SOFT_FLOORS: InternalStateSoftFloors = Object.freeze({
  confidence: 0.08,
  morale: 0.08,
  focus: 0.1,
  goalCommitment: 0.12,
  maxOrganicFrustration: 0.94,
  maxOrganicFatigue: 0.94,
  maxInactivityFrustration: 0.45,
})

export const DEFAULT_BANDS: Readonly<Record<InternalStateKey, InternalStateBandThresholds>> = Object.freeze({
  confidence: DEFAULT_POSITIVE_BANDS,
  morale: DEFAULT_POSITIVE_BANDS,
  frustration: DEFAULT_STRAIN_BANDS,
  focus: DEFAULT_POSITIVE_BANDS,
  mentalFatigue: DEFAULT_STRAIN_BANDS,
  perceivedUrgency: DEFAULT_STRAIN_BANDS,
  goalCommitment: DEFAULT_POSITIVE_BANDS,
})

export const DEFAULT_INTERNAL_STATE_CONFIG: InternalStateConfig = Object.freeze({
  maxStepDelta: 0.18,
  decayHalfLives: DEFAULT_DECAY_HALF_LIVES,
  cooldowns: DEFAULT_COOLDOWN_CONFIG,
  softFloors: DEFAULT_SOFT_FLOORS,
  deadlineHorizonTicks: 120,
  minSignalDelta: 0.03,
  maxSignalHistory: 64,
  maxPendingSignals: 64,
  maxRecentEventIds: 64,
  maxDecisionContribution: 0.2,
  maxContextEffect: 0.25,
  personalitySensitivityScale: 1,
  bands: DEFAULT_BANDS,
})

export const NEUTRAL_DIMENSIONS: DimensionVector = Object.freeze({
  persistence: 0,
  adaptability: 0,
  riskTolerance: 0,
  creativity: 0,
  planning: 0,
  cooperation: 0,
  competitiveness: 0,
  selfControl: 0,
  curiosity: 0,
  learningRate: 0,
  emotionalStability: 0,
  resourceEfficiency: 0,
})

export function assertPositiveInt(value: number, label: string, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > max) {
    throw new RangeError(`${label} must be an integer within [1, ${max}], received ${String(value)}`)
  }
  return normalizeZero(value)
}

export function assertNonNegativeInt(value: number, label: string, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > max) {
    throw new RangeError(`${label} must be an integer within [0, ${max}], received ${String(value)}`)
  }
  return normalizeZero(value)
}

function assertPositiveFinite(value: number, label: string, max: number): number {
  const finite = assertFinite(value, label)
  if (finite <= 0 || finite > max) {
    throw new RangeError(`${label} must be within (0, ${max}], received ${finite}`)
  }
  return finite
}

function resolveBandsForKey(
  key: InternalStateKey,
  defaults: InternalStateBandThresholds,
  override?: Readonly<Partial<InternalStateBandThresholds>> | undefined,
): InternalStateBandThresholds {
  const lowEnter = assertUnit(override?.lowEnter ?? defaults.lowEnter, `bands.${key}.lowEnter`)
  const lowExit = assertUnit(override?.lowExit ?? defaults.lowExit, `bands.${key}.lowExit`)
  const elevatedEnter = assertUnit(override?.elevatedEnter ?? defaults.elevatedEnter, `bands.${key}.elevatedEnter`)
  const elevatedExit = assertUnit(override?.elevatedExit ?? defaults.elevatedExit, `bands.${key}.elevatedExit`)
  const highEnter = assertUnit(override?.highEnter ?? defaults.highEnter, `bands.${key}.highEnter`)
  const highExit = assertUnit(override?.highExit ?? defaults.highExit, `bands.${key}.highExit`)

  if (lowEnter > lowExit) {
    throw new RangeError(`bands.${key} requires lowEnter (${lowEnter}) <= lowExit (${lowExit})`)
  }
  if (elevatedExit > elevatedEnter) {
    throw new RangeError(`bands.${key} requires elevatedExit (${elevatedExit}) <= elevatedEnter (${elevatedEnter})`)
  }
  if (highExit > highEnter) {
    throw new RangeError(`bands.${key} requires highExit (${highExit}) <= highEnter (${highEnter})`)
  }
  if (elevatedEnter > highEnter) {
    throw new RangeError(`bands.${key} requires elevatedEnter (${elevatedEnter}) <= highEnter (${highEnter})`)
  }
  if (lowEnter > 0 && lowExit > elevatedEnter) {
    throw new RangeError(`bands.${key} requires lowExit (${lowExit}) <= elevatedEnter (${elevatedEnter})`)
  }
  return Object.freeze({ lowEnter, lowExit, elevatedEnter, elevatedExit, highEnter, highExit })
}

/** Validate and freeze an internal-state configuration, leaving the caller input untouched. */
export function resolveInternalStateConfig(overrides?: InternalStateConfigOverrides | undefined): InternalStateConfig {
  const maxStepDelta = assertPositiveFinite(
    overrides?.maxStepDelta ?? DEFAULT_INTERNAL_STATE_CONFIG.maxStepDelta,
    'config.maxStepDelta',
    INTERNAL_STATE_LIMITS.maxStepDelta,
  )

  const halfLives = {} as Record<InternalStateKey, number>
  for (const key of INTERNAL_STATE_KEYS) {
    halfLives[key] = assertPositiveFinite(
      overrides?.decayHalfLives?.[key] ?? DEFAULT_DECAY_HALF_LIVES[key],
      `config.decayHalfLives.${key}`,
      INTERNAL_STATE_LIMITS.maxHalfLifeTicks,
    )
  }

  const failureBurstWindowTicks = assertNonNegativeInt(
    overrides?.cooldowns?.failureBurstWindowTicks ?? DEFAULT_COOLDOWN_CONFIG.failureBurstWindowTicks,
    'config.cooldowns.failureBurstWindowTicks',
    INTERNAL_STATE_LIMITS.maxCooldownTicks,
  )
  const failureBurstDampingStep = assertFinite(
    overrides?.cooldowns?.failureBurstDampingStep ?? DEFAULT_COOLDOWN_CONFIG.failureBurstDampingStep,
    'config.cooldowns.failureBurstDampingStep',
  )
  if (failureBurstDampingStep < 0 || failureBurstDampingStep > 4) {
    throw new RangeError('config.cooldowns.failureBurstDampingStep must be within [0, 4]')
  }
  const failureMinMultiplier = assertUnit(
    overrides?.cooldowns?.failureMinMultiplier ?? DEFAULT_COOLDOWN_CONFIG.failureMinMultiplier,
    'config.cooldowns.failureMinMultiplier',
  )
  if (failureMinMultiplier <= 0) {
    throw new RangeError('config.cooldowns.failureMinMultiplier must be > 0')
  }
  const recoveryCooldownTicks = assertNonNegativeInt(
    overrides?.cooldowns?.recoveryCooldownTicks ?? DEFAULT_COOLDOWN_CONFIG.recoveryCooldownTicks,
    'config.cooldowns.recoveryCooldownTicks',
    INTERNAL_STATE_LIMITS.maxCooldownTicks,
  )
  const recoveryMinEffectiveness = assertUnit(
    overrides?.cooldowns?.recoveryMinEffectiveness ?? DEFAULT_COOLDOWN_CONFIG.recoveryMinEffectiveness,
    'config.cooldowns.recoveryMinEffectiveness',
  )
  if (recoveryMinEffectiveness <= 0) {
    throw new RangeError('config.cooldowns.recoveryMinEffectiveness must be > 0')
  }
  const signalCooldownTicks = assertNonNegativeInt(
    overrides?.cooldowns?.signalCooldownTicks ?? DEFAULT_COOLDOWN_CONFIG.signalCooldownTicks,
    'config.cooldowns.signalCooldownTicks',
    INTERNAL_STATE_LIMITS.maxCooldownTicks,
  )

  const softFloors: InternalStateSoftFloors = Object.freeze({
    confidence: assertUnit(overrides?.softFloors?.confidence ?? DEFAULT_SOFT_FLOORS.confidence, 'config.softFloors.confidence'),
    morale: assertUnit(overrides?.softFloors?.morale ?? DEFAULT_SOFT_FLOORS.morale, 'config.softFloors.morale'),
    focus: assertUnit(overrides?.softFloors?.focus ?? DEFAULT_SOFT_FLOORS.focus, 'config.softFloors.focus'),
    goalCommitment: assertUnit(
      overrides?.softFloors?.goalCommitment ?? DEFAULT_SOFT_FLOORS.goalCommitment,
      'config.softFloors.goalCommitment',
    ),
    maxOrganicFrustration: assertUnit(
      overrides?.softFloors?.maxOrganicFrustration ?? DEFAULT_SOFT_FLOORS.maxOrganicFrustration,
      'config.softFloors.maxOrganicFrustration',
    ),
    maxOrganicFatigue: assertUnit(
      overrides?.softFloors?.maxOrganicFatigue ?? DEFAULT_SOFT_FLOORS.maxOrganicFatigue,
      'config.softFloors.maxOrganicFatigue',
    ),
    maxInactivityFrustration: assertUnit(
      overrides?.softFloors?.maxInactivityFrustration ?? DEFAULT_SOFT_FLOORS.maxInactivityFrustration,
      'config.softFloors.maxInactivityFrustration',
    ),
  })
  if (softFloors.maxOrganicFrustration <= 0.5 || softFloors.maxOrganicFatigue <= 0.5) {
    throw new RangeError('config.softFloors organic strain caps must exceed 0.5')
  }
  if (softFloors.maxInactivityFrustration > softFloors.maxOrganicFrustration) {
    throw new RangeError('config.softFloors.maxInactivityFrustration cannot exceed maxOrganicFrustration')
  }
  if (
    softFloors.confidence >= 0.5 ||
    softFloors.morale >= 0.5 ||
    softFloors.focus >= 0.5 ||
    softFloors.goalCommitment >= 0.5
  ) {
    throw new RangeError('config.softFloors readiness floors must remain below baseline 0.5')
  }

  const deadlineHorizonTicks = assertPositiveInt(
    overrides?.deadlineHorizonTicks ?? DEFAULT_INTERNAL_STATE_CONFIG.deadlineHorizonTicks,
    'config.deadlineHorizonTicks',
    INTERNAL_STATE_LIMITS.maxDeadlineHorizonTicks,
  )
  const minSignalDelta = assertPositiveFinite(
    overrides?.minSignalDelta ?? DEFAULT_INTERNAL_STATE_CONFIG.minSignalDelta,
    'config.minSignalDelta',
    1,
  )
  const maxSignalHistory = assertPositiveInt(
    overrides?.maxSignalHistory ?? DEFAULT_INTERNAL_STATE_CONFIG.maxSignalHistory,
    'config.maxSignalHistory',
    INTERNAL_STATE_LIMITS.maxSignalHistory,
  )
  const maxPendingSignals = assertPositiveInt(
    overrides?.maxPendingSignals ?? DEFAULT_INTERNAL_STATE_CONFIG.maxPendingSignals,
    'config.maxPendingSignals',
    INTERNAL_STATE_LIMITS.maxPendingSignals,
  )
  const maxRecentEventIds = assertPositiveInt(
    overrides?.maxRecentEventIds ?? DEFAULT_INTERNAL_STATE_CONFIG.maxRecentEventIds,
    'config.maxRecentEventIds',
    INTERNAL_STATE_LIMITS.maxRecentEventIds,
  )
  const maxDecisionContribution = assertFinite(
    overrides?.maxDecisionContribution ?? DEFAULT_INTERNAL_STATE_CONFIG.maxDecisionContribution,
    'config.maxDecisionContribution',
  )
  if (maxDecisionContribution < 0 || maxDecisionContribution > INTERNAL_STATE_LIMITS.maxDecisionContribution) {
    throw new RangeError(
      `config.maxDecisionContribution must be within [0, ${INTERNAL_STATE_LIMITS.maxDecisionContribution}]`,
    )
  }
  const maxContextEffect = assertFinite(
    overrides?.maxContextEffect ?? DEFAULT_INTERNAL_STATE_CONFIG.maxContextEffect,
    'config.maxContextEffect',
  )
  if (maxContextEffect < 0 || maxContextEffect > INTERNAL_STATE_LIMITS.maxContextEffect) {
    throw new RangeError(`config.maxContextEffect must be within [0, ${INTERNAL_STATE_LIMITS.maxContextEffect}]`)
  }
  const personalitySensitivityScale = assertFinite(
    overrides?.personalitySensitivityScale ?? DEFAULT_INTERNAL_STATE_CONFIG.personalitySensitivityScale,
    'config.personalitySensitivityScale',
  )
  if (personalitySensitivityScale < 0 || personalitySensitivityScale > 1.5) {
    throw new RangeError('config.personalitySensitivityScale must be within [0, 1.5]')
  }

  const bands = {} as Record<InternalStateKey, InternalStateBandThresholds>
  for (const key of INTERNAL_STATE_KEYS) {
    bands[key] = resolveBandsForKey(key, DEFAULT_BANDS[key], overrides?.bands?.[key])
  }

  return Object.freeze({
    maxStepDelta,
    decayHalfLives: Object.freeze(halfLives),
    cooldowns: Object.freeze({
      failureBurstWindowTicks,
      failureBurstDampingStep,
      failureMinMultiplier,
      recoveryCooldownTicks,
      recoveryMinEffectiveness,
      signalCooldownTicks,
    }),
    softFloors,
    deadlineHorizonTicks,
    minSignalDelta,
    maxSignalHistory,
    maxPendingSignals,
    maxRecentEventIds,
    maxDecisionContribution,
    maxContextEffect,
    personalitySensitivityScale,
    bands: Object.freeze(bands),
  })
}

/** Validate and freeze a complete `DimensionVector` snapshot without mutating the source. */
export function normalizeDimensions(input?: Readonly<Partial<DimensionVector>> | undefined): DimensionVector {
  const result = {} as Record<PersonalityDimension, number>
  for (const dimension of PERSONALITY_DIMENSIONS) {
    const raw = input?.[dimension]
    if (raw === undefined) {
      result[dimension] = 0
    } else {
      const finite = assertFinite(raw, `dimensions.${dimension}`)
      if (finite < -1 || finite > 1) {
        throw new RangeError(`dimensions.${dimension} must be within [-1, 1], received ${finite}`)
      }
      result[dimension] = finite
    }
  }
  return Object.freeze(result)
}

/** Create a detached, frozen `InternalStateValues` record with every field validated in `[0, 1]`. */
export function createInternalStateValues(
  overrides?: Readonly<Partial<InternalStateValues>> | undefined,
): InternalStateValues {
  const values = {} as Record<InternalStateKey, number>
  for (const key of INTERNAL_STATE_KEYS) {
    const raw = overrides?.[key]
    values[key] = raw === undefined
      ? DEFAULT_INTERNAL_STATE_VALUES[key]
      : assertUnit(raw, `internalStates.${key}`)
  }
  return Object.freeze(values)
}

function boundedFactor(rawDelta: number, scale: number, min = 0.55, max = 1.45): number {
  const scaled = 1 + clampSigned(rawDelta, 'sensitivity.rawDelta') * scale
  return normalizeZero(clamp(scaled, min, max, 'sensitivity.factor'))
}

/**
 * Derive bounded, strictly positive sensitivity multipliers from a frozen personality vector.
 * At `NEUTRAL_DIMENSIONS` (all `0`), every multiplier is exactly `1`.
 */
export function resolvePersonalitySensitivity(
  dimensions: DimensionVector,
  sensitivityScale = DEFAULT_INTERNAL_STATE_CONFIG.personalitySensitivityScale,
): PersonalitySensitivity {
  const dims = normalizeDimensions(dimensions)
  const scale = assertFinite(sensitivityScale, 'personalitySensitivityScale')
  if (scale < 0 || scale > 1.5) {
    throw new RangeError('personalitySensitivityScale must be within [0, 1.5]')
  }

  return Object.freeze({
    failureImpact: boundedFactor(
      -0.3 * dims.emotionalStability - 0.15 * dims.persistence - 0.1 * dims.riskTolerance + 0.1 * dims.competitiveness,
      scale,
    ),
    frustrationGain: boundedFactor(
      -0.35 * dims.emotionalStability - 0.25 * dims.selfControl + 0.15 * dims.competitiveness - 0.1 * dims.adaptability,
      scale,
    ),
    frustrationDecay: boundedFactor(
      0.3 * dims.emotionalStability + 0.25 * dims.selfControl + 0.2 * dims.adaptability,
      scale,
    ),
    successGain: boundedFactor(
      0.2 * dims.competitiveness + 0.15 * dims.persistence + 0.1 * dims.learningRate,
      scale,
    ),
    discoveryGain: boundedFactor(
      0.3 * dims.curiosity + 0.15 * dims.creativity + 0.15 * dims.adaptability + 0.1 * dims.learningRate,
      scale,
    ),
    inactivityFriction: boundedFactor(
      0.25 * dims.curiosity + 0.2 * dims.riskTolerance + 0.15 * dims.competitiveness - 0.25 * dims.selfControl,
      scale,
    ),
    deadlineSensitivity: boundedFactor(
      0.25 * dims.planning + 0.2 * dims.competitiveness - 0.15 * dims.riskTolerance - 0.1 * dims.emotionalStability,
      scale,
    ),
    fatigueBuildup: boundedFactor(
      -0.25 * dims.resourceEfficiency - 0.2 * dims.selfControl - 0.15 * dims.emotionalStability,
      scale,
    ),
    recoveryGain: boundedFactor(
      0.25 * dims.selfControl + 0.2 * dims.resourceEfficiency + 0.2 * dims.emotionalStability,
      scale,
    ),
    socialSupportGain: boundedFactor(
      0.35 * dims.cooperation + 0.15 * dims.emotionalStability,
      scale,
    ),
    commitmentResilience: boundedFactor(
      0.35 * dims.persistence + 0.15 * dims.planning + 0.15 * dims.selfControl - 0.1 * dims.adaptability,
      scale,
    ),
    replanRelief: boundedFactor(
      0.3 * dims.adaptability + 0.2 * dims.creativity + 0.15 * dims.selfControl,
      scale,
    ),
    focusRetention: boundedFactor(
      0.3 * dims.selfControl + 0.2 * dims.planning + 0.1 * dims.emotionalStability,
      scale,
    ),
  })
}
