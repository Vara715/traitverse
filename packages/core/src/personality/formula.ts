import type { TraitDefinition } from '@traitverse/schema/index'
import {
  createEmptyRuntimeTraitChanges,
  indexTraitCatalog,
  resolveCalibration,
  resolveEffectiveTraits,
} from './config'
import {
  assertFinite,
  clamp,
  clampSigned,
  clampUnit,
  deriveStateContextDeltas,
  normalizeZero,
} from './state'
import { PERSONALITY_DIMENSIONS } from './types'
import type {
  AgentPersonalitySnapshot,
  CharacterPersonalityConfig,
  ContextEffects,
  DimensionBreakdown,
  DimensionTraitContribution,
  DimensionVector,
  EffectiveDimensions,
  PersonalityCalibration,
  PersonalityDimension,
  RuntimeTraitChanges,
  TemporaryState,
  TraitAssignment,
} from './types'

export interface ComputeDimensionsFromTraitsInput {
  readonly assignments: readonly TraitAssignment[]
  readonly catalog: readonly TraitDefinition[]
  readonly calibration?: Readonly<Partial<PersonalityCalibration>>
  readonly context?: ContextEffects
}

function buildModifierLookup(
  catalog: readonly TraitDefinition[],
): ReadonlyMap<string, Readonly<Partial<Record<PersonalityDimension, number>>>> {
  const index = indexTraitCatalog(catalog)
  const lookup = new Map<string, Readonly<Partial<Record<PersonalityDimension, number>>>>()
  for (const [id, trait] of index) {
    const modifiers: Partial<Record<PersonalityDimension, number>> = {}
    for (const modifier of trait.modifiers) {
      if (modifier.dimension in modifiers) {
        throw new Error(`Duplicate modifier dimension ${modifier.dimension} on trait ${id}`)
      }
      modifiers[modifier.dimension] = clampSigned(
        modifier.value,
        `trait.${id}.modifiers.${modifier.dimension}`,
      )
    }
    lookup.set(id, modifiers)
  }
  return lookup
}

function combineContextDeltas(
  context: ContextEffects | undefined,
  maxContextEffect: number,
): Readonly<Record<PersonalityDimension, { readonly raw: number; readonly bounded: number; readonly clamped: boolean }>> {
  const stateDeltas = context?.state
    ? deriveStateContextDeltas(context.state, maxContextEffect)
    : undefined
  const explicitDeltas = context?.explicit

  const result = {} as Record<
    PersonalityDimension,
    { readonly raw: number; readonly bounded: number; readonly clamped: boolean }
  >
  for (const dimension of PERSONALITY_DIMENSIONS) {
    const fromState = stateDeltas?.[dimension] ?? 0
    const rawExplicit = explicitDeltas?.[dimension]
    const fromExplicit = rawExplicit === undefined
      ? 0
      : assertFinite(rawExplicit, `context.explicit.${dimension}`)
    const raw = normalizeZero(fromState + fromExplicit)
    const bounded = clamp(raw, -maxContextEffect, maxContextEffect, `context.${dimension}`)
    result[dimension] = Object.freeze({
      raw,
      bounded,
      clamped: bounded !== raw,
    })
  }
  return Object.freeze(result)
}

/**
 * Compute effective behavioral dimensions directly from trait assignments and a unified catalog
 * (built-in and custom traits follow the identical formula).
 *
 * Formula per dimension `d`:
 * - `totalIntensity = sum(i_t)` where `i_t` is clamped to `[0, 1]`
 * - `normalizedModifier = sum(i_t * m_t,d) / max(1, totalIntensity)`
 * - `baseDimension = clamp(baseline_d + normalizedModifier, -1, 1)`
 * - `effectiveValue = clamp(baseDimension + boundedContextDelta, -1, 1)`
 */
