/**
 * Fictional evolution pacing profiles controlling how rapidly runtime evidence
 * can accumulate into capability practice gains, trait drift, and emergent traits.
 *
 * Relative rates are referenced to `standard = 1.0`:
 * - `disabled` (`0.0x`): blocks emergent trait progression, trait drift, and practice gains.
 * - `slow` (`0.5x`): long warmup (900 ticks / 30 s), higher evidence/span/cooldown gates, halved step deltas.
 * - `standard` (`1.0x`): calibrated to prevent rapid short-run evolution (360 ticks / 12 s warmup) while allowing sustained meaningful evidence to progress.
 * - `accelerated` (`1.5x`): faster sandbox experimentation (60 ticks / 2 s warmup, 1.5x step deltas) while keeping meaningful-evidence filtering and hard per-trait/per-run caps intact.
 *
 * Zero Node or browser globals; pure deterministic ES2022.
 */

export const EVOLUTION_PACING_MODES = [
  'disabled',
  'slow',
  'standard',
  'accelerated',
] as const

export type EvolutionPacingMode = (typeof EVOLUTION_PACING_MODES)[number]

export const DEFAULT_EVOLUTION_PACING: EvolutionPacingMode = 'standard'

export const EVOLUTION_PACING_LIMITS = Object.freeze({
  maxMinElapsedTick: 108_000,
  maxMultiplier: 32,
  minDecayMultiplier: 0.05,
  maxDecayMultiplier: 4,
  maxWindowMultiplier: 16,
  maxFreshReinforcementScoreRatio: 1,
})

export interface EvolutionPacingProfile {
  readonly mode: EvolutionPacingMode
  /** Nominal progression rate relative to `standard = 1.0` (0 for disabled). */
  readonly relativeRate: number
  /** Whether emergent trait activation and reinforcement are permitted. */
  readonly emergenceEnabled: boolean
  /** Whether slow catalog trait drift is permitted. */
  readonly driftEnabled: boolean
  /** Whether practice capability gains are permitted. */
  readonly practiceEnabled: boolean
  /** Minimum absolute simulation tick before emergent traits or drift may trigger. */
  readonly minElapsedTick: number
  /** Multipliers applied to validated emergence rule thresholds. */
  readonly countMultiplier: number
  readonly distinctTickMultiplier: number
  readonly spanMultiplier: number
  readonly thresholdMultiplier: number
  readonly cooldownMultiplier: number
  readonly stepDeltaMultiplier: number
  readonly maxIntensityMultiplier: number
  readonly decayMultiplier: number
  readonly windowMultiplier: number
  /** When true, already-consumed episodes cannot re-activate a deactivated rule. */
  readonly requireFreshForReactivation: boolean
  /** Fraction of effective activationThreshold that fresh episodes alone must reach to reinforce. */
  readonly freshReinforcementScoreRatio: number
  /** Multipliers applied to trait drift config. */
  readonly driftCountMultiplier: number
  readonly driftDistinctTickMultiplier: number
  readonly driftSpanMultiplier: number
  readonly driftCooldownMultiplier: number
  readonly driftStepMultiplier: number
  /** Multipliers applied to practice config. */
  readonly practiceRateMultiplier: number
  readonly practiceStepMultiplier: number
  readonly practiceCooldownMultiplier: number
  /** Structural meaning filters preventing low-salience routine loops from driving evolution. */
  readonly requireMeaningfulEvidence: boolean
  readonly minActionOutcomeRewardAbs: number
  readonly minRestRewardAbs: number
  readonly minRoutineSalience: number
  readonly description: string
}

export interface EvolutionPacingConfig {
  readonly mode: EvolutionPacingMode
  /** Optional explicit override for minimum elapsed simulation tick before progression. */
  readonly minElapsedTick?: number | undefined
  /** Optional override for whether low-salience routine episodes are filtered out. */
  readonly requireMeaningfulEvidence?: boolean | undefined
}

export interface PacingEpisodeLike {
  readonly kind: string
  readonly reward: number
  readonly salience: number
  readonly confidence: number
}

export interface MeaningfulnessResult {
  readonly meaningful: boolean
  readonly reason:
    | 'meaningful'
    | 'disabled'
    | 'zeroConfidence'
    | 'lowSalienceRoutine'
    | 'lowRewardRoutine'
}

