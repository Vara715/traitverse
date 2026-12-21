import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CharacterTemplateSchema, TraitDefinitionSchema } from '@traitverse/schema/index'
import type { TraitDefinition } from '@traitverse/schema/index'
import {
  BUDGET_EPSILON,
  BUILTIN_TRAITS,
  BUILTIN_TRAIT_IDS,
  CAPABILITY_KEYS,
  DEFAULT_TRAIT_BUDGET,
  EQUAL_DEFAULT_CAPABILITIES,
  PRESET_CHARACTERS,
  PRESET_CHARACTER_BY_ID,
  PRESET_CHARACTER_IDS,
  createConfiguredLineup,
  createSeededStartingArrangement,
  createTraitCatalog,
  generateSeededTraitMix,
  resolveCharacterCapabilities,
  shuffleStartingOrder,
  validateCharacterLineup,
} from './index'

const customTrait: TraitDefinition = {
  id: 'team-player',
  name: 'Team Player',
  description: 'Custom fictional trait boosting cooperation while trading off rivalry.',
  color: '#0284c7',
  modifiers: [
    { dimension: 'cooperation', value: 0.7 },
    { dimension: 'competitiveness', value: -0.7 },
  ],
}

describe('built-in traits and preset characters', () => {
  it('supplies six schema-valid built-in traits with balanced positive and negative tradeoffs', () => {
    expect(BUILTIN_TRAITS).toHaveLength(6)
    expect(BUILTIN_TRAITS.map((trait) => trait.id)).toEqual([...BUILTIN_TRAIT_IDS])

    const positives = new Set<string>()
    const negatives = new Set<string>()

    for (const trait of BUILTIN_TRAITS) {
      const file = new URL(`../../../../content/traits/${trait.id}.json`, import.meta.url)
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(trait)
      expect(Object.isFrozen(trait)).toBe(true)
      expect(TraitDefinitionSchema.parse(trait)).toEqual(trait)

      const pos = trait.modifiers.filter((m) => m.value > 0)
      const neg = trait.modifiers.filter((m) => m.value < 0)
      expect(pos.length).toBeGreaterThanOrEqual(3)
      expect(neg.length).toBeGreaterThanOrEqual(3)

      const sum = trait.modifiers.reduce((acc, m) => acc + m.value, 0)
      expect(Math.abs(sum)).toBeLessThanOrEqual(1e-9)

      for (const m of pos) positives.add(m.dimension)
      for (const m of neg) negatives.add(m.dimension)
    }

    // All 12 dimensions receive both positive and negative tradeoffs across the built-in catalog.
    expect(positives.size).toBe(12)
    expect(negatives.size).toBe(12)
  })

  it('supplies six schema-valid preset characters with equal default budget and distinct mixes', () => {
    expect(PRESET_CHARACTERS).toHaveLength(6)
    expect(PRESET_CHARACTERS.map((c) => c.id)).toEqual([...PRESET_CHARACTER_IDS])

    const signatures = new Set<string>()
    for (const character of PRESET_CHARACTERS) {
      expect(Object.isFrozen(character)).toBe(true)
      expect(CharacterTemplateSchema.parse(character)).toEqual(character)
      expect(character.traits).toHaveLength(6)

      const total = character.traits.reduce((acc, t) => acc + t.intensity, 0)
      expect(Math.abs(total - DEFAULT_TRAIT_BUDGET)).toBeLessThanOrEqual(BUDGET_EPSILON)
      for (const entry of character.traits) {
        expect(entry.intensity).toBeGreaterThanOrEqual(0)
        expect(entry.intensity).toBeLessThanOrEqual(1)
      }
      signatures.add(character.traits.map((t) => t.intensity).join(','))
    }
    expect(signatures.size).toBe(6)

    // Mara matches the Balanced 1:1:1:1:1:1 ratio and Taro matches the Focused 1:4:1:3:1:2 ratio.
    expect(PRESET_CHARACTER_BY_ID.get('mara')?.traits.map((t) => t.intensity)).toEqual([
      0.5, 0.5, 0.5, 0.5, 0.5, 0.5,
    ])
    expect(PRESET_CHARACTER_BY_ID.get('taro')?.traits.map((t) => t.intensity)).toEqual([
      0.25, 1, 0.25, 0.75, 0.25, 0.5,
    ])
  })
})

