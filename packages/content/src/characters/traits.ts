import { LIMITS, TraitDefinitionSchema } from '@traitverse/schema/index'
import type { TraitDefinition } from '@traitverse/schema/index'

/** Fictional-mechanics notice attached to trait registry metadata. */
export const FICTIONAL_TRAIT_DISCLAIMER =
  'All trait definitions, modifiers, and trade-offs are fictional gameplay assumptions tuned for deterministic sandbox experiments, not psychological measurements or models of real human behavior.'

/** Stable IDs for the six built-in fictional traits. Mirrors `content/traits/*.json`. */
export const BUILTIN_TRAIT_IDS = [
  'ego',
  'discipline',
  'talent',
  'hard-work',
  'obsession',
  'motivation',
] as const

export type BuiltinTraitId = (typeof BUILTIN_TRAIT_IDS)[number]

/** Stable IDs for the ten extended fictional traits reusing the twelve existing behavioral dimensions. */
export const EXTENDED_TRAIT_IDS = [
  'patience',
  'adaptability',
  'ambition',
  'caution',
  'curiosity',
  'resilience',
  'wisdom',
  'charisma',
  'impatience',
  'complacency',
] as const

export type ExtendedTraitId = (typeof EXTENDED_TRAIT_IDS)[number]

/** All sixteen named fictional traits (six preserved built-ins plus ten extended characteristics). */
export const ALL_TRAIT_IDS = [
  ...BUILTIN_TRAIT_IDS,
  ...EXTENDED_TRAIT_IDS,
] as const

export type NamedTraitId = (typeof ALL_TRAIT_IDS)[number]

export type TraitRegistryTier = 'builtin' | 'extended'

export interface TraitRegistryEntryMeta {
  readonly id: NamedTraitId
  readonly tier: TraitRegistryTier
  readonly primaryDimensions: readonly string[]
  readonly tradeOffDimensions: readonly string[]
  readonly reusedDimensions: readonly string[]
  readonly tradeOffSummary: string
  readonly fictionalAssumption: true
}

/**
 * Six built-in fictional trait definitions parsed through `TraitDefinitionSchema`.
 * Every trait carries both positive and negative modifiers summing to `0.0` so no trait is
 * strictly dominant. Mirrors the standalone JSON files under `content/traits/`.
 */
export const BUILTIN_TRAITS: readonly TraitDefinition[] = Object.freeze([
  TraitDefinitionSchema.parse({
    id: 'ego',
    name: 'Ego',
    description:
      'Fictional behavioral bias favoring bold solo ambition and risk-taking while trading off cooperation, restraint, openness to feedback, and steadiness.',
    color: '#c2410c',
    modifiers: [
      { dimension: 'competitiveness', value: 0.8 },
      { dimension: 'riskTolerance', value: 0.5 },
      { dimension: 'creativity', value: 0.2 },
      { dimension: 'cooperation', value: -0.6 },
      { dimension: 'selfControl', value: -0.3 },
      { dimension: 'learningRate', value: -0.3 },
      { dimension: 'emotionalStability', value: -0.3 },
    ],
  }),
  TraitDefinitionSchema.parse({
    id: 'discipline',
    name: 'Discipline',
    description:
      'Fictional behavioral bias favoring structured planning, self-control, efficiency, and steadiness while trading off improvisation, risk appetite, curiosity, and rivalry.',
    color: '#0f766e',
    modifiers: [
      { dimension: 'planning', value: 0.8 },
      { dimension: 'selfControl', value: 0.6 },
      { dimension: 'resourceEfficiency', value: 0.3 },
      { dimension: 'emotionalStability', value: 0.3 },
      { dimension: 'creativity', value: -0.6 },
      { dimension: 'riskTolerance', value: -0.6 },
      { dimension: 'curiosity', value: -0.5 },
      { dimension: 'competitiveness', value: -0.3 },
    ],
  }),
  TraitDefinitionSchema.parse({
    id: 'talent',
    name: 'Talent',
    description:
      'Fictional behavioral bias favoring fast pattern pickup, creativity, and adaptability while trading off sustained persistence, resource efficiency, and self-control.',
    color: '#4f46e5',
    modifiers: [
      { dimension: 'learningRate', value: 0.8 },
      { dimension: 'creativity', value: 0.6 },
      { dimension: 'adaptability', value: 0.4 },
      { dimension: 'persistence', value: -0.7 },
      { dimension: 'resourceEfficiency', value: -0.6 },
      { dimension: 'selfControl', value: -0.5 },
    ],
  }),
  TraitDefinitionSchema.parse({
    id: 'hard-work',
    name: 'Hard Work',
    description:
      'Fictional behavioral bias favoring steady persistence, frugal execution, cooperation, and modest planning while trading off rapid pivoting, risk appetite, creativity, and rivalry.',
    color: '#15803d',
    modifiers: [
      { dimension: 'persistence', value: 0.8 },
      { dimension: 'resourceEfficiency', value: 0.5 },
      { dimension: 'cooperation', value: 0.4 },
      { dimension: 'planning', value: 0.2 },
      { dimension: 'adaptability', value: -0.6 },
      { dimension: 'riskTolerance', value: -0.5 },
      { dimension: 'creativity', value: -0.4 },
      { dimension: 'competitiveness', value: -0.4 },
    ],
  }),
  TraitDefinitionSchema.parse({
    id: 'obsession',
    name: 'Obsession',
    description:
      'Fictional behavioral bias favoring intense persistence, rivalry, and deep curiosity while trading off steadiness, adaptability, and cooperation.',
    color: '#be123c',
    modifiers: [
      { dimension: 'persistence', value: 0.9 },
      { dimension: 'competitiveness', value: 0.5 },
      { dimension: 'curiosity', value: 0.4 },
      { dimension: 'emotionalStability', value: -0.7 },
      { dimension: 'adaptability', value: -0.6 },
      { dimension: 'cooperation', value: -0.5 },
    ],
  }),
  TraitDefinitionSchema.parse({
    id: 'motivation',
    name: 'Motivation',
    description:
      'Fictional behavioral bias favoring energetic curiosity, adaptability, cooperation, and light steadiness while trading off careful planning, self-control, and efficiency.',
    color: '#b45309',
    modifiers: [
      { dimension: 'curiosity', value: 0.7 },
      { dimension: 'adaptability', value: 0.5 },
      { dimension: 'cooperation', value: 0.4 },
      { dimension: 'emotionalStability', value: 0.2 },
      { dimension: 'planning', value: -0.7 },
      { dimension: 'selfControl', value: -0.6 },
      { dimension: 'resourceEfficiency', value: -0.5 },
    ],
  }),
])

