import type { CharacterTemplate, Effect, TraitDefinition } from '@traitverse/schema/index'

/**
 * Fictional behavioral bias dimensions shared with `@traitverse/schema`.
 * These are game-mechanic axes, not validated psychological constructs.
 */
export const PERSONALITY_DIMENSIONS = [
  'persistence',
  'adaptability',
  'riskTolerance',
  'creativity',
  'planning',
  'cooperation',
  'competitiveness',
  'selfControl',
  'curiosity',
  'learningRate',
  'emotionalStability',
  'resourceEfficiency',
] as const

export type PersonalityDimension = (typeof PERSONALITY_DIMENSIONS)[number]
type SchemaDimension = TraitDefinition['modifiers'][number]['dimension']
type AssertExact<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never
export type DimensionContractCheck = AssertExact<PersonalityDimension, SchemaDimension>

/** Rule-language subset of temporary state variables exposed by `@traitverse/schema`. */
export const SCHEMA_STAT_KEYS = ['energy', 'morale', 'focus', 'confidence'] as const
export type SchemaStatKey = Extract<Effect, { op: 'changeStat' }>['stat']
export type SchemaStatContractCheck = AssertExact<(typeof SCHEMA_STAT_KEYS)[number], SchemaStatKey>

/** All six dynamic temporary state variables, kept separate from capabilities and dimensions. */
export const TEMPORARY_STATE_KEYS = [
  'energy',
  'morale',
  'focus',
  'frustration',
  'confidence',
  'commitment',
] as const
export type TemporaryStateKey = (typeof TEMPORARY_STATE_KEYS)[number]

/** Separate physical/cognitive execution limits, equal by default for fair experiments. */
export const CAPABILITY_KEYS = [
  'moveSpeed',
  'maxEnergy',
  'perceptionRange',
  'puzzleProficiency',
  'interactionSkill',
  'planningCapacity',
  'learningCapacity',
  'memoryCapacity',
] as const
export type CapabilityKey = (typeof CAPABILITY_KEYS)[number]

export type DimensionVector = Readonly<Record<PersonalityDimension, number>>
export type PartialDimensionVector = Readonly<Partial<Record<PersonalityDimension, number>>>
export type CapabilityValues = Readonly<Record<CapabilityKey, number>>
export type TemporaryStateValues = Readonly<Record<TemporaryStateKey, number>>

/**
 * Fictional calibration constants for the normalized intensity-weighted dimension formula.
 * Adjust only as game-balance parameters.
 */
export interface PersonalityCalibration {
  /** Neutral dimension value when weighted modifiers sum to zero or intensity is zero. */
  readonly baseline: number
  /** Optional signed starting values for individual dimensions. */
  readonly dimensionBaselines: PartialDimensionVector
  /** Maximum magnitude of the combined per-dimension context delta (`[-max, +max]`). */
  readonly maxContextEffect: number
}

export type TraitBudgetMode =
  | { readonly mode: 'equal'; readonly budget: number }
  | { readonly mode: 'unrestricted' }

export interface TraitAssignment {
  readonly traitId: string
  readonly intensity: number
}

/**
 * Immutable authored configuration for one agent's personality and starting capabilities.
 * Resetting a simulation reuses this object without mutating it.
 */
export interface CharacterPersonalityConfig {
  readonly kind: 'personalityConfig'
  readonly characterId: string
  readonly name: string
  readonly color: string
  readonly template: CharacterTemplate
  readonly catalog: readonly TraitDefinition[]
  readonly assignments: readonly TraitAssignment[]
  readonly capabilities: Capabilities
  readonly budgetMode: TraitBudgetMode
  readonly calibration: PersonalityCalibration
}

export interface RuntimeTraitChangeEntry {
  readonly tick: number
  readonly traitId: string
  readonly delta: number
  readonly reason: string
}

/**
 * Mutable-over-ticks (stored as immutable snapshots) drift and emergent trait adjustments.
 * Kept strictly distinct from authored `CharacterPersonalityConfig` so reset clears changes cleanly.
 */
export interface RuntimeTraitChanges {
  readonly kind: 'runtimeTraitChanges'
  readonly intensityDeltas: Readonly<Record<string, number>>
  readonly history: readonly RuntimeTraitChangeEntry[]
  readonly appliedCount: number
}

/**
 * What an agent can execute within bounded game limits.
 * Separate from behavioral dimensions and temporary state.
 */
export interface Capabilities {
  readonly kind: 'capabilities'
  readonly values: CapabilityValues
}

/**
 * Volatile run-time state updated by actions, rest, progress, and setbacks.
 * Separate from capabilities and effective personality dimensions.
 */
export interface TemporaryState {
  readonly kind: 'temporaryState'
  readonly energy: number
  readonly morale: number
  readonly focus: number
  readonly frustration: number
  readonly confidence: number
  readonly commitment: number
}

export interface DimensionTraitContribution {
  readonly traitId: string
  readonly intensity: number
  readonly modifier: number
  readonly weightedModifier: number
}

export interface DimensionBreakdown {
  readonly dimension: PersonalityDimension
  readonly baseline: number
  readonly totalIntensity: number
  readonly normalizationDenominator: number
  readonly weightedModifierSum: number
  readonly normalizedModifier: number
  readonly traitDelta: number
  readonly baseDimension: number
  readonly rawContextDelta: number
  readonly boundedContextDelta: number
  readonly unclampedValue: number
  readonly effectiveValue: number
  readonly baseClamped: boolean
  readonly contextClamped: boolean
  readonly finalClamped: boolean
  readonly contributions: readonly DimensionTraitContribution[]
}

/**
 * Computed effective behavioral dimensions after applying configured traits,
 * runtime trait changes, bounded context effects, and [0, 1] clamping.
 */
export interface EffectiveDimensions {
  readonly kind: 'effectiveDimensions'
  readonly values: DimensionVector
  readonly breakdown: Readonly<Record<PersonalityDimension, DimensionBreakdown>>
  readonly totalIntensity: number
  readonly normalizationDenominator: number
  readonly activeTraitCount: number
}

export interface EffectiveTraitAssignment {
  readonly traitId: string
  readonly configuredIntensity: number
  readonly runtimeDelta: number
  readonly unclampedIntensity: number
  readonly effectiveIntensity: number
  readonly clamped: boolean
  readonly source: 'configured' | 'runtime'
}

export interface ContextEffects {
  readonly explicit?: PartialDimensionVector
  readonly state?: TemporaryState
}

/**
 * Combined read-only view that preserves strict separation between configuration,
 * runtime trait changes, capabilities, temporary state, and effective dimensions.
 */
export interface AgentPersonalitySnapshot {
  readonly config: CharacterPersonalityConfig
  readonly traitChanges: RuntimeTraitChanges
  readonly capabilities: Capabilities
  readonly state: TemporaryState
  readonly effectiveDimensions: EffectiveDimensions
}
