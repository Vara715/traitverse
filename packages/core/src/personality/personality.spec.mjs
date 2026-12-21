import { describe, expect, it } from 'vitest'
import {
  CAPABILITY_KEYS,
  DEFAULT_CAPABILITIES,
  DEFAULT_PERSONALITY_CALIBRATION,
  DEFAULT_TEMPORARY_STATE,
  PERSONALITY_DIMENSIONS,
  SCHEMA_STAT_KEYS,
  TEMPORARY_STATE_KEYS,
  applyCapabilityDeltas,
  applySchemaStatEffect,
  applyTemporaryStateDeltas,
  computeEffectiveDimensions,
  computeEffectiveDimensionsFromTraits,
  createCapabilities,
  createEmptyRuntimeTraitChanges,
  createPersonalityConfig,
  createTemporaryState,
  deriveStateContextDeltas,
  evaluateAgentPersonality,
  extractSchemaStats,
  recordRuntimeTraitChange,
  resolveEffectiveTraits,
} from './index.ts'
const focusTrait = {
  id: 'focus',
  name: 'Focus',
  description: 'Fictional bias favoring planning and restraint over improvisation.',
  color: '#0f766e',
  modifiers: [
    { dimension: 'planning', value: 0.8 },
    { dimension: 'selfControl', value: 0.4 },
    { dimension: 'creativity', value: -0.6 },
  ],
}

const sparkTrait = {
  id: 'spark',
  name: 'Spark',
  description: 'Custom fictional bias favoring curiosity and creativity over planning.',
  color: '#d97706',
  modifiers: [
    { dimension: 'creativity', value: 1 },
    { dimension: 'curiosity', value: 0.6 },
    { dimension: 'planning', value: -0.4 },
  ],
}

const catalog = [focusTrait, sparkTrait]

const adaTemplate = {
  id: 'ada',
  name: 'Ada',
  color: '#0072b2',
  traits: [
    { traitId: 'focus', intensity: 1 },
    { traitId: 'spark', intensity: 0.5 },
  ],
}

describe('distinct personality types and separation', () => {
  it('separates configuration, runtime trait changes, capabilities, temporary state and effective dimensions', () => {
    const config = createPersonalityConfig({
      template: adaTemplate,
      catalog,
    })
    const runtimeChanges = createEmptyRuntimeTraitChanges()
    const capabilities = createCapabilities()
    const state = createTemporaryState()
    const effective = computeEffectiveDimensions(config, { traitChanges: runtimeChanges, context: { state } })

    expect(config.kind).toBe('personalityConfig')
    expect(runtimeChanges.kind).toBe('runtimeTraitChanges')
    expect(capabilities.kind).toBe('capabilities')
    expect(state.kind).toBe('temporaryState')
    expect(effective.kind).toBe('effectiveDimensions')

    expect(Object.keys(capabilities.values).sort()).toEqual([...CAPABILITY_KEYS].sort())
    expect(Object.keys(effective.values).sort()).toEqual([...PERSONALITY_DIMENSIONS].sort())
    expect(Object.keys(state).filter((key) => key !== 'kind').sort()).toEqual(
      [...TEMPORARY_STATE_KEYS].sort(),
    )

    for (const key of CAPABILITY_KEYS) {
      expect(capabilities.values[key]).toBe(0.5)
      expect(Object.prototype.hasOwnProperty.call(effective.values, key)).toBe(false)
      expect(Object.prototype.hasOwnProperty.call(state, key)).toBe(false)
    }
    for (const key of TEMPORARY_STATE_KEYS) {
      expect(Object.prototype.hasOwnProperty.call(capabilities.values, key)).toBe(false)
      expect(Object.prototype.hasOwnProperty.call(effective.values, key)).toBe(false)
    }
  })

  it('bridges only the four schema stats while keeping frustration and commitment separate', () => {
    const initial = createTemporaryState()
    const updated = applySchemaStatEffect(initial, { op: 'changeStat', stat: 'morale', delta: 0.3 })
    const stressed = applyTemporaryStateDeltas(updated, { frustration: 0.7, commitment: -0.2 })

    expect(extractSchemaStats(stressed)).toEqual({
      energy: 1,
      morale: 0.8,
      focus: 0.5,
      confidence: 0.5,
    })
    expect(Object.keys(extractSchemaStats(stressed)).sort()).toEqual([...SCHEMA_STAT_KEYS].sort())
    expect(stressed.frustration).toBeCloseTo(0.7, 12)
    expect(stressed.commitment).toBeCloseTo(0.3, 12)
    expect(initial.morale).toBe(0.5)
    expect(initial.frustration).toBe(0)
  })
})

