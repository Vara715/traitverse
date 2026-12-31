import { ContentIdSchema, LIMITS } from '@traitverse/schema/index'
import { canonicalizeContextKey } from '../memory/episodic/store'
import {
  DEFAULT_CAPABILITY_VALUE,
  assertFinite,
  assertUnit,
  clamp,
  clampSigned,
  clampUnit,
  normalizeZero,
} from '../personality/state'
import {
  buildStrategyKey,
  compareProblemSignatures,
  evaluateReconsideration,
  suggestTransferredStrategies,
  extractProblemSignature,
  inferStrategyActionFamily,
} from './strategy-memory'
import type { StrategyReconsiderationDecision, StrategyTransferSuggestions } from './strategy-memory'
import { LEARNING_LIMITS } from './types'
import type {
  ActionAggregateStats,
  ActionContextFeatures,
  ActionContextStats,
  ActionStatsConfig,
  ActionStatsSnapshot,
  ActionStatsState,
  ActionUpdateInput,
  ActionUpdateResult,
  ActionValueEstimate,
  AgentLearningState,
  AlphaSchedule,
  ContextFailurePressure,
  ContextualActionValueEstimate,
  ContextualEstimateOptions,
} from './types'

const ALPHA_SCHEDULES = new Set<string>(['hybrid', 'constant', 'sampleAverage'])
const KEY_SEP = '::'

function byLexical(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function assertTick(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0 || value > LIMITS.tick) {
    throw new RangeError(`${label} must be an integer within [0, ${LIMITS.tick}], received ${String(value)}`)
  }
  return value
}

function compositeKey(actionId: string, contextKey: string): string {
  return `${actionId}${KEY_SEP}${contextKey}`
}

export function buildActionContextKey(features: ActionContextFeatures): string {
  const actionId = ContentIdSchema.parse(features.actionId)
  const parts: string[] = [actionId]
  if (features.targetKind) parts.push(`target:${features.targetKind.trim().toLowerCase()}`)
  if (features.energyBucket) parts.push(`energy:${features.energyBucket}`)
  if (features.crowded !== undefined) parts.push(`crowded:${features.crowded ? '1' : '0'}`)
  if (features.stuck !== undefined) parts.push(`stuck:${features.stuck ? '1' : '0'}`)
  if (features.mode) parts.push(`mode:${features.mode.trim().toLowerCase()}`)
  return canonicalizeContextKey(parts.join('|'))
}

export function defaultActionStatsConfig(overrides?: Partial<ActionStatsConfig>): ActionStatsConfig {
  const maxActionContexts = overrides?.maxActionContexts ?? 128
  if (!Number.isInteger(maxActionContexts) || maxActionContexts < 1 || maxActionContexts > LEARNING_LIMITS.hardMaxActionContexts) {
    throw new RangeError(
      `actionStats.maxActionContexts must be an integer within [1, ${LEARNING_LIMITS.hardMaxActionContexts}]`,
    )
  }
  const rewardMin = assertFinite(overrides?.rewardMin ?? -1, 'actionStats.rewardMin')
  const rewardMax = assertFinite(overrides?.rewardMax ?? 1, 'actionStats.rewardMax')
  if (rewardMin >= rewardMax || rewardMin < -10 || rewardMax > 10) {
    throw new RangeError('actionStats reward bounds must satisfy -10 <= rewardMin < rewardMax <= 10')
  }
  const priorValue = clamp(
    assertFinite(overrides?.priorValue ?? 0, 'actionStats.priorValue'),
    rewardMin,
    rewardMax,
    'actionStats.priorValue',
  )
  const alphaMin = assertUnit(overrides?.alphaMin ?? 0.02, 'actionStats.alphaMin')
  const alphaMax = assertUnit(overrides?.alphaMax ?? 0.35, 'actionStats.alphaMax')
  if (alphaMin <= 0 || alphaMin > alphaMax) {
    throw new RangeError('actionStats alpha bounds must satisfy 0 < alphaMin <= alphaMax <= 1')
  }
  const baseAlpha = clamp(
    assertFinite(overrides?.baseAlpha ?? 0.2, 'actionStats.baseAlpha'),
    alphaMin,
    alphaMax,
    'actionStats.baseAlpha',
  )
  const alphaScheduleRaw = overrides?.alphaSchedule ?? 'hybrid'
  if (!ALPHA_SCHEDULES.has(alphaScheduleRaw)) {
    throw new RangeError(`Invalid actionStats.alphaSchedule: ${alphaScheduleRaw}`)
  }
  const alphaSchedule = alphaScheduleRaw as AlphaSchedule
  const alphaDecay = assertFinite(overrides?.alphaDecay ?? 0.05, 'actionStats.alphaDecay')
  if (alphaDecay < 0 || alphaDecay > 10) {
    throw new RangeError('actionStats.alphaDecay must be within [0, 10]')
  }
  const learningRateDimensionFactor = assertFinite(
    overrides?.learningRateDimensionFactor ?? 0.25,
    'actionStats.learningRateDimensionFactor',
  )
  if (learningRateDimensionFactor < 0 || learningRateDimensionFactor > 0.5) {
    throw new RangeError('actionStats.learningRateDimensionFactor must be within [0, 0.5]')
  }
  const maxStepDelta = assertFinite(overrides?.maxStepDelta ?? 0.35, 'actionStats.maxStepDelta')
  if (maxStepDelta <= 0 || maxStepDelta > rewardMax - rewardMin) {
    throw new RangeError('actionStats.maxStepDelta must be within (0, rewardMax - rewardMin]')
  }
  const uncertaintyPriorCount = assertFinite(
    overrides?.uncertaintyPriorCount ?? 3,
    'actionStats.uncertaintyPriorCount',
  )
  if (uncertaintyPriorCount <= 0 || uncertaintyPriorCount > 100) {
    throw new RangeError('actionStats.uncertaintyPriorCount must be within (0, 100]')
  }
  const uncertaintyVarianceWeight = assertUnit(
    overrides?.uncertaintyVarianceWeight ?? 0.35,
    'actionStats.uncertaintyVarianceWeight',
  )
  const uncertaintyStalenessWeight = assertUnit(
    overrides?.uncertaintyStalenessWeight ?? 0.3,
    'actionStats.uncertaintyStalenessWeight',
  )
  const stalenessHalfLifeTicks = assertFinite(
    overrides?.stalenessHalfLifeTicks ?? 300,
    'actionStats.stalenessHalfLifeTicks',
  )
  if (stalenessHalfLifeTicks <= 0) {
    throw new RangeError('actionStats.stalenessHalfLifeTicks must be > 0')
  }
  const minUncertainty = assertUnit(overrides?.minUncertainty ?? 0.05, 'actionStats.minUncertainty')

  return Object.freeze({
    maxActionContexts,
    ...(overrides?.retention === undefined ? {} : { retention: assertUnit(overrides.retention, 'actionStats.retention') }),
    rewardMin,
    rewardMax,
    priorValue,
    baseAlpha,
    alphaMin,
    alphaMax,
    alphaSchedule,
    alphaDecay,
    learningRateDimensionFactor,
    maxStepDelta,
    uncertaintyPriorCount,
    uncertaintyVarianceWeight,
    uncertaintyStalenessWeight,
    stalenessHalfLifeTicks,
    minUncertainty,
  })
}

