import { assertFinite, assertUnit, clamp, normalizeZero } from '../personality/state'
import { PERSONALITY_DIMENSIONS } from '../personality/types'
import type { DimensionVector, PersonalityDimension } from '../personality/types'
import { DEFAULT_INTERNAL_STATE_CONFIG } from './config'
import { INTERNAL_STATE_KEYS, INTERNAL_STATE_LIMITS } from './types'
import type {
  CandidateActionContext,
  InternalStateConfig,
  InternalStateDecisionContext,
  InternalStateDecisionContribution,
  InternalStateKey,
  InternalStateValues,
} from './types'

function zeroTerms(): Record<InternalStateKey, number> {
  return {
    confidence: 0,
    morale: 0,
    frustration: 0,
    focus: 0,
    mentalFatigue: 0,
    perceivedUrgency: 0,
    goalCommitment: 0,
  }
}

function validateValues(values: InternalStateValues): InternalStateValues {
  for (const key of INTERNAL_STATE_KEYS) {
    assertUnit(values[key], `internalStates.${key}`)
  }
  return values
}

/**
 * Compute a bounded, read-only utility adjustment for one candidate action based on the
 * agent's seven transient internal states and the action's context.
 *
 * At `DEFAULT_INTERNAL_STATE_VALUES` (`confidence: 0.5, morale: 0.5, frustration: 0, focus: 0.5,
 * mentalFatigue: 0, perceivedUrgency: 0, goalCommitment: 0.5`), every term and `total` are exact `0`.
 */
