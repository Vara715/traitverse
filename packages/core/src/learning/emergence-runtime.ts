import { LIMITS } from '@traitverse/schema/index'
import {
  applyPacingToEmergenceRule,
  getEvolutionPacingProfile,
  isEpisodeMeaningfulForPacing,
} from '../evolution/pacing'
import type { EvolutionPacingProfile } from '../evolution/pacing'
import type { Episode, EpisodicMemoryState } from '../memory/episodic/types'
import { recordRuntimeTraitChange } from '../personality/config'
import { assertFinite, clampUnit, normalizeZero } from '../personality/state'
import type { CharacterPersonalityConfig, RuntimeTraitChanges } from '../personality/types'
import { LEARNING_LIMITS } from './types'
import type {
  EmergenceBlockReason,
  EmergenceMatchCriteria,
  EmergenceProvenanceRecord,
  EmergenceRegistry,
  EmergenceRule,
  EmergenceRuleProgress,
  EmergenceRuleRuntimeState,
  EmergenceRuntimeState,
  EmergenceSnapshot,
  SerializedAgentLearningState,
} from './types'

const EPSILON = 1e-12
const DEFAULT_MAX_CONSUMED_IDS = 512

function byLexical(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function assertTick(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0 || value > LIMITS.tick) {
    throw new RangeError(`${label} must be an integer within [0, ${LIMITS.tick}], received ${String(value)}`)
  }
  return value
}

function createEmptyProgress(
  rule: EmergenceRule,
  pacing: EvolutionPacingProfile | null = null,
  maxEvidenceRefs = 32,
): EmergenceRuleProgress {
  const effective = applyPacingToEmergenceRule(rule, pacing, maxEvidenceRefs)
  const blockedReasons: EmergenceBlockReason[] = effective.enabled
    ? ['insufficientCount', 'insufficientDistinctTicks', 'insufficientSpan', 'belowThreshold']
    : ['disabled']
  if (effective.enabled && effective.minElapsedTick > 0) {
    blockedReasons.unshift('beforeMinElapsedTick')
  }
  if (effective.enabled && rule.minDistinctCounterparts > 0) {
    blockedReasons.push('insufficientCounterparts')
  }
  return Object.freeze({
    ruleId: rule.id,
    traitId: rule.traitId,
    status: 'inactive',
    episodeCount: 0,
    freshEpisodeCount: 0,
    minEpisodeCount: effective.minEpisodeCount,
    countProgress: 0,
    distinctTickCount: 0,
    minDistinctTicks: effective.minDistinctTicks,
    tickProgress: 0,
    spanTicks: 0,
    minSpanTicks: effective.minSpanTicks,
    spanProgress: 0,
    distinctCounterparts: 0,
    minDistinctCounterparts: effective.minDistinctCounterparts,
    counterpartProgress: effective.minDistinctCounterparts === 0 ? 1 : 0,
    score: 0,
    rawWindowScore: 0,
    activationThreshold: effective.activationThreshold,
    deactivationThreshold: effective.deactivationThreshold,
    scoreProgress: 0,
    overall: 0,
    inHysteresisBand: false,
    cooldownRemainingTicks: 0,
    activeIntensity: 0,
    maxIntensity: effective.maxIntensity,
    activations: 0,
    maxActivationsPerRun: rule.maxActivationsPerRun,
    deactivations: 0,
    maxDeactivationsPerRun: rule.maxDeactivationsPerRun,
    qualifyingEpisodeIds: Object.freeze([]),
    blockedReasons: Object.freeze(blockedReasons),
    filteredRoutineCount: 0,
    effectiveMinElapsedTick: effective.minElapsedTick,
  })
}

export interface CreateEmergenceRuntimeOptions {
  readonly pacing?: EvolutionPacingProfile | null | undefined
  readonly maxConsumedEpisodeIds?: number | undefined
}