export function createActionStatsState(overrides?: Partial<ActionStatsConfig>): ActionStatsState {
  return {
    config: defaultActionStatsConfig(overrides),
    contexts: new Map(),
    evictedContexts: 0,
    totalUpdates: 0,
    lastUpdateTick: 0,
  }
}

/**
 * Compute bounded uncertainty in `[minUncertainty, 1]` from sample count,
 * Welford reward variance, and elapsed staleness ticks.
 * - Unseen contexts (`count === 0`) always have uncertainty `1`.
 * - Strictly decreases with consistent repeated samples.
 * - Increases with contradictory/high-variance rewards and elapsed staleness.
 */
export function computeActionUncertainty(
  count: number,
  variance: number,
  elapsedTicks: number,
  config: ActionStatsConfig,
): number {
  if (count <= 0) return 1
  const countUncertainty = config.uncertaintyPriorCount / (config.uncertaintyPriorCount + count)
  const halfSpan = (config.rewardMax - config.rewardMin) * 0.5
  const maxVariance = halfSpan * halfSpan
  const normalizedVariance = count > 1 && maxVariance > 0
    ? clampUnit(variance / maxVariance, 'actionStats.normalizedVariance')
    : 0
  const baseUncertainty = clampUnit(
    countUncertainty + config.uncertaintyVarianceWeight * (1 - countUncertainty) * normalizedVariance,
    'actionStats.baseUncertainty',
  )
  const dt = Math.max(0, elapsedTicks)
  const staleness = dt > 0 ? 1 - Math.pow(0.5, dt / config.stalenessHalfLifeTicks) : 0
  const combined = baseUncertainty + (1 - baseUncertainty) * config.uncertaintyStalenessWeight * staleness
  return clamp(combined, config.minUncertainty, 1, 'actionStats.uncertainty')
}

export function computeEffectiveAlpha(
  previousCount: number,
  config: ActionStatsConfig,
  learningRateDimension = 0,
  learningCapacity = DEFAULT_CAPABILITY_VALUE,
): number {
  const dim = clampSigned(learningRateDimension, 'learningRateDimension')
  const cap = assertUnit(learningCapacity, 'learningCapacity')
  const dimMultiplier = 1 + config.learningRateDimensionFactor * dim
  const capMultiplier = 0.5 + cap
  let rawAlpha: number
  if (config.alphaSchedule === 'sampleAverage') {
    rawAlpha = (1 / (previousCount + 1)) * dimMultiplier * capMultiplier
  } else if (config.alphaSchedule === 'constant') {
    rawAlpha = config.baseAlpha * dimMultiplier * capMultiplier
  } else {
    rawAlpha = (config.baseAlpha * dimMultiplier * capMultiplier) / (1 + previousCount * config.alphaDecay)
  }
  return clamp(rawAlpha, config.alphaMin, config.alphaMax, 'actionStats.effectiveAlpha')
}