describe('normalized intensity-weighted dimension formula', () => {
  it('handles zero intensity without dividing by zero (both empty and all-zero traits)', () => {
    const fromEmpty = computeEffectiveDimensionsFromTraits({
      assignments: [],
      catalog,
    })
    const fromZeros = computeEffectiveDimensionsFromTraits({
      assignments: [
        { traitId: 'focus', intensity: 0 },
        { traitId: 'spark', intensity: 0 },
      ],
      catalog,
    })

    for (const result of [fromEmpty, fromZeros]) {
      expect(result.totalIntensity).toBe(0)
      expect(result.normalizationDenominator).toBe(1)
      expect(result.activeTraitCount).toBe(0)
      for (const dimension of PERSONALITY_DIMENSIONS) {
        expect(result.values[dimension]).toBe(DEFAULT_PERSONALITY_CALIBRATION.baseline)
        expect(result.breakdown[dimension].normalizedModifier).toBe(0)
        expect(Number.isNaN(result.values[dimension])).toBe(false)
      }
    }
  })

  it('normalizes signed modifiers by the total intensity across all assigned traits', () => {
    const result = computeEffectiveDimensionsFromTraits({
      assignments: [
        { traitId: 'focus', intensity: 1 },
        { traitId: 'spark', intensity: 0.5 },
      ],
      catalog,
    })

    expect(result.totalIntensity).toBeCloseTo(1.5, 12)
    expect(result.normalizationDenominator).toBeCloseTo(1.5, 12)
    expect(result.activeTraitCount).toBe(2)
    expect(result.values.planning).toBeCloseTo(0.4, 12)
    expect(result.values.creativity).toBeCloseTo(-0.1 / 1.5, 12)
    expect(result.values.selfControl).toBeCloseTo(0.4 / 1.5, 12)
    expect(result.values.curiosity).toBeCloseTo(0.3 / 1.5, 12)
    expect(result.values.cooperation).toBe(0)

    // Sub-unit total intensity uses normalizationFloor = 1 so single-trait strength ramps smoothly.
    const half = computeEffectiveDimensionsFromTraits({
      assignments: [{ traitId: 'focus', intensity: 0.5 }],
      catalog,
    })
    expect(half.totalIntensity).toBe(0.5)
    expect(half.normalizationDenominator).toBe(1)
    expect(half.values.planning).toBeCloseTo(0.4, 12)
    expect(half.values.creativity).toBeCloseTo(-0.3, 12)
  })

  it('bounds explicit and state-derived context effects and clamps final dimensions to [-1, 1]', () => {
    // At neutral default state, every context delta is exactly 0.
    const neutralDeltas = deriveStateContextDeltas(DEFAULT_TEMPORARY_STATE)
    for (const dimension of PERSONALITY_DIMENSIONS) {
      expect(neutralDeltas[dimension]).toBe(0)
    }

    // Extreme state drives raw context shifts beyond [-0.25, +0.25] and must be clamped.
    const extremeState = createTemporaryState({
      energy: 0,
      morale: 0,
      focus: 0,
      frustration: 1,
      confidence: 0,
      commitment: 0,
    })
    const extremeDeltas = deriveStateContextDeltas(extremeState)
    for (const dimension of PERSONALITY_DIMENSIONS) {
      expect(extremeDeltas[dimension]).toBeGreaterThanOrEqual(-0.25)
      expect(extremeDeltas[dimension]).toBeLessThanOrEqual(0.25)
    }
    expect(extremeDeltas.selfControl).toBe(-0.25)
    expect(extremeDeltas.emotionalStability).toBe(-0.25)

    const result = computeEffectiveDimensionsFromTraits({
      assignments: [{ traitId: 'spark', intensity: 1 }],
      catalog,
      context: {
        state: extremeState,
        explicit: {
          creativity: 0.9,
          planning: -0.9,
        },
      },
    })
    // spark gives creativity = 1.0; explicit +0.9 clamps context to +0.25 and final value clamps to 1.0.
    expect(result.breakdown.creativity.baseDimension).toBe(1)
    expect(result.breakdown.creativity.boundedContextDelta).toBe(0.25)
    expect(result.breakdown.creativity.contextClamped).toBe(true)
    expect(result.breakdown.creativity.finalClamped).toBe(true)
    expect(result.values.creativity).toBe(1)

    // Planning starts at -0.4 and receives the bounded penalty.
    expect(result.breakdown.planning.baseDimension).toBeCloseTo(-0.4, 12)
    expect(result.breakdown.planning.boundedContextDelta).toBe(-0.25)
    expect(result.breakdown.planning.contextClamped).toBe(true)
    expect(result.values.planning).toBeCloseTo(-0.65, 12)
  })

  it('clamps pre-context base dimension under custom calibration so context can still pull down from 1', () => {
    const result = computeEffectiveDimensionsFromTraits({
      assignments: [{ traitId: 'spark', intensity: 1 }],
      catalog,
      calibration: {
        dimensionBaselines: { creativity: 0.6 },
        maxContextEffect: 0.25,
      },
      context: {
        explicit: { creativity: -0.15 },
      },
    })
    expect(result.breakdown.creativity.baseClamped).toBe(true)
    expect(result.breakdown.creativity.baseDimension).toBe(1)
    expect(result.values.creativity).toBeCloseTo(0.85, 12)
  })

  it('uses the signed baseline at zero and clamps both inputs and the lower output bound', () => {
    const input = {
      assignments: [{ traitId: 'drag', intensity: -0.5 }],
      catalog: [{ ...focusTrait, id: 'drag', modifiers: [{ dimension: 'planning', value: -2 }] }],
      calibration: { dimensionBaselines: { planning: -0.2 } },
      context: { explicit: { planning: -1 } },
    }
    expect(computeEffectiveDimensionsFromTraits(input).values.planning).toBe(-0.45)
    const full = computeEffectiveDimensionsFromTraits({
      ...input, assignments: [{ traitId: 'drag', intensity: 1.5 }],
    })
    expect(full.totalIntensity).toBe(1)
    expect(full.breakdown.planning.weightedModifierSum).toBe(-1)
    expect(full.breakdown.planning.baseClamped).toBe(true)
    expect(full.breakdown.planning.finalClamped).toBe(true)
    expect(full.values.planning).toBe(-1)
  })

  it('rejects non-finite inputs and duplicate or unknown traits', () => {
    expect(() =>
      computeEffectiveDimensionsFromTraits({
        assignments: [{ traitId: 'focus', intensity: Number.NaN }],
        catalog,
      }),
    ).toThrow(RangeError)
    expect(() =>
      computeEffectiveDimensionsFromTraits({
        assignments: [{ traitId: 'missing', intensity: 0.5 }],
        catalog,
      }),
    ).toThrow(/Unknown trait/)
    expect(() =>
      computeEffectiveDimensionsFromTraits({
        assignments: [
          { traitId: 'focus', intensity: 0.5 },
          { traitId: 'focus', intensity: 0.5 },
        ],
        catalog,
      }),
    ).toThrow(/Duplicate trait/)
  })
})