export interface EffectiveEmergenceRuleParams {
  readonly enabled: boolean
  readonly minEpisodeCount: number
  readonly minDistinctTicks: number
  readonly minSpanTicks: number
  readonly minDistinctCounterparts: number
  readonly activationThreshold: number
  readonly deactivationThreshold: number
  readonly decayPerTick: number
  readonly evidenceWindowTicks: number
  readonly cooldownTicks: number
  readonly stepDelta: number
  readonly deactivationStepDelta: number
  readonly maxIntensity: number
  readonly minElapsedTick: number
  readonly requireFreshForReactivation: boolean
  readonly freshReinforcementScoreRatio: number
}

export interface EffectiveTraitDriftParams {
  readonly enabled: boolean
  readonly minElapsedTick: number
  readonly minEvidenceCount: number
  readonly minDistinctTicks: number
  readonly minSpanTicks: number
  readonly driftThreshold: number
  readonly maxStepDelta: number
  readonly cooldownTicks: number
}

export interface EffectivePracticeParams {
  readonly enabled: boolean
  readonly baseRate: number
  readonly maxStepGain: number
  readonly minIntervalTicks: number
}

const PACING_MODE_SET = new Set<string>(EVOLUTION_PACING_MODES)
const HIGH_SIGNAL_KINDS = new Set<string>([
  'discovery',
  'milestone',
  'interaction',
  'social',
  'setback',
])
const MAX_RULE_STEP_DELTA = 0.25
const MAX_TICK = 2_147_483_647

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value
}

function assertFinite(value: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${label} must be a finite number`)
  }
  return normalizeZero(value)
}

function assertIntegerInRange(value: number, min: number, max: number, label: string): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${label} must be an integer within [${min}, ${max}], received ${String(value)}`)
  }
  return normalizeZero(value)
}

