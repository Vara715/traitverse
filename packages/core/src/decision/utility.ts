import type { DecisionRecord } from '@traitverse/schema/runtime'
import type { ActionKind } from '../actions/registry'
import {
  DEFAULT_MAX_INTERACTION_EFFECT,
  DEFAULT_MAX_PERSONALITY_EFFECT,
  FICTIONAL_PERSONALITY_DISCLAIMER,
  evaluateContextualPersonality,
} from '../personality/interactions'
import type {
  CompositionalInteractionRule,
  ContextualPersonalityBreakdown,
  DecisionContextSignals,
} from '../personality/interactions'
import { assertFinite, clampSigned, clampUnit, normalizeZero } from '../personality/state'
import type { DimensionVector } from '../personality/types'
import { clamp } from '../physics/movement'

type Scored = Extract<DecisionRecord['alternatives'][number], { feasible: true }>
export type RejectionReason = Extract<DecisionRecord['alternatives'][number], { feasible: false }>['reason']
export const SWITCH_MARGIN = 0.025
export const MAX_NOISE_MAGNITUDE = 0.008
export const DEFAULT_CONFLICT_THRESHOLD = 0.015
export const FICTIONAL_UTILITY_DISCLAIMER = FICTIONAL_PERSONALITY_DISCLAIMER

export interface UtilityInputs {
  kind: ActionKind
  dimensions: DimensionVector
  progress: number
  information: number
  confidence: number
  congestion: number
  experience: number
  failures: number
  energyCost: number
  durationTicks: number
  draw: number
}
const affinity = {
  explore: 'curiosity', navigate: 'planning', collect: 'resourceEfficiency', inspect: 'learningRate',
  rest: 'selfControl', wait: 'emotionalStability', replan: 'adaptability',
} as const

/** Preserve the V1 utility formula verbatim for replay and Quick Start parity. */
export function scoreAction(actionId: string, i: UtilityInputs): Scored {
  const factors = {
    progress: 0.55 * i.progress,
    personality: 0.1 * i.dimensions[affinity[i.kind]],
    learned: 0.07 * i.experience,
    social: 0 - 0.06 * i.congestion,
    information: 0.18 * i.information,
    cost: 0 - 0.12 * (0.8 * i.energyCost + 0.2 * Math.min(1, i.durationTicks / 30)),
    uncertainty: 0 - 0.10 * (1 - i.confidence),
    repeatedFailure: 0 - 0.18 * Math.min(1, i.failures / 3),
    noise: 0.008 * (2 * i.draw - 1),
  }
  return { actionId, feasible: true, factors, utility: clamp(Object.values(factors).reduce((a, b) => a + b, 0), 0, 1) }
}

export function selectAction(alternatives: DecisionRecord['alternatives'], incumbent: string | null) {
  let best: Scored | undefined
  let previous: Scored | undefined
  for (const option of alternatives) {
    if (!option.feasible) continue
    if (!best || option.utility > best.utility) best = option
    if (option.actionId === incumbent) previous = option
  }
  return previous && best && best.utility - previous.utility <= SWITCH_MARGIN ? previous.actionId : best?.actionId ?? null
}

/** Canonical ten normalized factors used by the extended contextual utility model. */
export const NORMALIZED_FACTOR_KEYS = [
  'progress',
  'personality',
  'interactions',
  'learnedValue',
  'information',
  'socialValue',
  'cost',
  'risk',
  'repeatedFailure',
  'uncertainty',
] as const

export type NormalizedFactorKey = (typeof NORMALIZED_FACTOR_KEYS)[number]
export type NormalizedUtilityFactors = Readonly<Record<NormalizedFactorKey, number>>
export type NormalizedUtilityWeights = Readonly<Record<NormalizedFactorKey, number>>

/**
 * Default fictional weights summing to `1.0`.
 * Combined maximum personality + interaction shift (`0.20 / 1.36 ≈ 0.147`) cannot guarantee
 * an action over strong progress, risk, cost, uncertainty, learned value, or failure evidence.
 */
export const DEFAULT_NORMALIZED_UTILITY_WEIGHTS: NormalizedUtilityWeights = Object.freeze({
  progress: 0.24,
  personality: 0.12,
  interactions: 0.08,
  learnedValue: 0.08,
  information: 0.12,
  socialValue: 0.08,
  cost: 0.08,
  risk: 0.08,
  repeatedFailure: 0.06,
  uncertainty: 0.06,
})

