import { describe, expect, it } from 'vitest'
import {
  DEFAULT_TRAIT_BUDGET,
  PRESET_CHARACTERS,
} from '@traitverse/content/characters/index'
import type { CapabilityConfig } from '@traitverse/content/characters/index'
import type { TraitDefinition } from '@traitverse/schema/index'
import { fitTraitsToBudget } from './TraitEditor'
import {
  buildCustomCharacter,
  buildSetupConfiguration,
  characterTraitTotal,
  deriveCapabilitySpreads,
  deriveFairnessIndicators,
  fitCharacterToBudget,
  previewTraitEffect,
  pruneCapabilityConfig,
  resolveTraitCatalog,
  slugifyCharacterId,
} from './setupModel'
import { OBSTACLE_COURSE_MAP } from '../app/courseCatalog'

const customTrait: TraitDefinition = {
  id: 'team-player',
  name: 'Team Player',
  description: 'Favors cooperation over individual competitiveness.',
  color: '#0284c7',
  modifiers: [
    { dimension: 'cooperation', value: 0.6 },
    { dimension: 'competitiveness', value: -0.6 },
  ],
}

describe('trait budget fitting', () => {
  it('scales existing intensities proportionally to an equal budget', () => {
    const fitted = fitTraitsToBudget([
      { traitId: 'persistence', intensity: 1 },
      { traitId: 'planning', intensity: 0.5 },
    ], 0.75)
    expect(fitted.map((entry) => entry.intensity)).toEqual([0.5, 0.25])
  })

  it('caps at 1.0 and reallocates leftover budget to uncapped entries', () => {
    const fitted = fitTraitsToBudget([
      { traitId: 'persistence', intensity: 1 },
      { traitId: 'planning', intensity: 0 },
      { traitId: 'curiosity', intensity: 0 },
    ], 2)
    expect(fitted.map((entry) => entry.intensity)).toEqual([1, 0.5, 0.5])
  })

  it('sets every included trait to 1.0 when the budget exceeds the trait count', () => {
    const fitted = fitTraitsToBudget([
      { traitId: 'persistence', intensity: 0.2 },
      { traitId: 'planning', intensity: 0.4 },
    ], 9)
    expect(fitted.map((entry) => entry.intensity)).toEqual([1, 1])
  })

  it('keeps equal-budget characters valid after adding or removing a custom trait', () => {
    const preset = PRESET_CHARACTERS[0]!
    const added = fitCharacterToBudget({
      ...preset,
      traits: [...preset.traits, { traitId: customTrait.id, intensity: 0.25 }],
    }, DEFAULT_TRAIT_BUDGET)
    expect(added.traits).toHaveLength(preset.traits.length + 1)
    expect(Math.abs(characterTraitTotal(added) - DEFAULT_TRAIT_BUDGET)).toBeLessThanOrEqual(1e-9)
    expect(added.traits.every((entry) => entry.intensity >= 0 && entry.intensity <= 1)).toBe(true)

    const removed = fitCharacterToBudget({
      ...preset,
      traits: preset.traits.slice(0, 4).map((entry) => ({ ...entry, intensity: entry.intensity / 2 })),
    }, DEFAULT_TRAIT_BUDGET)
    expect(removed.traits).toHaveLength(4)
    expect(Math.abs(characterTraitTotal(removed) - DEFAULT_TRAIT_BUDGET)).toBeLessThanOrEqual(1e-9)
  })
})

describe('custom trait preview', () => {
  it('reports core effective-dimension effects at full intensity', () => {
    const preview = previewTraitEffect(customTrait)
    expect(preview.rows.find((row) => row.dimension === 'cooperation')?.value).toBeCloseTo(0.6, 12)
    expect(preview.rows.find((row) => row.dimension === 'competitiveness')?.value).toBeCloseTo(-0.6, 12)
    expect(preview.summary).toContain('Cooperation +0.60')
    expect(preview.summary).toContain('Competitiveness -0.60')
  })
})

