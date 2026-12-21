import { CharacterTemplateSchema } from '@traitverse/schema/index'
import type { CharacterTemplate } from '@traitverse/schema/index'

/**
 * Default equal intensity budget shared by all six preset characters (`3.0` across 6 traits).
 * Dividing the 12-point profile ratios from `apps/web/src/profiles.ts` by 4 yields this budget:
 * Balanced `[2,2,2,2,2,2] -> [0.5,0.5,0.5,0.5,0.5,0.5]` (`mara`),
 * Focused `[1,4,1,3,1,2] -> [0.25,1,0.25,0.75,0.25,0.5]` (`taro`).
 */
export const DEFAULT_TRAIT_BUDGET = 3

export const PRESET_CHARACTER_IDS = ['mara', 'taro', 'juno', 'bram', 'lina', 'noor'] as const
export type PresetCharacterId = (typeof PRESET_CHARACTER_IDS)[number]

/** Six validated, deeply frozen preset characters sharing the equal default budget of `3.0`. */
export const PRESET_CHARACTERS: readonly CharacterTemplate[] = Object.freeze([
  CharacterTemplateSchema.parse({
    id: 'mara',
    name: 'Mara',
    color: '#0072b2',
    traits: [
      { traitId: 'ego', intensity: 0.5 },
      { traitId: 'discipline', intensity: 0.5 },
      { traitId: 'talent', intensity: 0.5 },
      { traitId: 'hard-work', intensity: 0.5 },
      { traitId: 'obsession', intensity: 0.5 },
      { traitId: 'motivation', intensity: 0.5 },
    ],
  }),
  CharacterTemplateSchema.parse({
    id: 'taro',
    name: 'Taro',
    color: '#009e73',
    traits: [
      { traitId: 'ego', intensity: 0.25 },
      { traitId: 'discipline', intensity: 1 },
      { traitId: 'talent', intensity: 0.25 },
      { traitId: 'hard-work', intensity: 0.75 },
      { traitId: 'obsession', intensity: 0.25 },
      { traitId: 'motivation', intensity: 0.5 },
    ],
  }),
  CharacterTemplateSchema.parse({
    id: 'juno',
    name: 'Juno',
    color: '#d55e00',
    traits: [
      { traitId: 'ego', intensity: 0.9 },
      { traitId: 'discipline', intensity: 0.2 },
      { traitId: 'talent', intensity: 0.5 },
      { traitId: 'hard-work', intensity: 0.2 },
      { traitId: 'obsession', intensity: 0.7 },
      { traitId: 'motivation', intensity: 0.5 },
    ],
  }),
  CharacterTemplateSchema.parse({
    id: 'bram',
    name: 'Bram',
    color: '#cc79a7',
    traits: [
      { traitId: 'ego', intensity: 0.2 },
      { traitId: 'discipline', intensity: 0.6 },
      { traitId: 'talent', intensity: 0.2 },
      { traitId: 'hard-work', intensity: 1 },
      { traitId: 'obsession', intensity: 0.4 },
      { traitId: 'motivation', intensity: 0.6 },
    ],
  }),
  CharacterTemplateSchema.parse({
    id: 'lina',
    name: 'Lina',
    color: '#56b4e9',
    traits: [
      { traitId: 'ego', intensity: 0.4 },
      { traitId: 'discipline', intensity: 0.25 },
      { traitId: 'talent', intensity: 1 },
      { traitId: 'hard-work', intensity: 0.2 },
      { traitId: 'obsession', intensity: 0.35 },
      { traitId: 'motivation', intensity: 0.8 },
    ],
  }),
  CharacterTemplateSchema.parse({
    id: 'noor',
    name: 'Noor',
    color: '#e69f00',
    traits: [
      { traitId: 'ego', intensity: 0.35 },
      { traitId: 'discipline', intensity: 0.3 },
      { traitId: 'talent', intensity: 0.45 },
      { traitId: 'hard-work', intensity: 0.55 },
      { traitId: 'obsession', intensity: 1 },
      { traitId: 'motivation', intensity: 0.35 },
    ],
  }),
])

const presetMap = new Map<string, CharacterTemplate>()
for (const character of PRESET_CHARACTERS) {
  presetMap.set(character.id, character)
}

export const PRESET_CHARACTER_BY_ID: ReadonlyMap<string, CharacterTemplate> = presetMap