function selectContextEvictionKey(contexts: ReadonlyMap<string, ActionContextStats>): string | null {
  let worstKey: string | null = null
  let worst: ActionContextStats | null = null
  for (const [key, entry] of contexts.entries()) {
    if (
      !worst ||
      entry.count < worst.count ||
      (entry.count === worst.count && entry.lastTick < worst.lastTick) ||
      (entry.count === worst.count && entry.lastTick === worst.lastTick && byLexical(key, worstKey!) < 0)
    ) {
      worstKey = key
      worst = entry
    }
  }
  return worstKey
}

/**
 * Apply the incremental reward update:
 *   Q_{n+1}(a, c) = clamp(Q_n(a, c) + clamp(alpha_eff * (r_n - Q_n(a, c)), -maxStep, +maxStep), rewardMin, rewardMax)
 * alongside Welford variance tracking and bounded uncertainty quantification.
 */
export function updateActionContextStats(
  state: ActionStatsState,
  input: ActionUpdateInput,
): ActionUpdateResult {
  const { config } = state
  const tick = assertTick(input.tick, 'actionUpdate.tick')
  const actionId = ContentIdSchema.parse(input.actionId)
  const contextKey = canonicalizeContextKey(input.contextKey)
  const key = compositeKey(actionId, contextKey)

  const rawReward = assertFinite(input.reward, 'actionUpdate.reward')
  const clampedReward = clamp(rawReward, config.rewardMin, config.rewardMax, 'actionUpdate.reward')
  const rewardClamped = clampedReward !== rawReward

  const existing = state.contexts.get(key)
  let evictedKey: string | null = null
  if (!existing && state.contexts.size >= config.maxActionContexts) {
    evictedKey = selectContextEvictionKey(state.contexts)
    if (evictedKey !== null) {
      state.contexts.delete(evictedKey)
      state.evictedContexts += 1
    }
  }

  const prevCount = existing?.count ?? 0
  // Discount the previous estimate only when fresh evidence arrives in this context.
  const previousValue = existing ? existing.estimatedValue * (config.retention ?? 1) : config.priorValue
  const previousUncertainty = existing
    ? computeActionUncertainty(existing.count, existing.variance, Math.max(0, tick - existing.lastTick), config)
    : 1

  const alphaApplied = computeEffectiveAlpha(
    prevCount,
    config,
    input.learningRateDimension ?? 0,
    input.learningCapacity ?? DEFAULT_CAPABILITY_VALUE,
  )
  const tdError = normalizeZero(clampedReward - previousValue)
  const rawDelta = alphaApplied * tdError
  const delta = clamp(rawDelta, -config.maxStepDelta, config.maxStepDelta, 'actionUpdate.delta')
  const deltaClamped = delta !== normalizeZero(rawDelta)
  const nextValue = clamp(
    normalizeZero(previousValue + delta),
    config.rewardMin,
    config.rewardMax,
    'actionUpdate.nextValue',
  )

  // Welford's online algorithm for mean and variance over bounded rewards.
  const nextCount = prevCount + 1
  const prevMean = existing?.meanReward ?? 0
  const meanDelta = clampedReward - prevMean
  const meanReward = normalizeZero(prevMean + meanDelta / nextCount)
  const meanDelta2 = clampedReward - meanReward
  const m2 = Math.max(0, normalizeZero((existing?.m2 ?? 0) + meanDelta * meanDelta2))
  const variance = nextCount > 1 ? normalizeZero(m2 / (nextCount - 1)) : 0
  const uncertainty = computeActionUncertainty(nextCount, variance, 0, config)

  const stats: ActionContextStats = Object.freeze({
    actionId,
    contextKey,
    count: nextCount,
    successCount: (existing?.successCount ?? 0) + (input.outcome === 'success' ? 1 : 0),
    failureCount: (existing?.failureCount ?? 0) + (input.outcome === 'failure' ? 1 : 0),
    partialCount: (existing?.partialCount ?? 0) + (input.outcome === 'partial' ? 1 : 0),
    neutralCount: (existing?.neutralCount ?? 0) + (input.outcome === 'neutral' ? 1 : 0),
    estimatedValue: nextValue,
    meanReward,
    m2,
    variance,
    uncertainty,
    lastReward: clampedReward,
    lastAlpha: alphaApplied,
    firstTick: existing ? Math.min(existing.firstTick, tick) : tick,
    lastTick: existing ? Math.max(existing.lastTick, tick) : tick,
    lastEpisodeId: input.episodeId ?? existing?.lastEpisodeId ?? null,
  })

  state.contexts.set(key, stats)
  state.totalUpdates += 1
  if (tick > state.lastUpdateTick) state.lastUpdateTick = tick

  return Object.freeze({
    stats,
    previousValue,
    nextValue,
    rawReward,
    clampedReward,
    rewardClamped,
    tdError,
    alphaApplied,
    delta,
    deltaClamped,
    previousUncertainty,
    nextUncertainty: uncertainty,
    evictedKey,
  })
}