export function createEmergenceRuntimeState(
  registry: EmergenceRegistry,
  options?: CreateEmergenceRuntimeOptions,
): EmergenceRuntimeState {
  const pacing = options?.pacing ?? null
  const maxConsumedEpisodeIds = options?.maxConsumedEpisodeIds ?? DEFAULT_MAX_CONSUMED_IDS
  if (!Number.isInteger(maxConsumedEpisodeIds) || maxConsumedEpisodeIds < 1 || maxConsumedEpisodeIds > LEARNING_LIMITS.hardMaxConsumedIds) {
    throw new RangeError(`emergence.maxConsumedEpisodeIds must be within [1, ${LEARNING_LIMITS.hardMaxConsumedIds}]`)
  }
  const rules = new Map<string, EmergenceRuleRuntimeState>()
  for (const rule of [...registry.rules].sort((a, b) => byLexical(a.id, b.id))) {
    rules.set(rule.id, {
      ruleId: rule.id,
      traitId: rule.traitId,
      status: 'inactive',
      activeIntensity: 0,
      decayedScore: 0,
      lastUpdateTick: 0,
      lastTransitionTick: null,
      activations: 0,
      deactivations: 0,
      consumedThroughSequence: 0,
      consumedEpisodeIds: new Set(),
      provenance: [],
      latestProgress: createEmptyProgress(rule, pacing, registry.limits.maxEvidenceRefsPerRule),
    })
  }
  return {
    registry,
    pacing,
    maxConsumedEpisodeIds,
    rules,
    everActivatedTraits: new Set(),
    totalActivations: 0,
    totalDeactivations: 0,
    totalIntensityDelta: 0,
    lastUpdateTick: 0,
  }
}

export function episodeMatchesRule(episode: Episode, match: EmergenceMatchCriteria): boolean {
  if (match.kinds && !match.kinds.includes(episode.kind)) return false
  if (match.outcomes && !match.outcomes.includes(episode.outcome)) return false
  if (match.actionIds && (episode.actionId === null || !match.actionIds.includes(episode.actionId))) {
    return false
  }
  if (match.anyTags && !episode.tags.some((tag) => match.anyTags!.includes(tag))) return false
  if (match.allTags && !match.allTags.every((tag) => episode.tags.includes(tag))) return false
  if (match.minReward !== undefined && episode.reward < match.minReward) return false
  if (match.maxReward !== undefined && episode.reward > match.maxReward) return false
  if (match.minSalience !== undefined && episode.salience < match.minSalience) return false
  if (match.minConfidence !== undefined && episode.confidence < match.minConfidence) return false
  if (match.requireCounterpart === true && episode.counterpartAgentId === null) return false
  return true
}

function episodeContribution(episode: Episode, match: EmergenceMatchCriteria): number {
  if (!match.useSalienceConfidenceWeight) return match.evidenceWeight
  return match.evidenceWeight * (0.5 + 0.5 * episode.salience) * episode.confidence
}

function measureEpisodes(
  episodes: readonly Episode[],
  rule: EmergenceRule,
  tick: number,
  decayPerTick: number,
): {
  distinctTicks: number
  spanTicks: number
  distinctCounterparts: number
  rawScore: number
  decayedScore: number
} {
  if (episodes.length === 0) {
    return { distinctTicks: 0, spanTicks: 0, distinctCounterparts: 0, rawScore: 0, decayedScore: 0 }
  }
  const tickSet = new Set<number>()
  const counterparts = new Set<string>()
  let minTick = Infinity
  let maxTick = -Infinity
  let rawScore = 0
  let decayedScore = 0
  for (const episode of episodes) {
    tickSet.add(episode.tick)
    if (episode.counterpartAgentId !== null) counterparts.add(episode.counterpartAgentId)
    if (episode.tick < minTick) minTick = episode.tick
    if (episode.tick > maxTick) maxTick = episode.tick
    const contrib = episodeContribution(episode, rule.match)
    rawScore += contrib
    const age = Math.max(0, tick - episode.tick)
    decayedScore += Math.max(0, contrib - age * decayPerTick)
  }
  return {
    distinctTicks: tickSet.size,
    spanTicks: maxTick - minTick,
    distinctCounterparts: counterparts.size,
    rawScore: normalizeZero(rawScore),
    decayedScore: normalizeZero(decayedScore),
  }
}

function boundConsumedEpisodeIds(
  consumed: Set<string>,
  liveWindowIds: ReadonlySet<string>,
  maxSize: number,
): void {
  if (consumed.size <= maxSize) return
  // Evict expired IDs not in the current evidence window first, then oldest in lexical order for determinism.
  const expired = [...consumed].filter((id) => !liveWindowIds.has(id)).sort(byLexical)
  for (const id of expired) {
    if (consumed.size <= maxSize) return
    consumed.delete(id)
  }
  if (consumed.size <= maxSize) return
  const remaining = [...consumed].sort(byLexical)
  for (const id of remaining) {
    if (consumed.size <= maxSize) return
    consumed.delete(id)
  }
}