export const EVOLUTION_PACING_PROFILES: Readonly<Record<EvolutionPacingMode, EvolutionPacingProfile>> =
  Object.freeze({
    disabled: Object.freeze({
      mode: 'disabled',
      relativeRate: 0,
      emergenceEnabled: false,
      driftEnabled: false,
      practiceEnabled: false,
      minElapsedTick: 0,
      countMultiplier: 1,
      distinctTickMultiplier: 1,
      spanMultiplier: 1,
      thresholdMultiplier: 1,
      cooldownMultiplier: 1,
      stepDeltaMultiplier: 0,
      maxIntensityMultiplier: 0,
      decayMultiplier: 1,
      windowMultiplier: 1,
      requireFreshForReactivation: true,
      freshReinforcementScoreRatio: 1,
      driftCountMultiplier: 1,
      driftDistinctTickMultiplier: 1,
      driftSpanMultiplier: 1,
      driftCooldownMultiplier: 1,
      driftStepMultiplier: 0,
      practiceRateMultiplier: 0,
      practiceStepMultiplier: 0,
      practiceCooldownMultiplier: 1,
      requireMeaningfulEvidence: true,
      minActionOutcomeRewardAbs: 0.25,
      minRestRewardAbs: 0.35,
      minRoutineSalience: 0.65,
      description: 'Prevents emergent trait progression, catalog trait drift, and practice capability gains.',
    }),
    slow: Object.freeze({
      mode: 'slow',
      relativeRate: 0.5,
      emergenceEnabled: true,
      driftEnabled: true,
      practiceEnabled: true,
      minElapsedTick: 900,
      countMultiplier: 2.0,
      distinctTickMultiplier: 2.0,
      spanMultiplier: 5.0,
      thresholdMultiplier: 1.6,
      cooldownMultiplier: 4.0,
      stepDeltaMultiplier: 0.5,
      maxIntensityMultiplier: 0.75,
      decayMultiplier: 0.1,
      windowMultiplier: 4.0,
      requireFreshForReactivation: true,
      freshReinforcementScoreRatio: 0.6,
      driftCountMultiplier: 2.0,
      driftDistinctTickMultiplier: 2.0,
      driftSpanMultiplier: 4.0,
      driftCooldownMultiplier: 4.0,
      driftStepMultiplier: 0.5,
      practiceRateMultiplier: 0.5,
      practiceStepMultiplier: 0.5,
      practiceCooldownMultiplier: 2.0,
      requireMeaningfulEvidence: true,
      minActionOutcomeRewardAbs: 0.3,
      minRestRewardAbs: 0.4,
      minRoutineSalience: 0.7,
      description: '0.5x rate: 900-tick (30s) warmup, doubled evidence counts, 5x span, 4x cooldown, halved steps.',
    }),
    standard: Object.freeze({
      mode: 'standard',
      relativeRate: 1.0,
      emergenceEnabled: true,
      driftEnabled: true,
      practiceEnabled: true,
      minElapsedTick: 360,
      countMultiplier: 1.4,
      distinctTickMultiplier: 1.5,
      spanMultiplier: 3.0,
      thresholdMultiplier: 1.25,
      cooldownMultiplier: 2.0,
      stepDeltaMultiplier: 1.0,
      maxIntensityMultiplier: 1.0,
      decayMultiplier: 0.25,
      windowMultiplier: 2.0,
      requireFreshForReactivation: true,
      freshReinforcementScoreRatio: 0.5,
      driftCountMultiplier: 1.4,
      driftDistinctTickMultiplier: 1.5,
      driftSpanMultiplier: 2.0,
      driftCooldownMultiplier: 2.0,
      driftStepMultiplier: 1.0,
      practiceRateMultiplier: 1.0,
      practiceStepMultiplier: 1.0,
      practiceCooldownMultiplier: 1.0,
      requireMeaningfulEvidence: true,
      minActionOutcomeRewardAbs: 0.25,
      minRestRewardAbs: 0.35,
      minRoutineSalience: 0.65,
      description: '1.0x reference rate: 360-tick (12s) warmup, meaningful-evidence filtering, 3x span, 2x cooldown.',
    }),
    accelerated: Object.freeze({
      mode: 'accelerated',
      relativeRate: 1.5,
      emergenceEnabled: true,
      driftEnabled: true,
      practiceEnabled: true,
      minElapsedTick: 60,
      countMultiplier: 1.0,
      distinctTickMultiplier: 1.0,
      spanMultiplier: 1.0,
      thresholdMultiplier: 1.0,
      cooldownMultiplier: 1.0,
      stepDeltaMultiplier: 1.5,
      maxIntensityMultiplier: 1.0,
      decayMultiplier: 0.5,
      windowMultiplier: 1.0,
      requireFreshForReactivation: true,
      freshReinforcementScoreRatio: 0.35,
      driftCountMultiplier: 1.0,
      driftDistinctTickMultiplier: 1.0,
      driftSpanMultiplier: 1.0,
      driftCooldownMultiplier: 1.0,
      driftStepMultiplier: 1.5,
      practiceRateMultiplier: 1.5,
      practiceStepMultiplier: 1.5,
      practiceCooldownMultiplier: 0.5,
      requireMeaningfulEvidence: true,
      minActionOutcomeRewardAbs: 0.25,
      minRestRewardAbs: 0.35,
      minRoutineSalience: 0.65,
      description: '1.5x sandbox rate: 60-tick (2s) warmup, mandatory meaningful-evidence filtering, baseline evidence gates, 1.5x steps, bounded caps preserved.',
    }),
  })

export function isEvolutionPacingMode(value: unknown): value is EvolutionPacingMode {
  return typeof value === 'string' && PACING_MODE_SET.has(value)
}

export function resolveEvolutionPacingConfig(
  input?: EvolutionPacingMode | EvolutionPacingConfig | null | undefined,
): EvolutionPacingConfig {
  if (input === undefined || input === null) {
    return Object.freeze({ mode: DEFAULT_EVOLUTION_PACING })
  }
  if (typeof input === 'string') {
    if (!isEvolutionPacingMode(input)) {
      throw new RangeError(`Invalid evolution pacing mode: ${String(input)}`)
    }
    return Object.freeze({ mode: input })
  }
  if (!isEvolutionPacingMode(input.mode)) {
    throw new RangeError(`Invalid evolution pacing mode: ${String(input.mode)}`)
  }
  const resolved: {
    mode: EvolutionPacingMode
    minElapsedTick?: number
    requireMeaningfulEvidence?: boolean
  } = { mode: input.mode }
  if (input.minElapsedTick !== undefined) {
    resolved.minElapsedTick = assertIntegerInRange(
      input.minElapsedTick,
      0,
      EVOLUTION_PACING_LIMITS.maxMinElapsedTick,
      'evolutionPacing.minElapsedTick',
    )
  }
  if (input.requireMeaningfulEvidence !== undefined) {
    if (typeof input.requireMeaningfulEvidence !== 'boolean') {
      throw new RangeError('evolutionPacing.requireMeaningfulEvidence must be a boolean')
    }
    if (!input.requireMeaningfulEvidence) {
      throw new RangeError(
        'evolutionPacing.requireMeaningfulEvidence cannot be disabled; meaningful evidence is mandatory across enabled modes',
      )
    }
    resolved.requireMeaningfulEvidence = input.requireMeaningfulEvidence
  }
  return Object.freeze(resolved)
}