export function getActionAggregateStats(
  state: ActionStatsState,
  actionId: string,
  currentTick = state.lastUpdateTick,
): ActionAggregateStats | null {
  const safeTick = assertTick(currentTick, 'currentTick')
  let contextCount = 0
  let totalCount = 0
  let successCount = 0
  let failureCount = 0
  let weightedValue = 0
  let weightedMean = 0
  let weightedUncertainty = 0
  let lastTick = 0

  for (const entry of state.contexts.values()) {
    if (entry.actionId !== actionId) continue
    contextCount += 1
    totalCount += entry.count
    successCount += entry.successCount
    failureCount += entry.failureCount
    weightedValue += entry.estimatedValue * entry.count
    weightedMean += entry.meanReward * entry.count
    const entryUncertainty = computeActionUncertainty(
      entry.count,
      entry.variance,
      Math.max(0, safeTick - entry.lastTick),
      state.config,
    )
    weightedUncertainty += entryUncertainty * entry.count
    if (entry.lastTick > lastTick) lastTick = entry.lastTick
  }

  if (totalCount === 0) return null
  return Object.freeze({
    actionId,
    contextCount,
    totalCount,
    successCount,
    failureCount,
    estimatedValue: clamp(
      normalizeZero(weightedValue / totalCount),
      state.config.rewardMin,
      state.config.rewardMax,
      'actionAggregate.estimatedValue',
    ),
    meanReward: clamp(
      normalizeZero(weightedMean / totalCount),
      state.config.rewardMin,
      state.config.rewardMax,
      'actionAggregate.meanReward',
    ),
    uncertainty: clampUnit(normalizeZero(weightedUncertainty / totalCount), 'actionAggregate.uncertainty'),
    lastTick,
  })
}

export function getActionValueEstimate(
  state: ActionStatsState,
  actionId: string,
  contextKey?: string,
  currentTick = state.lastUpdateTick,
): ActionValueEstimate {
  const safeTick = assertTick(currentTick, 'currentTick')
  // Both social and ordinary adaptive scoring supply a context. Preserve
  // the context-free heuristic and the independent raw statistics API.
  if (contextKey !== undefined && state.strategyMemory) {
    return getActionRecommendation(
      { actionStats: state, strategyMemory: state.strategyMemory, lastUpdateTick: safeTick },
      { actionId, contextKey, tick: safeTick },
    ).decision
  }
  if (contextKey !== undefined) {
    const normalizedContext = canonicalizeContextKey(contextKey)
    const entry = state.contexts.get(compositeKey(actionId, normalizedContext))
    if (entry) {
      const uncertainty = computeActionUncertainty(
        entry.count,
        entry.variance,
        Math.max(0, safeTick - entry.lastTick),
        state.config,
      )
      return Object.freeze({
        actionId,
        contextKey: normalizedContext,
        value: entry.estimatedValue,
        uncertainty,
        confidence: normalizeZero(1 - uncertainty),
        count: entry.count,
        source: 'context',
      })
    }
  }
  const aggregate = getActionAggregateStats(state, actionId, safeTick)
  if (aggregate) {
    return Object.freeze({
      actionId,
      contextKey: null,
      value: aggregate.estimatedValue,
      uncertainty: aggregate.uncertainty,
      confidence: normalizeZero(1 - aggregate.uncertainty),
      count: aggregate.totalCount,
      source: 'actionAggregate',
    })
  }
  return Object.freeze({
    actionId,
    contextKey: contextKey !== undefined ? canonicalizeContextKey(contextKey) : null,
    value: state.config.priorValue,
    uncertainty: 1,
    confidence: 0,
    count: 0,
    source: 'prior',
  })
}

/**
 * Compute structural similarity in `[0, 1]` between two contextual action keys
 * so opposite contexts (e.g. `clear` vs `blocked`) do not bleed together while
 * related contexts (e.g. `target:puzzle|energy:high` vs `target:puzzle|energy:medium`)
 * can share experience cleanly.
 */
export function computeContextSimilarity(
  actionIdA: string,
  contextKeyA: string,
  actionIdB: string,
  contextKeyB: string,
): number {
  const sigA = extractProblemSignature({ actionId: actionIdA, contextKey: contextKeyA })
  const sigB = extractProblemSignature({ actionId: actionIdB, contextKey: contextKeyB })
  return compareProblemSignatures(sigA, sigB).similarity
}

