import {
  CharacterTemplateSchema,
  LIMITS,
  TraitDefinitionSchema,
} from '@traitverse/schema/index'
import type { CharacterTemplate, TraitDefinition } from '@traitverse/schema/index'
import {
  DEFAULT_MAX_CONTEXT_EFFECT,
  assertFinite,
  assertUnit,
  clampUnit,
  createCapabilities,
  normalizeZero,
} from './state'
import { PERSONALITY_DIMENSIONS } from './types'
import type {
  PersonalityDimension,
  CapabilityValues,
  CharacterPersonalityConfig,
  EffectiveTraitAssignment,
  PersonalityCalibration,
  RuntimeTraitChangeEntry,
  RuntimeTraitChanges,
  TraitAssignment,
  TraitBudgetMode,
} from './types'

export const DEFAULT_TRAIT_BUDGET = 3
export const BUDGET_EPSILON = 1e-9
export const MAX_RUNTIME_CHANGE_HISTORY = 256

/** Fictional calibration for the signed dimension formula. */
export const DEFAULT_PERSONALITY_CALIBRATION: PersonalityCalibration = Object.freeze({
  baseline: 0,
  dimensionBaselines: Object.freeze({}),
  maxContextEffect: DEFAULT_MAX_CONTEXT_EFFECT,
})

function signedBaseline(value: number, label: string): number {
  const finite = assertFinite(value, label)
  if (Math.abs(finite) > 1) throw new RangeError(`${label} must be within [-1, 1]`)
  return finite
}

export function resolveCalibration(
  overrides?: Readonly<Partial<PersonalityCalibration>>,
): PersonalityCalibration {
  if (!overrides) return DEFAULT_PERSONALITY_CALIBRATION
  const baseline = signedBaseline(overrides.baseline ?? DEFAULT_PERSONALITY_CALIBRATION.baseline, 'calibration.baseline')
  const dimensionBaselines: Partial<Record<PersonalityDimension, number>> = {}
  for (const dimension of PERSONALITY_DIMENSIONS) {
    const value = overrides.dimensionBaselines?.[dimension]
    if (value !== undefined) {
      dimensionBaselines[dimension] = signedBaseline(value, `calibration.dimensionBaselines.${dimension}`)
    }
  }
  const maxContextEffect = overrides?.maxContextEffect === undefined
    ? DEFAULT_PERSONALITY_CALIBRATION.maxContextEffect
    : assertFinite(overrides.maxContextEffect, 'calibration.maxContextEffect')
  if (maxContextEffect < 0 || maxContextEffect > 0.5) {
    throw new RangeError(
      `calibration.maxContextEffect must be within [0, 0.5], received ${maxContextEffect}`,
    )
  }
  return Object.freeze({
    baseline,
    dimensionBaselines: Object.freeze(dimensionBaselines),
    maxContextEffect,
  })
}

/**
 * Validate a trait catalog containing built-in traits, custom traits, or both.
 * Built-in and custom traits pass through the exact same `TraitDefinitionSchema`.
 */
export function normalizeTraitCatalog(
  traits: readonly TraitDefinition[],
): readonly TraitDefinition[] {
  if (traits.length > LIMITS.traits) {
    throw new RangeError(`Trait catalog exceeds limit of ${LIMITS.traits}`)
  }
  const seen = new Set<string>()
  const parsed: TraitDefinition[] = []
  for (const raw of traits) {
    const trait = TraitDefinitionSchema.parse(raw)
    if (seen.has(trait.id)) {
      throw new Error(`Duplicate trait definition ID: ${trait.id}`)
    }
    seen.add(trait.id)
    parsed.push(trait)
  }
  return Object.freeze(parsed)
}