export interface EvaluateEmergenceResult {
  readonly transitions: readonly EmergenceProvenanceRecord[]
  readonly nextTraitChanges: RuntimeTraitChanges
}

/**
 * Evaluate all rules in the validated emergence registry against episodic memory at `tick`.
 * Uses deterministic per-episode age decay so repeated evaluations are idempotent, enforces
 * minimum counts, distinct ticks, span, counterparts, hysteresis band, cooldowns, fresh
 * evidence for reinforcement, per-trait caps, and per-run caps, and records full provenance.
 */
export function evaluateEmergence(
  state: EmergenceRuntimeState,
  memory: EpisodicMemoryState,
  tick: number,
  runtimeConfig: CharacterPersonalityConfig,
  currentTraitChanges: RuntimeTraitChanges,
): EvaluateEmergenceResult {
  const safeTick = assertTick(tick, 'emergence.tick')
  const { registry } = state
  const { limits } = registry
  let nextTraitChanges = currentTraitChanges
  const transitions: EmergenceProvenanceRecord[] = []

  const sortedRules = [...registry.rules].sort((a, b) => byLexical(a.id, b.id))
  const pacing = state.pacing ?? null
  const maxConsumedIds = state.maxConsumedEpisodeIds ?? DEFAULT_MAX_CONSUMED_IDS
  for (const rule of sortedRules) {
    const ruleState = state.rules.get(rule.id)!
    const effective = applyPacingToEmergenceRule(rule, pacing, limits.maxEvidenceRefsPerRule)

    const rawMatching = memory.entries
      .filter(
        (episode) =>
          episode.tick <= safeTick &&
          safeTick - episode.tick <= effective.evidenceWindowTicks &&
          episodeMatchesRule(episode, rule.match),
      )
      .sort((a, b) => a.tick - b.tick || a.sequence - b.sequence || byLexical(a.id, b.id))

    const matching: Episode[] = []
    let filteredRoutineCount = 0
    for (const episode of rawMatching) {
      if (isEpisodeMeaningfulForPacing(episode, pacing).meaningful) {
        matching.push(episode)
      } else {
        filteredRoutineCount += 1
      }
    }

    const liveWindowIds = new Set(matching.map((e) => e.id))
    const windowMetrics = measureEpisodes(matching, rule, safeTick, effective.decayPerTick)
    const fresh = matching.filter(episode =>
      episode.sequence > ruleState.consumedThroughSequence && !ruleState.consumedEpisodeIds.has(episode.id))
    const freshMetrics = measureEpisodes(fresh, rule, safeTick, effective.decayPerTick)
    const cooldownRemainingTicks = ruleState.lastTransitionTick === null
      ? 0
      : Math.max(0, effective.cooldownTicks - (safeTick - ruleState.lastTransitionTick))

    // Already-consumed episodes can never trigger reinforcement or re-activation after deactivation.
    const requireFresh = ruleState.status === 'active' || (effective.requireFreshForReactivation && ruleState.activations > 0)
    const gateEpisodes = requireFresh ? fresh : matching
    const gateMetrics = requireFresh ? freshMetrics : windowMetrics
    const inHysteresisBand = ruleState.status === 'active' &&
      windowMetrics.decayedScore >= effective.deactivationThreshold &&
      windowMetrics.decayedScore < effective.activationThreshold

    const blockedReasons: EmergenceBlockReason[] = []
    if (!effective.enabled) blockedReasons.push('disabled')
    if (effective.enabled && safeTick < effective.minElapsedTick) {
      blockedReasons.push('beforeMinElapsedTick')
    }
    if (effective.enabled && filteredRoutineCount > 0 && matching.length < effective.minEpisodeCount) {
      blockedReasons.push('insufficientMeaningfulEvidence')
    }
    if (requireFresh && fresh.length === 0) blockedReasons.push('noFreshEvidence')
    if (gateEpisodes.length < effective.minEpisodeCount) blockedReasons.push('insufficientCount')
    if (gateMetrics.distinctTicks < effective.minDistinctTicks) blockedReasons.push('insufficientDistinctTicks')
    if (gateMetrics.spanTicks < effective.minSpanTicks) blockedReasons.push('insufficientSpan')
    if (gateMetrics.distinctCounterparts < effective.minDistinctCounterparts) blockedReasons.push('insufficientCounterparts')
    const activationScore = ruleState.status === 'active' ? windowMetrics.decayedScore : gateMetrics.decayedScore
    if (activationScore < effective.activationThreshold) blockedReasons.push('belowThreshold')
    if (
      ruleState.status === 'active' &&
      effective.freshReinforcementScoreRatio > 0 &&
      freshMetrics.decayedScore < effective.activationThreshold * effective.freshReinforcementScoreRatio
    ) {
      blockedReasons.push('insufficientFreshScore')
    }
    if (inHysteresisBand) blockedReasons.push('inHysteresisBand')
    if (cooldownRemainingTicks > 0) blockedReasons.push('cooldown')
    if (ruleState.activeIntensity >= effective.maxIntensity - EPSILON) blockedReasons.push('traitCapReached')
    if (
      !state.everActivatedTraits.has(rule.traitId) &&
      state.everActivatedTraits.size >= limits.maxEmergentTraitsPerRun
    ) {
      blockedReasons.push('runTraitLimitReached')
    }
    if (
      ruleState.activations >= rule.maxActivationsPerRun ||
      state.totalActivations >= limits.maxTotalActivationsPerRun
    ) {
      blockedReasons.push('runActivationLimitReached')
    }
    if (state.totalIntensityDelta >= limits.maxTotalIntensityDeltaPerRun - EPSILON) {
      blockedReasons.push('runIntensityBudgetReached')
    }

    // Attempt activation or reinforcement if all gates pass.
    if (blockedReasons.length === 0) {
      const remainingTrait = Math.max(0, effective.maxIntensity - ruleState.activeIntensity)
      const remainingRun = Math.max(0, limits.maxTotalIntensityDeltaPerRun - state.totalIntensityDelta)
      const delta = normalizeZero(Math.min(effective.stepDelta, remainingTrait, remainingRun))
      if (delta > EPSILON) {
        const evidenceSlice = gateEpisodes.slice(-limits.maxEvidenceRefsPerRule)
        const episodeIds = Object.freeze(evidenceSlice.map((e) => e.id))
        const eventSequences = Object.freeze(
          evidenceSlice
            .map((e) => e.evidenceRef.eventSequence)
            .filter((seq): seq is number => seq !== null),
        )
        const wasActive = ruleState.status === 'active'
        const transition: EmergenceProvenanceRecord['transition'] = wasActive ? 'reinforced' : 'activated'
        const reason = `${transition}(${rule.id},${episodeIds.length}ev,${gateMetrics.spanTicks}t): ${episodeIds.slice(0, 3).join(',')}`
          .slice(0, 240)
        nextTraitChanges = recordRuntimeTraitChange(
          nextTraitChanges,
          { tick: safeTick, traitId: rule.traitId, delta, reason },
          runtimeConfig,
        )
        ruleState.status = 'active'
        ruleState.activeIntensity = clampUnit(ruleState.activeIntensity + delta, `emergence.${rule.traitId}`)
        ruleState.activations += 1
        ruleState.lastTransitionTick = safeTick
        state.everActivatedTraits.add(rule.traitId)
        state.totalActivations += 1
        state.totalIntensityDelta = normalizeZero(state.totalIntensityDelta + delta)
        for (const ep of gateEpisodes) {
          ruleState.consumedEpisodeIds.add(ep.id)
          ruleState.consumedThroughSequence = Math.max(ruleState.consumedThroughSequence, ep.sequence)
        }
        boundConsumedEpisodeIds(ruleState.consumedEpisodeIds, liveWindowIds, maxConsumedIds)

        const prov: EmergenceProvenanceRecord = Object.freeze({
          ruleId: rule.id,
          traitId: rule.traitId,
          transition,
          tick: safeTick,
          delta,
          nextIntensity: ruleState.activeIntensity,
          episodeIds,
          eventSequences,
          distinctTicks: gateMetrics.distinctTicks,
          spanTicks: gateMetrics.spanTicks,
          score: windowMetrics.decayedScore,
          threshold: effective.activationThreshold,
        })
        ruleState.provenance.push(prov)
        if (ruleState.provenance.length > limits.maxEvidenceRefsPerRule) {
          ruleState.provenance.splice(0, ruleState.provenance.length - limits.maxEvidenceRefsPerRule)
        }
        transitions.push(prov)
      }
    } else if (
      effective.enabled &&
      ruleState.status === 'active' &&
      effective.deactivationStepDelta > 0 &&
      windowMetrics.decayedScore < effective.deactivationThreshold &&
      cooldownRemainingTicks === 0 &&
      ruleState.deactivations < rule.maxDeactivationsPerRun
    ) {
      // Hysteresis exit: score dropped strictly below deactivationThreshold after cooldown.
      const reduction = normalizeZero(Math.min(ruleState.activeIntensity, effective.deactivationStepDelta))
      if (reduction > EPSILON) {
        const nextIntensity = normalizeZero(Math.max(0, ruleState.activeIntensity - reduction))
        const transition: EmergenceProvenanceRecord['transition'] = nextIntensity <= EPSILON
          ? 'deactivated'
          : 'steppedDown'
        const lastProv = ruleState.provenance.at(-1)
        const episodeIds = lastProv ? Object.freeze([...lastProv.episodeIds]) : Object.freeze([])
        const eventSequences = lastProv ? Object.freeze([...lastProv.eventSequences]) : Object.freeze([])
        const reason = `${transition}(${rule.id},score=${windowMetrics.decayedScore.toFixed(2)}<${effective.deactivationThreshold})`
          .slice(0, 240)
        nextTraitChanges = recordRuntimeTraitChange(
          nextTraitChanges,
          { tick: safeTick, traitId: rule.traitId, delta: -reduction, reason },
          runtimeConfig,
        )
        ruleState.activeIntensity = nextIntensity <= EPSILON ? 0 : nextIntensity
        ruleState.status = nextIntensity <= EPSILON ? 'inactive' : 'active'
        ruleState.deactivations += 1
        ruleState.lastTransitionTick = safeTick
        state.totalDeactivations += 1

        const prov: EmergenceProvenanceRecord = Object.freeze({
          ruleId: rule.id,
          traitId: rule.traitId,
          transition,
          tick: safeTick,
          delta: -reduction,
          nextIntensity: ruleState.activeIntensity,
          episodeIds,
          eventSequences,
          distinctTicks: windowMetrics.distinctTicks,
          spanTicks: windowMetrics.spanTicks,
          score: windowMetrics.decayedScore,
          threshold: effective.deactivationThreshold,
        })
        ruleState.provenance.push(prov)
        if (ruleState.provenance.length > limits.maxEvidenceRefsPerRule) {
          ruleState.provenance.splice(0, ruleState.provenance.length - limits.maxEvidenceRefsPerRule)
        }
        transitions.push(prov)
      }
    }

    boundConsumedEpisodeIds(ruleState.consumedEpisodeIds, liveWindowIds, maxConsumedIds)
    ruleState.decayedScore = windowMetrics.decayedScore
    ruleState.lastUpdateTick = safeTick

    const countProgress = effective.enabled ? clampUnit(matching.length / effective.minEpisodeCount) : 0
    const tickProgress = effective.enabled ? clampUnit(windowMetrics.distinctTicks / effective.minDistinctTicks) : 0
    const spanProgress = effective.enabled ? clampUnit(windowMetrics.spanTicks / effective.minSpanTicks) : 0
    const counterpartProgress = !effective.enabled
      ? 0
      : effective.minDistinctCounterparts === 0
        ? 1
        : clampUnit(windowMetrics.distinctCounterparts / effective.minDistinctCounterparts)
    const scoreProgress = effective.enabled ? clampUnit(windowMetrics.decayedScore / effective.activationThreshold) : 0
    const overall = effective.enabled
      ? Math.min(countProgress, tickProgress, spanProgress, counterpartProgress, scoreProgress)
      : 0
    const nextCooldownRemaining = ruleState.lastTransitionTick === null
      ? 0
      : Math.max(0, effective.cooldownTicks - (safeTick - ruleState.lastTransitionTick))

    ruleState.latestProgress = Object.freeze({
      ruleId: rule.id,
      traitId: rule.traitId,
      status: ruleState.status,
      episodeCount: matching.length,
      freshEpisodeCount: fresh.length,
      minEpisodeCount: effective.minEpisodeCount,
      countProgress,
      distinctTickCount: windowMetrics.distinctTicks,
      minDistinctTicks: effective.minDistinctTicks,
      tickProgress,
      spanTicks: windowMetrics.spanTicks,
      minSpanTicks: effective.minSpanTicks,
      spanProgress,
      distinctCounterparts: windowMetrics.distinctCounterparts,
      minDistinctCounterparts: effective.minDistinctCounterparts,
      counterpartProgress,
      score: windowMetrics.decayedScore,
      rawWindowScore: windowMetrics.rawScore,
      activationThreshold: effective.activationThreshold,
      deactivationThreshold: effective.deactivationThreshold,
      scoreProgress,
      overall,
      inHysteresisBand: ruleState.status === 'active' &&
        windowMetrics.decayedScore >= effective.deactivationThreshold &&
        windowMetrics.decayedScore < effective.activationThreshold,
      cooldownRemainingTicks: nextCooldownRemaining,
      activeIntensity: ruleState.activeIntensity,
      maxIntensity: effective.maxIntensity,
      activations: ruleState.activations,
      maxActivationsPerRun: rule.maxActivationsPerRun,
      deactivations: ruleState.deactivations,
      maxDeactivationsPerRun: rule.maxDeactivationsPerRun,
      qualifyingEpisodeIds: Object.freeze(matching.slice(-limits.maxEvidenceRefsPerRule).map((e) => e.id)),
      blockedReasons: Object.freeze(blockedReasons),
      filteredRoutineCount,
      effectiveMinElapsedTick: effective.minElapsedTick,
    })
  }

  if (safeTick > state.lastUpdateTick) state.lastUpdateTick = safeTick
  return Object.freeze({
    transitions: Object.freeze(transitions),
    nextTraitChanges,
  })
}