/**
 * Enhanced contextual action value lookup supporting:
 * 1. Exact `(actionId, contextKey)` match (blended with related contexts when count < `blendThreshold`).
 * 2. Similarity-weighted transfer from related contexts of the same action (`source: 'similarContext'`).
 * 3. Attenuated cross-action transfer within the same action family (`source: 'familyTransfer'`).
 * 4. Count-weighted action aggregate (`source: 'actionAggregate'`).
 * 5. Unseen prior (`source: 'prior'`).
 */
export function getContextualActionValueEstimate(
  state: ActionStatsState,
  actionId: string,
  contextKey?: string,
  currentTick = state.lastUpdateTick,
  options?: ContextualEstimateOptions,
): ContextualActionValueEstimate {
  const safeTick = assertTick(currentTick, 'currentTick')
  const normalizedContext = contextKey !== undefined ? canonicalizeContextKey(contextKey) : null
  const actionFamily = inferStrategyActionFamily(actionId)
  const minSimilarity = clampUnit(options?.minSimilarity ?? 0.4, 'contextualEstimate.minSimilarity')
  const transferDiscount = clampUnit(options?.transferDiscount ?? 0.65, 'contextualEstimate.transferDiscount')
  const familyTransferDiscount = clampUnit(
    options?.familyTransferDiscount ?? 0.45,
    'contextualEstimate.familyTransferDiscount',
  )
  const blendThreshold = Math.max(1, Math.floor(options?.blendThreshold ?? 3))
  const maxCandidates = Math.max(1, Math.min(64, Math.floor(options?.maxCandidates ?? 8)))

  const targetSig = normalizedContext !== null
    ? extractProblemSignature({ actionId, contextKey: normalizedContext })
    : null
  const exact = normalizedContext !== null
    ? state.contexts.get(compositeKey(actionId, normalizedContext))
    : undefined

  // Gather related contexts for transfer/blending without mutating state.
  const sameActionMatches: { entry: ActionContextStats; similarity: number; confidence: number; weight: number }[] = []
  const familyMatches: { entry: ActionContextStats; similarity: number; confidence: number; weight: number }[] = []

  if (targetSig !== null && (!exact || exact.count < blendThreshold)) {
    const entries = [...state.contexts.entries()].sort(([a], [b]) => byLexical(a, b))
    for (const [, entry] of entries) {
      if (entry.actionId === actionId && entry.contextKey === normalizedContext) continue
      const entrySig = extractProblemSignature({ actionId: entry.actionId, contextKey: entry.contextKey })
      const { similarity } = compareProblemSignatures(targetSig, entrySig)
      if (similarity <= 0 || similarity < minSimilarity) continue
      const uncertainty = computeActionUncertainty(
        entry.count,
        entry.variance,
        Math.max(0, safeTick - entry.lastTick),
        state.config,
      )
      const confidence = normalizeZero(1 - uncertainty)
      const weight = similarity * confidence * Math.sqrt(entry.count)
      if (weight <= 0) continue
      if (entry.actionId === actionId) {
        sameActionMatches.push({ entry, similarity, confidence, weight })
      } else if (entrySig.actionFamily === actionFamily) {
        familyMatches.push({ entry, similarity, confidence, weight })
      }
    }
    sameActionMatches.sort((a, b) => b.weight - a.weight || byLexical(a.entry.contextKey, b.entry.contextKey))
    familyMatches.sort((a, b) => b.weight - a.weight || byLexical(a.entry.actionId, b.entry.actionId))
  }

  const aggregateMatches = (
    matches: readonly { entry: ActionContextStats; similarity: number; confidence: number; weight: number }[],
    discount: number,
  ) => {
    const slice = matches.slice(0, maxCandidates)
    let weightSum = 0
    let weightedValue = 0
    let weightedUncertainty = 0
    let totalCount = 0
    for (const item of slice) {
      const entryUnc = computeActionUncertainty(
        item.entry.count,
        item.entry.variance,
        Math.max(0, safeTick - item.entry.lastTick),
        state.config,
      )
      weightSum += item.weight
      weightedValue += item.weight * item.entry.estimatedValue
      weightedUncertainty += item.weight * entryUnc
      totalCount += item.entry.count
    }
    const top = slice[0]!
    const value = clamp(
      normalizeZero((weightedValue / weightSum) * discount * top.similarity),
      state.config.rewardMin,
      state.config.rewardMax,
      'contextualEstimate.value',
    )
    const rawUnc = weightedUncertainty / weightSum
    const uncertainty = clamp(
      Math.max(rawUnc, 1 - (1 - rawUnc) * discount * top.similarity),
      state.config.minUncertainty,
      1,
      'contextualEstimate.uncertainty',
    )
    return { value, uncertainty, totalCount, top }
  }

  if (exact) {
    const exactUnc = computeActionUncertainty(
      exact.count,
      exact.variance,
      Math.max(0, safeTick - exact.lastTick),
      state.config,
    )
    let value = exact.estimatedValue
    let uncertainty = exactUnc
    if (exact.count < blendThreshold && sameActionMatches.length > 0) {
      const related = aggregateMatches(sameActionMatches, transferDiscount)
      const exactWeight = exact.count / blendThreshold
      value = clamp(
        normalizeZero(exactWeight * exact.estimatedValue + (1 - exactWeight) * related.value),
        state.config.rewardMin,
        state.config.rewardMax,
        'contextualEstimate.blendedValue',
      )
      uncertainty = clamp(
        normalizeZero(exactWeight * exactUnc + (1 - exactWeight) * related.uncertainty),
        state.config.minUncertainty,
        1,
        'contextualEstimate.blendedUncertainty',
      )
    }
    return Object.freeze({
      actionId,
      contextKey: normalizedContext,
      matchedActionId: exact.actionId,
      matchedContextKey: exact.contextKey,
      actionFamily,
      value,
      uncertainty,
      confidence: normalizeZero(1 - uncertainty),
      count: exact.count,
      similarity: 1,
      transferDiscountApplied: 1,
      source: 'context',
    })
  }

  if (sameActionMatches.length > 0) {
    const agg = aggregateMatches(sameActionMatches, transferDiscount)
    return Object.freeze({
      actionId,
      contextKey: normalizedContext,
      matchedActionId: agg.top.entry.actionId,
      matchedContextKey: agg.top.entry.contextKey,
      actionFamily,
      value: agg.value,
      uncertainty: agg.uncertainty,
      confidence: normalizeZero(1 - agg.uncertainty),
      count: agg.totalCount,
      similarity: agg.top.similarity,
      transferDiscountApplied: transferDiscount,
      source: 'similarContext',
    })
  }

  if (familyMatches.length > 0) {
    const agg = aggregateMatches(familyMatches, familyTransferDiscount)
    return Object.freeze({
      actionId,
      contextKey: normalizedContext,
      matchedActionId: agg.top.entry.actionId,
      matchedContextKey: agg.top.entry.contextKey,
      actionFamily,
      value: agg.value,
      uncertainty: agg.uncertainty,
      confidence: normalizeZero(1 - agg.uncertainty),
      count: agg.totalCount,
      similarity: agg.top.similarity,
      transferDiscountApplied: familyTransferDiscount,
      source: 'familyTransfer',
    })
  }

  const aggregate = targetSig !== null && targetSig.blocked !== null
    ? (() => {
        let contextCount = 0
        let totalCount = 0
        let successCount = 0
        let failureCount = 0
        let weightedValue = 0
        let weightedMean = 0
        let weightedUncertainty = 0
        let lastTick = 0
        for (const entry of state.contexts.values()) {
          if (entry.actionId !== actionId) continue
          const entrySig = extractProblemSignature({ actionId: entry.actionId, contextKey: entry.contextKey })
          if (entrySig.blocked !== null && entrySig.blocked !== targetSig.blocked) continue
          contextCount += 1
          totalCount += entry.count
          successCount += entry.successCount
          failureCount += entry.failureCount
          weightedValue += entry.estimatedValue * entry.count
          weightedMean += entry.meanReward * entry.count
          const entryUncertainty = computeActionUncertainty(
            entry.count,
            entry.variance,
            Math.max(0, safeTick - entry.lastTick),
            state.config,
          )
          weightedUncertainty += entryUncertainty * entry.count
          if (entry.lastTick > lastTick) lastTick = entry.lastTick
        }
        if (totalCount === 0) return null
        return Object.freeze({
          actionId,
          contextCount,
          totalCount,
          successCount,
          failureCount,
          estimatedValue: clamp(
            normalizeZero(weightedValue / totalCount),
            state.config.rewardMin,
            state.config.rewardMax,
            'actionAggregate.estimatedValue',
          ),
          meanReward: clamp(
            normalizeZero(weightedMean / totalCount),
            state.config.rewardMin,
            state.config.rewardMax,
            'actionAggregate.meanReward',
          ),
          uncertainty: clampUnit(normalizeZero(weightedUncertainty / totalCount), 'actionAggregate.uncertainty'),
          lastTick,
        })
      })()
    : getActionAggregateStats(state, actionId, safeTick)
  if (aggregate) {
    return Object.freeze({
      actionId,
      contextKey: normalizedContext,
      matchedActionId: actionId,
      matchedContextKey: null,
      actionFamily,
      value: aggregate.estimatedValue,
      uncertainty: aggregate.uncertainty,
      confidence: normalizeZero(1 - aggregate.uncertainty),
      count: aggregate.totalCount,
      similarity: 0,
      transferDiscountApplied: 1,
      source: 'actionAggregate',
    })
  }

  return Object.freeze({
    actionId,
    contextKey: normalizedContext,
    matchedActionId: null,
    matchedContextKey: null,
    actionFamily,
    value: state.config.priorValue,
    uncertainty: 1,
    confidence: 0,
    count: 0,
    similarity: 0,
    transferDiscountApplied: 1,
    source: 'prior',
  })
}