/** Index a trait catalog by ID without distinguishing built-in vs custom traits. */
export function indexTraitCatalog(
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

/** Validate a trait budget mode (`equal` or `unrestricted`). */
export function normalizeBudgetMode(budgetMode?: TraitBudgetMode): TraitBudgetMode {
  if (!budgetMode || budgetMode.mode === 'unrestricted') {
    return Object.freeze({ mode: 'unrestricted' })
  }
  const budget = assertFinite(budgetMode.budget, 'budgetMode.budget')
  if (budget < 0 || budget > LIMITS.traits) {
    throw new RangeError(`budgetMode.budget must be within [0, ${LIMITS.traits}], received ${budget}`)
  }
  return Object.freeze({ mode: 'equal', budget })
}

/** Validate trait assignments against catalog references, `[0, 1]` bounds, and budget mode. */
export function validateTraitAssignments(
  assignments: readonly TraitAssignment[],
  catalogIndex: ReadonlyMap<string, TraitDefinition>,
  budgetMode: TraitBudgetMode,
): number {
  const seen = new Set<string>()
  let total = 0
  for (const assignment of assignments) {
    if (!catalogIndex.has(assignment.traitId)) {
      throw new Error(`Unknown trait reference: ${assignment.traitId}`)
    }
    if (seen.has(assignment.traitId)) {
      throw new Error(`Duplicate trait assignment: ${assignment.traitId}`)
    }
    seen.add(assignment.traitId)
    total += assertUnit(assignment.intensity, `traits.${assignment.traitId}`)
  }
  total = normalizeZero(total)
  if (budgetMode.mode === 'equal') {
    if (Math.abs(total - budgetMode.budget) > BUDGET_EPSILON) {
      throw new RangeError(
        `Trait intensity total ${total} does not match required equal budget ${budgetMode.budget}`,
      )
    }
  }
  return total
}

export interface CreatePersonalityConfigInput {
  readonly template: CharacterTemplate
  readonly catalog: readonly TraitDefinition[]
  readonly capabilities?: Readonly<Partial<CapabilityValues>>
  readonly budgetMode?: TraitBudgetMode
  readonly calibration?: Readonly<Partial<PersonalityCalibration>>
}

/**
 * Construct an immutable authored personality configuration from a validated template
 * and unified trait catalog (built-in and custom traits share the same model).
 */
export function createPersonalityConfig(
  input: CreatePersonalityConfigInput,
): CharacterPersonalityConfig {
  const template = CharacterTemplateSchema.parse(input.template)
  const catalog = normalizeTraitCatalog(input.catalog)
  const catalogIndex = indexTraitCatalog(catalog)
  const budgetMode = normalizeBudgetMode(input.budgetMode)
  const calibration = resolveCalibration(input.calibration)
  const capabilities = createCapabilities(input.capabilities)

  const assignments: TraitAssignment[] = template.traits.map((trait) => Object.freeze({
    traitId: trait.traitId,
    intensity: assertUnit(trait.intensity, `traits.${trait.traitId}`),
  }))
  validateTraitAssignments(assignments, catalogIndex, budgetMode)

  return Object.freeze({
    kind: 'personalityConfig',
    characterId: template.id,
    name: template.name,
    color: template.color,
    template,
    catalog,
    assignments: Object.freeze(assignments),
    capabilities,
    budgetMode,
    calibration,
  })
}

/** Create an empty runtime trait change record (used at run start and on reset). */
export function createEmptyRuntimeTraitChanges(): RuntimeTraitChanges {
  return Object.freeze({
    kind: 'runtimeTraitChanges',
    intensityDeltas: Object.freeze({}),
    history: Object.freeze([]),
    appliedCount: 0,
  })
}

export interface RecordRuntimeTraitChangeInput {
  readonly tick: number
  readonly traitId: string
  readonly delta: number
  readonly reason: string
}

/**
 * Return a new frozen `RuntimeTraitChanges` with one bounded intensity adjustment recorded.
 * Authored `CharacterPersonalityConfig` is never mutated.
 */
export function recordRuntimeTraitChange(
  current: RuntimeTraitChanges,
  change: RecordRuntimeTraitChangeInput,
  config: CharacterPersonalityConfig,
): RuntimeTraitChanges {
  if (!Number.isInteger(change.tick) || change.tick < 0) {
    throw new RangeError(`Runtime trait change tick must be a non-negative integer, received ${change.tick}`)
  }
  const finiteDelta = assertFinite(change.delta, `runtimeTraitChange.delta(${change.traitId})`)
  if (finiteDelta < -1 || finiteDelta > 1) {
    throw new RangeError(
      `Runtime trait change delta must be within [-1, 1], received ${finiteDelta}`,
    )
  }
  const reason = change.reason.trim()
  if (reason.length === 0 || reason.length > 240) {
    throw new RangeError('Runtime trait change reason must be 1..240 characters')
  }

  const known = config.catalog.some((trait) => trait.id === change.traitId)
  if (!known) {
    throw new Error(`Unknown trait reference for runtime change: ${change.traitId}`)
  }

  const configuredIds = new Set(config.assignments.map((entry) => entry.traitId))
  const existingDeltaIds = Object.keys(current.intensityDeltas)
  const combinedCount = new Set([...configuredIds, ...existingDeltaIds]).size
  if (!configuredIds.has(change.traitId) && !Object.hasOwn(current.intensityDeltas, change.traitId) && combinedCount >= LIMITS.traits) {
    throw new RangeError(`Active trait count exceeds limit of ${LIMITS.traits}`)
  }

  const previousDelta = Object.hasOwn(current.intensityDeltas, change.traitId)
    ? current.intensityDeltas[change.traitId]!
    : 0
  const configuredIntensity = config.assignments.find((entry) => entry.traitId === change.traitId)?.intensity ?? 0
  // Keep cumulative runtime delta within the reachable delta relative to configured intensity so
  // opposite drift later cannot hide behind arbitrarily large unclipped deltas.
  const nextEffective = clampUnit(
    configuredIntensity + previousDelta + finiteDelta,
    `traits.${change.traitId}`,
  )
  const clampedDelta = normalizeZero(nextEffective - configuredIntensity)

  const nextDeltas: Record<string, number> = { ...current.intensityDeltas }
  if (clampedDelta === 0) {
    delete nextDeltas[change.traitId]
  } else {
    nextDeltas[change.traitId] = clampedDelta
  }

  const entry: RuntimeTraitChangeEntry = Object.freeze({
    tick: change.tick,
    traitId: change.traitId,
    delta: finiteDelta,
    reason,
  })
  const nextHistory = [...current.history, entry]
  const trimmedHistory = nextHistory.length > MAX_RUNTIME_CHANGE_HISTORY
    ? nextHistory.slice(nextHistory.length - MAX_RUNTIME_CHANGE_HISTORY)
    : nextHistory

  return Object.freeze({
    kind: 'runtimeTraitChanges',
    intensityDeltas: Object.freeze(nextDeltas),
    history: Object.freeze(trimmedHistory),
    appliedCount: current.appliedCount + 1,
  })
}

/**
 * Combine authored assignments and runtime trait changes into effective `[0, 1]` trait intensities
 * while retaining full provenance of configured vs runtime contributions.
 */
export function resolveEffectiveTraits(
  config: CharacterPersonalityConfig,
  traitChanges?: RuntimeTraitChanges,
): readonly EffectiveTraitAssignment[] {
  const deltas = traitChanges?.intensityDeltas ?? {}
  const resolved: EffectiveTraitAssignment[] = []
  const seen = new Set<string>()

  for (const assignment of config.assignments) {
    seen.add(assignment.traitId)
    const runtimeDelta = assertFinite(
      Object.hasOwn(deltas, assignment.traitId) ? deltas[assignment.traitId]! : 0,
      `runtimeTraitChanges.${assignment.traitId}`,
    )
    const unclampedIntensity = normalizeZero(assignment.intensity + runtimeDelta)
    const effectiveIntensity = clampUnit(unclampedIntensity, `traits.${assignment.traitId}`)
    resolved.push(Object.freeze({
      traitId: assignment.traitId,
      configuredIntensity: assignment.intensity,
      runtimeDelta,
      unclampedIntensity,
      effectiveIntensity,
      clamped: effectiveIntensity !== unclampedIntensity,
      source: 'configured',
    }))
  }

  // Include emergent traits added at runtime in deterministic lexicographical ID order.
  const runtimeIds = Object.keys(deltas).filter((id) => !seen.has(id)).sort()
  for (const traitId of runtimeIds) {
    if (!config.catalog.some((trait) => trait.id === traitId)) {
      throw new Error(`Unknown trait reference in runtime changes: ${traitId}`)
    }
    const runtimeDelta = assertFinite(deltas[traitId] ?? 0, `runtimeTraitChanges.${traitId}`)
    const unclampedIntensity = normalizeZero(runtimeDelta)
    const effectiveIntensity = clampUnit(unclampedIntensity, `traits.${traitId}`)
    resolved.push(Object.freeze({
      traitId,
      configuredIntensity: 0,
      runtimeDelta,
      unclampedIntensity,
      effectiveIntensity,
      clamped: effectiveIntensity !== unclampedIntensity,
      source: 'runtime',
    }))
  }

  return Object.freeze(resolved)
}
