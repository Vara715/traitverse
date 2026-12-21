import { LIMITS, TraitDefinitionSchema } from '@traitverse/schema/index'
import type { TraitDefinition } from '@traitverse/schema/index'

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
