import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const requireWeb = createRequire(new URL('../../../apps/web/package.json', import.meta.url))
const { createElement } = requireWeb('react') as {
  createElement: (type: unknown, props?: Record<string, unknown>) => unknown
}
const { renderToString } = requireWeb('react-dom/server') as {
  renderToString: (element: unknown) => string
}
import { createSimulation } from '../../../packages/core/src/index'
import { parseConfiguration } from '../../../packages/schema/src/index'
import type { CharacterTemplate, TraitDefinition } from '../../../packages/schema/src/index'
import { BUILTIN_TRAITS, CAPABILITY_KEYS, PRESET_CHARACTERS } from '../../../packages/content/src/characters/index'
import {
  SHOWDOWN_CHARACTER_NAMES,
  SHOWDOWN_CHARACTERS,
  SHOWDOWN_CHALLENGES,
  SHOWDOWN_TRAIT_BUDGET,
  assignShowdownStarts,
  buildShowdownConfiguration,
  buildShowdownV3Options,
  buildUncertaintySettings,
  createDefaultShowdownEvolution,
  createDefaultShowdownUncertainty,
  createDefaultShowdownWorldObjects,
  fitShowdownBudget,
  readShowdownV3Settings,
  resolveShowdownStartOrder,
  showdownLineupIsFair,
  traitIntensityTotal,
} from '../../../packages/content/src/scenarios/showdown/index'
import {
  buildShowdownFromState,
  createDefaultShowdownSetup,
  showdownFairnessReport,
  validateShowdownState,
} from '../../../apps/web/src/app/showdown/showdownModel'
import { ShowdownQuickStart } from '../../../apps/web/src/app/showdown/ShowdownQuickStart'
import { ShowdownWorkshop } from '../../../apps/web/src/app/showdown/ShowdownWorkshop'
import { ShowdownAdvancedPanel } from '../../../apps/web/src/app/showdown/ShowdownAdvancedPanel'
import {
  getQuickStartConfiguration,
  getShowdownQuickStartConfiguration,
} from '../../../apps/web/src/app/courseCatalog'
import { buildSetupConfiguration } from '../../../apps/web/src/setup/setupModel'
import { V3RulesControls, defaultV3RulesSettings } from '../../../apps/web/src/setup/V3RulesControls'
import {
  createDefaultEditorDraft,
  editorDraftFromConfiguration,
  updateObjectReferences,
} from '../../../apps/web/src/editor/draft'
import { importEditorDraft, serializeEditorDraft, validateEditorDraft } from '../../../apps/web/src/editor/validation'
import { EditorRulesPanel } from '../../../apps/web/src/editor/EditorRulesPanel'