export function snapshotEmergence(
  state: EmergenceRuntimeState,
  currentTick = state.lastUpdateTick,
): EmergenceSnapshot {
  const safeTick = assertTick(currentTick, 'emergence.snapshotTick')
  const sortedRules = [...state.rules.entries()].sort(([a], [b]) => byLexical(a, b))
  const ruleProgress: EmergenceRuleProgress[] = []
  const provenance: EmergenceProvenanceRecord[] = []
  let activeTraitCount = 0

  for (const [, ruleState] of sortedRules) {
    if (ruleState.status === 'active') activeTraitCount += 1
    ruleProgress.push(ruleState.latestProgress)
    for (const record of ruleState.provenance) {
      provenance.push(
        Object.freeze({
          ...record,
          episodeIds: Object.freeze([...record.episodeIds]),
          eventSequences: Object.freeze([...record.eventSequences]),
        }),
      )
    }
  }
  provenance.sort((a, b) => a.tick - b.tick || byLexical(a.ruleId, b.ruleId))

  return Object.freeze({
    kind: 'emergenceSnapshot',
    tick: safeTick,
    registryVersion: state.registry.registryVersion,
    activeTraitCount,
    everActivatedTraitCount: state.everActivatedTraits.size,
    maxEmergentTraitsPerRun: state.registry.limits.maxEmergentTraitsPerRun,
    totalActivations: state.totalActivations,
    maxTotalActivationsPerRun: state.registry.limits.maxTotalActivationsPerRun,
    totalDeactivations: state.totalDeactivations,
    totalIntensityDelta: state.totalIntensityDelta,
    maxTotalIntensityDeltaPerRun: state.registry.limits.maxTotalIntensityDeltaPerRun,
    rules: Object.freeze(ruleProgress),
    provenance: Object.freeze(provenance),
  })
}

