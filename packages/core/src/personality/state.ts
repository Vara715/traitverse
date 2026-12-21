import type { Effect } from '@traitverse/schema/index'
import {
  CAPABILITY_KEYS,
  PERSONALITY_DIMENSIONS,
  TEMPORARY_STATE_KEYS,
} from './types'
import type {
  Capabilities,
  CapabilityKey,
  CapabilityValues,
  DimensionVector,
  PersonalityDimension,
  SchemaStatKey,
  TemporaryState,
  TemporaryStateKey,
  TemporaryStateValues,
} from './types'

/** Neutral equal default for every capability field so experiments start on an even footing. */
export const DEFAULT_CAPABILITY_VALUE = 0.5

/**
 * Default temporary state for a rested agent at tick 0.
 * At these defaults, `deriveStateContextDeltas` yields 0 on every dimension.
 */
export const DEFAULT_TEMPORARY_STATE_VALUES: TemporaryStateValues = Object.freeze({
  energy: 1,
  morale: 0.5,
  focus: 0.5,
  frustration: 0,
  confidence: 0.5,
  commitment: 0.5,
})

/** Default cap for any single dimension's context effect (`[-0.25, +0.25]`). */
export const DEFAULT_MAX_CONTEXT_EFFECT = 0.25

/** Normalize `-0` to `0` so snapshots and JSON serialization stay canonical. */
export function normalizeZero(value: number): number {
  return value === 0 ? 0 : value
}