export interface ActionRecommendation {
  readonly actionId: string
  readonly contextKey: string
  readonly estimate: ContextualActionValueEstimate
  readonly decision: ActionValueEstimate
  readonly reconsideration: StrategyReconsiderationDecision
  readonly transfer: StrategyTransferSuggestions
}

/**
 * Pure, read-only, zero-RNG recommendation combining contextual value estimation,
 * cross-problem strategy transfer, and failure reconsideration status.
 */
export function getActionRecommendation(
  state: Pick<AgentLearningState, 'actionStats' | 'strategyMemory' | 'lastUpdateTick'>,
  input: {
    readonly actionId: string
    readonly contextKey: string
    readonly tick?: number | undefined
    readonly targetKind?: string | null | undefined
    readonly domain?: string | undefined
    readonly tags?: readonly string[] | undefined
  },
): ActionRecommendation {
  const safeTick = assertTick(input.tick ?? state.lastUpdateTick, 'recommendation.tick')
  const estimate = getContextualActionValueEstimate(
    state.actionStats,
    input.actionId,
    input.contextKey,
    safeTick,
  )
  const contextKey = estimate.contextKey!
  const signature = extractProblemSignature({
    actionId: input.actionId,
    contextKey,
    targetKind: input.targetKind,
    domain: input.domain,
    tags: input.tags,
  })
  const strategyKey = buildStrategyKey(input.actionId, contextKey)
  const reconsideration = evaluateReconsideration(state.strategyMemory, strategyKey, safeTick, signature)
  const transfer = suggestTransferredStrategies(state.strategyMemory, signature, safeTick, {
    excludeStrategyKey: strategyKey,
    actionFamily: signature.actionFamily,
  })

  // Backoff is a temporary utility penalty. It never makes an otherwise
  // feasible action impossible or changes the accumulated reward estimate.
  let { value, confidence, count, source } = estimate
  if (!reconsideration.allowRetry) {
    value = Math.min(value, reconsideration.persistentFailure ? -1 : -0.75)
    confidence = Math.max(confidence, 0.8)
    count = Math.max(count, reconsideration.consecutiveFailures, 1)
    source = 'context'
  } else if (reconsideration.status === 'reconsiderReady') {
    // A changed situation merits another try without forgetting the failure.
    if (value < 0) confidence *= 0.25
  } else if (source !== 'context') {
    // Take one strongest example per sign. Do not count a long series of
    // correlated experiences as independent votes or override exact history.
    const positive = transfer.recommended.find(item => item.reconsiderationStatus !== 'backoff')
    const negative = transfer.avoid.find(item => item.reconsiderationStatus !== 'reconsiderReady')
    const signal = (positive?.transferScore ?? 0) - (negative?.transferScore ?? 0)
    if (signal !== 0) {
      const strongest = signal > 0 ? positive! : negative!
      value = 0.5 * (value + signal)
      confidence = Math.max(confidence, Math.abs(signal))
      count = Math.max(count, strongest.attempts)
      source = strongest.sourceActionId === input.actionId ? 'similarContext' : 'familyTransfer'
    }
  }
  const { rewardMin, rewardMax } = state.actionStats.config
  const decision = Object.freeze({
    actionId: input.actionId, contextKey, count, source,
    value: Math.max(rewardMin, Math.min(rewardMax, value)),
    confidence, uncertainty: 1 - confidence,
  })
  return Object.freeze({
    actionId: input.actionId,
    contextKey,
    estimate,
    decision,
    reconsideration,
    transfer,
  })
}