export interface NormalizedUtilityInputs {
  readonly kind: ActionKind
  readonly dimensions: DimensionVector
  readonly progress: number
  readonly information: number
  readonly confidence: number
  readonly congestion?: number
  readonly socialValue?: number
  readonly experience: number
  readonly failures: number
  readonly failureScale?: number
  readonly energyCost: number
  readonly durationTicks: number
  readonly durationScale?: number
  readonly risk?: number
  readonly draw?: number
  readonly context?: DecisionContextSignals
}

export interface ScoreNormalizedOptions {
  readonly weights?: Readonly<Partial<NormalizedUtilityWeights>>
  readonly maxPersonalityEffect?: number
  readonly maxInteractionEffect?: number
  readonly rules?: readonly CompositionalInteractionRule[]
}

export interface NormalizedScoredAction {
  readonly actionId: string
  readonly feasible: true
  readonly utility: number
  readonly normalizedUtility: number
  readonly rawWeightedSum: number
  readonly minPossible: number
  readonly maxPossible: number
  readonly noise: number
  readonly weights: NormalizedUtilityWeights
  readonly normalizedInputs: NormalizedUtilityFactors
  readonly factors: NormalizedUtilityFactors
  readonly personalityDetail: ContextualPersonalityBreakdown
}

export type CandidateEvaluationInput =
  | { readonly feasible: true; readonly actionId: string; readonly inputs: NormalizedUtilityInputs }
  | { readonly feasible: false; readonly actionId: string; readonly reason: RejectionReason; readonly detail?: string }

export interface FactorContributionEntry {
  readonly factor: string
  readonly normalizedInput: number | null
  readonly weight: number | null
  readonly contribution: number
  readonly direction: 'positive' | 'negative' | 'neutral'
  readonly shareOfMagnitude: number
}

export interface DecisionConflict {
  readonly source: 'factor' | 'interaction' | 'contextShift'
  readonly id: string
  readonly positiveLabel: string
  readonly negativeLabel: string
  readonly positiveContribution: number
  readonly negativeContribution: number
  readonly tensionMagnitude: number
  readonly netEffect: number
  readonly summary: string
}

export interface ActionExplanation {
  readonly actionId: string
  readonly rank: number
  readonly feasible: true
  readonly utility: number
  readonly rawWeightedSum: number
  readonly deltaFromSelected: number
  readonly factors: Readonly<Record<string, number>>
  readonly dominantContributions: readonly FactorContributionEntry[]
  readonly dominantPositive: FactorContributionEntry | null
  readonly dominantNegative: FactorContributionEntry | null
  readonly conflicts: readonly DecisionConflict[]
  readonly personalityDetail: ContextualPersonalityBreakdown | null
  readonly summary: string
}

export interface RejectedActionExplanation {
  readonly actionId: string
  readonly feasible: false
  readonly excluded: true
  readonly reason: RejectionReason
  readonly detail: string
}

export interface StructuredDecisionExplanation {
  readonly selectedActionId: string | null
  readonly incumbentActionId: string | null
  readonly keptIncumbentByMargin: boolean
  readonly selectionMargin: number | null
  readonly runnerUpActionId: string | null
  readonly selectionReason: string
  readonly selected: ActionExplanation | null
  readonly alternatives: readonly ActionExplanation[]
  readonly rejected: readonly RejectedActionExplanation[]
  readonly fictionalAssumptionNote: string
}

export interface EvaluateNormalizedDecisionOptions extends ScoreNormalizedOptions {
  readonly incumbent?: string | null
  readonly switchMargin?: number
  readonly conflictThreshold?: number
  readonly maxDominantEntries?: number
}

export interface NormalizedDecisionResult {
  readonly selected: string | null
  readonly scored: readonly NormalizedScoredAction[]
  readonly rejected: readonly RejectedActionExplanation[]
  readonly explanation: StructuredDecisionExplanation
}

export interface ExplainDecisionRecordOptions {
  readonly incumbent?: string | null
  readonly switchMargin?: number
  readonly conflictThreshold?: number
  readonly maxDominantEntries?: number
}

const SIGNED_FACTOR_KEYS = new Set<NormalizedFactorKey>([
  'personality',
  'interactions',
  'learnedValue',
  'socialValue',
])

const NEGATIVE_FACTOR_KEYS = new Set<NormalizedFactorKey>([
  'cost',
  'risk',
  'repeatedFailure',
  'uncertainty',
])

const REJECTION_DETAILS: Readonly<Record<RejectionReason, string>> = Object.freeze({
  precondition: 'Action precondition is not satisfied under current beliefs.',
  cost: 'Action exceeds available energy or cost threshold.',
  cooldown: 'Action is locked by commitment or cooldown.',
  noTarget: 'No valid reachable or in-range target is available.',
})

function lexicalCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** Validate and normalize custom utility weights so all ten weights are finite, non-negative, and sum to `1.0`. */
export function normalizeUtilityWeights(
  overrides?: Readonly<Partial<NormalizedUtilityWeights>>,
): NormalizedUtilityWeights {
  if (!overrides) return DEFAULT_NORMALIZED_UTILITY_WEIGHTS
  const raw = {} as Record<NormalizedFactorKey, number>
  let sum = 0
  for (const key of NORMALIZED_FACTOR_KEYS) {
    const value = overrides[key] ?? DEFAULT_NORMALIZED_UTILITY_WEIGHTS[key]
    const finite = assertFinite(value, `weights.${key}`)
    if (finite < 0) {
      throw new RangeError(`weights.${key} must be non-negative, received ${finite}`)
    }
    raw[key] = finite
    sum += finite
  }
  if (sum <= 0 || !Number.isFinite(sum)) {
    throw new RangeError('Utility weights must have a positive finite sum')
  }
  const normalized = {} as Record<NormalizedFactorKey, number>
  for (const key of NORMALIZED_FACTOR_KEYS) {
    normalized[key] = normalizeZero(raw[key] / sum)
  }
  return Object.freeze(normalized)
}

function factorBounds(weights: NormalizedUtilityWeights): { readonly minPossible: number; readonly maxPossible: number } {
  let minPossible = 0
  let maxPossible = 0
  for (const key of NORMALIZED_FACTOR_KEYS) {
    const w = weights[key]
    if (SIGNED_FACTOR_KEYS.has(key)) {
      minPossible -= w
      maxPossible += w
    } else if (NEGATIVE_FACTOR_KEYS.has(key)) {
      minPossible -= w
    } else {
      maxPossible += w
    }
  }
  return { minPossible: normalizeZero(minPossible), maxPossible: normalizeZero(maxPossible) }
}

/**
 * Score one feasible action with all ten normalized factors:
 * `progress`, `personality`, `interactions`, `learnedValue`, `information`,
 * `socialValue`, `cost`, `risk`, `repeatedFailure`, and `uncertainty`.
 * Output utility is strictly finite and normalized in `[0, 1]` for cross-candidate comparison.
 */
