import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { CharacterTemplateSchema, TraitDefinitionSchema } from '../../../packages/schema/src/index'
import type { TraitDefinition } from '../../../packages/schema/src/index'
import {
  ALL_TRAITS,
  ALL_TRAIT_IDS,
  BUILTIN_TRAITS,
  BUILTIN_TRAIT_IDS,
  EXTENDED_TRAITS,
  EXTENDED_TRAIT_IDS,
  FICTIONAL_TRAIT_DISCLAIMER,
  TRAIT_REGISTRY_METADATA,
  createExtendedTraitCatalog,
  createTraitCatalog,
  resolveTraitRegistry,
} from '../../../packages/content/src/characters/traits'
import { DEFAULT_TRAIT_BUDGET, PRESET_CHARACTERS } from '../../../packages/content/src/characters/presets'
import {
  BUDGET_EPSILON,
  createConfiguredLineup,
  createSeededStartingArrangement,
  validateCharacterLineup,
} from '../../../packages/content/src/characters/setup'
import {
  COMPOSITIONAL_INTERACTION_RULES,
  FICTIONAL_PERSONALITY_DISCLAIMER,
  PERSONALITY_DIMENSIONS,
  TRAIT_PAIR_PATTERNS,
  computeEffectiveDimensionsFromTraits,
  createPersonalityConfig,
  createTemporaryState,
  evaluateContextualPersonality,
} from '../../../packages/core/src/personality/index'
import type { CompositionalInteractionRule, DimensionVector, PersonalityDimension } from '../../../packages/core/src/personality/index'
import {
  DEFAULT_NORMALIZED_UTILITY_WEIGHTS,
  FICTIONAL_UTILITY_DISCLAIMER,
  NORMALIZED_FACTOR_KEYS,
  evaluateNormalizedDecision,
  explainDecisionRecord,
  normalizeUtilityWeights,
  scoreAction,
  scoreActionNormalized,
  selectAction,
  toLegacyUtilityFactors,
} from '../../../packages/core/src/decision/utility'
import type { NormalizedUtilityInputs } from '../../../packages/core/src/decision/utility'

function dimsFor(
  assignments: readonly { readonly traitId: string; readonly intensity: number }[],
  catalog: readonly TraitDefinition[] = ALL_TRAITS,
): DimensionVector {
  return computeEffectiveDimensionsFromTraits({ assignments, catalog }).values
}

function uniformDims(value: number): DimensionVector {
  const result = {} as Record<PersonalityDimension, number>
  for (const dim of PERSONALITY_DIMENSIONS) result[dim] = value
  return Object.freeze(result)
}