export function computeContextFailurePressure(
  state: ActionStatsState,
  actionId: string,
  contextKey: string,
  currentTick = state.lastUpdateTick,
): ContextFailurePressure {
  const safeTick = assertTick(currentTick, 'failurePressure.tick')
  const normalizedContext = canonicalizeContextKey(contextKey)
  const entry = state.contexts.get(compositeKey(actionId, normalizedContext))
  if (!entry) {
    return Object.freeze({
      count: 0,
      failureCount: 0,
      successCount: 0,
      failureRatio: 0,
      lastTick: null,
      stale: false,
    })
  }
  const stale = Math.max(0, safeTick - entry.lastTick) >= state.config.stalenessHalfLifeTicks
  return Object.freeze({
    count: entry.count,
    failureCount: entry.failureCount,
    successCount: entry.successCount,
    failureRatio: normalizeZero(entry.failureCount / entry.count),
    lastTick: entry.lastTick,
    stale,
  })
}

export function snapshotActionStats(
  state: ActionStatsState,
  currentTick = state.lastUpdateTick,
): ActionStatsSnapshot {
  const safeTick = assertTick(currentTick, 'snapshot.tick')
  const actionIds = new Set<string>()
  const contexts = [...state.contexts.entries()]
    .sort(([a], [b]) => byLexical(a, b))
    .map(([, entry]) => {
      actionIds.add(entry.actionId)
      const uncertainty = computeActionUncertainty(
        entry.count,
        entry.variance,
        Math.max(0, safeTick - entry.lastTick),
        state.config,
      )
      return Object.freeze({ ...entry, uncertainty })
    })
  const aggregates: ActionAggregateStats[] = []
  for (const actionId of [...actionIds].sort(byLexical)) {
    const agg = getActionAggregateStats(state, actionId, safeTick)
    if (agg) aggregates.push(agg)
  }
  return Object.freeze({
    kind: 'actionStatsSnapshot',
    tick: safeTick,
    capacity: state.config.maxActionContexts,
    contextCount: contexts.length,
    evictedContexts: state.evictedContexts,
    totalUpdates: state.totalUpdates,
    contexts: Object.freeze(contexts),
    aggregates: Object.freeze(aggregates),
  })
}