export function scoreActionNormalized(
  actionId: string,
  inputs: NormalizedUtilityInputs,
  options: ScoreNormalizedOptions = {},
): NormalizedScoredAction {
  if (typeof actionId !== 'string' || actionId.trim().length === 0) {
    throw new RangeError('actionId must be a non-empty string')
  }
  const weights = normalizeUtilityWeights(options.weights)
  const { minPossible, maxPossible } = factorBounds(weights)

  const progress = clampUnit(inputs.progress, 'inputs.progress')
  const information = clampUnit(inputs.information, 'inputs.information')
  const confidence = clampUnit(inputs.confidence, 'inputs.confidence')
  const uncertainty = normalizeZero(1 - confidence)
  const congestion = inputs.congestion === undefined ? 0 : clampUnit(inputs.congestion, 'inputs.congestion')
  const socialValue = inputs.socialValue === undefined
    ? normalizeZero(-congestion)
    : clampSigned(inputs.socialValue, 'inputs.socialValue')
  const learnedValue = clampSigned(inputs.experience, 'inputs.experience')
  const energyCost = clampUnit(inputs.energyCost, 'inputs.energyCost')
  const durationScale = inputs.durationScale === undefined
    ? 30
    : assertFinite(inputs.durationScale, 'inputs.durationScale')
  if (durationScale <= 0) {
    throw new RangeError(`inputs.durationScale must be positive, received ${durationScale}`)
  }
  const durationTicks = Math.max(0, assertFinite(inputs.durationTicks, 'inputs.durationTicks'))
  const cost = clampUnit(0.8 * energyCost + 0.2 * Math.min(1, durationTicks / durationScale), 'inputs.cost')

  const risk = inputs.risk === undefined ? 0 : clampUnit(inputs.risk, 'inputs.risk')
  const failureScale = inputs.failureScale === undefined
    ? 3
    : assertFinite(inputs.failureScale, 'inputs.failureScale')
  if (failureScale <= 0) {
    throw new RangeError(`inputs.failureScale must be positive, received ${failureScale}`)
  }
  const failures = Math.max(0, assertFinite(inputs.failures, 'inputs.failures'))
  const repeatedFailure = clampUnit(failures / failureScale, 'inputs.repeatedFailure')
  const draw = inputs.draw === undefined ? 0.5 : clampUnit(inputs.draw, 'inputs.draw')
  const noise = normalizeZero(clamp(MAX_NOISE_MAGNITUDE * (2 * draw - 1), -MAX_NOISE_MAGNITUDE, MAX_NOISE_MAGNITUDE, 'noise'))

  const baseCtx = inputs.context
  const mergedContext: DecisionContextSignals = {
    ...(baseCtx ?? {}),
    risk: baseCtx?.risk ?? risk,
    novelty: baseCtx?.novelty ?? information,
    congestion: baseCtx?.congestion ?? congestion,
    setbackPressure: baseCtx?.setbackPressure ?? repeatedFailure,
    goalProximity: baseCtx?.goalProximity ?? (inputs.kind === 'navigate' || inputs.kind === 'collect' ? progress : 0),
    energyDeficit: baseCtx?.energyDeficit ?? (inputs.kind === 'rest' ? progress : baseCtx?.temporaryState ? 1 - baseCtx.temporaryState.energy : 0),
    uncertainty: baseCtx?.uncertainty ?? uncertainty,
  }

  const personalityDetail = evaluateContextualPersonality({
    kind: inputs.kind,
    dimensions: inputs.dimensions,
    context: mergedContext,
    maxPersonalityEffect: options.maxPersonalityEffect ?? DEFAULT_MAX_PERSONALITY_EFFECT,
    maxInteractionEffect: options.maxInteractionEffect ?? DEFAULT_MAX_INTERACTION_EFFECT,
    ...(options.rules ? { rules: options.rules } : {}),
  })

  const normalizedInputs: NormalizedUtilityFactors = Object.freeze({
    progress,
    personality: personalityDetail.personalityAlignment,
    interactions: personalityDetail.interactionAlignment,
    learnedValue,
    information,
    socialValue,
    cost,
    risk,
    repeatedFailure,
    uncertainty,
  })

  const factors: NormalizedUtilityFactors = Object.freeze({
    progress: normalizeZero(weights.progress * normalizedInputs.progress),
    personality: normalizeZero(weights.personality * normalizedInputs.personality),
    interactions: normalizeZero(weights.interactions * normalizedInputs.interactions),
    learnedValue: normalizeZero(weights.learnedValue * normalizedInputs.learnedValue),
    information: normalizeZero(weights.information * normalizedInputs.information),
    socialValue: normalizeZero(weights.socialValue * normalizedInputs.socialValue),
    cost: normalizeZero(-weights.cost * normalizedInputs.cost),
    risk: normalizeZero(-weights.risk * normalizedInputs.risk),
    repeatedFailure: normalizeZero(-weights.repeatedFailure * normalizedInputs.repeatedFailure),
    uncertainty: normalizeZero(-weights.uncertainty * normalizedInputs.uncertainty),
  })

  let rawWeightedSum = 0
  for (const key of NORMALIZED_FACTOR_KEYS) {
    rawWeightedSum += factors[key]
  }
  rawWeightedSum = normalizeZero(rawWeightedSum)
  const span = maxPossible - minPossible
  const normalizedUtility = span > 0 ? clampUnit((rawWeightedSum - minPossible) / span, 'normalizedUtility') : 0.5
  const utility = clampUnit(normalizedUtility + noise, 'utility')

  return Object.freeze({
    actionId,
    feasible: true,
    utility,
    normalizedUtility,
    rawWeightedSum,
    minPossible,
    maxPossible,
    noise,
    weights,
    normalizedInputs,
    factors,
    personalityDetail,
  })
}

/**
 * Lossy projection from a ten-factor `NormalizedScoredAction` onto the nine-key V1
 * `UtilityFactorsSchema` for backward-compatible inspection consumers.
 */
export function toLegacyUtilityFactors(
  scored: NormalizedScoredAction,
): Scored['factors'] {
  return {
    progress: clampSigned(scored.factors.progress, 'legacy.progress'),
    personality: clampSigned(scored.factors.personality + scored.factors.interactions, 'legacy.personality'),
    learned: clampSigned(scored.factors.learnedValue, 'legacy.learned'),
    social: clampSigned(scored.factors.socialValue, 'legacy.social'),
    information: clampSigned(scored.factors.information, 'legacy.information'),
    cost: clampSigned(scored.factors.cost + scored.factors.risk, 'legacy.cost'),
    uncertainty: clampSigned(scored.factors.uncertainty, 'legacy.uncertainty'),
    repeatedFailure: clampSigned(scored.factors.repeatedFailure, 'legacy.repeatedFailure'),
    noise: clampSigned(scored.noise, 'legacy.noise'),
  }
}

