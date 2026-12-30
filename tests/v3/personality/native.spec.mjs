// Dependency-free Node 24.6+/26 native verification for the extended trait registry,
// bounded contextual & compositional personality interactions, normalized 10-factor utility
// model, and structured decision explanations.
// Uses a minimal in-memory schema shim when node_modules is absent; full Zod/Vitest coverage
// lives in tests/v3/personality/personality.test.ts.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const VALID_DIMENSIONS = new Set([
  'persistence', 'adaptability', 'riskTolerance', 'creativity', 'planning', 'cooperation',
  'competitiveness', 'selfControl', 'curiosity', 'learningRate', 'emotionalStability', 'resourceEfficiency',
])
const ID_RE = /^[a-z][a-z0-9_-]*$/
const COLOR_RE = /^#[0-9a-fA-F]{6}$/

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const key of Object.keys(value)) deepFreeze(value[key])
    Object.freeze(value)
  }
  return value
}

function check(condition, message) {
  if (!condition) throw new Error(message)
}

function parseTraitDefinition(raw) {
  check(raw && typeof raw === 'object' && !Array.isArray(raw), 'trait must be an object')
  check(typeof raw.id === 'string' && raw.id.length <= 48 && ID_RE.test(raw.id), `invalid trait id: ${raw.id}`)
  check(typeof raw.name === 'string' && raw.name.length >= 1 && raw.name.length <= 80, 'invalid trait name')
  check(typeof raw.description === 'string' && raw.description.length <= 512, 'invalid trait description')
  check(typeof raw.color === 'string' && COLOR_RE.test(raw.color), `invalid trait color: ${raw.color}`)
  check(Array.isArray(raw.modifiers) && raw.modifiers.length <= VALID_DIMENSIONS.size, 'invalid modifiers array')
  const seen = new Set()
  for (const mod of raw.modifiers) {
    check(VALID_DIMENSIONS.has(mod.dimension), `unknown dimension: ${mod.dimension}`)
    check(!seen.has(mod.dimension), `duplicate dimension: ${mod.dimension}`)
    check(typeof mod.value === 'number' && Number.isFinite(mod.value) && mod.value >= -1 && mod.value <= 1, 'modifier out of [-1, 1]')
    seen.add(mod.dimension)
  }
  return deepFreeze(structuredClone(raw))
}

function parseCharacterTemplate(raw) {
  check(raw && typeof raw === 'object', 'template must be an object')
  check(typeof raw.id === 'string' && raw.id.length <= 48 && ID_RE.test(raw.id), `invalid character id: ${raw.id}`)
  check(typeof raw.name === 'string' && raw.name.length >= 1 && raw.name.length <= 80, 'invalid character name')
  check(typeof raw.color === 'string' && COLOR_RE.test(raw.color), 'invalid character color')
  check(Array.isArray(raw.traits) && raw.traits.length <= 64, 'invalid traits list')
  const seen = new Set()
  for (const entry of raw.traits) {
    check(typeof entry.traitId === 'string' && ID_RE.test(entry.traitId), 'invalid traitId')
    check(!seen.has(entry.traitId), `duplicate traitId: ${entry.traitId}`)
    check(typeof entry.intensity === 'number' && Number.isFinite(entry.intensity) && entry.intensity >= 0 && entry.intensity <= 1, 'intensity out of [0, 1]')
    seen.add(entry.traitId)
  }
  return deepFreeze(structuredClone(raw))
}

const schemaShim = `
const check = ${check.toString()};
const deepFreeze = ${deepFreeze.toString()};
const VALID_DIMENSIONS = new Set(${JSON.stringify([...VALID_DIMENSIONS])});
const ID_RE = ${ID_RE.toString()};
const COLOR_RE = ${COLOR_RE.toString()};
export const TICKS_PER_SECOND = 30;
export const LIMITS = Object.freeze({ traits: 64, agents: 10, worldExtent: 16384 });
export const TraitDefinitionSchema = { parse: ${parseTraitDefinition.toString()} };
export const CharacterTemplateSchema = { parse: ${parseCharacterTemplate.toString()} };
export const SeedSchema = { parse(v) { if (!Number.isInteger(v) || v < 0 || v > 0xffffffff) throw new RangeError('Invalid seed'); return v; } };
`

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === '@traitverse/schema/index' || name === '@traitverse/schema/shared') {
      return next('data:text/javascript,' + encodeURIComponent(schemaShim))
    }
    if (name.startsWith('.') && !name.split('/').at(-1).includes('.')) {
      return next(name + '.ts', context)
    }
    return next(name, context)
  },
})