export function computeInternalStateDecisionContribution(
  values: InternalStateValues,
  context: InternalStateDecisionContext,
  config: InternalStateConfig = DEFAULT_INTERNAL_STATE_CONFIG,
): InternalStateDecisionContribution {
  validateValues(values)
  const limit = context.maxContribution === undefined
    ? config.maxDecisionContribution
    : assertFinite(context.maxContribution, 'context.maxContribution')
  if (limit < 0 || limit > INTERNAL_STATE_LIMITS.maxDecisionContribution) {
    throw new RangeError(
      `context.maxContribution must be within [0, ${INTERNAL_STATE_LIMITS.maxDecisionContribution}]`,
    )
  }

  const conf = values.confidence - 0.5
  const mor = values.morale - 0.5
  const frust = values.frustration
  const foc = values.focus - 0.5
  const fat = values.mentalFatigue
  const urg = values.perceivedUrgency
  const comm = values.goalCommitment - 0.5

  const energy = context.energy === undefined ? 1 : assertUnit(context.energy, 'context.energy')
  const failures = context.consecutiveFailures === undefined
    ? 0
    : Math.max(0, assertFinite(context.consecutiveFailures, 'context.consecutiveFailures'))
  const failurePressure = Math.min(1, failures / 3)
  const target = context.targetKind ?? null
  const isGoal = target === 'goal'
  const isPuzzle = target === 'puzzle'
  const isSwitch = target === 'switch'
  const isResource = target === 'resource'
  const isRest = target === 'rest'
  const deadlineBonus = context.hasActiveDeadline ? 1.25 : 1

  const terms = zeroTerms()

  switch (context.actionKind) {
    case 'rest': {
      const energyBoost = energy < 0.4 ? 1.35 : 1
      const stationBoost = isRest ? 1.2 : 1
      terms.mentalFatigue = 0.14 * fat * energyBoost * stationBoost
      terms.frustration = 0.055 * frust
      terms.confidence = -0.025 * conf
      terms.focus = -0.03 * foc
      terms.perceivedUrgency = -0.095 * urg * deadlineBonus
      terms.goalCommitment = -0.045 * comm
      break
    }
    case 'replan': {
      terms.frustration = 0.115 * frust * (1 + 0.35 * failurePressure)
      terms.focus = 0.055 * foc
      terms.confidence = -0.03 * conf
      terms.mentalFatigue = -0.02 * fat
      terms.perceivedUrgency = 0.02 * urg * failurePressure
      terms.goalCommitment = context.isContinuing ? -0.045 * comm : 0.02 * comm
      break
    }
    case 'navigate': {
      const goalBoost = isGoal ? 1.35 : 1
      terms.goalCommitment = 0.085 * comm * goalBoost
      terms.perceivedUrgency = 0.09 * urg * goalBoost * deadlineBonus
      terms.focus = 0.05 * foc
      terms.confidence = 0.035 * conf
      terms.morale = 0.03 * mor
      terms.mentalFatigue = -0.065 * fat
      terms.frustration = -0.045 * frust * (1 + 0.5 * failurePressure)
      break
    }
    case 'explore': {
      terms.morale = 0.07 * mor
      terms.confidence = 0.065 * conf
      terms.focus = 0.03 * foc
      terms.perceivedUrgency = -0.09 * urg * deadlineBonus
      terms.mentalFatigue = -0.07 * fat
      terms.goalCommitment = context.hasActiveDeadline ? -0.05 * comm : -0.015 * comm
      terms.frustration = frust * (context.hasActiveDeadline ? -0.025 : 0.02)
      break
    }
    case 'inspect': {
      const puzzleBoost = isPuzzle ? 1.35 : isSwitch ? 1.2 : 1
      terms.focus = 0.095 * foc * puzzleBoost
      terms.confidence = 0.055 * conf
      terms.morale = 0.035 * mor
      terms.goalCommitment = (isPuzzle || isSwitch) ? 0.055 * comm : 0.02 * comm
      terms.mentalFatigue = -0.075 * fat
      terms.frustration = -0.06 * frust * (1 + 0.45 * failurePressure)
      terms.perceivedUrgency = (isSwitch || isGoal) ? 0.035 * urg : -0.04 * urg
      break
    }
    case 'collect': {
      const resourceBoost = isResource ? 1.2 : 1
      terms.goalCommitment = 0.065 * comm * resourceBoost
      terms.perceivedUrgency = 0.045 * urg * resourceBoost
      terms.focus = 0.045 * foc
      terms.confidence = 0.035 * conf
      terms.morale = 0.025 * mor
      terms.mentalFatigue = -0.045 * fat
      terms.frustration = -0.025 * frust
      break
    }
    case 'wait': {
      terms.mentalFatigue = 0.045 * fat
      terms.frustration = 0.02 * frust
      terms.confidence = -0.025 * conf
      terms.perceivedUrgency = -0.1 * urg * deadlineBonus
      terms.goalCommitment = -0.06 * comm
      break
    }
  }

  if (context.isCooperative) {
    terms.morale += 0.04 * mor
    terms.frustration -= 0.025 * frust
  }
  if (context.isContinuing) {
    terms.goalCommitment += 0.035 * comm
    terms.frustration -= 0.02 * frust
  }

  let rawTotal = 0
  let dominantState: InternalStateKey | null = null
  let dominantAbs = 0
  for (const key of INTERNAL_STATE_KEYS) {
    const normalized = normalizeZero(terms[key])
    terms[key] = normalized
    rawTotal += normalized
    const mag = Math.abs(normalized)
    if (mag > dominantAbs) {
      dominantAbs = mag
      dominantState = key
    }
  }
  rawTotal = normalizeZero(rawTotal)
  const total = normalizeZero(clamp(rawTotal, -limit, limit, 'decisionContribution.total'))
  const clamped = total !== rawTotal

  const rationale = dominantState === null || dominantAbs < 0.01
    ? 'neutral'
    : `${dominantState} ${terms[dominantState] >= 0 ? 'supports' : 'discourages'} ${context.actionKind} (${total >= 0 ? '+' : ''}${total.toFixed(3)})`

  return Object.freeze({
    kind: 'internalStateDecisionContribution',
    actionKind: context.actionKind,
    actionId: context.actionId ?? null,
    rawTotal,
    total,
    clamped,
    maxContribution: limit,
    terms: Object.freeze(terms),
    dominantState: dominantAbs >= 0.01 ? dominantState : null,
    rationale,
  })
}