describe('custom traits, budgets and capabilities', () => {
  it('merges custom traits using the exact same TraitDefinition schema and rejects duplicates', () => {
    const catalog = createTraitCatalog([customTrait])
    expect(catalog).toHaveLength(7)
    expect(catalog[6]).toEqual(customTrait)
    expect(Object.isFrozen(catalog[6])).toBe(true)

    expect(() => createTraitCatalog([{ ...customTrait, id: 'ego' }])).toThrow(/Duplicate/)
  })

  it('enforces equal budgets or allows unrestricted intensities strictly within [0, 1]', () => {
    const catalog = createTraitCatalog([customTrait])
    const unbalanced = [
      {
        id: 'alpha',
        name: 'Alpha',
        color: '#0072b2',
        traits: [
          { traitId: 'ego', intensity: 1 },
          { traitId: 'team-player', intensity: 0 },
        ],
      },
      {
        id: 'beta',
        name: 'Beta',
        color: '#d55e00',
        traits: [
          { traitId: 'discipline', intensity: 0.9 },
          { traitId: 'team-player', intensity: 0.9 },
        ],
      },
    ]

    expect(() =>
      validateCharacterLineup(unbalanced, catalog, { mode: 'equal', budget: 1 }),
    ).toThrow(/budget/)

    const unrestricted = createConfiguredLineup({
      characters: unbalanced,
      customTraits: [customTrait],
      budgetMode: { mode: 'unrestricted' },
    })
    expect(unrestricted.characters).toHaveLength(2)
    expect(unrestricted.capabilitiesByCharacterId.alpha).toEqual(EQUAL_DEFAULT_CAPABILITIES)
    expect(unrestricted.capabilitiesByCharacterId.beta).toEqual(EQUAL_DEFAULT_CAPABILITIES)

    expect(() =>
      createConfiguredLineup({
        characters: [
          { ...unbalanced[0]!, traits: [{ traitId: 'ego', intensity: 1.1 }] },
          unbalanced[1]!,
        ],
        customTraits: [customTrait],
        budgetMode: { mode: 'unrestricted' },
      }),
    ).toThrow()
  })

  it('supports equal default capabilities and configured per-character alternatives', () => {
    for (const key of CAPABILITY_KEYS) {
      expect(EQUAL_DEFAULT_CAPABILITIES[key]).toBe(0.5)
    }

    const equalShared = resolveCharacterCapabilities(['mara', 'taro'], {
      mode: 'equal',
      shared: { moveSpeed: 0.7 },
    })
    expect(equalShared.mara?.moveSpeed).toBe(0.7)
    expect(equalShared.taro?.moveSpeed).toBe(0.7)
    expect(equalShared.mara?.perceptionRange).toBe(0.5)

    const configured = resolveCharacterCapabilities(['mara', 'taro'], {
      mode: 'configured',
      shared: { planningCapacity: 0.6 },
      perCharacter: {
        taro: { moveSpeed: 0.8 },
      },
    })
    expect(configured.mara?.moveSpeed).toBe(0.5)
    expect(configured.taro?.moveSpeed).toBe(0.8)
    expect(configured.mara?.planningCapacity).toBe(0.6)
    expect(configured.taro?.planningCapacity).toBe(0.6)

    expect(() =>
      resolveCharacterCapabilities(['mara', 'taro'], {
        mode: 'configured',
        perCharacter: { ghost: { moveSpeed: 0.8 } },
      }),
    ).toThrow(/Unknown character/)
  })
})

describe('seeded starting arrangements', () => {
  it('produces reproducible arrangements for identical seeds and varies across distinct seeds', () => {
    const startPositions = PRESET_CHARACTERS.map((_, index) => ({ x: 10, y: 10 + index * 8 }))
    const a = createSeededStartingArrangement({
      seed: 0,
      randomizeOrder: true,
      randomizeTraits: true,
      startPositions,
      budgetMode: { mode: 'equal', budget: 3 },
      customTraits: [customTrait],
    })
    const b = createSeededStartingArrangement({
      seed: 0,
      randomizeOrder: true,
      randomizeTraits: true,
      startPositions,
      budgetMode: { mode: 'equal', budget: 3 },
      customTraits: [customTrait],
    })
    const c = createSeededStartingArrangement({
      seed: 42,
      randomizeOrder: true,
      randomizeTraits: true,
      startPositions,
      budgetMode: { mode: 'equal', budget: 3 },
      customTraits: [customTrait],
    })

    expect(a).toEqual(b)
    expect(a.order).not.toEqual(c.order)
    expect(a.characters[0]?.traits).not.toEqual(c.characters[0]?.traits)
    expect(a.startSlots).toHaveLength(6)
    expect(a.startSlots[0]?.position).toEqual(startPositions[0])
    expect(a.order).toEqual(a.startSlots.map((slot) => slot.templateId))

    for (const character of a.characters) {
      expect(character.traits).toHaveLength(7)
      const total = character.traits.reduce((acc, entry) => acc + entry.intensity, 0)
      expect(Math.abs(total - 3)).toBeLessThanOrEqual(BUDGET_EPSILON)
      for (const entry of character.traits) {
        expect(entry.intensity).toBeGreaterThanOrEqual(0)
        expect(entry.intensity).toBeLessThanOrEqual(1)
      }
    }
  })

  it('handles zero-budget, full-budget, unrestricted mixes and pure order shuffling', () => {
    const zeroMix = generateSeededTraitMix(BUILTIN_TRAITS, 7, { mode: 'equal', budget: 0 })
    expect(zeroMix.every((entry) => entry.intensity === 0)).toBe(true)

    const fullMix = generateSeededTraitMix(BUILTIN_TRAITS, 7, { mode: 'equal', budget: 6 })
    expect(fullMix.every((entry) => entry.intensity === 1)).toBe(true)

    const unrestrictedMix = generateSeededTraitMix(BUILTIN_TRAITS, 0xffff_ffff, {
      mode: 'unrestricted',
    })
    expect(unrestrictedMix.every((entry) => entry.intensity >= 0 && entry.intensity <= 1)).toBe(true)

    const source = ['a', 'b', 'c', 'd', 'e', 'f']
    const shuffled = shuffleStartingOrder(source, 99)
    expect(source).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
    expect([...shuffled].sort()).toEqual(source)
  })
})