/**
 * Ten extended fictional trait definitions parsed through `TraitDefinitionSchema`.
 * Reuses the twelve existing behavioral dimensions where equivalent effects already exist.
 * Every trait carries both positive and negative modifiers summing to `0.0` so no trait is
 * strictly dominant. `BUILTIN_TRAITS` stays strictly at six entries to preserve existing presets.
 */
export const EXTENDED_TRAITS: readonly TraitDefinition[] = Object.freeze([
  TraitDefinitionSchema.parse({
    id: 'patience',
    name: 'Patience',
    description:
      'Fictional behavioral bias favoring self-control, emotional steadiness, persistence, and deliberate planning while trading off risk appetite, competitive urgency, and rapid pivoting.',
    color: '#0d9488',
    modifiers: [
      { dimension: 'selfControl', value: 0.6 },
      { dimension: 'emotionalStability', value: 0.5 },
      { dimension: 'persistence', value: 0.4 },
      { dimension: 'planning', value: 0.2 },
      { dimension: 'riskTolerance', value: -0.6 },
      { dimension: 'competitiveness', value: -0.6 },
      { dimension: 'adaptability', value: -0.5 },
    ],
  }),
  TraitDefinitionSchema.parse({
    id: 'adaptability',
    name: 'Adaptability',
    description:
      'Fictional behavioral bias reusing adaptability, creativity, and learning rate to favor rapid pivoting while trading off sustained persistence, rigid planning, and restraint.',
    color: '#0284c7',
    modifiers: [
      { dimension: 'adaptability', value: 0.9 },
      { dimension: 'creativity', value: 0.4 },
      { dimension: 'learningRate', value: 0.4 },
      { dimension: 'persistence', value: -0.7 },
      { dimension: 'planning', value: -0.6 },
      { dimension: 'selfControl', value: -0.4 },
    ],
  }),
  TraitDefinitionSchema.parse({
    id: 'ambition',
    name: 'Ambition',
    description:
      'Fictional behavioral bias favoring goal-driven competitiveness, forward planning, persistence, and calculated risk while trading off cooperation, resource efficiency, and emotional steadiness.',
    color: '#dc2626',
    modifiers: [
      { dimension: 'competitiveness', value: 0.7 },
      { dimension: 'planning', value: 0.5 },
      { dimension: 'persistence', value: 0.3 },
      { dimension: 'riskTolerance', value: 0.2 },
      { dimension: 'cooperation', value: -0.6 },
      { dimension: 'resourceEfficiency', value: -0.6 },
      { dimension: 'emotionalStability', value: -0.5 },
    ],
  }),
  TraitDefinitionSchema.parse({
    id: 'caution',
    name: 'Caution',
    description:
      'Fictional behavioral bias reusing inverse risk tolerance alongside self-control, efficiency, and planning while trading off bold risk-taking, curiosity detours, and rivalry.',
    color: '#ca8a04',
    modifiers: [
      { dimension: 'selfControl', value: 0.6 },
      { dimension: 'resourceEfficiency', value: 0.5 },
      { dimension: 'planning', value: 0.5 },
      { dimension: 'riskTolerance', value: -0.9 },
      { dimension: 'curiosity', value: -0.4 },
      { dimension: 'competitiveness', value: -0.3 },
    ],
  }),
  TraitDefinitionSchema.parse({
    id: 'curiosity',
    name: 'Curiosity',
    description:
      'Fictional behavioral bias reusing curiosity, learning rate, and creativity to favor discovery and exploration while trading off structured planning, resource efficiency, and self-control.',
    color: '#7c3aed',
    modifiers: [
      { dimension: 'curiosity', value: 0.9 },
      { dimension: 'learningRate', value: 0.4 },
      { dimension: 'creativity', value: 0.4 },
      { dimension: 'planning', value: -0.6 },
      { dimension: 'resourceEfficiency', value: -0.6 },
      { dimension: 'selfControl', value: -0.5 },
    ],
  }),
  TraitDefinitionSchema.parse({
    id: 'resilience',
    name: 'Resilience',
    description:
      'Fictional behavioral bias favoring emotional stability, persistence, and calm recovery adaptability while trading off risk-seeking impulses, rivalry, and speculative improvisation.',
    color: '#059669',
    modifiers: [
      { dimension: 'emotionalStability', value: 0.8 },
      { dimension: 'persistence', value: 0.6 },
      { dimension: 'adaptability', value: 0.3 },
      { dimension: 'riskTolerance', value: -0.6 },
      { dimension: 'competitiveness', value: -0.6 },
      { dimension: 'creativity', value: -0.5 },
    ],
  }),
  TraitDefinitionSchema.parse({
    id: 'wisdom',
    name: 'Wisdom',
    description:
      'Fictional behavioral bias favoring calibrated learning rate, planning, emotional steadiness, and efficiency while trading off rivalry, risk appetite, and spontaneous improvisation.',
    color: '#4338ca',
    modifiers: [
      { dimension: 'learningRate', value: 0.6 },
      { dimension: 'planning', value: 0.5 },
      { dimension: 'emotionalStability', value: 0.4 },
      { dimension: 'resourceEfficiency', value: 0.2 },
      { dimension: 'competitiveness', value: -0.7 },
      { dimension: 'riskTolerance', value: -0.6 },
      { dimension: 'creativity', value: -0.4 },
    ],
  }),
  TraitDefinitionSchema.parse({
    id: 'charisma',
    name: 'Charisma',
    description:
      'Fictional behavioral bias reusing cooperation, creativity, adaptability, and steadiness to favor social rapport while trading off solo rivalry, frugal conservation, and solitary persistence.',
    color: '#db2777',
    modifiers: [
      { dimension: 'cooperation', value: 0.8 },
      { dimension: 'creativity', value: 0.4 },
      { dimension: 'adaptability', value: 0.3 },
      { dimension: 'emotionalStability', value: 0.2 },
      { dimension: 'competitiveness', value: -0.7 },
      { dimension: 'resourceEfficiency', value: -0.5 },
      { dimension: 'persistence', value: -0.5 },
    ],
  }),
  TraitDefinitionSchema.parse({
    id: 'impatience',
    name: 'Impatience',
    description:
      'Fictional behavioral bias favoring urgent competitive push, risk-taking shortcuts, and rapid pivoting while trading off self-control, deliberate planning, and emotional steadiness.',
    color: '#ea580c',
    modifiers: [
      { dimension: 'competitiveness', value: 0.7 },
      { dimension: 'riskTolerance', value: 0.6 },
      { dimension: 'adaptability', value: 0.4 },
      { dimension: 'selfControl', value: -0.8 },
      { dimension: 'planning', value: -0.5 },
      { dimension: 'emotionalStability', value: -0.4 },
    ],
  }),
  TraitDefinitionSchema.parse({
    id: 'complacency',
    name: 'Complacency',
    description:
      'Fictional behavioral bias favoring low-effort comfort, routine cooperation, emotional calm, and conservation while trading off competitive drive, persistence, curiosity, and updating.',
    color: '#64748b',
    modifiers: [
      { dimension: 'emotionalStability', value: 0.5 },
      { dimension: 'cooperation', value: 0.4 },
      { dimension: 'resourceEfficiency', value: 0.4 },
      { dimension: 'selfControl', value: 0.3 },
      { dimension: 'competitiveness', value: -0.5 },
      { dimension: 'persistence', value: -0.4 },
      { dimension: 'curiosity', value: -0.4 },
      { dimension: 'learningRate', value: -0.3 },
    ],
  }),
])

