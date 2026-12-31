import { CharacterTemplateSchema } from '@traitverse/schema/index'
import type { CharacterTemplate } from '@traitverse/schema/index'
import {
  BUILTIN_TRAITS,
  EQUAL_DEFAULT_CAPABILITIES,
  resolveCharacterCapabilities,
} from '@traitverse/content/characters/index'
import type { CapabilityConfig, CapabilityValues, TraitBudgetMode } from '@traitverse/content/characters/index'

export const SHOWDOWN_TRAIT_BUDGET = 1

export const SHOWDOWN_DEFAULT_BUDGET_MODE: TraitBudgetMode = Object.freeze({
  mode: 'equal',
  budget: SHOWDOWN_TRAIT_BUDGET,
})

export const SHOWDOWN_BASELINE_CAPABILITIES: CapabilityValues = EQUAL_DEFAULT_CAPABILITIES

export const SHOWDOWN_CAPABILITY_CONFIG: CapabilityConfig = Object.freeze({ mode: 'equal' })

export interface ShowdownCharacterSpec {
  readonly id: string
  readonly name: string
  readonly color: string
  readonly traitId: string
  readonly summary: string
}

export const SHOWDOWN_CHARACTER_SPECS: readonly ShowdownCharacterSpec[] = Object.freeze([
  { id: 'ego', name: 'Ego', color: '#d55e00', traitId: 'ego', summary: 'Self-import and status seeking' },
  { id: 'discipline', name: 'Discipline', color: '#0072b2', traitId: 'discipline', summary: 'Consistent routine and restraint' },
  { id: 'talent', name: 'Talent', color: '#56b4e9', traitId: 'talent', summary: 'Rapid acquisition of skill' },
  { id: 'hard-work', name: 'Hard Work', color: '#009e73', traitId: 'hard-work', summary: 'Sustained effort under pressure' },
  { id: 'obsession', name: 'Obsession', color: '#cc79a7', traitId: 'obsession', summary: 'Single-minded focus on a goal' },
  { id: 'motivation', name: 'Motivation', color: '#e69f00', traitId: 'motivation', summary: 'Drive to pursue rewards and progress' },
])

export const SHOWDOWN_CHARACTER_IDS: readonly string[] = Object.freeze(
  SHOWDOWN_CHARACTER_SPECS.map(spec => spec.id),
)

export const SHOWDOWN_CHARACTER_NAMES: readonly string[] = Object.freeze(
  SHOWDOWN_CHARACTER_SPECS.map(spec => spec.name),
)

export const SHOWDOWN_CHARACTERS: readonly CharacterTemplate[] = Object.freeze(
  SHOWDOWN_CHARACTER_SPECS.map(spec => CharacterTemplateSchema.parse({
    id: spec.id,
    name: spec.name,
    color: spec.color,
    traits: [{ traitId: spec.traitId, intensity: SHOWDOWN_TRAIT_BUDGET }],
  })),
)

export const SHOWDOWN_CHARACTER_BY_ID: Readonly<Record<string, CharacterTemplate>> = Object.freeze(
  Object.fromEntries(SHOWDOWN_CHARACTERS.map(character => [character.id, character])),
)

export function getShowdownCharacter(id: string): CharacterTemplate | undefined {
  return SHOWDOWN_CHARACTER_BY_ID[id]
}

export function isShowdownCharacter(template: CharacterTemplate): boolean {
  return Object.hasOwn(SHOWDOWN_CHARACTER_BY_ID, template.id)
}

export function traitIntensityTotal(character: CharacterTemplate): number {
  return character.traits.reduce((total, entry) => total + entry.intensity, 0)
}

export function isPurePersonality(
  character: CharacterTemplate,
  budget = SHOWDOWN_TRAIT_BUDGET,
): boolean {
  const active = character.traits.filter(entry => entry.intensity > 0)
  if (active.length !== 1) return false
  return Math.abs(active[0]!.intensity - budget) < 1e-9
}

export function fitShowdownBudget(
  character: CharacterTemplate,
  budget = SHOWDOWN_TRAIT_BUDGET,
  traitCatalog: readonly { readonly id: string }[] = BUILTIN_TRAITS,
): CharacterTemplate {
  const known = new Set(traitCatalog.map(trait => trait.id))
  const valid = character.traits.filter(entry => known.has(entry.traitId))
  const entries = valid.length > 0
    ? valid
    : [{ traitId: 'motivation', intensity: 0 }]
  const total = entries.reduce((sum, entry) => sum + entry.intensity, 0)
  const scaled = total > 0
    ? entries.map(entry => ({ traitId: entry.traitId, intensity: (entry.intensity / total) * budget }))
    : entries.map(entry => ({ traitId: entry.traitId, intensity: 0 }))

  if (total === 0) {
    const count = Math.min(Math.max(1, Math.ceil(budget)), entries.length)
    for (let i = 0; i < count; i += 1) scaled[i] = { traitId: entries[i]!.traitId, intensity: 1 }
    const over = scaled.reduce((sum, entry) => sum + entry.intensity, 0) - budget
    if (over > 0) scaled[0] = { traitId: entries[0]!.traitId, intensity: Math.max(0, scaled[0]!.intensity - over) }
  }

  const clamped = scaled.map(entry => ({
    traitId: entry.traitId,
    intensity: Math.min(1, Math.max(0, Number(entry.intensity.toFixed(6)))),
  }))
  let residual = budget - clamped.reduce((sum, entry) => sum + entry.intensity, 0)
  for (let i = 0; Math.abs(residual) > 1e-12 && i < clamped.length; i += 1) {
    const current = clamped[i]!.intensity
    const delta = residual > 0
      ? Math.min(1 - current, residual)
      : -Math.min(current, -residual)
    if (Math.abs(delta) <= 1e-12) continue
    clamped[i] = {
      traitId: clamped[i]!.traitId,
      intensity: Math.min(1, Math.max(0, current + delta)),
    }
    residual = budget - clamped.reduce((sum, entry) => sum + entry.intensity, 0)
  }

  return CharacterTemplateSchema.parse({
    id: character.id,
    name: character.name,
    color: character.color,
    traits: clamped.filter(entry => entry.intensity > 0),
  })
}

export function buildShowdownCapabilities(
  characterIds: readonly string[],
  config: CapabilityConfig = SHOWDOWN_CAPABILITY_CONFIG,
): Readonly<Record<string, CapabilityValues>> {
  return resolveCharacterCapabilities(characterIds, config)
}

export function showdownLineupIsFair(
  characters: readonly CharacterTemplate[],
  budget = SHOWDOWN_TRAIT_BUDGET,
): boolean {
  if (characters.length < 2) return false
  const seen = new Set<string>()
  for (const character of characters) {
    if (seen.has(character.id)) return false
    seen.add(character.id)
    if (Math.abs(traitIntensityTotal(character) - budget) > 1e-6) return false
  }
  return true
}