function buildFactorEntries(
  factors: Readonly<Record<string, number>>,
  normalizedInputs: NormalizedUtilityFactors | null,
  weights: NormalizedUtilityWeights | null,
): readonly FactorContributionEntry[] {
  let totalMagnitude = 0
  const rawEntries = Object.entries(factors).map(([factor, contribution]) => {
    const safeContribution = normalizeZero(assertFinite(contribution, `factors.${factor}`))
    totalMagnitude += Math.abs(safeContribution)
    return { factor, contribution: safeContribution }
  })
  const entries: FactorContributionEntry[] = rawEntries.map(({ factor, contribution }) => {
    const key = factor as NormalizedFactorKey
    return Object.freeze({
      factor,
      normalizedInput: normalizedInputs && key in normalizedInputs ? normalizedInputs[key] : null,
      weight: weights && key in weights ? weights[key] : null,
      contribution,
      direction: contribution > 0 ? 'positive' : contribution < 0 ? 'negative' : 'neutral',
      shareOfMagnitude: totalMagnitude > 0 ? normalizeZero(Math.abs(contribution) / totalMagnitude) : 0,
    })
  })
  entries.sort((a, b) => {
    const diff = Math.abs(b.contribution) - Math.abs(a.contribution)
    if (Math.abs(diff) > 1e-12) return diff
    return lexicalCompare(a.factor, b.factor)
  })
  return Object.freeze(entries)
}

function buildConflicts(
  entries: readonly FactorContributionEntry[],
  personalityDetail: ContextualPersonalityBreakdown | null,
  conflictThreshold: number,
): readonly DecisionConflict[] {
  const conflicts: DecisionConflict[] = []

  // Top opposing factor pairs whose magnitudes both meet the reporting threshold.
  const positives = entries
    .filter((entry) => entry.contribution >= conflictThreshold)
    .sort((a, b) => b.contribution - a.contribution || lexicalCompare(a.factor, b.factor))
  const negatives = entries
    .filter((entry) => entry.contribution <= -conflictThreshold)
    .sort((a, b) => a.contribution - b.contribution || lexicalCompare(a.factor, b.factor))
  if (positives.length > 0 && negatives.length > 0) {
    const topPos = positives[0]!
    const topNeg = negatives[0]!
    const tensionMagnitude = Math.min(Math.abs(topPos.contribution), Math.abs(topNeg.contribution))
    conflicts.push(Object.freeze({
      source: 'factor',
      id: `factor:${topPos.factor}-vs-${topNeg.factor}`,
      positiveLabel: topPos.factor,
      negativeLabel: topNeg.factor,
      positiveContribution: topPos.contribution,
      negativeContribution: topNeg.contribution,
      tensionMagnitude: normalizeZero(tensionMagnitude),
      netEffect: normalizeZero(topPos.contribution + topNeg.contribution),
      summary: `${topPos.factor} (+${topPos.contribution.toFixed(3)}) conflicts with ${topNeg.factor} (${topNeg.contribution.toFixed(3)}).`,
    }))
    // Report a second distinct opposing pair when present so personality-vs-risk stays visible even behind progress-vs-cost.
    if (positives.length > 1 && negatives.length > 1) {
      const nextPos = positives[1]!
      const nextNeg = negatives[1]!
      conflicts.push(Object.freeze({
        source: 'factor',
        id: `factor:${nextPos.factor}-vs-${nextNeg.factor}`,
        positiveLabel: nextPos.factor,
        negativeLabel: nextNeg.factor,
        positiveContribution: nextPos.contribution,
        negativeContribution: nextNeg.contribution,
        tensionMagnitude: normalizeZero(Math.min(Math.abs(nextPos.contribution), Math.abs(nextNeg.contribution))),
        netEffect: normalizeZero(nextPos.contribution + nextNeg.contribution),
        summary: `${nextPos.factor} (+${nextPos.contribution.toFixed(3)}) conflicts with ${nextNeg.factor} (${nextNeg.contribution.toFixed(3)}).`,
      }))
    }
  }

  if (personalityDetail) {
    for (const conflict of personalityDetail.conflicts) {
      conflicts.push(Object.freeze({
        source: 'interaction',
        id: `interaction:${conflict.ruleId}`,
        positiveLabel: conflict.dimensions[0],
        negativeLabel: conflict.dimensions[1],
        positiveContribution: 0,
        negativeContribution: conflict.contribution,
        tensionMagnitude: normalizeZero(Math.abs(conflict.contribution)),
        netEffect: conflict.contribution,
        summary: conflict.summary,
      }))
    }
    for (const shift of personalityDetail.contextShiftConflicts) {
      conflicts.push(Object.freeze({
        source: 'contextShift',
        id: `contextShift:${shift.dimension}`,
        positiveLabel: shift.contextDelta > 0 ? 'context' : 'baseTrait',
        negativeLabel: shift.contextDelta < 0 ? 'context' : 'baseTrait',
        positiveContribution: shift.contextDelta > 0 ? shift.contextDelta : shift.baseValue,
        negativeContribution: shift.contextDelta < 0 ? shift.contextDelta : shift.baseValue,
        tensionMagnitude: normalizeZero(Math.min(Math.abs(shift.baseValue), Math.abs(shift.contextDelta))),
        netEffect: shift.effectiveValue,
        summary: shift.summary,
      }))
    }
  }

  return Object.freeze(conflicts)
}