export function assertFinite(value: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${label} must be a finite number`)
  }
  return normalizeZero(value)
}

export function clamp(value: number, min: number, max: number, label = 'value'): number {
  const finite = assertFinite(value, label)
  if (finite < min) return normalizeZero(min)
  if (finite > max) return normalizeZero(max)
  return finite
}

export function clampUnit(value: number, label = 'value'): number {
  return clamp(value, 0, 1, label)
}

export function clampSigned(value: number, label = 'value'): number {
  return clamp(value, -1, 1, label)
}

/** Validate that a unit-bounded input is finite and already within `[0, 1]`. */
export function assertUnit(value: number, label: string): number {
  const finite = assertFinite(value, label)
  if (finite < 0 || finite > 1) {
    throw new RangeError(`${label} must be within [0, 1], received ${finite}`)
  }
  return finite
}

/** Create an immutable capability profile defaulting every field to `0.5`. */
export function createCapabilities(overrides?: Readonly<Partial<CapabilityValues>>): Capabilities {
  const values = {} as Record<CapabilityKey, number>
  for (const key of CAPABILITY_KEYS) {
    const override = overrides?.[key]
    values[key] = override === undefined
      ? DEFAULT_CAPABILITY_VALUE
      : assertUnit(override, `capabilities.${key}`)
  }
  return Object.freeze({
    kind: 'capabilities',
    values: Object.freeze(values),
  })
}

export const DEFAULT_CAPABILITIES: Capabilities = createCapabilities()

/** Apply bounded capability deltas (e.g., fictional in-run learning) without mutating the input. */
export function applyCapabilityDeltas(
  capabilities: Capabilities,
  deltas: Readonly<Partial<Record<CapabilityKey, number>>>,
): Capabilities {
  const values = {} as Record<CapabilityKey, number>
  for (const key of CAPABILITY_KEYS) {
    const delta = deltas[key] ?? 0
    const finiteDelta = assertFinite(delta, `capabilityDeltas.${key}`)
    values[key] = clampUnit(capabilities.values[key] + finiteDelta, `capabilities.${key}`)
  }
  return Object.freeze({
    kind: 'capabilities',
    values: Object.freeze(values),
  })
}

/** Create an immutable temporary state record with all six separate fields in `[0, 1]`. */
export function createTemporaryState(
  overrides?: Readonly<Partial<TemporaryStateValues>>,
): TemporaryState {
  const next = {} as Record<TemporaryStateKey, number>
  for (const key of TEMPORARY_STATE_KEYS) {
    const override = overrides?.[key]
    next[key] = override === undefined
      ? DEFAULT_TEMPORARY_STATE_VALUES[key]
      : assertUnit(override, `temporaryState.${key}`)
  }
  return Object.freeze({
    kind: 'temporaryState',
    energy: next.energy,
    morale: next.morale,
    focus: next.focus,
    frustration: next.frustration,
    confidence: next.confidence,
    commitment: next.commitment,
  })
}

export const DEFAULT_TEMPORARY_STATE: TemporaryState = createTemporaryState()

/** Apply signed finite deltas to temporary state, clamping each field to `[0, 1]`. */
export function applyTemporaryStateDeltas(
  state: TemporaryState,
  deltas: Readonly<Partial<Record<TemporaryStateKey, number>>>,
): TemporaryState {
  const next = {} as Record<TemporaryStateKey, number>
  for (const key of TEMPORARY_STATE_KEYS) {
    const delta = deltas[key] ?? 0
    const finiteDelta = assertFinite(delta, `temporaryStateDeltas.${key}`)
    next[key] = clampUnit(state[key] + finiteDelta, `temporaryState.${key}`)
  }
  return Object.freeze({
    kind: 'temporaryState',
    energy: next.energy,
    morale: next.morale,
    focus: next.focus,
    frustration: next.frustration,
    confidence: next.confidence,
    commitment: next.commitment,
  })
}

/** Extract the four rule-language stats recognized by `@traitverse/schema`. */
export function extractSchemaStats(state: TemporaryState): Readonly<Record<SchemaStatKey, number>> {
  return Object.freeze({
    energy: state.energy,
    morale: state.morale,
    focus: state.focus,
    confidence: state.confidence,
  })
}

/** Apply a schema `changeStat` effect to temporary state without touching capabilities or dimensions. */
export function applySchemaStatEffect(
  state: TemporaryState,
  effect: Extract<Effect, { op: 'changeStat' }>,
): TemporaryState {
  const delta = clampSigned(effect.delta, `effect.delta(${effect.stat})`)
  return applyTemporaryStateDeltas(state, { [effect.stat]: delta })
}

/**
 * Derive bounded fictional context deltas on the 12 behavioral dimensions from temporary state.
 * Every returned delta is clamped to `[-maxContextEffect, +maxContextEffect]`.
 * At `DEFAULT_TEMPORARY_STATE`, every delta is exactly `0`.
 */
export function deriveStateContextDeltas(
  state: TemporaryState,
  maxContextEffect = DEFAULT_MAX_CONTEXT_EFFECT,
): DimensionVector {
  const limit = assertFinite(maxContextEffect, 'maxContextEffect')
  if (limit < 0 || limit > 0.5) {
    throw new RangeError(`maxContextEffect must be within [0, 0.5], received ${limit}`)
  }

  const fatigue = 1 - assertUnit(state.energy, 'temporaryState.energy')
  const moraleShift = assertUnit(state.morale, 'temporaryState.morale') - 0.5
  const focusShift = assertUnit(state.focus, 'temporaryState.focus') - 0.5
  const frustration = assertUnit(state.frustration, 'temporaryState.frustration')
  const confidenceShift = assertUnit(state.confidence, 'temporaryState.confidence') - 0.5
  const commitmentShift = assertUnit(state.commitment, 'temporaryState.commitment') - 0.5

  const raw: Record<PersonalityDimension, number> = {
    persistence: 0.16 * commitmentShift + 0.08 * moraleShift - 0.1 * fatigue - 0.08 * frustration,
    adaptability: 0.12 * focusShift + 0.08 * moraleShift - 0.12 * frustration,
    riskTolerance: 0.14 * confidenceShift + 0.12 * frustration - 0.08 * fatigue,
    creativity: 0.14 * moraleShift + 0.08 * focusShift - 0.1 * fatigue - 0.08 * frustration,
    planning: 0.18 * focusShift + 0.08 * commitmentShift - 0.12 * frustration - 0.08 * fatigue,
    cooperation: 0.14 * moraleShift - 0.14 * frustration,
    competitiveness: 0.12 * confidenceShift + 0.1 * commitmentShift + 0.08 * frustration,
    selfControl: 0.18 * focusShift - 0.18 * frustration - 0.08 * fatigue,
    curiosity: 0.14 * moraleShift + 0.08 * confidenceShift - 0.1 * fatigue,
    learningRate: 0.16 * focusShift + 0.08 * moraleShift - 0.1 * frustration - 0.08 * fatigue,
    emotionalStability: 0.14 * moraleShift + 0.08 * focusShift - 0.2 * frustration,
    resourceEfficiency: 0.16 * focusShift + 0.1 * commitmentShift - 0.1 * fatigue,
  }

  const bounded = {} as Record<PersonalityDimension, number>
  for (const dimension of PERSONALITY_DIMENSIONS) {
    bounded[dimension] = clamp(raw[dimension], -limit, limit, `stateContext.${dimension}`)
  }
  return Object.freeze(bounded)
}