/**
 * Evaluate bounded contextual adjustments across a candidate action list in deterministic
 * descending contribution order (lexical `actionId` breaks exact ties).
 */
export function evaluateCandidateDecisionContributions(
  values: InternalStateValues,
  candidates: readonly CandidateActionContext[],
  config: InternalStateConfig = DEFAULT_INTERNAL_STATE_CONFIG,
): readonly InternalStateDecisionContribution[] {
  const results = candidates.map((candidate) =>
    computeInternalStateDecisionContribution(
      values,
      { ...candidate.context, actionId: candidate.actionId },
      config,
    ),
  )
  results.sort((a, b) => {
    if (b.total !== a.total) return b.total - a.total
    const aid = a.actionId ?? ''
    const bid = b.actionId ?? ''
    return aid < bid ? -1 : aid > bid ? 1 : 0
  })
  return Object.freeze(results)
}

/**
 * Derive bounded fictional context deltas across the 12 `@traitverse/schema` dimensions
 * from all seven transient internal states. Compatible with `ContextEffects['explicit']`
 * in `packages/core/src/personality/formula.ts`.
 *
 * At `DEFAULT_INTERNAL_STATE_VALUES`, every returned dimension delta is exact `0`.
 */
export function deriveInternalStateContextDeltas(
  values: InternalStateValues,
  maxContextEffect = DEFAULT_INTERNAL_STATE_CONFIG.maxContextEffect,
): DimensionVector {
  validateValues(values)
  const limit = assertFinite(maxContextEffect, 'maxContextEffect')
  if (limit < 0 || limit > INTERNAL_STATE_LIMITS.maxContextEffect) {
    throw new RangeError(`maxContextEffect must be within [0, ${INTERNAL_STATE_LIMITS.maxContextEffect}]`)
  }

  const conf = values.confidence - 0.5
  const mor = values.morale - 0.5
  const frust = values.frustration
  const foc = values.focus - 0.5
  const fat = values.mentalFatigue
  const urg = values.perceivedUrgency
  const comm = values.goalCommitment - 0.5

  const raw: Record<PersonalityDimension, number> = {
    persistence: 0.16 * comm + 0.08 * mor - 0.1 * fat - 0.08 * frust + 0.04 * urg,
    adaptability: 0.12 * foc + 0.08 * mor - 0.12 * frust - 0.04 * fat,
    riskTolerance: 0.14 * conf + 0.1 * frust + 0.06 * urg - 0.08 * fat,
    creativity: 0.14 * mor + 0.08 * foc - 0.1 * fat - 0.08 * frust - 0.04 * urg,
    planning: 0.18 * foc + 0.08 * comm + 0.04 * urg - 0.12 * frust - 0.09 * fat,
    cooperation: 0.14 * mor - 0.14 * frust - 0.03 * urg,
    competitiveness: 0.12 * conf + 0.1 * comm + 0.09 * urg + 0.06 * frust,
    selfControl: 0.18 * foc - 0.18 * frust - 0.09 * fat - 0.04 * urg,
    curiosity: 0.14 * mor + 0.08 * conf - 0.1 * fat - 0.07 * urg,
    learningRate: 0.16 * foc + 0.08 * mor - 0.1 * frust - 0.09 * fat,
    emotionalStability: 0.14 * mor + 0.08 * foc - 0.2 * frust - 0.05 * fat - 0.04 * urg,
    resourceEfficiency: 0.16 * foc + 0.1 * comm - 0.1 * fat + 0.03 * urg,
  }

  const bounded = {} as Record<PersonalityDimension, number>
  for (const dimension of PERSONALITY_DIMENSIONS) {
    bounded[dimension] = clamp(raw[dimension], -limit, limit, `internalStateContext.${dimension}`)
  }
  return Object.freeze(bounded)
}