describe('Classic Trait Showdown lineup and fairness', () => {
  it('launches Ego, Discipline, Talent, Hard Work, Obsession and Motivation with equal budgets and capabilities', () => {
    expect(SHOWDOWN_CHARACTER_NAMES).toEqual([
      'Ego',
      'Discipline',
      'Talent',
      'Hard Work',
      'Obsession',
      'Motivation',
    ])
    expect(showdownLineupIsFair(SHOWDOWN_CHARACTERS, SHOWDOWN_TRAIT_BUDGET)).toBe(true)

    const built = buildShowdownConfiguration({ challengeId: 'tri-lane-gauntlet', seed: 42 })
    expect(built.ok).toBe(true)
    if (!built.ok) return

    const config = parseConfiguration(built.config)
    expect(config.runtime?.version).toBe(1)
    expect(config.characters.map(character => character.name)).toEqual(SHOWDOWN_CHARACTER_NAMES)
    for (const character of config.characters) {
      expect(character.traits).toHaveLength(1)
      expect(character.traits[0]?.intensity).toBe(SHOWDOWN_TRAIT_BUDGET)
    }

    const profiles = Object.values(config.runtime?.capabilitiesByCharacterId ?? {})
    expect(profiles).toHaveLength(6)
    const baseline = profiles[0]!
    for (const profile of profiles) {
      for (const key of CAPABILITY_KEYS) {
        expect(profile[key]).toBe(baseline[key])
      }
    }

    const sim = createSimulation(config, 'run:showdown-pure-check')
    sim.step()
    expect(sim.snapshot().tick).toBe(1)
  })

  it('builds and steps all five showdown challenges without predetermining a winner', () => {
    expect(SHOWDOWN_CHALLENGES.length).toBeGreaterThanOrEqual(3)
    const modes = new Set(SHOWDOWN_CHALLENGES.map(challenge => challenge.primaryMode))
    expect(modes.size).toBeGreaterThanOrEqual(3)

    for (const challenge of SHOWDOWN_CHALLENGES) {
      const built = buildShowdownConfiguration({ challengeId: challenge.id, seed: challenge.defaultSeed })
      expect(built.ok, `${challenge.id}: ${built.ok ? '' : built.errors.join('; ')}`).toBe(true)
      if (!built.ok) continue

      const parsed = parseConfiguration(built.config)
      expect(parsed.characters).toHaveLength(6)
      expect(parsed.scenario.starts).toHaveLength(6)
      const sim = createSimulation(parsed, `run:showdown-${challenge.id}`)
      sim.step()
      const snap = sim.snapshot()
      expect(snap.tick).toBe(1)
      expect(snap.agents).toHaveLength(6)
    }
  })

  it('reproduces seeded randomization and rotation with unique starting positions', () => {
    const ids = SHOWDOWN_CHARACTERS.map(character => character.id)
    const fixed = resolveShowdownStartOrder(ids, 'fixed', 100)
    expect(fixed).toEqual(ids)

    const rotated1 = resolveShowdownStartOrder(ids, 'rotate', 100, 1)
    const rotatedWrap = resolveShowdownStartOrder(ids, 'rotate', 100, 7)
    const rotatedNeg = resolveShowdownStartOrder(ids, 'rotate', 100, -1)
    expect(rotated1).toEqual([ids[5], ...ids.slice(0, 5)])
    expect(rotatedWrap).toEqual(rotated1)
    expect(rotatedNeg).toEqual([...ids.slice(1), ids[0]])

    const randomA = resolveShowdownStartOrder(ids, 'random', 20250106)
    const randomB = resolveShowdownStartOrder(ids, 'random', 20250106)
    const randomC = resolveShowdownStartOrder(ids, 'random', 20250107)
    expect(randomA).toEqual(randomB)
    expect(new Set(randomA).size).toBe(6)
    expect(randomA).not.toEqual(randomC)

    const slots = ids.map((_, index) => ({ x: 10, y: 10 + index * 8 }))
    const assigned = assignShowdownStarts(ids, slots, { arrangement: 'random', seed: 99 })
    expect(new Set(assigned.map(entry => `${entry.position.x}:${entry.position.y}`)).size).toBe(6)
  })
})

describe('Mixed, custom and additional characters', () => {
  it('normalizes mixed presets accurately (including equal 1/6 shares) and supports unrestricted builds', () => {
    for (const preset of PRESET_CHARACTERS) {
      const fitted = fitShowdownBudget(preset, SHOWDOWN_TRAIT_BUDGET, BUILTIN_TRAITS)
      expect(Math.abs(traitIntensityTotal(fitted) - SHOWDOWN_TRAIT_BUDGET)).toBeLessThanOrEqual(1e-9)
    }

    const mixedState = {
      ...createDefaultShowdownSetup('tri-lane-gauntlet'),
      rosterMode: 'mixed' as const,
      equalizeBudgets: true,
    }
    const equalBuilt = buildShowdownFromState(mixedState)
    expect(equalBuilt.ok).toBe(true)
    if (equalBuilt.ok) {
      const report = showdownFairnessReport(equalBuilt.config, mixedState)
      expect(report.find(item => item.id === 'budget')?.status).toBe('fair')
    }

    const unrestrictedState = {
      ...mixedState,
      equalizeBudgets: false,
    }
    const unrestrictedBuilt = buildShowdownFromState(unrestrictedState)
    expect(unrestrictedBuilt.ok).toBe(true)
    if (unrestrictedBuilt.ok) {
      const report = showdownFairnessReport(unrestrictedBuilt.config, unrestrictedState)
      expect(report.find(item => item.id === 'budget')?.status).toBe('fair')
      expect(report.find(item => item.id === 'budget')?.detail).toContain('3-point')
    }
  })

  it('supports custom traits, additional characters up to 10, and mixed builds', () => {
    const customTrait: TraitDefinition = {
      id: 'curiosity-plus',
      name: 'Curiosity Plus',
      description: 'Explores side passages eagerly.',
      color: '#0f766e',
      modifiers: [
        { dimension: 'curiosity', value: 0.4 },
        { dimension: 'selfControl', value: -0.4 },
      ],
    }
    const extra: CharacterTemplate[] = PRESET_CHARACTERS.slice(0, 4).map(character => ({
      ...character,
      id: `extra-${character.id}`,
      name: `Extra ${character.name}`,
      traits: [{ traitId: 'curiosity-plus', intensity: 0.6 }, { traitId: 'discipline', intensity: 0.4 }],
    }))
    const built = buildShowdownConfiguration({
      challengeId: 'open-sandbox',
      seed: 123,
      characters: [...SHOWDOWN_CHARACTERS, ...extra],
      traits: [...BUILTIN_TRAITS, customTrait],
      budgetMode: { mode: 'unrestricted' },
    })
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.config.characters).toHaveLength(10)
    expect(built.config.scenario.starts).toHaveLength(10)
  })
})