export function clearEmergenceRuntimeState(state: EmergenceRuntimeState): void {
  const byId = new Map(state.registry.rules.map((r) => [r.id, r]))
  const pacing = state.pacing ?? null
  for (const [id, ruleState] of state.rules.entries()) {
    const rule = byId.get(id)!
    ruleState.status = 'inactive'
    ruleState.activeIntensity = 0
    ruleState.decayedScore = 0
    ruleState.lastUpdateTick = 0
    ruleState.lastTransitionTick = null
    ruleState.activations = 0
    ruleState.deactivations = 0
    ruleState.consumedThroughSequence = 0
    ruleState.consumedEpisodeIds.clear()
    ruleState.provenance.splice(0, ruleState.provenance.length)
    ruleState.latestProgress = createEmptyProgress(rule, pacing, state.registry.limits.maxEvidenceRefsPerRule)
  }
  state.everActivatedTraits.clear()
  state.totalActivations = 0
  state.totalDeactivations = 0
  state.totalIntensityDelta = 0
  state.lastUpdateTick = 0
}

export function serializeEmergenceRuntimeState(state: EmergenceRuntimeState) {
  const rules = [...state.rules.entries()]
    .sort(([a], [b]) => byLexical(a, b))
    .map(([, ruleState]) =>
      Object.freeze({
        ruleId: ruleState.ruleId,
        traitId: ruleState.traitId,
        status: ruleState.status,
        activeIntensity: ruleState.activeIntensity,
        decayedScore: ruleState.decayedScore,
        lastUpdateTick: ruleState.lastUpdateTick,
        lastTransitionTick: ruleState.lastTransitionTick,
        activations: ruleState.activations,
        deactivations: ruleState.deactivations,
        consumedThroughSequence: ruleState.consumedThroughSequence,
        consumedEpisodeIds: Object.freeze([...ruleState.consumedEpisodeIds].sort(byLexical)),
        provenance: Object.freeze(
          ruleState.provenance.map((p) =>
            Object.freeze({
              ...p,
              episodeIds: Object.freeze([...p.episodeIds]),
              eventSequences: Object.freeze([...p.eventSequences]),
            }),
          ),
        ),
        latestProgress: ruleState.latestProgress,
      }),
    )
  return Object.freeze({
    registryVersion: state.registry.registryVersion,
    pacingMode: state.pacing?.mode ?? null,
    maxConsumedEpisodeIds: state.maxConsumedEpisodeIds,
    everActivatedTraits: Object.freeze([...state.everActivatedTraits].sort(byLexical)),
    totalActivations: state.totalActivations,
    totalDeactivations: state.totalDeactivations,
    totalIntensityDelta: state.totalIntensityDelta,
    lastUpdateTick: state.lastUpdateTick,
    rules: Object.freeze(rules),
  })
}