const traitsModule = await import('../../../packages/content/src/characters/traits.ts')
const presetsModule = await import('../../../packages/content/src/characters/presets.ts')
const setupModule = await import('../../../packages/content/src/characters/setup.ts')
const personalityModule = await import('../../../packages/core/src/personality/index.ts')
const utilityModule = await import('../../../packages/core/src/decision/utility.ts')
hooks.deregister()

const {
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
} = traitsModule
const { PRESET_CHARACTERS } = presetsModule
const { createConfiguredLineup, createSeededStartingArrangement, validateCharacterLineup } = setupModule
const {
  COMPOSITIONAL_INTERACTION_RULES,
  FICTIONAL_PERSONALITY_DISCLAIMER,
  PERSONALITY_DIMENSIONS,
  TRAIT_PAIR_PATTERNS,
  computeEffectiveDimensionsFromTraits,
  createPersonalityConfig,
  createTemporaryState,
  evaluateContextualPersonality,
} = personalityModule
const {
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
} = utilityModule

function dimsFor(assignments, catalog = ALL_TRAITS, context = undefined) {
  return computeEffectiveDimensionsFromTraits({ assignments, catalog, ...(context ? { context } : {}) }).values
}

test('preserves six built-in traits and extends registry to all sixteen balanced fictional characteristics', () => {
  assert.deepEqual(BUILTIN_TRAIT_IDS, ['ego', 'discipline', 'talent', 'hard-work', 'obsession', 'motivation'])
  assert.deepEqual(EXTENDED_TRAIT_IDS, [
    'patience', 'adaptability', 'ambition', 'caution', 'curiosity',
    'resilience', 'wisdom', 'charisma', 'impatience', 'complacency',
  ])
  assert.equal(BUILTIN_TRAITS.length, 6)
  assert.equal(EXTENDED_TRAITS.length, 10)
  assert.equal(ALL_TRAITS.length, 16)
  assert.equal(ALL_TRAIT_IDS.length, 16)
  assert.equal(new Set(ALL_TRAIT_IDS).size, 16)
  assert.equal(TRAIT_REGISTRY_METADATA.length, 16)
  assert.match(FICTIONAL_TRAIT_DISCLAIMER, /fictional/i)

  const dimensionSet = new Set(PERSONALITY_DIMENSIONS)
  assert.equal(dimensionSet.size, 12)
  const signatures = new Set()

  for (const trait of BUILTIN_TRAITS) {
    const file = new URL(`../../../content/traits/${trait.id}.json`, import.meta.url)
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), trait)
  }

  for (const trait of ALL_TRAITS) {
    assert.equal(Object.isFrozen(trait), true)
    assert.match(trait.description, /fictional/i)
    const pos = trait.modifiers.filter(m => m.value > 0)
    const neg = trait.modifiers.filter(m => m.value < 0)
    assert.ok(pos.length >= 3, `${trait.id} should have >= 3 positive modifiers`)
    assert.ok(neg.length >= 3, `${trait.id} should have >= 3 negative modifiers`)
    const sum = trait.modifiers.reduce((acc, m) => acc + m.value, 0)
    assert.ok(Math.abs(sum) <= 1e-9, `${trait.id} modifier sum must be 0, got ${sum}`)
    for (const mod of trait.modifiers) {
      assert.ok(dimensionSet.has(mod.dimension), `unexpected dimension ${mod.dimension}`)
    }
    const sig = [...trait.modifiers].sort((a, b) => a.dimension.localeCompare(b.dimension))
      .map(m => `${m.dimension}:${m.value}`).join(',')
    assert.ok(!signatures.has(sig), `duplicate modifier profile for ${trait.id}`)
    signatures.add(sig)
  }

  const metaById = new Map(TRAIT_REGISTRY_METADATA.map(m => [m.id, m]))
  assert.equal(metaById.get('adaptability').primaryDimensions[0], 'adaptability')
  assert.equal(metaById.get('curiosity').primaryDimensions[0], 'curiosity')
  assert.equal(metaById.get('caution').tradeOffDimensions[0], 'riskTolerance')
  assert.equal(metaById.get('charisma').primaryDimensions[0], 'cooperation')
})