function summarizeAction(
  actionId: string,
  utility: number,
  dominantPositive: FactorContributionEntry | null,
  dominantNegative: FactorContributionEntry | null,
  conflicts: readonly DecisionConflict[],
): string {
  const posText = dominantPositive ? `driven by ${dominantPositive.factor} (+${dominantPositive.contribution.toFixed(3)})` : 'with no positive drivers'
  const negText = dominantNegative ? `offset by ${dominantNegative.factor} (${dominantNegative.contribution.toFixed(3)})` : 'with no negative offsets'
  const conflictText = conflicts.length > 0 ? ` (${conflicts.length} conflict${conflicts.length === 1 ? '' : 's'})` : ''
  return `${actionId} scored ${utility.toFixed(3)}, ${posText}, ${negText}${conflictText}.`
}

function buildActionExplanation(
  actionId: string,
  rank: number,
  utility: number,
  rawWeightedSum: number,
  selectedUtility: number,
  factors: Readonly<Record<string, number>>,
  normalizedInputs: NormalizedUtilityFactors | null,
  weights: NormalizedUtilityWeights | null,
  personalityDetail: ContextualPersonalityBreakdown | null,
  conflictThreshold: number,
  maxDominantEntries: number,
): ActionExplanation {
  const allEntries = buildFactorEntries(factors, normalizedInputs, weights)
  const dominantPositive = allEntries.find((entry) => entry.contribution > 0) ?? null
  const dominantNegative = allEntries.find((entry) => entry.contribution < 0) ?? null
  const dominantContributions = Object.freeze(allEntries.slice(0, maxDominantEntries))
  const conflicts = buildConflicts(allEntries, personalityDetail, conflictThreshold)
  const deltaFromSelected = normalizeZero(utility - selectedUtility)

  return Object.freeze({
    actionId,
    rank,
    feasible: true,
    utility,
    rawWeightedSum,
    deltaFromSelected,
    factors: Object.freeze({ ...factors }),
    dominantContributions,
    dominantPositive,
    dominantNegative,
    conflicts,
    personalityDetail,
    summary: summarizeAction(actionId, utility, dominantPositive, dominantNegative, conflicts),
  })
}

interface RankableCandidate {
  readonly actionId: string
  readonly utility: number
  readonly rawWeightedSum: number
  readonly factors: Readonly<Record<string, number>>
  readonly normalizedInputs: NormalizedUtilityFactors | null
  readonly weights: NormalizedUtilityWeights | null
  readonly personalityDetail: ContextualPersonalityBreakdown | null
}