describe('V3 uncertainty, evolution pacing, and world-object validation', () => {
  it('omits forbidden keys when luck preset is disabled and respects empty eligible allowlists', () => {
    const disabled = buildUncertaintySettings(
      {
        ...createDefaultShowdownUncertainty('disabled'),
        eligibleObjectIds: ['gate_north'],
        individualModifiersEnabled: true,
        individualModifiers: { ego: 0.2 },
      },
      {
        ...createDefaultShowdownWorldObjects(),
        eligibilityEnabled: true,
        eligibleObjectIds: ['gate_north'],
      },
    )
    expect(disabled).toEqual({ mode: 'disabled' })

    const emptyAllowlist = buildUncertaintySettings(
      createDefaultShowdownUncertainty('moderate'),
      {
        ...createDefaultShowdownWorldObjects(),
        eligibilityEnabled: true,
        eligibleObjectIds: [],
      },
    )
    expect(emptyAllowlist.mode).toBe('moderate')
    if (emptyAllowlist.mode !== 'disabled') {
      expect(emptyAllowlist.eligibleObjectIds).toEqual([])
    }
  })

  it('filters stale individual modifiers and validates custom uncertainty, evolution pacing, and world actions', () => {
    const challengeBuilt = buildShowdownConfiguration({ challengeId: 'tri-lane-gauntlet', seed: 7 })
    expect(challengeBuilt.ok).toBe(true)
    if (!challengeBuilt.ok) return
    const objects = challengeBuilt.config.scenario.objects

    const v3 = buildShowdownV3Options({
      uncertainty: {
        ...createDefaultShowdownUncertainty('custom'),
        perceptionNoise: 0.1,
        choiceNoise: 0.15,
        executionFailure: 0.05,
        environmentVariability: 0.8,
        individualModifiersEnabled: true,
        individualModifiers: { ego: 0.2, removed_agent: -0.3 },
      },
      evolution: {
        ...createDefaultShowdownEvolution(),
        learningEnabled: true,
        learningRate: 0.35,
        learningRetention: 0.85,
        evolutionEnabled: true,
        evolutionPacing: 'accelerated',
        minEvidence: 4,
        cooldownTicks: 45,
        maxDelta: 0.1,
      },
      worldObjects: {
        eligibilityEnabled: true,
        eligibleObjectIds: ['gate_north', 'resource_north'],
        worldActionsEnabled: true,
        worldActionSuccessProbability: 0.75,
        worldActionCooldownTicks: 30,
        targetedObjectIds: ['switch_north'],
      },
      objects,
      characterIds: SHOWDOWN_CHARACTERS.map(character => character.id),
    })

    expect(v3.experiments?.uncertainty).toBe(true)
    expect(v3.experiments?.evolution).toBe(true)
    expect(v3.experiments?.worldActions).toBe(true)
    expect(v3.learning?.pacing).toBe('accelerated')
    expect(v3.worldActions).toEqual([
      {
        actionId: 'toggle_north_gate',
        targetObjectId: 'switch_north',
        cooldownTicks: 30,
        successProbability: 0.75,
      },
    ])
    if (v3.uncertainty?.world && v3.uncertainty.world.mode !== 'disabled') {
      expect(v3.uncertainty.world.individualModifiers?.entries).toEqual([
        { agentId: 'agent:ego', adjustment: 0.2 },
      ])
    }

    const roundTripped = readShowdownV3Settings(v3, objects)
    expect(roundTripped.uncertainty.preset).toBe('custom')
    expect(roundTripped.evolution.evolutionPacing).toBe('accelerated')
    expect(roundTripped.worldObjects.eligibilityEnabled).toBe(true)
    expect(roundTripped.worldObjects.eligibleObjectIds).toEqual(['gate_north', 'resource_north'])

    const badState = {
      ...createDefaultShowdownSetup('tri-lane-gauntlet'),
      seedText: '-5',
      uncertainty: {
        ...createDefaultShowdownUncertainty('custom'),
        durationTicks: 1.5,
        cooldownTicks: Number.NaN,
        environmentVariability: 2,
      },
    }
    const errors = validateShowdownState(badState)
    expect(errors.length).toBeGreaterThanOrEqual(4)
  })
})