test('keeps custom traits, equal intensity budgets, balanced mode and unrestricted mode intact', () => {
  const custom = {
    id: 'steady-hand',
    name: 'Steady Hand',
    description: 'Custom fictional bias favoring self-control and efficiency over risk appetite.',
    color: '#0891b2',
    modifiers: [
      { dimension: 'selfControl', value: 0.6 },
      { dimension: 'resourceEfficiency', value: 0.3 },
      { dimension: 'riskTolerance', value: -0.9 },
    ],
  }
  const extendedCatalog = createExtendedTraitCatalog([custom])
  assert.equal(extendedCatalog.length, 17)
  assert.equal(createTraitCatalog([custom]).length, 7)
  assert.throws(() => createExtendedTraitCatalog([{ ...custom, id: 'patience' }]), /Duplicate/)
  assert.equal(resolveTraitRegistry({ tier: 'builtin' }).length, 6)
  assert.equal(resolveTraitRegistry({ tier: 'extended', includeIds: ['patience', 'wisdom', 'curiosity'] }).length, 3)

  assert.equal(validateCharacterLineup(PRESET_CHARACTERS, BUILTIN_TRAITS).length, 6)
  const chars = [
    {
      id: 'alpha',
      name: 'Alpha',
      color: '#0072b2',
      traits: [
        { traitId: 'patience', intensity: 1 },
        { traitId: 'wisdom', intensity: 1 },
        { traitId: 'caution', intensity: 0.5 },
        { traitId: 'steady-hand', intensity: 0.5 },
      ],
    },
    {
      id: 'beta',
      name: 'Beta',
      color: '#d55e00',
      traits: [
        { traitId: 'ambition', intensity: 1 },
        { traitId: 'impatience', intensity: 1 },
        { traitId: 'curiosity', intensity: 0.5 },
        { traitId: 'steady-hand', intensity: 0.5 },
      ],
    },
  ]
  const balanced = createConfiguredLineup({
    baseTraits: ALL_TRAITS,
    customTraits: [custom],
    characters: chars,
    budgetMode: { mode: 'equal', budget: 3 },
  })
  assert.equal(balanced.characters.length, 2)
  assert.throws(() => createConfiguredLineup({
    baseTraits: ALL_TRAITS,
    customTraits: [custom],
    characters: chars,
    budgetMode: { mode: 'equal', budget: 2 },
  }), /budget/)
  const unrestricted = createConfiguredLineup({
    baseTraits: ALL_TRAITS,
    customTraits: [custom],
    characters: [chars[0], { ...chars[1], traits: [{ traitId: 'curiosity', intensity: 0.2 }] }],
    budgetMode: { mode: 'unrestricted' },
  })
  assert.equal(unrestricted.characters.length, 2)
  const seeded = createSeededStartingArrangement({
    seed: 77,
    baseTraits: ALL_TRAITS,
    customTraits: [custom],
    characters: chars,
    randomizeTraits: true,
    budgetMode: { mode: 'equal', budget: 3 },
  })
  assert.equal(seeded.traits.length, 17)
  const config = createPersonalityConfig({
    template: chars[0],
    catalog: extendedCatalog,
    budgetMode: { mode: 'equal', budget: 3 },
  })
  assert.equal(config.assignments.length, 4)
})