/** Unified frozen catalog of all sixteen named fictional traits. */
export const ALL_TRAITS: readonly TraitDefinition[] = Object.freeze([
  ...BUILTIN_TRAITS,
  ...EXTENDED_TRAITS,
])

const BUILTIN_ID_SET = new Set<string>(BUILTIN_TRAIT_IDS)

/** Documented metadata describing dimension reuse and trade-offs for all sixteen named traits. */
export const TRAIT_REGISTRY_METADATA: readonly TraitRegistryEntryMeta[] = Object.freeze(
  ALL_TRAITS.map((trait) => Object.freeze({
    id: trait.id as NamedTraitId,
    tier: (BUILTIN_ID_SET.has(trait.id) ? 'builtin' : 'extended') as TraitRegistryTier,
    primaryDimensions: Object.freeze(trait.modifiers.filter((m) => m.value > 0).map((m) => m.dimension)),
    tradeOffDimensions: Object.freeze(trait.modifiers.filter((m) => m.value < 0).map((m) => m.dimension)),
    reusedDimensions: Object.freeze(trait.modifiers.map((m) => m.dimension)),
    tradeOffSummary: trait.description,
    fictionalAssumption: true as const,
  })),
)

/**
 * Validate and build a unified trait catalog from built-in and optional custom traits.
 * Custom and built-in traits use the exact same `TraitDefinitionSchema` and catalog format.
 */
