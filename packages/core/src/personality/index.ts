export {
  CAPABILITY_KEYS,
  PERSONALITY_DIMENSIONS,
  SCHEMA_STAT_KEYS,
  TEMPORARY_STATE_KEYS,
} from './types'
export type {
  AgentPersonalitySnapshot,
  Capabilities,
  CapabilityKey,
  CapabilityValues,
  CharacterPersonalityConfig,
  ContextEffects,
  DimensionBreakdown,
  DimensionTraitContribution,
  DimensionVector,
  EffectiveDimensions,
  EffectiveTraitAssignment,
  PartialDimensionVector,
  PersonalityCalibration,
  PersonalityDimension,
  RuntimeTraitChangeEntry,
  RuntimeTraitChanges,
  SchemaStatKey,
  TemporaryState,
  TemporaryStateKey,
  TemporaryStateValues,
  TraitAssignment,
  TraitBudgetMode,
} from './types'

export {
  DEFAULT_CAPABILITIES,
  DEFAULT_CAPABILITY_VALUE,
  DEFAULT_MAX_CONTEXT_EFFECT,
  DEFAULT_TEMPORARY_STATE,
  DEFAULT_TEMPORARY_STATE_VALUES,
  applyCapabilityDeltas,
  applySchemaStatEffect,
  applyTemporaryStateDeltas,
  assertFinite,
  assertUnit,
  clamp,
  clampSigned,
  clampUnit,
  createCapabilities,
  createTemporaryState,
  deriveStateContextDeltas,
  extractSchemaStats,
  normalizeZero,
} from './state'

export {
  BUDGET_EPSILON,
  DEFAULT_PERSONALITY_CALIBRATION,
  DEFAULT_TRAIT_BUDGET,
  MAX_RUNTIME_CHANGE_HISTORY,
  createEmptyRuntimeTraitChanges,
  createPersonalityConfig,
  indexTraitCatalog,
  normalizeBudgetMode,
  normalizeTraitCatalog,
  recordRuntimeTraitChange,
  resolveCalibration,
  resolveEffectiveTraits,
  validateTraitAssignments,
} from './config'
export type {
  CreatePersonalityConfigInput,
  RecordRuntimeTraitChangeInput,
} from './config'

export {
  computeEffectiveDimensions,
  computeEffectiveDimensionsFromTraits,
  evaluateAgentPersonality,
} from './formula'
export type { ComputeDimensionsFromTraitsInput } from './formula'

export {
  COMPOSITIONAL_INTERACTION_RULES,
  DEFAULT_MAX_INTERACTION_EFFECT,
  DEFAULT_MAX_PERSONALITY_EFFECT,
  FICTIONAL_PERSONALITY_DISCLAIMER,
  PRIMARY_ACTION_DIMENSIONS,
  TRAIT_PAIR_PATTERNS,
  evaluateContextualPersonality,
  normalizeContextSignals,
} from './interactions'
export type {
  ActiveInteractionEntry,
  CompositionalInteractionRule,
  ContextShiftConflict,
  ContextualPersonalityBreakdown,
  ContextualPersonalityInput,
  DecisionContextSignals,
  DimensionContextTerm,
  NormalizedContextSignals,
  SocialActionRole,
  TraitPairPattern,
} from './interactions'
