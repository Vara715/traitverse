export {
  BUILTIN_TRAITS,
  BUILTIN_TRAIT_IDS,
  createTraitCatalog,
  indexTraits,
} from './traits'
export type { BuiltinTraitId } from './traits'

export {
  DEFAULT_TRAIT_BUDGET,
  PRESET_CHARACTERS,
  PRESET_CHARACTER_BY_ID,
  PRESET_CHARACTER_IDS,
} from './presets'
export type { PresetCharacterId } from './presets'

export {
  BUDGET_EPSILON,
  CAPABILITY_KEYS,
  DEFAULT_BUDGET_MODE,
  DEFAULT_CAPABILITY_CONFIG,
  DEFAULT_CAPABILITY_VALUE,
  EQUAL_DEFAULT_CAPABILITIES,
  createConfiguredLineup,
  createSeededRng,
  createSeededStartingArrangement,
  generateSeededTraitMix,
  resolveCharacterCapabilities,
  shuffleStartingOrder,
  validateCharacterLineup,
} from './setup'
export type {
  CapabilityConfig,
  CapabilityKey,
  CapabilityValues,
  ConfiguredLineup,
  CreateConfiguredLineupOptions,
  CreateSeededStartingArrangementOptions,
  SeededStartingArrangement,
  StartPoint,
  StartingSlot,
  TraitBudgetMode,
} from './setup'