describe('capability settings and launch validation', () => {
  it('prunes stale per-character overrides after roster edits', () => {
    const characterIds = PRESET_CHARACTERS.map((character) => character.id)
    const config: CapabilityConfig = {
      mode: 'configured',
      shared: { moveSpeed: 0.6 },
      perCharacter: {
        mara: { moveSpeed: 0.8 },
        removed_agent: { moveSpeed: 0.9 },
      },
    }
    const pruned = pruneCapabilityConfig(config, characterIds)
    expect(pruned).toEqual({
      mode: 'configured',
      shared: { moveSpeed: 0.6 },
      perCharacter: { mara: { moveSpeed: 0.8 } },
    })
    if (!pruned) return

    const spreads = deriveCapabilitySpreads(characterIds, config)
    expect(spreads.capabilities.mara?.moveSpeed).toBe(0.8)
    expect(spreads.capabilities.taro?.moveSpeed).toBe(0.6)

    const built = buildSetupConfiguration({
      scenarioId: 'obstacle-course',
      seed: 20261220,
      characters: PRESET_CHARACTERS,
      budgetMode: { mode: 'unrestricted' },
      capabilityConfig: pruned,
    })
    expect(built.ok).toBe(true)
    if (built.ok) {
      expect(built.config.scenario.width).toBe(OBSTACLE_COURSE_MAP.width)
      expect(built.capabilitiesByCharacterId.mara?.moveSpeed).toBe(0.8)
      expect(built.config.runtime?.capabilitiesByCharacterId?.mara?.moveSpeed).toBe(0.8)
    }
  })

  it('reports customized equal capability baselines accurately', () => {
    const characters = PRESET_CHARACTERS.slice(0, 2)
    const catalog = resolveTraitCatalog()
    const base = {
      seed: 20261220,
      characters,
      catalog,
      budgetMode: { mode: 'unrestricted' as const },
    }
    const uniformShared = {
      moveSpeed: 0.65,
      maxEnergy: 0.65,
      perceptionRange: 0.65,
      puzzleProficiency: 0.65,
      interactionSkill: 0.65,
      planningCapacity: 0.65,
      learningCapacity: 0.65,
      memoryCapacity: 0.65,
    }
    const uniform = deriveFairnessIndicators({
      ...base,
      capabilityConfig: { mode: 'equal', shared: uniformShared },
    })
    expect(uniform.find((item) => item.id === 'capability-parity')?.detail).toBe(
      'All agents share identical starting capabilities (65% baseline).',
    )

    const mixed = deriveFairnessIndicators({
      ...base,
      capabilityConfig: { mode: 'equal', shared: { ...uniformShared, moveSpeed: 0.8 } },
    })
    expect(mixed.find((item) => item.id === 'capability-parity')?.detail).toBe(
      'All agents share identical starting capabilities (65%–80% shared values).',
    )
  })

  it('builds playable configurations and aligned rules/extensions for all seven modes and overrides', () => {
    const modeIds = [
      'obstacle-course',
      'coop-gate',
      'maze-puzzle',
      'resource-survival',
      'resource-competition',
      'long-term-progression',
      'custom-sandbox',
    ] as const
    const characters = PRESET_CHARACTERS.slice(0, 6)
    for (const scenarioId of modeIds) {
      const built = buildSetupConfiguration({
        scenarioId,
        seed: 20261220,
        characters,
        budgetMode: { mode: 'equal', budget: DEFAULT_TRAIT_BUDGET },
      })
      expect(built.ok).toBe(true)
      if (!built.ok) continue
      expect(built.config.scenario.id).toBe(scenarioId)
      expect(built.ruleset).toBeDefined()
      if (scenarioId === 'custom-sandbox') {
        expect(built.config.scenario.tickLimit).toBeNull()
        expect(built.ruleset?.endConditions.completionCondition).toBe('never')
        expect(built.extensions?.unlimitedRunPolicy).toBeTruthy()
      }
      if (scenarioId === 'long-term-progression') {
        expect(built.config.scenario.tickLimit).toBe(10800)
        expect(built.extensions?.longDuration.enabled).toBe(true)
      }
    }

    const overridden = buildSetupConfiguration({
      scenarioId: 'resource-competition',
      seed: 42,
      characters,
      rulesOverrides: {
        primaryMode: 'score',
        tiePolicy: 'dense',
        unlimited: true,
        recoveryEnabled: true,
        recoveryWindowTicks: 150,
        teamStrategyId: 'competitive',
        longDurationEnabled: true,
        checkpointIntervalTicks: 900,
        maxRecordedEvents: 8192,
        customEmergenceEnabled: false,
      },
    })
    expect(overridden.ok).toBe(true)
    if (overridden.ok) {
      expect(overridden.config.scenario.tickLimit).toBeNull()
      expect(overridden.ruleset?.endConditions.tiePolicy).toBe('dense')
      expect(overridden.ruleset?.endConditions.completionCondition).toBe('never')
      expect(overridden.ruleset?.recoveryPolicy.enabled).toBe(true)
      expect(overridden.extensions?.teamStrategies.every((s) => s.strategyId === 'competitive')).toBe(true)
      expect(overridden.extensions?.longDuration.checkpointIntervalTicks).toBe(900)
      expect(overridden.extensions?.customEmergenceRules.every((r) => !r.enabled)).toBe(true)
    }
  })
})

describe('custom character creation', () => {
  it('slugifies character names to valid lowercase content IDs', () => {
    expect(slugifyCharacterId('Nova Prime!')).toBe('nova-prime')
    expect(slugifyCharacterId('77 Runner')).toBe('agent-77-runner')
    expect(slugifyCharacterId('   ')).toBe('')
  })

  it('builds a single-trait custom character and rejects duplicates or invalid inputs', () => {
    const catalog = resolveTraitCatalog()
    const created = buildCustomCharacter(
      { name: 'Nova', color: '#e11d48', traitId: 'talent', intensity: 1 },
      new Set(['ada']),
      catalog,
    )
    expect(created.ok).toBe(true)
    if (created.ok) {
      expect(created.character).toEqual({
        id: 'nova',
        name: 'Nova',
        color: '#e11d48',
        traits: [{ traitId: 'talent', intensity: 1 }],
      })
    }

    expect(buildCustomCharacter({ name: '   ', color: '#e11d48' }, new Set(), catalog).ok).toBe(false)
    expect(buildCustomCharacter({ name: 'Ada', color: '#e11d48' }, new Set(['ada']), catalog).ok).toBe(false)
    expect(buildCustomCharacter({ name: 'Nova', color: 'red' }, new Set(), catalog).ok).toBe(false)
  })
})