describe('custom traits, budgets, capabilities and runtime drift', () => {
  it('treats custom traits identically to built-in traits and supports equal vs unrestricted budgets', () => {
    const customConfig = createPersonalityConfig({
      template: {
        id: 'nova',
        name: 'Nova',
        color: '#cc79a7',
        traits: [
          { traitId: 'focus', intensity: 0.25 },
          { traitId: 'spark', intensity: 0.75 },
        ],
      },
      catalog,
      budgetMode: { mode: 'equal', budget: 1 },
    })
    expect(customConfig.budgetMode).toEqual({ mode: 'equal', budget: 1 })
    const dims = computeEffectiveDimensions(customConfig)
    expect(dims.values.creativity).toBeCloseTo(0.25 * -0.6 + 0.75 * 1, 12)

    expect(() =>
      createPersonalityConfig({
        template: adaTemplate,
        catalog,
        budgetMode: { mode: 'equal', budget: 1 },
      }),
    ).toThrow(/budget/)
  })

  it('records runtime trait drift and emergent traits without mutating authored config or capabilities', () => {
    const config = createPersonalityConfig({
      template: {
        id: 'sol',
        name: 'Sol',
        color: '#56b4e9',
        traits: [{ traitId: 'focus', intensity: 0.8 }],
      },
      catalog,
      capabilities: { moveSpeed: 0.6 },
    })
    let changes = createEmptyRuntimeTraitChanges()
    changes = recordRuntimeTraitChange(changes, {
      tick: 12,
      traitId: 'focus',
      delta: -0.5,
      reason: 'Adapted after repeated dead-end turns',
    }, config)
    changes = recordRuntimeTraitChange(changes, {
      tick: 24,
      traitId: 'spark',
      delta: 0.4,
      reason: 'Explored a shortcut during course fork',
    }, config)

    // Authored config remains immutable and untouched.
    expect(config.assignments).toEqual([{ traitId: 'focus', intensity: 0.8 }])
    expect(changes.appliedCount).toBe(2)

    const effectiveTraits = resolveEffectiveTraits(config, changes)
    expect(effectiveTraits).toEqual([
      {
        traitId: 'focus',
        configuredIntensity: 0.8,
        runtimeDelta: -0.5,
        unclampedIntensity: 0.30000000000000004,
        effectiveIntensity: 0.30000000000000004,
        clamped: false,
        source: 'configured',
      },
      {
        traitId: 'spark',
        configuredIntensity: 0,
        runtimeDelta: 0.4,
        unclampedIntensity: 0.4,
        effectiveIntensity: 0.4,
        clamped: false,
        source: 'runtime',
      },
    ])

    const updatedCapabilities = applyCapabilityDeltas(config.capabilities, { learningCapacity: 0.2, moveSpeed: 0.9 })
    expect(updatedCapabilities.values.learningCapacity).toBeCloseTo(0.7, 12)
    expect(updatedCapabilities.values.moveSpeed).toBe(1)
    expect(config.capabilities.values.moveSpeed).toBe(0.6)
    expect(DEFAULT_CAPABILITIES.values.moveSpeed).toBe(0.5)

    const snapshot = evaluateAgentPersonality(config, createTemporaryState({ frustration: 0.4 }), {
      traitChanges: changes,
      capabilities: updatedCapabilities,
    })
    expect(snapshot.config).toBe(config)
    expect(snapshot.traitChanges).toBe(changes)
    expect(snapshot.capabilities).toBe(updatedCapabilities)
    expect(snapshot.effectiveDimensions.activeTraitCount).toBe(2)

    // Resetting clears runtime changes and returns exact authored dimensions.
    const resetSnapshot = evaluateAgentPersonality(config, DEFAULT_TEMPORARY_STATE)
    expect(resetSnapshot.traitChanges.appliedCount).toBe(0)
    expect(resetSnapshot.effectiveDimensions.activeTraitCount).toBe(1)
    expect(resetSnapshot.capabilities.values.moveSpeed).toBe(0.6)
  })
})