test('preserves legacy scoreAction and selectAction semantics exactly', () => {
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
  assert.equal(scored.factors.cost, -0.12 * (0.8 * 0.15 + 0.2 / 30))
  assert.equal(scored.factors.noise, 0)
  assert.equal(Object.keys(scored.factors).length, 9)
  const total = Object.values(scored.factors).reduce((a, b) => a + b, 0)
  assert.equal(scored.utility, Math.max(0, Math.min(1, total)))
  assert.equal(selectAction([
    scored,
    { ...scored, actionId: 'alt', utility: scored.utility + 0.02 },
  ], 'walk'), 'walk')
  assert.equal(selectAction([
    { feasible: false, actionId: 'walk', reason: 'cost' },
    { ...scored, actionId: 'alt', utility: 0.1 },
  ], 'walk'), 'alt')
})

test('reverses preferences across contexts for matched character configurations', () => {
  // Matched budget (2.0): Cautious-Patient vs Ambitious-Impatient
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
  assert.equal(safeUrgent.selected, 'push')
  assert.equal(riskyUncertain.selected, 'hold')

  // Matched cautious vs bold agents diverge on a borderline risky exploration vs careful inspect.
  const borderlineCandidates = (dimensions) => [
    {
      feasible: true,
      actionId: 'explore_hazard',
      inputs: {
        kind: 'explore', dimensions, progress: 0.52, information: 0.65,
        confidence: 0.7, experience: 0.1, failures: 0, energyCost: 0.1, durationTicks: 6,
        risk: 0.45, context: { risk: 0.45, urgency: 0.6, novelty: 0.6 },
      },
    },
    {
      feasible: true,
      actionId: 'inspect_safe',
      inputs: {
        kind: 'inspect', dimensions, progress: 0.42, information: 0.55,
        confidence: 0.85, experience: 0.1, failures: 0, energyCost: 0.05, durationTicks: 6,
        risk: 0.05, context: { risk: 0.05, urgency: 0.2, novelty: 0.5 },
      },
    },
  ]
  const cautiousChoice = evaluateNormalizedDecision(borderlineCandidates(cautious))
  const boldChoice = evaluateNormalizedDecision(borderlineCandidates(bold))
  assert.equal(cautiousChoice.selected, 'inspect_safe')
  assert.equal(boldChoice.selected, 'explore_hazard')

  // Same Curious+Adaptable agent reverses from navigate (low novelty) to explore (high novelty).
  const explorer = dimsFor([
    { traitId: 'curiosity', intensity: 1 },
    { traitId: 'adaptability', intensity: 1 },
  ])
  const lowNovelty = evaluateNormalizedDecision([
    {
      feasible: true, actionId: 'explore',
      inputs: { kind: 'explore', dimensions: explorer, progress: 0.35, information: 0.05, confidence: 0.85, experience: 0, failures: 0, energyCost: 0.1, durationTicks: 4 },
    },
    {
      feasible: true, actionId: 'navigate',
      inputs: { kind: 'navigate', dimensions: explorer, progress: 0.75, information: 0.1, confidence: 0.9, experience: 0, failures: 0, energyCost: 0.1, durationTicks: 4 },
    },
  ])
  const highNovelty = evaluateNormalizedDecision([
    {
      feasible: true, actionId: 'explore',
      inputs: { kind: 'explore', dimensions: explorer, progress: 0.35, information: 0.95, confidence: 0.85, experience: 0, failures: 0, energyCost: 0.1, durationTicks: 4 },
    },
    {
      feasible: true, actionId: 'navigate',
      inputs: { kind: 'navigate', dimensions: explorer, progress: 0.75, information: 0.1, confidence: 0.9, experience: 0, failures: 0, energyCost: 0.1, durationTicks: 4 },
    },
  ])
  assert.equal(lowNovelty.selected, 'navigate')
  assert.equal(highNovelty.selected, 'explore')
})