describe('extended trait registry', () => {
  it('preserves all six built-in traits and defines all ten extended traits using existing dimensions', () => {
    expect([...BUILTIN_TRAIT_IDS]).toEqual(['ego', 'discipline', 'talent', 'hard-work', 'obsession', 'motivation'])
    expect([...EXTENDED_TRAIT_IDS]).toEqual([
      'patience', 'adaptability', 'ambition', 'caution', 'curiosity',
      'resilience', 'wisdom', 'charisma', 'impatience', 'complacency',
    ])
    expect(BUILTIN_TRAITS).toHaveLength(6)
    expect(EXTENDED_TRAITS).toHaveLength(10)
    expect(ALL_TRAITS).toHaveLength(16)
    expect(new Set(ALL_TRAIT_IDS).size).toBe(16)
    expect(TRAIT_REGISTRY_METADATA).toHaveLength(16)
    expect(FICTIONAL_TRAIT_DISCLAIMER).toMatch(/fictional/i)

    for (const trait of BUILTIN_TRAITS) {
      const file = new URL(`../../../content/traits/${trait.id}.json`, import.meta.url)
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(trait)
    }

    const allowedDimensions = new Set<string>(PERSONALITY_DIMENSIONS)
    const profiles = new Set<string>()
    for (const trait of ALL_TRAITS) {
      expect(Object.isFrozen(trait)).toBe(true)
      expect(TraitDefinitionSchema.parse(trait)).toEqual(trait)
      expect(trait.description).toMatch(/fictional/i)
      const positives = trait.modifiers.filter((m) => m.value > 0)
      const negatives = trait.modifiers.filter((m) => m.value < 0)
      expect(positives.length).toBeGreaterThanOrEqual(3)
      expect(negatives.length).toBeGreaterThanOrEqual(3)
      const sum = trait.modifiers.reduce((acc, m) => acc + m.value, 0)
      expect(Math.abs(sum)).toBeLessThanOrEqual(1e-9)
      for (const modifier of trait.modifiers) {
        expect(allowedDimensions.has(modifier.dimension)).toBe(true)
      }
      const signature = [...trait.modifiers]
        .sort((a, b) => a.dimension.localeCompare(b.dimension))
        .map((m) => `${m.dimension}:${m.value}`)
        .join(',')
      expect(profiles.has(signature)).toBe(false)
      profiles.add(signature)
    }
  })

  it('reuses existing dimensions for equivalent effects', () => {
    const byId = new Map(TRAIT_REGISTRY_METADATA.map((entry) => [entry.id, entry]))
    expect(byId.get('adaptability')?.primaryDimensions).toContain('adaptability')
    expect(byId.get('curiosity')?.primaryDimensions).toContain('curiosity')
    expect(byId.get('caution')?.tradeOffDimensions).toContain('riskTolerance')
    expect(byId.get('charisma')?.primaryDimensions).toContain('cooperation')
    expect(byId.get('ambition')?.primaryDimensions).toContain('competitiveness')
    expect(byId.get('resilience')?.primaryDimensions).toContain('emotionalStability')
    expect(byId.get('patience')?.primaryDimensions).toContain('selfControl')
    expect(byId.get('wisdom')?.primaryDimensions).toContain('learningRate')
    expect(byId.get('impatience')?.tradeOffDimensions).toContain('selfControl')
    expect(byId.get('complacency')?.tradeOffDimensions).toContain('competitiveness')
  })

  it('supports custom traits, equal intensity budgets, balanced mode, and unrestricted mode', () => {
    const customTrait: TraitDefinition = TraitDefinitionSchema.parse({
      id: 'methodical',
      name: 'Methodical',
      description: 'Custom fictional bias favoring planning and self-control over improvisation.',
      color: '#0891b2',
      modifiers: [
        { dimension: 'planning', value: 0.5 },
        { dimension: 'selfControl', value: 0.4 },
        { dimension: 'creativity', value: -0.9 },
      ],
    })
    const catalog = createExtendedTraitCatalog([customTrait])
    expect(catalog).toHaveLength(17)
    expect(createTraitCatalog([customTrait])).toHaveLength(7)
    expect(() => createExtendedTraitCatalog([{ ...customTrait, id: 'wisdom' }])).toThrow(/Duplicate/)
    expect(resolveTraitRegistry({ tier: 'builtin' })).toHaveLength(6)
    expect(resolveTraitRegistry({ tier: 'extended', includeIds: ['patience', 'caution', 'wisdom'] })).toHaveLength(3)
    expect(validateCharacterLineup(PRESET_CHARACTERS, BUILTIN_TRAITS)).toHaveLength(6)

    const characters = [
      CharacterTemplateSchema.parse({
        id: 'alpha',
        name: 'Alpha',
        color: '#0072b2',
        traits: [
          { traitId: 'patience', intensity: 1 },
          { traitId: 'wisdom', intensity: 1 },
          { traitId: 'caution', intensity: 0.5 },
          { traitId: 'methodical', intensity: 0.5 },
        ],
      }),
      CharacterTemplateSchema.parse({
        id: 'beta',
        name: 'Beta',
        color: '#d55e00',
        traits: [
          { traitId: 'ambition', intensity: 1 },
          { traitId: 'impatience', intensity: 1 },
          { traitId: 'curiosity', intensity: 0.5 },
          { traitId: 'methodical', intensity: 0.5 },
        ],
      }),
    ]

    const balanced = createConfiguredLineup({
      baseTraits: ALL_TRAITS,
      customTraits: [customTrait],
      characters,
      budgetMode: { mode: 'equal', budget: DEFAULT_TRAIT_BUDGET },
    })
    expect(balanced.characters).toHaveLength(2)
    expect(() => createConfiguredLineup({
      baseTraits: ALL_TRAITS,
      customTraits: [customTrait],
      characters,
      budgetMode: { mode: 'equal', budget: 2 },
    })).toThrow(/budget/)

    const unrestricted = createConfiguredLineup({
      baseTraits: ALL_TRAITS,
      customTraits: [customTrait],
      characters: [
        characters[0]!,
        { ...characters[1]!, traits: [{ traitId: 'curiosity', intensity: 0.25 }] },
      ],
      budgetMode: { mode: 'unrestricted' },
    })
    expect(unrestricted.characters).toHaveLength(2)

    const seeded = createSeededStartingArrangement({
      seed: 20261230,
      baseTraits: ALL_TRAITS,
      customTraits: [customTrait],
      characters,
      randomizeTraits: true,
      budgetMode: { mode: 'equal', budget: DEFAULT_TRAIT_BUDGET },
    })
    for (const character of seeded.characters) {
      const total = character.traits.reduce((acc, entry) => acc + entry.intensity, 0)
      expect(Math.abs(total - DEFAULT_TRAIT_BUDGET)).toBeLessThanOrEqual(BUDGET_EPSILON)
    }

    const config = createPersonalityConfig({
      template: characters[0]!,
      catalog,
      budgetMode: { mode: 'equal', budget: DEFAULT_TRAIT_BUDGET },
    })
    expect(config.assignments).toHaveLength(4)
  })
})