export function clearActionStats(state: ActionStatsState): void {
  state.contexts.clear()
  state.evictedContexts = 0
  state.totalUpdates = 0
  state.lastUpdateTick = 0
}

export function serializeActionStats(state: ActionStatsState) {
  const contexts = [...state.contexts.entries()]
    .sort(([a], [b]) => byLexical(a, b))
    .map(([, entry]) => Object.freeze({ ...entry }))
  return Object.freeze({
    config: Object.freeze({ ...state.config }),
    contexts: Object.freeze(contexts),
    evictedContexts: state.evictedContexts,
    totalUpdates: state.totalUpdates,
    lastUpdateTick: state.lastUpdateTick,
  })
}

export function restoreActionStats(data: ReturnType<typeof serializeActionStats>): ActionStatsState {
  const config = defaultActionStatsConfig(data.config)
  if (!Array.isArray(data.contexts) || data.contexts.length > config.maxActionContexts) {
    throw new RangeError('Serialized action stats exceed maxActionContexts')
  }
  const contexts = new Map<string, ActionContextStats>()
  for (const raw of data.contexts) {
    const actionId = ContentIdSchema.parse(raw.actionId)
    const contextKey = canonicalizeContextKey(raw.contextKey)
    const key = compositeKey(actionId, contextKey)
    if (contexts.has(key)) throw new Error(`Duplicate action context entry: ${key}`)
    const count = assertTick(raw.count, `actionStats.${key}.count`)
    if (count < 1) throw new RangeError(`Action context count must be >= 1: ${key}`)
    const estimatedValue = assertFinite(raw.estimatedValue, `actionStats.${key}.estimatedValue`)
    if (estimatedValue < config.rewardMin || estimatedValue > config.rewardMax) {
      throw new RangeError(`Action context estimatedValue out of bounds: ${key}`)
    }
    const meanReward = assertFinite(raw.meanReward, `actionStats.${key}.meanReward`)
    if (meanReward < config.rewardMin - 1e-9 || meanReward > config.rewardMax + 1e-9) {
      throw new RangeError(`Action context meanReward out of bounds: ${key}`)
    }
    const m2 = assertFinite(raw.m2, `actionStats.${key}.m2`)
    if (m2 < 0) throw new RangeError(`Action context m2 must be non-negative: ${key}`)
    const variance = assertFinite(raw.variance, `actionStats.${key}.variance`)
    if (variance < 0) throw new RangeError(`Action context variance must be non-negative: ${key}`)
    const uncertainty = assertUnit(raw.uncertainty, `actionStats.${key}.uncertainty`)
    const lastReward = assertFinite(raw.lastReward, `actionStats.${key}.lastReward`)
    if (lastReward < config.rewardMin || lastReward > config.rewardMax) {
      throw new RangeError(`Action context lastReward out of bounds: ${key}`)
    }
    const lastAlpha = assertUnit(raw.lastAlpha, `actionStats.${key}.lastAlpha`)
    const firstTick = assertTick(raw.firstTick, `actionStats.${key}.firstTick`)
    const lastTick = assertTick(raw.lastTick, `actionStats.${key}.lastTick`)
    if (lastTick < firstTick) throw new RangeError(`Action context lastTick precedes firstTick: ${key}`)
    contexts.set(
      key,
      Object.freeze({
        actionId,
        contextKey,
        count,
        successCount: assertTick(raw.successCount, `actionStats.${key}.successCount`),
        failureCount: assertTick(raw.failureCount, `actionStats.${key}.failureCount`),
        partialCount: assertTick(raw.partialCount, `actionStats.${key}.partialCount`),
        neutralCount: assertTick(raw.neutralCount, `actionStats.${key}.neutralCount`),
        estimatedValue,
        meanReward: clamp(meanReward, config.rewardMin, config.rewardMax, `actionStats.${key}.meanReward`),
        m2,
        variance,
        uncertainty,
        lastReward,
        lastAlpha,
        firstTick,
        lastTick,
        lastEpisodeId: raw.lastEpisodeId ?? null,
      }),
    )
  }
  return {
    config,
    contexts,
    evictedContexts: assertTick(data.evictedContexts, 'actionStats.evictedContexts'),
    totalUpdates: assertTick(data.totalUpdates, 'actionStats.totalUpdates'),
    lastUpdateTick: assertTick(data.lastUpdateTick, 'actionStats.lastUpdateTick'),
  }
}