test('complementary and conflicting combinations remain bounded without guaranteeing actions', () => {
  assert.ok(COMPOSITIONAL_INTERACTION_RULES.some(r => r.kind === 'synergy'))
  assert.ok(COMPOSITIONAL_INTERACTION_RULES.some(r => r.kind === 'conflict'))
  assert.ok(TRAIT_PAIR_PATTERNS.length >= 10)
  assert.match(FICTIONAL_PERSONALITY_DISCLAIMER, /fictional/i)

  const synergistic = dimsFor([
    { traitId: 'discipline', intensity: 1 },
    { traitId: 'hard-work', intensity: 1 },
  ])
  const synResult = evaluateContextualPersonality({
    kind: 'navigate',
    dimensions: synergistic,
    context: { goalProximity: 0.9, energyDeficit: 0.5 },
  })
  assert.ok(synResult.synergies.some(s => s.ruleId === 'structured-persistence'))
  assert.ok(synResult.interactionAlignment > 0 && synResult.interactionAlignment < 1)

  const conflicting = dimsFor([
    { traitId: 'ambition', intensity: 1 },
    { traitId: 'caution', intensity: 1 },
  ])
  const confResult = evaluateContextualPersonality({
    kind: 'navigate',
    dimensions: conflicting,
    context: { risk: 0.85, uncertainty: 0.7 },
  })
  assert.ok(confResult.synergies.some(s => s.ruleId === 'structured-persistence'))
  const ambCaution = confResult.conflicts.find(c => c.ruleId === 'ambition-caution-tension')
  assert.ok(ambCaution && ambCaution.contribution < 0)
  assert.ok(confResult.interactionAlignment < synResult.interactionAlignment)

  // Unoffset conflict (impatience under combined risk and uncertainty) yields strictly negative alignment.
  const impulsive = dimsFor([{ traitId: 'impatience', intensity: 1 }])
  const impulsiveConflict = evaluateContextualPersonality({
    kind: 'explore',
    dimensions: impulsive,
    context: { risk: 0.9, uncertainty: 0.8 },
  })
  assert.ok(impulsiveConflict.conflicts.some(c => c.ruleId === 'impulsive-overreach'))
  assert.ok(impulsiveConflict.interactionAlignment < 0 && impulsiveConflict.interactionAlignment > -1)

  // Extreme stacked synthetic rules stay strictly bounded inside [-1, 1].
  const extremeDims = Object.fromEntries(PERSONALITY_DIMENSIONS.map(d => [d, 1]))
  const extremeRules = Array.from({ length: 12 }, (_, idx) => ({
    id: `boost-${idx}`,
    kind: 'synergy',
    label: `Boost ${idx}`,
    description: 'Stress test rule.',
    dimensions: ['planning', 'persistence'],
    signs: [1, 1],
    weight: 10, // clamped internally to 0.5
    actionKinds: 'all',
    representativePairs: [],
    contextGate: () => 1,
  }))
  const saturated = evaluateContextualPersonality({
    kind: 'navigate',
    dimensions: extremeDims,
    rules: extremeRules,
  })
  assert.ok(Number.isFinite(saturated.interactionAlignment))
  assert.ok(saturated.interactionAlignment <= 1 && saturated.interactionAlignment >= -1)
  assert.equal(saturated.interactionCapped, true)

  // Even max synergy + max personality cannot override a clearly superior alternative.
  const overridden = evaluateNormalizedDecision([
    {
      feasible: true,
      actionId: 'favored_but_bad',
      inputs: {
        kind: 'navigate',
        dimensions: extremeDims,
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
        dimensions: Object.fromEntries(PERSONALITY_DIMENSIONS.map(d => [d, 0])),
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
  assert.equal(overridden.selected, 'neutral_but_good')
})

test('normalizes all ten factors comparably, excludes illegal actions, and handles invalid inputs', () => {
  const dims = dimsFor([
    { traitId: 'patience', intensity: 0.6 },
    { traitId: 'wisdom', intensity: 0.8 },
    { traitId: 'charisma', intensity: 0.6 },
  ])
  const input = {
    kind: 'inspect',
    dimensions: dims,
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
  const scaled = scoreActionNormalized('inspect_a', input, {
    weights: Object.fromEntries(
      Object.entries(DEFAULT_NORMALIZED_UTILITY_WEIGHTS).map(([k, v]) => [k, v * 7.5]),
    ),
  })
  assert.deepEqual(Object.keys(base.factors), [...NORMALIZED_FACTOR_KEYS])
  assert.equal(NORMALIZED_FACTOR_KEYS.length, 10)
  assert.ok(Number.isFinite(base.utility) && base.utility >= 0 && base.utility <= 1)
  assert.ok(Math.abs(base.utility - scaled.utility) <= 1e-12)
  assert.ok(Math.abs(base.rawWeightedSum - Object.values(base.factors).reduce((a, b) => a + b, 0)) <= 1e-12)
  assert.equal(Object.keys(toLegacyUtilityFactors(base)).length, 9)

  // Illegal actions are excluded even when listed as incumbent or only other option.
  const decision = evaluateNormalizedDecision([
    { feasible: false, actionId: 'illegal_best', reason: 'precondition' },
    { feasible: false, actionId: 'blocked_cost', reason: 'cost' },
    { feasible: true, actionId: 'valid_a', inputs: input },
    { feasible: true, actionId: 'valid_b', inputs: { ...input, progress: 0.2, risk: 0.8 } },
  ], { incumbent: 'illegal_best' })
  assert.equal(decision.selected, 'valid_a')
  assert.equal(decision.rejected.length, 2)
  assert.equal(decision.explanation.rejected.every(r => r.excluded === true), true)

  const allIllegal = evaluateNormalizedDecision([
    { feasible: false, actionId: 'only_illegal', reason: 'cooldown' },
  ], { incumbent: 'only_illegal' })
  assert.equal(allIllegal.selected, null)
  assert.equal(allIllegal.explanation.selected, null)

  // Strict error handling for NaN, Infinity, duplicate IDs, and bad weights.
  assert.throws(() => scoreActionNormalized('bad', { ...input, progress: Number.NaN }), RangeError)
  assert.throws(() => scoreActionNormalized('bad', { ...input, risk: Number.POSITIVE_INFINITY }), RangeError)
  assert.throws(() => normalizeUtilityWeights({ progress: -0.1 }), RangeError)
  assert.throws(() => normalizeUtilityWeights(Object.fromEntries(NORMALIZED_FACTOR_KEYS.map(k => [k, 0]))), RangeError)
  assert.throws(() => evaluateNormalizedDecision([
    { feasible: true, actionId: 'dup', inputs: input },
    { feasible: true, actionId: 'dup', inputs: input },
  ]), /Duplicate/)
})

test('produces structured explanations with dominant contributions, conflicts, alternatives, and selection', () => {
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
  assert.match(FICTIONAL_UTILITY_DISCLAIMER, /fictional/i)
  assert.match(exp.fictionalAssumptionNote, /fictional/i)
  assert.equal(exp.selectedActionId, result.selected)
  assert.ok(exp.selected !== null)
  assert.equal(exp.alternatives.length, 1)
  assert.equal(exp.rejected.length, 1)
  assert.equal(exp.rejected[0].actionId, 'locked_gate')
  assert.ok(exp.selected.dominantContributions.length > 0)
  assert.ok(exp.selected.dominantPositive !== null)
  assert.match(exp.selectionReason, /replan_route|retry_risky/)

  // Verify risky retry reports factor and interaction conflicts.
  const retryView = exp.selected.actionId === 'retry_risky' ? exp.selected : exp.alternatives[0]
  assert.ok(retryView.conflicts.some(c => c.source === 'factor'))
  assert.ok(retryView.conflicts.some(c => c.source === 'interaction'))

  // Verify contextShift conflict when frustration pushes against positive resilience stability.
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
  assert.ok(resilientChoice.explanation.selected.conflicts.some(c => c.source === 'contextShift'))

  // Verify feasible incumbent retention within switch margin and explanation note.
  const baseInput = {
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
  assert.equal(held.selected, 'incumbent_a')
  assert.equal(held.explanation.keptIncumbentByMargin, true)
  assert.ok(held.explanation.selectionMargin !== null && held.explanation.selectionMargin < 0)
  assert.match(held.explanation.selectionReason, /switch margin/i)

  // Legacy V1 DecisionRecord explanation works identically.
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
  assert.equal(legacyExp.selectedActionId, 'walk')
  assert.equal(legacyExp.rejected[0].actionId, 'collect')
  assert.ok(legacyExp.selected.conflicts.some(c => c.source === 'factor'))
})