export function restoreEmergenceRuntimeState(
  data: SerializedAgentLearningState['emergence'],
  registry: EmergenceRegistry,
  options?: CreateEmergenceRuntimeOptions,
): EmergenceRuntimeState {
  if (data.registryVersion !== registry.registryVersion) {
    throw new Error('Serialized emergence registryVersion mismatch')
  }
  const state = createEmergenceRuntimeState(registry, {
    pacing: options?.pacing !== undefined
      ? options.pacing
      : data.pacingMode == null ? null : getEvolutionPacingProfile(data.pacingMode),
    maxConsumedEpisodeIds: options?.maxConsumedEpisodeIds ?? data.maxConsumedEpisodeIds,
  })
  const maxConsumedIds = state.maxConsumedEpisodeIds ?? DEFAULT_MAX_CONSUMED_IDS
  const rulesById = new Map(registry.rules.map((r) => [r.id, r]))
  if (data.rules.length !== rulesById.size || new Set(data.rules.map(rule => rule.ruleId)).size !== rulesById.size) {
    throw new RangeError('Serialized emergence rules must match the registry exactly')
  }
  for (const raw of data.rules) {
    const rule = rulesById.get(raw.ruleId)
    const target = state.rules.get(raw.ruleId)
    if (!rule || !target) {
      throw new Error(`Serialized emergence rule does not exist in registry: ${raw.ruleId}`)
    }
    if (raw.traitId !== rule.traitId) {
      throw new Error(`Serialized emergence rule trait mismatch: ${raw.ruleId}`)
    }
    const activeIntensity = assertFinite(raw.activeIntensity, `emergence.${raw.ruleId}.activeIntensity`)
    if (activeIntensity < 0 || activeIntensity > rule.maxIntensity + 1e-9) {
      throw new RangeError(`Serialized emergence activeIntensity out of bounds: ${raw.ruleId}`)
    }
    const decayedScore = assertFinite(raw.decayedScore, `emergence.${raw.ruleId}.decayedScore`)
    if (decayedScore < 0) {
      throw new RangeError(`Serialized emergence decayedScore must be non-negative: ${raw.ruleId}`)
    }
    if (raw.status !== 'active' && raw.status !== 'inactive') {
      throw new RangeError(`Serialized emergence status is invalid: ${raw.ruleId}`)
    }
    if (raw.activations > rule.maxActivationsPerRun || raw.deactivations > rule.maxDeactivationsPerRun) {
      throw new RangeError(`Serialized emergence activation counts exceed rule limits: ${raw.ruleId}`)
    }
    if (!Array.isArray(raw.provenance) || raw.provenance.length > registry.limits.maxEvidenceRefsPerRule) {
      throw new RangeError(`Serialized emergence provenance exceeds limit: ${raw.ruleId}`)
    }
    if (!Array.isArray(raw.consumedEpisodeIds) || raw.consumedEpisodeIds.length > LEARNING_LIMITS.hardMaxConsumedIds) {
      throw new RangeError(`Serialized emergence consumedEpisodeIds exceeds limit: ${raw.ruleId}`)
    }
    const maxRefs = registry.limits.maxEvidenceRefsPerRule
    if (raw.provenance.some(item => !Array.isArray(item.episodeIds) || item.episodeIds.length > maxRefs ||
        !Array.isArray(item.eventSequences) || item.eventSequences.length > maxRefs) ||
        !Array.isArray(raw.latestProgress.qualifyingEpisodeIds) || raw.latestProgress.qualifyingEpisodeIds.length > maxRefs ||
        !Array.isArray(raw.latestProgress.blockedReasons) || raw.latestProgress.blockedReasons.length > 32) {
      throw new RangeError(`Serialized emergence references exceed limit: ${raw.ruleId}`)
    }
    target.status = raw.status
    target.activeIntensity = clampUnit(activeIntensity, `emergence.${raw.ruleId}.activeIntensity`)
    target.decayedScore = decayedScore
    target.lastUpdateTick = assertTick(raw.lastUpdateTick, `emergence.${raw.ruleId}.lastUpdateTick`)
    target.lastTransitionTick = raw.lastTransitionTick === null
      ? null
      : assertTick(raw.lastTransitionTick, `emergence.${raw.ruleId}.lastTransitionTick`)
    target.activations = assertTick(raw.activations, `emergence.${raw.ruleId}.activations`)
    target.deactivations = assertTick(raw.deactivations, `emergence.${raw.ruleId}.deactivations`)
    target.consumedThroughSequence = assertTick(raw.consumedThroughSequence ?? 0, 'emergence.consumedThroughSequence')
    target.consumedEpisodeIds.clear()
    for (const id of raw.consumedEpisodeIds.slice(-maxConsumedIds)) target.consumedEpisodeIds.add(id)
    target.provenance.splice(
      0,
      target.provenance.length,
      ...raw.provenance.map((p) =>
        Object.freeze({
          ...p,
          episodeIds: Object.freeze([...p.episodeIds]),
          eventSequences: Object.freeze([...p.eventSequences]),
        }),
      ),
    )
    target.latestProgress = Object.freeze({
      ...raw.latestProgress,
      qualifyingEpisodeIds: Object.freeze([...raw.latestProgress.qualifyingEpisodeIds]),
      blockedReasons: Object.freeze([...raw.latestProgress.blockedReasons]),
    })
  }
  const knownTraitIds = new Set(registry.rules.map((r) => r.traitId))
  for (const traitId of data.everActivatedTraits) {
    if (!knownTraitIds.has(traitId)) {
      throw new Error(`Serialized emergence everActivatedTraits contains unknown trait: ${traitId}`)
    }
  }
  state.everActivatedTraits = new Set(data.everActivatedTraits)
  state.totalActivations = assertTick(data.totalActivations, 'emergence.totalActivations')
  state.totalDeactivations = assertTick(data.totalDeactivations, 'emergence.totalDeactivations')
  state.totalIntensityDelta = assertFinite(data.totalIntensityDelta, 'emergence.totalIntensityDelta')
  state.lastUpdateTick = assertTick(data.lastUpdateTick, 'emergence.lastUpdateTick')
  let activationsCheck = 0
  let deactivationsCheck = 0
  for (const ruleState of state.rules.values()) {
    activationsCheck += ruleState.activations
    deactivationsCheck += ruleState.deactivations
  }
  if (
    state.totalActivations !== activationsCheck ||
    state.totalDeactivations !== deactivationsCheck ||
    state.everActivatedTraits.size > registry.limits.maxEmergentTraitsPerRun ||
    state.totalActivations > registry.limits.maxTotalActivationsPerRun ||
    state.totalIntensityDelta < 0 ||
    state.totalIntensityDelta > registry.limits.maxTotalIntensityDeltaPerRun + 1e-9
  ) {
    throw new RangeError('Serialized emergence totals exceed registry limits or are inconsistent')
  }
  return state
}