export function getEvolutionPacingProfile(
  input?: EvolutionPacingMode | EvolutionPacingConfig | null | undefined,
): EvolutionPacingProfile {
  const config = resolveEvolutionPacingConfig(input)
  const base = EVOLUTION_PACING_PROFILES[config.mode]
  if (config.minElapsedTick === undefined && config.requireMeaningfulEvidence === undefined) {
    return base
  }
  if (config.mode === 'disabled') {
    return base
  }
  return Object.freeze({
    ...base,
    minElapsedTick: config.minElapsedTick ?? base.minElapsedTick,
    requireMeaningfulEvidence: config.requireMeaningfulEvidence ?? base.requireMeaningfulEvidence,
  })
}

/**
 * Determine whether an episode represents meaningful experience for evolution progression
 * under the active pacing profile. Prevents routine low-salience movement or idle rest
 * loops from driving rapid emergent trait progression across all enabled pacing modes.
 */
export function isEpisodeMeaningfulForPacing(
  episode: PacingEpisodeLike,
  profile: EvolutionPacingProfile | null,
): MeaningfulnessResult {
  if (profile !== null && !profile.emergenceEnabled && !profile.driftEnabled) {
    return Object.freeze({ meaningful: false, reason: 'disabled' })
  }
  const confidence = assertFinite(episode.confidence, 'episode.confidence')
  if (confidence <= 0) {
    return Object.freeze({ meaningful: false, reason: 'zeroConfidence' })
  }
  if (profile === null || !profile.requireMeaningfulEvidence) {
    return Object.freeze({ meaningful: true, reason: 'meaningful' })
  }
  if (HIGH_SIGNAL_KINDS.has(episode.kind)) {
    return Object.freeze({ meaningful: true, reason: 'meaningful' })
  }
  const salience = assertFinite(episode.salience, 'episode.salience')
  const absReward = Math.abs(assertFinite(episode.reward, 'episode.reward'))
  if (salience >= profile.minRoutineSalience) {
    return Object.freeze({ meaningful: true, reason: 'meaningful' })
  }
  if (episode.kind === 'rest') {
    return absReward >= profile.minRestRewardAbs
      ? Object.freeze({ meaningful: true, reason: 'meaningful' })
      : Object.freeze({ meaningful: false, reason: 'lowRewardRoutine' })
  }
  if (episode.kind === 'actionOutcome') {
    return absReward >= profile.minActionOutcomeRewardAbs
      ? Object.freeze({ meaningful: true, reason: 'meaningful' })
      : Object.freeze({ meaningful: false, reason: 'lowRewardRoutine' })
  }
  return Object.freeze({ meaningful: false, reason: 'lowSalienceRoutine' })
}