describe('contextual and compositional personality contributions', () => {
  it('reverses preferences across context shifts for matched character configurations', () => {
    const cautious = dimsFor([
      { traitId: 'caution', intensity: 1 },
      { traitId: 'patience', intensity: 1 },
    ])
    const bold = dimsFor([
      { traitId: 'ambition', intensity: 1 },
      { traitId: 'impatience', intensity: 1 },
    ])

    const safeUrgent = evaluateNormalizedDecision([
      {
        feasible: true,
        actionId: 'push',
        inputs: {
          kind: 'navigate', dimensions: cautious, progress: 0.55, information: 0.1,
          confidence: 0.9, experience: 0.1, failures: 0, energyCost: 0.1, durationTicks: 4,
          risk: 0.05, context: { urgency: 0.85, risk: 0.05, goalProximity: 0.6 },
        },
      },
      {
        feasible: true,
        actionId: 'hold',
        inputs: {
          kind: 'wait', dimensions: cautious, progress: 0.15, information: 0.2,
          confidence: 0.95, experience: 0, failures: 0, energyCost: 0, durationTicks: 3,
          risk: 0, context: { urgency: 0.85, risk: 0 },
        },
      },
    ])
    const riskyUncertain = evaluateNormalizedDecision([
      {
        feasible: true,
        actionId: 'push',
        inputs: {
          kind: 'navigate', dimensions: cautious, progress: 0.55, information: 0.1,
          confidence: 0.35, experience: 0.1, failures: 1, energyCost: 0.15, durationTicks: 4,
          risk: 0.9, context: { urgency: 0.1, risk: 0.9, uncertainty: 0.8 },
        },
      },
      {
        feasible: true,
        actionId: 'hold',
        inputs: {
          kind: 'wait', dimensions: cautious, progress: 0.25, information: 0.45,
          confidence: 0.95, experience: 0, failures: 0, energyCost: 0, durationTicks: 3,
          risk: 0, context: { urgency: 0.1, risk: 0.9, uncertainty: 0.8 },
        },
      },
    ])
    expect(safeUrgent.selected).toBe('push')
    expect(riskyUncertain.selected).toBe('hold')

    const borderlineCandidates = (dimensions: DimensionVector) => ([
      {
        feasible: true as const,
        actionId: 'explore_hazard',
        inputs: {
          kind: 'explore' as const, dimensions, progress: 0.52, information: 0.65,
          confidence: 0.7, experience: 0.1, failures: 0, energyCost: 0.1, durationTicks: 6,
          risk: 0.45, context: { risk: 0.45, urgency: 0.6, novelty: 0.6 },
        },
      },
      {
        feasible: true as const,
        actionId: 'inspect_safe',
        inputs: {
          kind: 'inspect' as const, dimensions, progress: 0.42, information: 0.55,
          confidence: 0.85, experience: 0.1, failures: 0, energyCost: 0.05, durationTicks: 6,
          risk: 0.05, context: { risk: 0.05, urgency: 0.2, novelty: 0.5 },
        },
      },
    ])
    const cautiousChoice = evaluateNormalizedDecision(borderlineCandidates(cautious))
    const boldChoice = evaluateNormalizedDecision(borderlineCandidates(bold))
    expect(cautiousChoice.selected).toBe('inspect_safe')
    expect(boldChoice.selected).toBe('explore_hazard')
  })

  it('bounds complementary and conflicting combinations without guaranteeing actions', () => {
    expect(COMPOSITIONAL_INTERACTION_RULES.some((r) => r.kind === 'synergy')).toBe(true)
    expect(COMPOSITIONAL_INTERACTION_RULES.some((r) => r.kind === 'conflict')).toBe(true)
    expect(TRAIT_PAIR_PATTERNS.length).toBeGreaterThanOrEqual(10)
    expect(FICTIONAL_PERSONALITY_DISCLAIMER).toMatch(/fictional/i)

    const syn = evaluateContextualPersonality({
      kind: 'navigate',
      dimensions: dimsFor([{ traitId: 'discipline', intensity: 1 }, { traitId: 'hard-work', intensity: 1 }]),
      context: { goalProximity: 0.9, energyDeficit: 0.5 },
    })
    expect(syn.synergies.some((entry) => entry.ruleId === 'structured-persistence')).toBe(true)
    expect(syn.interactionAlignment).toBeGreaterThan(0)
    expect(syn.interactionAlignment).toBeLessThan(1)

    const conf = evaluateContextualPersonality({
      kind: 'navigate',
      dimensions: dimsFor([{ traitId: 'ambition', intensity: 1 }, { traitId: 'caution', intensity: 1 }]),
      context: { risk: 0.85, uncertainty: 0.7 },
    })
    expect(conf.synergies.some((entry) => entry.ruleId === 'structured-persistence')).toBe(true)
    const ambCaution = conf.conflicts.find((entry) => entry.ruleId === 'ambition-caution-tension')
    expect(ambCaution?.contribution).toBeLessThan(0)
    expect(conf.interactionAlignment).toBeLessThan(syn.interactionAlignment)

    const impulsiveConflict = evaluateContextualPersonality({
      kind: 'explore',
      dimensions: dimsFor([{ traitId: 'impatience', intensity: 1 }]),
      context: { risk: 0.9, uncertainty: 0.8 },
    })
    expect(impulsiveConflict.conflicts.some((entry) => entry.ruleId === 'impulsive-overreach')).toBe(true)
    expect(impulsiveConflict.interactionAlignment).toBeLessThan(0)
    expect(impulsiveConflict.interactionAlignment).toBeGreaterThan(-1)

    const extremeRules: readonly CompositionalInteractionRule[] = Array.from({ length: 12 }, (_, idx) => ({
      id: `boost-${idx}`,
      kind: 'synergy',
      label: `Boost ${idx}`,
      description: 'Stress test rule.',
      dimensions: ['planning', 'persistence'],
      signs: [1, 1],
      weight: 10,
      actionKinds: 'all',
      representativePairs: [],
      contextGate: () => 1,
    }))
    const overridden = evaluateNormalizedDecision([
      {
        feasible: true,
        actionId: 'favored_but_bad',
        inputs: {
          kind: 'navigate',
          dimensions: uniformDims(1),
          progress: 0.05,
          information: 0,
          confidence: 0.1,
          congestion: 1,
          experience: -1,
          failures: 3,
          energyCost: 0.9,
          durationTicks: 30,
          risk: 1,
        },
      },
      {
        feasible: true,
        actionId: 'neutral_but_good',
        inputs: {
          kind: 'wait',
          dimensions: uniformDims(0),
          progress: 0.9,
          information: 0.6,
          confidence: 1,
          congestion: 0,
          experience: 0.8,
          failures: 0,
          energyCost: 0,
          durationTicks: 1,
          risk: 0,
        },
      },
    ], { rules: extremeRules })
    expect(overridden.selected).toBe('neutral_but_good')
  })
})