export function computeEffectiveDimensionsFromTraits(
  input: ComputeDimensionsFromTraitsInput,
): EffectiveDimensions {
  const calibration = resolveCalibration(input.calibration)
  const modifierLookup = buildModifierLookup(input.catalog)
  const seen = new Set<string>()
  const normalizedAssignments: TraitAssignment[] = []

  let totalIntensity = 0
  let activeTraitCount = 0
  for (const assignment of input.assignments) {
    if (seen.has(assignment.traitId)) {
      throw new Error(`Duplicate trait assignment: ${assignment.traitId}`)
    }
    if (!modifierLookup.has(assignment.traitId)) {
      throw new Error(`Unknown trait reference: ${assignment.traitId}`)
    }
    seen.add(assignment.traitId)
    const intensity = clampUnit(assignment.intensity, `traits.${assignment.traitId}`)
    normalizedAssignments.push({ traitId: assignment.traitId, intensity })
    totalIntensity += intensity
    if (intensity > 0) activeTraitCount += 1
  }
  totalIntensity = normalizeZero(totalIntensity)

  const normalizationDenominator = Math.max(1, totalIntensity)
  const contextDeltas = combineContextDeltas(input.context, calibration.maxContextEffect)

  const values = {} as Record<PersonalityDimension, number>
  const breakdown = {} as Record<PersonalityDimension, DimensionBreakdown>

  for (const dimension of PERSONALITY_DIMENSIONS) {
    let weightedModifierSum = 0
    const contributions: DimensionTraitContribution[] = []

    for (const assignment of normalizedAssignments) {
      const modifier = modifierLookup.get(assignment.traitId)?.[dimension] ?? 0
      const weightedModifier = normalizeZero(assignment.intensity * modifier)
      weightedModifierSum += weightedModifier
      contributions.push(Object.freeze({
        traitId: assignment.traitId,
        intensity: assignment.intensity,
        modifier,
        weightedModifier,
      }))
    }
    weightedModifierSum = normalizeZero(weightedModifierSum)

    const normalizedModifier = weightedModifierSum / normalizationDenominator
    const baseline = calibration.dimensionBaselines[dimension] ?? calibration.baseline
    const rawBase = normalizeZero(baseline + normalizedModifier)
    const baseDimension = clampSigned(rawBase, `base.${dimension}`)
    const ctx = contextDeltas[dimension]
    const unclampedValue = normalizeZero(baseDimension + ctx.bounded)
    const effectiveValue = clampSigned(unclampedValue, `effective.${dimension}`)

    values[dimension] = effectiveValue
    breakdown[dimension] = Object.freeze({
      dimension,
      baseline,
      totalIntensity,
      normalizationDenominator,
      weightedModifierSum,
      normalizedModifier,
      traitDelta: normalizedModifier,
      baseDimension,
      rawContextDelta: ctx.raw,
      boundedContextDelta: ctx.bounded,
      unclampedValue,
      effectiveValue,
      baseClamped: baseDimension !== rawBase,
      contextClamped: ctx.clamped,
      finalClamped: effectiveValue !== unclampedValue,
      contributions: Object.freeze(contributions),
    })
  }

  return Object.freeze({
    kind: 'effectiveDimensions',
    values: Object.freeze(values) as DimensionVector,
    breakdown: Object.freeze(breakdown),
    totalIntensity,
    normalizationDenominator,
    activeTraitCount,
  })
}

/**
 * Evaluate effective dimensions from distinct authored configuration, runtime trait changes,
 * and bounded context effects (explicit and/or derived from `TemporaryState`).
 */
export function computeEffectiveDimensions(
  config: CharacterPersonalityConfig,
  options?: {
    readonly traitChanges?: RuntimeTraitChanges
    readonly context?: ContextEffects
  },
): EffectiveDimensions {
  const effectiveTraits = resolveEffectiveTraits(config, options?.traitChanges)
  const assignments: TraitAssignment[] = effectiveTraits.map((entry) => ({
    traitId: entry.traitId,
    intensity: entry.effectiveIntensity,
  }))
  const input: ComputeDimensionsFromTraitsInput = options?.context
    ? {
        assignments,
        catalog: config.catalog,
        calibration: config.calibration,
        context: options.context,
      }
    : {
        assignments,
        catalog: config.catalog,
        calibration: config.calibration,
      }
  return computeEffectiveDimensionsFromTraits(input)
}

/**
 * Assemble an immutable personality snapshot that keeps configuration, runtime trait changes,
 * capabilities, temporary state, and computed effective dimensions strictly separated.
 */
export function evaluateAgentPersonality(
  config: CharacterPersonalityConfig,
  state: TemporaryState,
  options?: {
    readonly traitChanges?: RuntimeTraitChanges
    readonly capabilities?: AgentPersonalitySnapshot['capabilities']
    readonly explicitContext?: ContextEffects['explicit']
  },
): AgentPersonalitySnapshot {
  const traitChanges = options?.traitChanges ?? createEmptyRuntimeTraitChanges()
  const capabilities = options?.capabilities ?? config.capabilities
  const context: ContextEffects = options?.explicitContext
    ? { state, explicit: options.explicitContext }
    : { state }
  const effectiveDimensions = computeEffectiveDimensions(config, { traitChanges, context })

  return Object.freeze({
    config,
    traitChanges,
    capabilities,
    state,
    effectiveDimensions,
  })
}