export function applyPacingToEmergenceRule(
  rule: {
    readonly enabled: boolean
    readonly minEpisodeCount: number
    readonly minDistinctTicks: number
    readonly minSpanTicks: number
    readonly minDistinctCounterparts: number
    readonly activationThreshold: number
    readonly deactivationThreshold: number
    readonly decayPerTick: number
    readonly evidenceWindowTicks: number
    readonly cooldownTicks: number
    readonly stepDelta: number
    readonly deactivationStepDelta: number
    readonly maxIntensity: number
  },
  profile: EvolutionPacingProfile | null,
  maxEvidenceRefs = 32,
): EffectiveEmergenceRuleParams {
  if (profile === null) {
    return Object.freeze({
      ...rule,
      minElapsedTick: 0,
      requireFreshForReactivation: true,
      freshReinforcementScoreRatio: 0,
    })
  }
  if (!profile.emergenceEnabled) {
    return Object.freeze({
      ...rule,
      enabled: false,
      stepDelta: 0,
      maxIntensity: 0,
      minElapsedTick: 0,
      requireFreshForReactivation: true,
      freshReinforcementScoreRatio: 1,
    })
  }
  const minEpisodeCount = Math.max(
    2,
    Math.min(maxEvidenceRefs, Math.ceil(rule.minEpisodeCount * profile.countMultiplier)),
  )
  const minDistinctTicks = Math.max(
    2,
    Math.min(minEpisodeCount, Math.ceil(rule.minDistinctTicks * profile.distinctTickMultiplier)),
  )
  const minSpanTicks = Math.max(
    1,
    Math.min(MAX_TICK, Math.ceil(rule.minSpanTicks * profile.spanMultiplier)),
  )
  const activationThreshold = normalizeZero(
    Math.min(100, Math.max(0.01, rule.activationThreshold * profile.thresholdMultiplier)),
  )
  const deactivationThreshold = normalizeZero(
    Math.min(
      Math.max(0, activationThreshold - 1e-6),
      Math.max(0, rule.deactivationThreshold * profile.thresholdMultiplier),
    ),
  )
  const decayPerTick = normalizeZero(
    Math.min(1, Math.max(0, rule.decayPerTick * profile.decayMultiplier)),
  )
  const evidenceWindowTicks = Math.max(
    minSpanTicks,
    Math.min(MAX_TICK, Math.ceil(rule.evidenceWindowTicks * profile.windowMultiplier)),
  )
  const cooldownTicks = Math.max(
    0,
    Math.min(MAX_TICK, Math.ceil(rule.cooldownTicks * profile.cooldownMultiplier)),
  )
  const stepDelta = normalizeZero(
    Math.min(MAX_RULE_STEP_DELTA, Math.max(0.001, rule.stepDelta * profile.stepDeltaMultiplier)),
  )
  const deactivationStepDelta = normalizeZero(
    Math.min(MAX_RULE_STEP_DELTA, Math.max(0, rule.deactivationStepDelta * profile.stepDeltaMultiplier)),
  )
  const maxIntensity = normalizeZero(
    Math.min(1, Math.max(0.001, rule.maxIntensity * profile.maxIntensityMultiplier)),
  )
  return Object.freeze({
    enabled: rule.enabled,
    minEpisodeCount,
    minDistinctTicks,
    minSpanTicks,
    minDistinctCounterparts: rule.minDistinctCounterparts,
    activationThreshold,
    deactivationThreshold,
    decayPerTick,
    evidenceWindowTicks,
    cooldownTicks,
    stepDelta: Math.min(stepDelta, maxIntensity),
    deactivationStepDelta: Math.min(deactivationStepDelta, maxIntensity),
    maxIntensity,
    minElapsedTick: profile.minElapsedTick,
    requireFreshForReactivation: profile.requireFreshForReactivation,
    freshReinforcementScoreRatio: profile.freshReinforcementScoreRatio,
  })
}