describe('Existing flows, editor V3 validation, and SSR rendering', () => {
  it('preserves standard quick start and accepts V3 rules overrides in buildSetupConfiguration', () => {
    const courseQuick = getQuickStartConfiguration('course')
    const presetsQuick = getQuickStartConfiguration('presets')
    const showdownQuick = getShowdownQuickStartConfiguration('tri-lane-gauntlet')
    expect(courseQuick.ok).toBe(true)
    expect(presetsQuick.ok).toBe(true)
    expect(showdownQuick.ok).toBe(true)

    const built = buildSetupConfiguration({
      scenarioId: 'obstacle-course',
      seed: 20261220,
      characters: PRESET_CHARACTERS,
      rulesOverrides: {
        v3: buildShowdownV3Options({
          ...defaultV3RulesSettings(),
          objects: courseQuick.ok ? courseQuick.config.scenario.objects : [],
        }),
      },
    })
    expect(built.ok).toBe(true)
    if (built.ok) {
      expect(built.config.runtime?.v3?.uncertainty?.world?.mode).toBe('moderate')
    }
  })

  it('validates, renames, and rejects corrupt V3 settings in the course editor', () => {
    const base = createDefaultEditorDraft()
    const v3 = buildShowdownV3Options({
      uncertainty: createDefaultShowdownUncertainty('low'),
      evolution: createDefaultShowdownEvolution(),
      worldObjects: {
        eligibilityEnabled: true,
        eligibleObjectIds: ['gate_north'],
        worldActionsEnabled: true,
        worldActionSuccessProbability: 0.8,
        worldActionCooldownTicks: 20,
        targetedObjectIds: ['switch_north'],
      },
      objects: base.objects,
    })
    const draft = { ...base, v3 }
    expect(validateEditorDraft(draft).ok).toBe(true)

    const renamed = updateObjectReferences(draft, 'gate_north', 'gate_alpha')
    if (renamed.v3?.uncertainty?.world && renamed.v3.uncertainty.world.mode !== 'disabled') {
      expect(renamed.v3.uncertainty.world.eligibleObjectIds).toEqual(['gate_alpha'])
    }
    expect(validateEditorDraft(renamed).ok).toBe(true)

    const missingRef = { ...draft, objects: draft.objects.filter(object => object.id !== 'gate_north') }
    const invalidRes = validateEditorDraft(missingRef)
    expect(invalidRes.ok).toBe(false)
    expect(invalidRes.errors.some(issue => issue.path[0] === 'v3')).toBe(true)

    const parsedDraft = JSON.parse(serializeEditorDraft(draft)) as Record<string, unknown>
    parsedDraft['v3'] = { version: 99 }
    const badImport = importEditorDraft(JSON.stringify(parsedDraft))
    expect(badImport.loaded).toBe(true)
    expect(badImport.ok).toBe(false)
    expect(badImport.errors.some(issue => issue.path[0] === 'v3')).toBe(true)

    const configBuilt = buildShowdownConfiguration({ challengeId: 'twin-plate-gate', seed: 11 })
    expect(configBuilt.ok).toBe(true)
    if (configBuilt.ok) {
      const fromConfig = editorDraftFromConfiguration(configBuilt.config)
      expect(fromConfig.v3?.version).toBe(1)
    }
  })

  it('server-renders quick start, workshop, advanced V3, and editor controls', () => {
    const quickHtml = renderToString(createElement(ShowdownQuickStart, { onOpenPlay: () => {} }))
    expect(quickHtml).toContain('Classic Trait Showdown')
    expect(quickHtml).toContain('Ego')
    expect(quickHtml).toContain('Motivation')
    expect(quickHtml).toContain('Launch Showdown')

    const workshopHtml = renderToString(createElement(ShowdownWorkshop, { onLaunch: () => {} }))
    expect(workshopHtml).toContain('Three-Lane Gauntlet')
    expect(workshopHtml).toContain('Twin-Plate Gate')
    expect(workshopHtml).toContain('Resource Scarcity')
    expect(workshopHtml).toContain('Assigned starting slots')
    expect(workshopHtml).toContain('equal 1-point budget')

    const built = buildShowdownConfiguration({ challengeId: 'tri-lane-gauntlet' })
    expect(built.ok).toBe(true)
    if (built.ok) {
      const advHtml = renderToString(createElement(ShowdownAdvancedPanel, {
        state: createDefaultShowdownSetup('tri-lane-gauntlet'),
        onChange: () => {},
        challenge: built.challenge,
        objects: built.config.scenario.objects,
      }))
      expect(advHtml).toContain('Luck and uncertainty presets')
      expect(advHtml).toContain('Learning and evolution pacing')

      const v3Html = renderToString(createElement(V3RulesControls, {
        ...defaultV3RulesSettings(),
        objects: built.config.scenario.objects,
        onChange: () => {},
      }))
      expect(v3Html).toContain('V3 luck presets')
    }

    const editorRulesHtml = renderToString(createElement(EditorRulesPanel, {
      draft: createDefaultEditorDraft(),
      onDispatch: () => {},
    }))
    expect(editorRulesHtml).toContain('V3 luck presets')
  })
})