export function createTraitCatalog(
  customTraits: readonly TraitDefinition[] = [],
  baseTraits: readonly TraitDefinition[] = BUILTIN_TRAITS,
): readonly TraitDefinition[] {
  const combined = [...baseTraits, ...customTraits]
  if (combined.length > LIMITS.traits) {
    throw new RangeError(`Trait catalog exceeds limit of ${LIMITS.traits}`)
  }
  const seen = new Set<string>()
  const parsed: TraitDefinition[] = []
  for (const raw of combined) {
    const trait = TraitDefinitionSchema.parse(raw)
    if (seen.has(trait.id)) {
      throw new Error(`Duplicate trait definition ID: ${trait.id}`)
    }
    seen.add(trait.id)
    parsed.push(trait)
  }
  return Object.freeze(parsed)
}

/** Build a unified frozen catalog containing all sixteen named traits plus optional custom traits. */
export function createExtendedTraitCatalog(
  customTraits: readonly TraitDefinition[] = [],
): readonly TraitDefinition[] {
  return createTraitCatalog(customTraits, ALL_TRAITS)
}

export interface ResolveTraitRegistryOptions {
  readonly tier?: TraitRegistryTier
  readonly customTraits?: readonly TraitDefinition[]
  readonly includeIds?: readonly string[]
}

/** Resolve either the preserved 6-trait built-in registry or the full 16-trait extended registry, with optional custom traits and subset filtering. */
export function resolveTraitRegistry(
  options: ResolveTraitRegistryOptions = {},
): readonly TraitDefinition[] {
  const base = options.tier === 'builtin' ? BUILTIN_TRAITS : ALL_TRAITS
  if (!options.includeIds) {
    return createTraitCatalog(options.customTraits ?? [], base)
  }
  const available = indexTraits(base)
  const selected: TraitDefinition[] = []
  const seen = new Set<string>()
  for (const id of options.includeIds) {
    if (seen.has(id)) {
      throw new Error(`Duplicate trait ID requested: ${id}`)
    }
    const found = available.get(id)
    if (!found) {
      throw new Error(`Unknown trait ID requested from ${options.tier ?? 'extended'} registry: ${id}`)
    }
    seen.add(id)
    selected.push(found)
  }
  return createTraitCatalog(options.customTraits ?? [], selected)
}

/** Index a trait catalog by ID regardless of whether each trait is built-in or custom. */
export function indexTraits(
  catalog: readonly TraitDefinition[],
): ReadonlyMap<string, TraitDefinition> {
  const map = new Map<string, TraitDefinition>()
  for (const trait of catalog) {
    if (map.has(trait.id)) {
      throw new Error(`Duplicate trait definition ID: ${trait.id}`)
    }
    map.set(trait.id, trait)
  }
  return map
}