export function applyPacingToTraitDriftConfig(
  config: {
    readonly minEvidenceCount: number
    readonly minDistinctTicks: number
    readonly minSpanTicks: number
    readonly driftThreshold: number
    readonly maxStepDelta: number
    readonly cooldownTicks: number
    readonly maxEvidenceRefs: number
  },
  profile: EvolutionPacingProfile | null,
): EffectiveTraitDriftParams {
  if (profile === null) {
    return Object.freeze({
      enabled: true,
      minElapsedTick: 0,
      minEvidenceCount: config.minEvidenceCount,
      minDistinctTicks: config.minDistinctTicks,
      minSpanTicks: config.minSpanTicks,
      driftThreshold: config.driftThreshold,
      maxStepDelta: config.maxStepDelta,
      cooldownTicks: config.cooldownTicks,
    })
  }
  if (!profile.driftEnabled) {
    return Object.freeze({
      enabled: false,
      minElapsedTick: 0,
      minEvidenceCount: config.minEvidenceCount,
      minDistinctTicks: config.minDistinctTicks,
      minSpanTicks: config.minSpanTicks,
      driftThreshold: config.driftThreshold,
      maxStepDelta: 0,
      cooldownTicks: config.cooldownTicks,
    })
  }
  const minEvidenceCount = Math.max(
    2,
    Math.min(config.maxEvidenceRefs, Math.ceil(config.minEvidenceCount * profile.driftCountMultiplier)),
  )
  const minDistinctTicks = Math.max(
    2,
    Math.min(minEvidenceCount, Math.ceil(config.minDistinctTicks * profile.driftDistinctTickMultiplier)),
  )
  const minSpanTicks = Math.max(
    1,
    Math.min(MAX_TICK, Math.ceil(config.minSpanTicks * profile.driftSpanMultiplier)),
  )
  const driftThreshold = normalizeZero(
    Math.min(32, Math.max(0.01, config.driftThreshold * profile.thresholdMultiplier)),
  )
  const maxStepDelta = normalizeZero(
    Math.min(0.1, Math.max(0.001, config.maxStepDelta * profile.driftStepMultiplier)),
  )
  const cooldownTicks = Math.max(
    0,
    Math.min(MAX_TICK, Math.ceil(config.cooldownTicks * profile.driftCooldownMultiplier)),
  )
  return Object.freeze({
    enabled: true,
    minElapsedTick: profile.minElapsedTick,
    minEvidenceCount,
    minDistinctTicks,
    minSpanTicks,
    driftThreshold,
    maxStepDelta,
    cooldownTicks,
  })
}

export function applyPacingToPracticeConfig(
  config: {
    readonly baseRate: number
    readonly maxStepGain: number
    readonly minIntervalTicks: number
  },
  profile: EvolutionPacingProfile | null,
): EffectivePracticeParams {
  if (profile === null) {
    return Object.freeze({
      enabled: true,
      baseRate: config.baseRate,
      maxStepGain: config.maxStepGain,
      minIntervalTicks: config.minIntervalTicks,
    })
  }
  if (!profile.practiceEnabled) {
    return Object.freeze({
      enabled: false,
      baseRate: 0,
      maxStepGain: 0,
      minIntervalTicks: config.minIntervalTicks,
    })
  }
  return Object.freeze({
    enabled: true,
    baseRate: normalizeZero(Math.min(0.1, Math.max(0, config.baseRate * profile.practiceRateMultiplier))),
    maxStepGain: normalizeZero(Math.min(0.1, Math.max(0.0001, config.maxStepGain * profile.practiceStepMultiplier))),
    minIntervalTicks: Math.max(0, Math.round(config.minIntervalTicks * profile.practiceCooldownMultiplier)),
  })
}

export interface PacingRateSummaryEntry {
  readonly mode: EvolutionPacingMode
  readonly relativeRate: number
  readonly emergenceEnabled: boolean
  readonly driftEnabled: boolean
  readonly practiceEnabled: boolean
  readonly minElapsedTick: number
  readonly minElapsedSecondsAt30Hz: number
  readonly stepDeltaMultiplier: number
  readonly cooldownMultiplier: number
  readonly spanMultiplier: number
  readonly thresholdMultiplier: number
  readonly requireMeaningfulEvidence: boolean
  readonly description: string
}

export function computePacingRelativeRateSummary(): readonly PacingRateSummaryEntry[] {
  return Object.freeze(
    EVOLUTION_PACING_MODES.map((mode) => {
      const profile = EVOLUTION_PACING_PROFILES[mode]
      return Object.freeze({
        mode,
        relativeRate: profile.relativeRate,
        emergenceEnabled: profile.emergenceEnabled,
        driftEnabled: profile.driftEnabled,
        practiceEnabled: profile.practiceEnabled,
        minElapsedTick: profile.minElapsedTick,
        minElapsedSecondsAt30Hz: normalizeZero(profile.minElapsedTick / 30),
        stepDeltaMultiplier: profile.stepDeltaMultiplier,
        cooldownMultiplier: profile.cooldownMultiplier,
        spanMultiplier: profile.spanMultiplier,
        thresholdMultiplier: profile.thresholdMultiplier,
        requireMeaningfulEvidence: profile.requireMeaningfulEvidence,
        description: profile.description,
      })
    }),
  )
}