describe('normalized ten-factor utility model and structured explanations', () => {
  it('preserves legacy scoreAction and selectAction semantics', () => {
    const dims = dimsFor([{ traitId: 'discipline', intensity: 1 }])
    const scored = scoreAction('walk', {
      kind: 'navigate',
      dimensions: dims,
      progress: 0.7,
      information: 0,
      confidence: 1,
      congestion: 0,
      experience: 0.2,
      failures: 0,
      energyCost: 0.15,
      durationTicks: 1,
      draw: 0.5,
    })
    expect(scored.factors.cost).toBe(-0.12 * (0.8 * 0.15 + 0.2 / 30))
    expect(Object.keys(scored.factors)).toHaveLength(9)
    expect(selectAction([scored, { ...scored, actionId: 'alt', utility: scored.utility + 0.02 }], 'walk')).toBe('walk')
  })

  it('normalizes all ten factors comparably, excludes illegal actions, and rejects invalid inputs', () => {
    const input: NormalizedUtilityInputs = {
      kind: 'inspect',
      dimensions: dimsFor([
        { traitId: 'patience', intensity: 0.6 },
        { traitId: 'wisdom', intensity: 0.8 },
        { traitId: 'charisma', intensity: 0.6 },
      ]),
      progress: 0.7,
      information: 0.5,
      confidence: 0.75,
      socialValue: 0.6,
      experience: 0.4,
      failures: 1,
      energyCost: 0.2,
      durationTicks: 9,
      risk: 0.3,
      draw: 0.5,
      context: {
        socialRole: 'cooperate',
        socialOpportunity: 0.8,
        temporaryState: createTemporaryState({ frustration: 0.7 }),
      },
    }
    const base = scoreActionNormalized('inspect_a', input)
    const scaledWeights: Record<(typeof NORMALIZED_FACTOR_KEYS)[number], number> = {
      progress: DEFAULT_NORMALIZED_UTILITY_WEIGHTS.progress * 5,
      personality: DEFAULT_NORMALIZED_UTILITY_WEIGHTS.personality * 5,
      interactions: DEFAULT_NORMALIZED_UTILITY_WEIGHTS.interactions * 5,
      learnedValue: DEFAULT_NORMALIZED_UTILITY_WEIGHTS.learnedValue * 5,
      information: DEFAULT_NORMALIZED_UTILITY_WEIGHTS.information * 5,
      socialValue: DEFAULT_NORMALIZED_UTILITY_WEIGHTS.socialValue * 5,
      cost: DEFAULT_NORMALIZED_UTILITY_WEIGHTS.cost * 5,
      risk: DEFAULT_NORMALIZED_UTILITY_WEIGHTS.risk * 5,
      repeatedFailure: DEFAULT_NORMALIZED_UTILITY_WEIGHTS.repeatedFailure * 5,
      uncertainty: DEFAULT_NORMALIZED_UTILITY_WEIGHTS.uncertainty * 5,
    }
    const scaled = scoreActionNormalized('inspect_a', input, { weights: scaledWeights })
    expect(Object.keys(base.factors)).toEqual([...NORMALIZED_FACTOR_KEYS])
    expect(Number.isFinite(base.utility)).toBe(true)
    expect(base.utility).toBeGreaterThanOrEqual(0)
    expect(base.utility).toBeLessThanOrEqual(1)
    expect(Math.abs(base.utility - scaled.utility)).toBeLessThanOrEqual(1e-12)
    expect(Object.keys(toLegacyUtilityFactors(base))).toHaveLength(9)

    const result = evaluateNormalizedDecision([
      { feasible: false, actionId: 'illegal_best', reason: 'precondition' },
      { feasible: true, actionId: 'valid_a', inputs: input },
      { feasible: true, actionId: 'valid_b', inputs: { ...input, progress: 0.2, risk: 0.8 } },
    ], { incumbent: 'illegal_best' })
    expect(result.selected).toBe('valid_a')
    expect(result.rejected).toHaveLength(1)
    expect(result.explanation.rejected[0]?.excluded).toBe(true)

    expect(() => scoreActionNormalized('bad', { ...input, progress: Number.NaN })).toThrow(RangeError)
    expect(() => scoreActionNormalized('bad', { ...input, risk: Number.POSITIVE_INFINITY })).toThrow(RangeError)
    expect(() => normalizeUtilityWeights({ progress: -0.2 })).toThrow(RangeError)
    expect(() => evaluateNormalizedDecision([
      { feasible: true, actionId: 'dup', inputs: input },
      { feasible: true, actionId: 'dup', inputs: input },
    ])).toThrow(/Duplicate/)
  })

  it('produces structured explanations naming dominant contributions, conflicts, alternatives, and selection', () => {
    const obsessive = dimsFor([
      { traitId: 'obsession', intensity: 1 },
      { traitId: 'ambition', intensity: 1 },
    ])
    const result = evaluateNormalizedDecision([
      {
        feasible: true,
        actionId: 'retry_risky',
        inputs: {
          kind: 'navigate',
          dimensions: obsessive,
          progress: 0.8,
          information: 0.1,
          confidence: 0.4,
          experience: 0.2,
          failures: 2,
          energyCost: 0.35,
          durationTicks: 15,
          risk: 0.75,
          context: {
            temporaryState: createTemporaryState({ frustration: 0.8 }),
            explicitDimensionDeltas: { emotionalStability: -0.2 },
          },
        },
      },
      {
        feasible: true,
        actionId: 'replan_route',
        inputs: {
          kind: 'replan',
          dimensions: obsessive,
          progress: 0.65,
          information: 0.4,
          confidence: 0.85,
          experience: 0.1,
          failures: 0,
          energyCost: 0.05,
          durationTicks: 3,
          risk: 0.1,
          context: { setbackPressure: 0.7 },
        },
      },
      { feasible: false, actionId: 'locked_gate', reason: 'precondition' },
    ], { incumbent: 'replan_route' })

    const exp = result.explanation
    expect(FICTIONAL_UTILITY_DISCLAIMER).toMatch(/fictional/i)
    expect(exp.fictionalAssumptionNote).toMatch(/fictional/i)
    expect(exp.selectedActionId).toBe(result.selected)
    expect(exp.selected?.dominantContributions.length).toBeGreaterThan(0)
    expect(exp.alternatives).toHaveLength(1)
    expect(exp.rejected).toHaveLength(1)

    const retry = exp.selected?.actionId === 'retry_risky' ? exp.selected : exp.alternatives[0]
    expect(retry?.conflicts.some((c) => c.source === 'factor')).toBe(true)
    expect(retry?.conflicts.some((c) => c.source === 'interaction')).toBe(true)

    const resilientChoice = evaluateNormalizedDecision([
      {
        feasible: true,
        actionId: 'steady_step',
        inputs: {
          kind: 'wait',
          dimensions: dimsFor([{ traitId: 'resilience', intensity: 1 }]),
          progress: 0.4,
          information: 0.2,
          confidence: 0.8,
          experience: 0,
          failures: 0,
          energyCost: 0,
          durationTicks: 2,
          risk: 0,
          context: { temporaryState: createTemporaryState({ frustration: 0.9 }) },
        },
      },
    ])
    expect(resilientChoice.explanation.selected?.conflicts.some((c) => c.source === 'contextShift')).toBe(true)

    const baseInput: NormalizedUtilityInputs = {
      kind: 'navigate',
      dimensions: dimsFor([{ traitId: 'discipline', intensity: 1 }]),
      progress: 0.5,
      information: 0.1,
      confidence: 0.9,
      experience: 0,
      failures: 0,
      energyCost: 0.1,
      durationTicks: 4,
      risk: 0.1,
    }
    const held = evaluateNormalizedDecision([
      { feasible: true, actionId: 'incumbent_a', inputs: baseInput },
      { feasible: true, actionId: 'challenger_b', inputs: { ...baseInput, progress: 0.58 } },
    ], { incumbent: 'incumbent_a' })
    expect(held.selected).toBe('incumbent_a')
    expect(held.explanation.keptIncumbentByMargin).toBe(true)
    expect(held.explanation.selectionMargin).toBeLessThan(0)
    expect(held.explanation.selectionReason).toMatch(/switch margin/i)

    const legacyAlt = scoreAction('walk', {
      kind: 'navigate',
      dimensions: obsessive,
      progress: 0.8,
      information: 0,
      confidence: 0.5,
      congestion: 1,
      experience: 0,
      failures: 2,
      energyCost: 0.3,
      durationTicks: 10,
      draw: 0.5,
    })
    const legacyExp = explainDecisionRecord({
      tick: 7,
      agentId: 'agent:ada',
      observations: [],
      selected: 'walk',
      alternatives: [legacyAlt, { feasible: false, actionId: 'collect', reason: 'noTarget' }],
    })
    expect(legacyExp.selectedActionId).toBe('walk')
    expect(legacyExp.rejected[0]?.actionId).toBe('collect')
    expect(legacyExp.selected?.conflicts.some((c) => c.source === 'factor')).toBe(true)
  })
})