function assembleExplanation(
  ranked: readonly RankableCandidate[],
  rejected: readonly RejectedActionExplanation[],
  selectedActionId: string | null,
  incumbentActionId: string | null,
  keptIncumbentByMargin: boolean,
  switchMargin: number,
  conflictThreshold: number,
  maxDominantEntries: number,
): StructuredDecisionExplanation {
  const selectedCandidate = selectedActionId === null
    ? undefined
    : ranked.find((item) => item.actionId === selectedActionId)
  const selectedUtility = selectedCandidate?.utility ?? 0

  const explained = ranked.map((item, idx) => buildActionExplanation(
    item.actionId,
    idx + 1,
    item.utility,
    item.rawWeightedSum,
    selectedUtility,
    item.factors,
    item.normalizedInputs,
    item.weights,
    item.personalityDetail,
    conflictThreshold,
    maxDominantEntries,
  ))

  const selected = selectedActionId === null
    ? null
    : explained.find((entry) => entry.actionId === selectedActionId) ?? null
  const alternatives = Object.freeze(explained.filter((entry) => entry.actionId !== selectedActionId))
  const runnerUp = alternatives[0] ?? null
  const selectionMargin = selected && runnerUp ? normalizeZero(selected.utility - runnerUp.utility) : null

  let selectionReason: string
  if (!selected) {
    selectionReason = rejected.length > 0
      ? `No feasible action available; ${rejected.length} illegal action${rejected.length === 1 ? ' was' : 's were'} excluded.`
      : 'No candidate actions were provided.'
  } else if (keptIncumbentByMargin && runnerUp) {
    selectionReason = `Retained feasible incumbent ${selected.actionId} (utility ${selected.utility.toFixed(3)}) within switch margin ${switchMargin.toFixed(3)} of ${runnerUp.actionId} (${runnerUp.utility.toFixed(3)}).`
  } else if (runnerUp && selectionMargin !== null) {
    const driver = selected.dominantPositive ? ` led by ${selected.dominantPositive.factor}` : ''
    selectionReason = `Selected ${selected.actionId} (${selected.utility.toFixed(3)}) over ${runnerUp.actionId} (${runnerUp.utility.toFixed(3)}) by ${selectionMargin.toFixed(3)}${driver}.`
  } else {
    selectionReason = `Selected sole feasible action ${selected.actionId} (${selected.utility.toFixed(3)}).`
  }

  return Object.freeze({
    selectedActionId,
    incumbentActionId,
    keptIncumbentByMargin,
    selectionMargin,
    runnerUpActionId: runnerUp?.actionId ?? null,
    selectionReason,
    selected,
    alternatives,
    rejected: Object.freeze(rejected),
    fictionalAssumptionNote: FICTIONAL_UTILITY_DISCLAIMER,
  })
}

function chooseRankedAction(
  ranked: readonly RankableCandidate[],
  incumbent: string | null,
  switchMargin: number,
): { readonly selected: string | null; readonly keptIncumbentByMargin: boolean } {
  const best = ranked[0]
  if (!best) return { selected: null, keptIncumbentByMargin: false }
  if (incumbent !== null) {
    const previous = ranked.find((item) => item.actionId === incumbent)
    if (previous && previous.actionId !== best.actionId && best.utility - previous.utility <= switchMargin) {
      return { selected: previous.actionId, keptIncumbentByMargin: true }
    }
  }
  return { selected: best.actionId, keptIncumbentByMargin: false }
}

/**
 * Evaluate all candidate actions using the normalized ten-factor contextual & compositional utility
 * model. Illegal/infeasible candidates are strictly excluded from scoring and selection, ties break
 * lexically, and a structured explanation covers the selection, ranked alternatives, conflicts, and
 * excluded actions.
 */
export function evaluateNormalizedDecision(
  candidates: readonly CandidateEvaluationInput[],
  options: EvaluateNormalizedDecisionOptions = {},
): NormalizedDecisionResult {
  const switchMargin = options.switchMargin === undefined ? SWITCH_MARGIN : assertFinite(options.switchMargin, 'switchMargin')
  if (switchMargin < 0 || switchMargin > 1) {
    throw new RangeError(`switchMargin must be within [0, 1], received ${switchMargin}`)
  }
  const conflictThreshold = options.conflictThreshold === undefined
    ? DEFAULT_CONFLICT_THRESHOLD
    : assertFinite(options.conflictThreshold, 'conflictThreshold')
  if (conflictThreshold < 0 || conflictThreshold > 1) {
    throw new RangeError(`conflictThreshold must be within [0, 1], received ${conflictThreshold}`)
  }
  const maxDominantEntries = options.maxDominantEntries ?? 4
  if (!Number.isInteger(maxDominantEntries) || maxDominantEntries < 1 || maxDominantEntries > NORMALIZED_FACTOR_KEYS.length) {
    throw new RangeError(`maxDominantEntries must be an integer within [1, ${NORMALIZED_FACTOR_KEYS.length}]`)
  }
  const incumbent = options.incumbent ?? null
  const seen = new Set<string>()
  const scored: NormalizedScoredAction[] = []
  const rejected: RejectedActionExplanation[] = []

  for (const candidate of candidates) {
    if (seen.has(candidate.actionId)) {
      throw new Error(`Duplicate candidate action ID: ${candidate.actionId}`)
    }
    seen.add(candidate.actionId)
    if (!candidate.feasible) {
      rejected.push(Object.freeze({
        actionId: candidate.actionId,
        feasible: false,
        excluded: true,
        reason: candidate.reason,
        detail: candidate.detail ?? REJECTION_DETAILS[candidate.reason],
      }))
      continue
    }
    scored.push(scoreActionNormalized(candidate.actionId, candidate.inputs, options))
  }

  scored.sort((a, b) => {
    if (b.utility !== a.utility) return b.utility - a.utility
    return lexicalCompare(a.actionId, b.actionId)
  })
  rejected.sort((a, b) => lexicalCompare(a.actionId, b.actionId))

  const ranked: RankableCandidate[] = scored.map((entry) => ({
    actionId: entry.actionId,
    utility: entry.utility,
    rawWeightedSum: entry.rawWeightedSum,
    factors: entry.factors,
    normalizedInputs: entry.normalizedInputs,
    weights: entry.weights,
    personalityDetail: entry.personalityDetail,
  }))

  const { selected, keptIncumbentByMargin } = chooseRankedAction(ranked, incumbent, switchMargin)
  const explanation = assembleExplanation(
    ranked,
    rejected,
    selected,
    incumbent,
    keptIncumbentByMargin,
    switchMargin,
    conflictThreshold,
    maxDominantEntries,
  )

  return Object.freeze({
    selected,
    scored: Object.freeze(scored),
    rejected: Object.freeze(rejected),
    explanation,
  })
}

/** Build a structured explanation directly from an existing V1 `DecisionRecord`. */
export function explainDecisionRecord(
  record: DecisionRecord,
  options: ExplainDecisionRecordOptions = {},
): StructuredDecisionExplanation {
  const switchMargin = options.switchMargin === undefined ? SWITCH_MARGIN : assertFinite(options.switchMargin, 'switchMargin')
  if (switchMargin < 0 || switchMargin > 1) {
    throw new RangeError(`switchMargin must be within [0, 1], received ${switchMargin}`)
  }
  const conflictThreshold = options.conflictThreshold === undefined
    ? DEFAULT_CONFLICT_THRESHOLD
    : assertFinite(options.conflictThreshold, 'conflictThreshold')
  if (conflictThreshold < 0 || conflictThreshold > 1) {
    throw new RangeError(`conflictThreshold must be within [0, 1], received ${conflictThreshold}`)
  }
  const maxDominantEntries = options.maxDominantEntries ?? 4
  if (!Number.isInteger(maxDominantEntries) || maxDominantEntries < 1 || maxDominantEntries > 9) {
    throw new RangeError('maxDominantEntries must be an integer within [1, 9]')
  }

  const seen = new Set<string>()
  const ranked: RankableCandidate[] = []
  const rejected: RejectedActionExplanation[] = []

  for (const option of record.alternatives) {
    if (seen.has(option.actionId)) {
      throw new Error(`Duplicate candidate action ID in decision record: ${option.actionId}`)
    }
    seen.add(option.actionId)
    if (!option.feasible) {
      rejected.push(Object.freeze({
        actionId: option.actionId,
        feasible: false,
        excluded: true,
        reason: option.reason,
        detail: REJECTION_DETAILS[option.reason],
      }))
      continue
    }
    const utility = assertFinite(option.utility, `alternatives.${option.actionId}.utility`)
    let rawWeightedSum = 0
    for (const value of Object.values(option.factors)) {
      rawWeightedSum += assertFinite(value, `alternatives.${option.actionId}.factors`)
    }
    ranked.push({
      actionId: option.actionId,
      utility,
      rawWeightedSum: normalizeZero(rawWeightedSum),
      factors: option.factors,
      normalizedInputs: null,
      weights: null,
      personalityDetail: null,
    })
  }

  ranked.sort((a, b) => {
    if (b.utility !== a.utility) return b.utility - a.utility
    return lexicalCompare(a.actionId, b.actionId)
  })
  rejected.sort((a, b) => lexicalCompare(a.actionId, b.actionId))

  if (record.selected !== null && !ranked.some((item) => item.actionId === record.selected)) {
    throw new RangeError(`Decision record selected illegal or missing action: ${record.selected}`)
  }
  const incumbent = options.incumbent ?? null
  const best = ranked[0]
  const keptIncumbentByMargin = Boolean(
    record.selected !== null &&
    incumbent !== null &&
    record.selected === incumbent &&
    best &&
    best.actionId !== incumbent &&
    best.utility - (ranked.find((item) => item.actionId === incumbent)?.utility ?? best.utility) <= switchMargin,
  )

  return assembleExplanation(
    ranked,
    rejected,
    record.selected,
    incumbent,
    keptIncumbentByMargin,
    switchMargin,
    conflictThreshold,
    maxDominantEntries,
  )
}
