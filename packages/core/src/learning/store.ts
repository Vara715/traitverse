import { AgentIdSchema, LIMITS, RunIdSchema } from '@traitverse/schema/index'
import type { AgentId, ObjectId, RunId } from '@traitverse/schema/index'
import {
  getEvolutionPacingProfile,
  isEpisodeMeaningfulForPacing,
} from '../evolution/pacing'
import type { EvolutionPacingConfig, EvolutionPacingProfile } from '../evolution/pacing'
import {
  clearEpisodicMemory,
  createEpisodicMemory,
  decayEpisodicMemory,
  recordEpisode,
  restoreEpisodicMemory,
  serializeEpisodicMemory,
  snapshotEpisodicMemory,
} from '../memory/episodic/store'
import {
  MAX_RUNTIME_CHANGE_HISTORY,
  createEmptyRuntimeTraitChanges,
  createPersonalityConfig,
  resolveEffectiveTraits,
} from '../personality/config'
import { computeEffectiveDimensions } from '../personality/formula'
import { DEFAULT_TEMPORARY_STATE, assertFinite, assertUnit } from '../personality/state'
import type {
  CapabilityKey,
  CharacterPersonalityConfig,
  TemporaryState,
} from '../personality/types'
import {
  clearActionStats,
  createActionStatsState,
  getContextualActionValueEstimate,
  restoreActionStats,
  serializeActionStats,
  snapshotActionStats,
  updateActionContextStats,
} from './action-stats'
import {
  DEFAULT_EMERGENCE_REGISTRY,
  extendTraitCatalogWithEmergence,
  parseEmergenceRegistry,
} from './emergence-registry'
import {
  clearEmergenceRuntimeState,
  createEmergenceRuntimeState,
  evaluateEmergence,
  restoreEmergenceRuntimeState,
  serializeEmergenceRuntimeState,
  snapshotEmergence,
} from './emergence-runtime'
import {
  clearEvidenceIngestion,
  createEvidenceIngestionState,
  ingestEvidence,
  restoreEvidenceIngestion,
  serializeEvidenceIngestion,
  snapshotEvidenceIngestion,
} from './evidence-ingestion'
import type { EvidenceIngestionResult, ObservedEvidenceInput } from './evidence-ingestion'
import {
  applyPracticeGain,
  clearAllianceState,
  clearPracticeState,
  createAllianceState,
  createPracticeState,
  createTraitDriftState,
  getEffectiveCapabilities,
  recordTraitEvidence,
  restoreAllianceState,
  restorePracticeState,
  restoreTraitDriftState,
  serializeAllianceState,
  serializePracticeState,
  serializeTraitDriftState,
  snapshotAlliances,
  snapshotPractice,
  snapshotTraitDrift,
  updateAllianceRelation,
} from './practice-and-drift'
import {
  buildStrategyKey,
  clearStrategyMemory,
  createStrategyMemoryState,
  evaluateReconsideration,
  extractProblemSignature,
  invalidateFailedStrategiesForEvidence,
  recordStrategyOutcome,
  restoreStrategyMemory,
  serializeStrategyMemory,
  snapshotStrategyMemory,
  suggestTransferredStrategies,
} from './strategy-memory'
import type {
  StrategyReconsiderationDecision,
  StrategyTransferSuggestions,
} from './strategy-memory'
import { LEARNING_LIMITS } from './types'
import type {
  AgentLearningSnapshot,
  AgentLearningState,
  AllianceUpdateResult,
  ContextualActionValueEstimate,
  EmergenceProvenanceRecord,
  EmergenceRegistry,
  LearningConfig,
  LearningEpisodeInput,
  LearningEvent,
  RecordLearningEpisodeResult,
  SerializedAgentLearningState,
  TraitDriftOutcome,
} from './types'

const DEFAULT_ACTION_CAPABILITY_MAP: Readonly<Record<string, CapabilityKey>> = Object.freeze({
  walk: 'moveSpeed',
  navigate: 'moveSpeed',
  explore: 'perceptionRange',
  inspect: 'perceptionRange',
  collect: 'interactionSkill',
  interact: 'interactionSkill',
  solve_puzzle: 'puzzleProficiency',
  solve_center_puzzle: 'puzzleProficiency',
  rest: 'maxEnergy',
  replan: 'planningCapacity',
})

function assertTick(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 0 || value > LIMITS.tick) {
    throw new RangeError(`${label} must be an integer within [0, ${LIMITS.tick}], received ${String(value)}`)
  }
  return value
}

function pushEvent(state: AgentLearningState, event: LearningEvent): void {
  state.events.push(Object.freeze(event))
  if (state.events.length > state.maxEventBuffer) {
    state.events.splice(0, state.events.length - state.maxEventBuffer)
  }
}

function nextSeq(state: AgentLearningState): number {
  return state.nextEventSeq++
}

export interface CreateAgentLearningOptions {
  readonly emergenceRegistry?: EmergenceRegistry | undefined
  readonly config?: LearningConfig | undefined
}

/**
 * Create a fresh, isolated, run-scoped learning state bound to an untouched
 * authored `CharacterPersonalityConfig` and validated `EmergenceRegistry`.
 */
export function createAgentLearningState(
  baseConfig: CharacterPersonalityConfig,
  runId: RunId,
  options?: CreateAgentLearningOptions,
): AgentLearningState {
  const parsedRunId = RunIdSchema.parse(runId)
  const agentId: AgentId = AgentIdSchema.parse(`agent:${baseConfig.characterId}`)
  const emergenceRegistry = options?.emergenceRegistry
    ? parseEmergenceRegistry(
        options.emergenceRegistry,
        new Set(baseConfig.catalog.map((trait) => trait.id)),
      )
    : DEFAULT_EMERGENCE_REGISTRY
  const unifiedCatalog = extendTraitCatalogWithEmergence(baseConfig.catalog, emergenceRegistry)
  const runtimeConfig = createPersonalityConfig({
    template: baseConfig.template,
    catalog: unifiedCatalog,
    capabilities: baseConfig.capabilities.values,
    budgetMode: baseConfig.budgetMode,
    calibration: baseConfig.calibration,
  })
  const config: LearningConfig = Object.freeze({ ...options?.config })
  const maxEventBuffer = config.maxEventBuffer ?? 256
  if (!Number.isInteger(maxEventBuffer) || maxEventBuffer < 1 || maxEventBuffer > LEARNING_LIMITS.hardMaxEventBuffer) {
    throw new RangeError(`learning.maxEventBuffer must be within [1, ${LEARNING_LIMITS.hardMaxEventBuffer}]`)
  }
  const actionCapabilityMap = Object.freeze({
    ...DEFAULT_ACTION_CAPABILITY_MAP,
    ...config.actionCapabilityMap,
  })
  const memoryCapacity = assertUnit(baseConfig.capabilities.values.memoryCapacity, 'capabilities.memoryCapacity')
  const evolutionPacing: EvolutionPacingProfile | null = config.evolutionPacing !== undefined
    ? getEvolutionPacingProfile(config.evolutionPacing)
    : null

  return {
    runId: parsedRunId,
    agentId,
    baseConfig,
    runtimeConfig,
    emergenceRegistry,
    evolutionPacing,
    config,
    actionCapabilityMap,
    maxEventBuffer,
    memory: createEpisodicMemory(agentId, parsedRunId, {
      config: config.episodic,
      memoryCapacity,
    }),
    actionStats: createActionStatsState(config.actionStats),
    strategyMemory: createStrategyMemoryState(config.strategyMemory),
    evidenceIngestion: createEvidenceIngestionState(config.evidenceIngestion),
    practice: createPracticeState(config.practice, evolutionPacing),
    traitDrift: createTraitDriftState(config.traitDrift, evolutionPacing),
    alliances: createAllianceState(config.alliances),
    emergence: createEmergenceRuntimeState(emergenceRegistry, { pacing: evolutionPacing }),
    traitChanges: createEmptyRuntimeTraitChanges(),
    nextEventSeq: 1,
    lastUpdateTick: 0,
    events: [],
  }
}

function emitEmergenceTransitions(
  state: AgentLearningState,
  transitions: readonly EmergenceProvenanceRecord[],
): number {
  for (const prov of transitions) {
    pushEvent(state, {
      type: 'emergenceTransition',
      runId: state.runId,
      agentId: state.agentId,
      tick: prov.tick,
      sequence: nextSeq(state),
      ruleId: prov.ruleId,
      traitId: prov.traitId,
      transition: prov.transition,
      delta: prov.delta,
      nextIntensity: prov.nextIntensity,
      score: prov.score,
      threshold: prov.threshold,
      episodeIds: Object.freeze([...prov.episodeIds]),
      eventSequences: Object.freeze([...prov.eventSequences]),
    })
  }
  return transitions.length
}

/**
 * Record one experience episode and apply bounded contextual action updates,
 * diminishing-returns capability practice gains, social alliance updates,
 * slow multi-event trait drift, and validated emergence rule evaluation.
 */
export function recordLearningEpisode(
  state: AgentLearningState,
  input: LearningEpisodeInput,
): RecordLearningEpisodeResult {
  const beforeSeq = state.nextEventSeq
  const recorded = recordEpisode(state.memory, input)
  const { episode } = recorded
  if (episode.tick > state.lastUpdateTick) state.lastUpdateTick = episode.tick

  pushEvent(state, {
    type: 'episodeRecorded',
    runId: state.runId,
    agentId: state.agentId,
    tick: episode.tick,
    sequence: nextSeq(state),
    episodeId: episode.id,
    kind: episode.kind,
    outcome: episode.outcome,
    actionId: episode.actionId,
    contextKey: episode.contextKey,
    reward: episode.reward,
    rewardClamped: recorded.rewardClamped,
    eventSequence: episode.evidenceRef.eventSequence,
  })

  const liveCapabilities = getEffectiveCapabilities(state.baseConfig.capabilities, state.practice)
  const effectiveDims = computeEffectiveDimensions(state.runtimeConfig, {
    traitChanges: state.traitChanges,
    ...(input.temporaryState ? { context: { state: input.temporaryState } } : {}),
  })
  const learningRateDim = input.learningRateDimension ?? effectiveDims.values.learningRate

  let actionUpdate = null
  if (episode.actionId !== null) {
    actionUpdate = updateActionContextStats(state.actionStats, {
      tick: episode.tick,
      actionId: episode.actionId,
      contextKey: episode.contextKey,
      outcome: episode.outcome,
      reward: episode.reward,
      episodeId: episode.id,
      learningRateDimension: learningRateDim,
      learningCapacity: liveCapabilities.values.learningCapacity,
    })
    pushEvent(state, {
      type: 'actionStatsUpdated',
      runId: state.runId,
      agentId: state.agentId,
      tick: episode.tick,
      sequence: nextSeq(state),
      actionId: actionUpdate.stats.actionId,
      contextKey: actionUpdate.stats.contextKey,
      previousValue: actionUpdate.previousValue,
      nextValue: actionUpdate.nextValue,
      reward: actionUpdate.clampedReward,
      alphaApplied: actionUpdate.alphaApplied,
      uncertainty: actionUpdate.nextUncertainty,
      count: actionUpdate.stats.count,
      episodeId: episode.id,
    })

    const strategyRes = recordStrategyOutcome(state.strategyMemory, {
      tick: episode.tick,
      actionId: episode.actionId,
      contextKey: episode.contextKey,
      outcome: episode.outcome,
      reward: episode.reward,
      episodeId: episode.id,
      subjectId: episode.subjectId,
      domain: input.problemDomain,
      failureReason: input.failureReason,
      tags: episode.tags,
    })
    pushEvent(state, {
      type: 'strategyUpdated',
      runId: state.runId,
      agentId: state.agentId,
      tick: episode.tick,
      sequence: nextSeq(state),
      strategyKey: strategyRes.record.strategyKey,
      actionId: strategyRes.record.actionId,
      outcomeClass: strategyRes.record.outcomeClass,
      smoothedValue: strategyRes.record.smoothedValue,
      reconsiderationStatus: strategyRes.reconsiderationStatus,
      episodeId: episode.id,
    })
  }

  let practiceUpdate = null
  const capability = input.practiceCapability === null
    ? null
    : input.practiceCapability ?? (episode.actionId ? state.actionCapabilityMap[episode.actionId] ?? null : null)
  if (capability !== null) {
    practiceUpdate = applyPracticeGain(state.practice, state.baseConfig.capabilities, {
      tick: episode.tick,
      capability,
      outcome: episode.outcome,
      intensity: input.practiceIntensity ?? 1,
      episodeId: episode.id,
      learningRateDimension: learningRateDim,
      learningCapacity: liveCapabilities.values.learningCapacity,
    })
    if (practiceUpdate.applied) {
      pushEvent(state, {
        type: 'practiceGainApplied',
        runId: state.runId,
        agentId: state.agentId,
        tick: episode.tick,
        sequence: nextSeq(state),
        capability: practiceUpdate.capability,
        previousValue: practiceUpdate.previousValue,
        nextValue: practiceUpdate.nextValue,
        delta: practiceUpdate.delta,
        cumulativeGain: practiceUpdate.cumulativeGain,
        episodeId: episode.id,
      })
    }
  }

  let allianceUpdate: AllianceUpdateResult | null = null
  if (
    episode.counterpartAgentId !== null &&
    episode.counterpartAgentId !== state.agentId &&
    (input.allianceInteraction !== undefined && input.allianceInteraction !== null
      ? true
      : episode.kind === 'social')
  ) {
    const interactionKind = input.allianceInteraction ??
      (episode.outcome === 'failure' ? 'conflict' : episode.outcome === 'success' || episode.outcome === 'partial' ? 'cooperation' : 'neutral')
    allianceUpdate = updateAllianceRelation(state.alliances, state.agentId, {
      tick: episode.tick,
      counterpartAgentId: episode.counterpartAgentId,
      kind: interactionKind,
      reward: episode.reward,
      episodeId: episode.id,
    })
    if (allianceUpdate.transition !== null) {
      pushEvent(state, {
        type: 'allianceChanged',
        runId: state.runId,
        agentId: state.agentId,
        tick: episode.tick,
        sequence: nextSeq(state),
        counterpartAgentId: allianceUpdate.relation.counterpartAgentId,
        transition: allianceUpdate.transition,
        trust: allianceUpdate.relation.trust,
        evidenceEpisodeIds: Object.freeze([...allianceUpdate.relation.evidenceEpisodeIds]),
      })
    }
  }

  const traitDriftOutcomes: TraitDriftOutcome[] = []
  if (
    input.traitEvidence &&
    input.traitEvidence.length > 0 &&
    isEpisodeMeaningfulForPacing(episode, state.evolutionPacing).meaningful
  ) {
    for (const evidence of input.traitEvidence) {
      const outcome = recordTraitEvidence(
        state.traitDrift,
        {
          traitId: evidence.traitId,
          tick: episode.tick,
          signedStrength: evidence.signedStrength,
          episodeId: episode.id,
          eventSequence: episode.evidenceRef.eventSequence,
          reason: evidence.reason,
        },
        state.runtimeConfig,
        state.traitChanges,
      )
      state.traitChanges = outcome.nextTraitChanges
      traitDriftOutcomes.push(outcome)
      if (outcome.applied) {
        pushEvent(state, {
          type: 'traitDrifted',
          runId: state.runId,
          agentId: state.agentId,
          tick: episode.tick,
          sequence: nextSeq(state),
          traitId: outcome.traitId,
          previousIntensity: outcome.previousIntensity,
          nextIntensity: outcome.nextIntensity,
          delta: outcome.delta,
          episodeIds: Object.freeze([...outcome.evidenceEpisodeIds]),
          eventSequences: Object.freeze([...outcome.eventSequences]),
        })
      }
    }
  }

  const emergenceResult = evaluateEmergence(
    state.emergence,
    state.memory,
    episode.tick,
    state.runtimeConfig,
    state.traitChanges,
  )
  state.traitChanges = emergenceResult.nextTraitChanges
  emitEmergenceTransitions(state, emergenceResult.transitions)

  return Object.freeze({
    episode,
    actionUpdate,
    practiceUpdate,
    allianceUpdate,
    traitDriftOutcomes: Object.freeze(traitDriftOutcomes),
    emergenceTransitions: emergenceResult.transitions,
    eventsEmitted: state.nextEventSeq - beforeSeq,
  })
}

/**
 * Advance episodic decay, staleness, and emergence hysteresis/deactivation checks to `tick`.
 */
export function stepLearningDecay(
  state: AgentLearningState,
  tick: number,
): readonly EmergenceProvenanceRecord[] {
  const safeTick = assertTick(tick, 'learning.stepTick')
  decayEpisodicMemory(state.memory, safeTick)
  const result = evaluateEmergence(
    state.emergence,
    state.memory,
    safeTick,
    state.runtimeConfig,
    state.traitChanges,
  )
  state.traitChanges = result.nextTraitChanges
  emitEmergenceTransitions(state, result.transitions)
  if (safeTick > state.lastUpdateTick) state.lastUpdateTick = safeTick
  return result.transitions
}

export function evaluateLearningEmergence(
  state: AgentLearningState,
  tick = state.lastUpdateTick,
): readonly EmergenceProvenanceRecord[] {
  const safeTick = assertTick(tick, 'learning.evaluateTick')
  const result = evaluateEmergence(
    state.emergence,
    state.memory,
    safeTick,
    state.runtimeConfig,
    state.traitChanges,
  )
  state.traitChanges = result.nextTraitChanges
  emitEmergenceTransitions(state, result.transitions)
  if (safeTick > state.lastUpdateTick) state.lastUpdateTick = safeTick
  return result.transitions
}

export interface IngestObservedEvidenceOptions extends Omit<ObservedEvidenceInput, 'selfAgentId'> {
  readonly recordEpisode?: boolean | undefined
  readonly problemDomain?: string | undefined
}

export interface IngestObservedEvidenceOutcome {
  readonly ingestion: EvidenceIngestionResult
  readonly invalidatedStrategyKeys: readonly string[]
  readonly episodeResult: RecordLearningEpisodeResult | null
}

/**
 * Ingest validated, observation-only evidence into an agent's learning state,
 * deduplicating repeat reports, invalidating stale failed strategies when new
 * evidence changes the context, and optionally recording a weighted episode.
 */
export function ingestObservedEvidence(
  state: AgentLearningState,
  input: IngestObservedEvidenceOptions,
): IngestObservedEvidenceOutcome {
  const ingestion = ingestEvidence(state.evidenceIngestion, {
    ...input,
    selfAgentId: state.agentId,
  })
  pushEvent(state, {
    type: 'evidenceIngested',
    runId: state.runId,
    agentId: state.agentId,
    tick: input.tick,
    sequence: nextSeq(state),
    source: input.source,
    eventType: input.eventType,
    effectiveConfidence: ingestion.record?.effectiveConfidence ?? 0,
    accepted: ingestion.accepted,
    subjectId: input.subjectId ?? null,
  })

  let invalidatedStrategyKeys: readonly string[] = Object.freeze([])
  let episodeResult: RecordLearningEpisodeResult | null = null

  if (ingestion.accepted && ingestion.record !== null) {
    const rec = ingestion.record
    if (rec.shouldInvalidateFailures && rec.invalidationReason !== null) {
      const hasTarget =
        rec.actionId !== null ||
        rec.subjectId !== null ||
        rec.targetKind !== null ||
        (input.contextKey !== undefined && input.contextKey !== null) ||
        (input.tags !== undefined && input.tags.length > 0)
      if (hasTarget) {
        invalidatedStrategyKeys = invalidateFailedStrategiesForEvidence(state.strategyMemory, {
          tick: rec.tick,
          reason: rec.invalidationReason,
          ...(rec.actionId !== null ? { actionId: rec.actionId } : {}),
          ...(rec.subjectId !== null ? { subjectId: rec.subjectId } : {}),
          ...(rec.targetKind !== null ? { targetKind: rec.targetKind } : {}),
          ...(input.contextKey ? { contextKey: input.contextKey } : {}),
          ...(input.tags ? { tags: input.tags } : {}),
        })
        if (invalidatedStrategyKeys.length > 0) {
          state.evidenceIngestion.invalidatedStrategyCount += invalidatedStrategyKeys.length
          pushEvent(state, {
            type: 'strategyInvalidated',
            runId: state.runId,
            agentId: state.agentId,
            tick: rec.tick,
            sequence: nextSeq(state),
            reason: rec.invalidationReason,
            invalidatedKeys: invalidatedStrategyKeys,
          })
        }
      }
    }

    if (input.recordEpisode) {
      const epKind = rec.eventType === 'discovery'
        ? 'discovery'
        : rec.eventType === 'actionOutcome'
          ? 'actionOutcome'
          : 'observation'
      const epSource = rec.source === 'contact' ? 'self' : rec.source
      const isObjectSubject = rec.subjectId !== null && rec.subjectId.startsWith('object:')
      const isAgentSubject = rec.subjectId !== null && rec.subjectId.startsWith('agent:')
      const subjectId = isObjectSubject || isAgentSubject
        ? (rec.subjectId as ObjectId | AgentId)
        : null
      const counterpartAgentId = rec.reporterId !== null && rec.reporterId.startsWith('agent:')
        ? (rec.reporterId as AgentId)
        : null
      episodeResult = recordLearningEpisode(state, {
        tick: rec.tick,
        kind: epKind,
        contextKey: input.contextKey ?? undefined,
        actionId: rec.actionId,
        subjectId,
        counterpartAgentId,
        outcome: (input.rewardHint ?? 0) > 0 ? 'success' : (input.rewardHint ?? 0) < 0 ? 'failure' : 'neutral',
        reward: input.rewardHint ?? 0,
        salience: input.salience ?? 0.5,
        confidence: rec.effectiveConfidence,
        tags: input.tags,
        source: epSource,
        problemDomain: input.problemDomain,
        evidenceRef: {
          decisionTick: rec.observedTick,
          detail: rec.detail || null,
        },
        detail: rec.detail,
      })
    }
  }

  return Object.freeze({
    ingestion,
    invalidatedStrategyKeys,
    episodeResult,
  })
}

export interface ActionRecommendation {
  readonly actionId: string
  readonly contextKey: string
  readonly estimate: ContextualActionValueEstimate
  readonly reconsideration: StrategyReconsiderationDecision
  readonly transfer: StrategyTransferSuggestions
}

/**
 * Pure, read-only, zero-RNG recommendation combining contextual value estimation,
 * cross-problem strategy transfer, and failure reconsideration status.
 */
export function getActionRecommendation(
  state: AgentLearningState,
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
  const signature = extractProblemSignature({
    actionId: input.actionId,
    contextKey: input.contextKey,
    targetKind: input.targetKind,
    domain: input.domain,
    tags: input.tags,
  })
  const strategyKey = buildStrategyKey(input.actionId, input.contextKey)
  const reconsideration = evaluateReconsideration(state.strategyMemory, strategyKey, safeTick, signature)
  const transfer = suggestTransferredStrategies(state.strategyMemory, signature, safeTick, {
    excludeContextKey: input.contextKey,
  })
  return Object.freeze({
    actionId: input.actionId,
    contextKey: input.contextKey,
    estimate,
    reconsideration,
    transfer,
  })
}

/**
 * Return a deeply frozen, detached snapshot exposing original template identity,
 * temporary state, episodic memory, contextual action stats, strategy memory,
 * evidence ingestion summary, bounded practice gains, runtime trait changes,
 * drift progress, alliances, emergence progress/provenance, and derived dimensions.
 */
export function snapshotAgentLearning(
  state: AgentLearningState,
  temporaryState: TemporaryState = DEFAULT_TEMPORARY_STATE,
  tick = state.lastUpdateTick,
): AgentLearningSnapshot {
  const safeTick = assertTick(tick, 'learning.snapshotTick')
  const effectiveTraits = resolveEffectiveTraits(state.runtimeConfig, state.traitChanges)
  const effectiveDimensions = computeEffectiveDimensions(state.runtimeConfig, {
    traitChanges: state.traitChanges,
    context: { state: temporaryState },
  })
  return Object.freeze({
    kind: 'agentLearningSnapshot',
    runId: state.runId,
    agentId: state.agentId,
    tick: safeTick,
    evolutionPacing: state.evolutionPacing?.mode ?? 'legacy',
    originalTemplate: state.baseConfig.template,
    temporaryState,
    episodicMemory: snapshotEpisodicMemory(state.memory),
    actionStats: snapshotActionStats(state.actionStats, safeTick),
    strategyMemory: snapshotStrategyMemory(state.strategyMemory, safeTick),
    evidenceIngestion: snapshotEvidenceIngestion(state.evidenceIngestion, safeTick),
    practice: snapshotPractice(state.practice, state.baseConfig.capabilities, safeTick),
    traitChanges: state.traitChanges,
    traitDrift: snapshotTraitDrift(state.traitDrift, safeTick),
    alliances: snapshotAlliances(state.alliances, safeTick),
    emergence: snapshotEmergence(state.emergence, safeTick),
    effectiveTraits,
    effectiveDimensions,
  })
}

export function drainLearningEvents(state: AgentLearningState): readonly LearningEvent[] {
  const drained = state.events.map((event) => {
    if (event.type === 'traitDrifted' || event.type === 'emergenceTransition') {
      return Object.freeze({
        ...event,
        episodeIds: Object.freeze([...event.episodeIds]),
        eventSequences: Object.freeze([...event.eventSequences]),
      })
    }
    if (event.type === 'allianceChanged') {
      return Object.freeze({
        ...event,
        evidenceEpisodeIds: Object.freeze([...event.evidenceEpisodeIds]),
      })
    }
    if (event.type === 'strategyInvalidated') {
      return Object.freeze({
        ...event,
        invalidatedKeys: Object.freeze([...event.invalidatedKeys]),
      })
    }
    return Object.freeze({ ...event })
  })
  state.events = []
  return Object.freeze(drained)
}

/**
 * Restart learning for a new run ID, clearing ALL learned values, episodic memories,
 * practice gains, alliances, trait drift evidence, emergence state, and evolved traits,
 * while preserving the exact untouched original `CharacterPersonalityConfig` template.
 */
export function restartAgentLearning(
  state: AgentLearningState,
  newRunId: RunId,
): AgentLearningState {
  const parsedRunId = RunIdSchema.parse(newRunId)
  if (parsedRunId === state.runId) {
    throw new Error('Restart requires a fresh run ID')
  }
  const fresh = createAgentLearningState(state.baseConfig, parsedRunId, {
    emergenceRegistry: state.emergenceRegistry,
    config: state.config,
  })
  pushEvent(fresh, {
    type: 'learningReset',
    runId: parsedRunId,
    agentId: fresh.agentId,
    tick: 0,
    sequence: nextSeq(fresh),
    previousRunId: state.runId,
  })
  return fresh
}

/**
 * Clear an existing learning state in place (useful when callers keep the same object handle).
 * Prefer `restartAgentLearning(state, newRunId)` across runs so run IDs remain distinct.
 */
export function clearAgentLearningInPlace(state: AgentLearningState): void {
  clearEpisodicMemory(state.memory)
  clearActionStats(state.actionStats)
  clearStrategyMemory(state.strategyMemory)
  clearEvidenceIngestion(state.evidenceIngestion)
  clearPracticeState(state.practice)
  state.traitDrift.traits.clear()
  state.traitDrift.totalAbsDelta = 0
  state.traitDrift.totalChanges = 0
  state.traitDrift.lastUpdateTick = 0
  clearAllianceState(state.alliances)
  clearEmergenceRuntimeState(state.emergence)
  state.traitChanges = createEmptyRuntimeTraitChanges()
  state.nextEventSeq = 1
  state.lastUpdateTick = 0
  state.events = []
}

function serializeEvolutionPacing(
  profile: EvolutionPacingProfile | null,
  config: LearningConfig,
): EvolutionPacingConfig | null {
  if (profile === null) return null
  if (config.evolutionPacing && typeof config.evolutionPacing === 'object') {
    return Object.freeze({ ...config.evolutionPacing })
  }
  return Object.freeze({ mode: profile.mode })
}

export function serializeAgentLearning(state: AgentLearningState): SerializedAgentLearningState {
  return Object.freeze({
    kind: 'agentLearningState',
    version: 1,
    runId: state.runId,
    agentId: state.agentId,
    characterId: state.baseConfig.characterId,
    nextEventSeq: state.nextEventSeq,
    lastUpdateTick: state.lastUpdateTick,
    evolutionPacing: serializeEvolutionPacing(state.evolutionPacing, state.config),
    memory: serializeEpisodicMemory(state.memory),
    actionStats: serializeActionStats(state.actionStats),
    strategyMemory: serializeStrategyMemory(state.strategyMemory),
    evidenceIngestion: serializeEvidenceIngestion(state.evidenceIngestion),
    practice: serializePracticeState(state.practice),
    traitChanges: state.traitChanges,
    traitDrift: serializeTraitDriftState(state.traitDrift),
    alliances: serializeAllianceState(state.alliances),
    emergence: serializeEmergenceRuntimeState(state.emergence),
  })
}

export function restoreAgentLearning(
  data: SerializedAgentLearningState,
  baseConfig: CharacterPersonalityConfig,
  options?: CreateAgentLearningOptions,
): AgentLearningState {
  if (data.kind !== 'agentLearningState' || data.version !== 1) {
    throw new Error('Unsupported serialized agent learning state format')
  }
  if (data.characterId !== baseConfig.characterId) {
    throw new Error(`Serialized learning state belongs to ${data.characterId}, expected ${baseConfig.characterId}`)
  }
  let mergedConfig: LearningConfig
  if (data.evolutionPacing !== undefined && data.evolutionPacing !== null) {
    mergedConfig = { ...options?.config, evolutionPacing: data.evolutionPacing }
  } else if (data.evolutionPacing === null && options?.config) {
    const { evolutionPacing: _ignored, ...restConfig } = options.config
    mergedConfig = restConfig
  } else {
    mergedConfig = { ...options?.config }
  }
  const state = createAgentLearningState(baseConfig, data.runId, {
    ...options,
    config: mergedConfig,
  })
  const effectivePacing: EvolutionPacingProfile | null = data.evolutionPacing === null
    ? null
    : state.evolutionPacing
  const memory = restoreEpisodicMemory(data.memory)
  if (memory.runId !== state.runId || memory.agentId !== state.agentId) {
    throw new Error('Serialized episodic memory identity mismatch')
  }
  const actionStats = restoreActionStats(data.actionStats)
  const strategyMemory = data.strategyMemory !== undefined
    ? restoreStrategyMemory(data.strategyMemory)
    : createStrategyMemoryState(state.config.strategyMemory)
  const evidenceIngestion = data.evidenceIngestion !== undefined
    ? restoreEvidenceIngestion(data.evidenceIngestion)
    : createEvidenceIngestionState(state.config.evidenceIngestion)
  const practice = restorePracticeState(data.practice, effectivePacing)
  const traitDrift = restoreTraitDriftState(data.traitDrift, effectivePacing)
  const alliances = restoreAllianceState(data.alliances, state.agentId)
  const emergence = restoreEmergenceRuntimeState(data.emergence, state.emergenceRegistry, {
    pacing: effectivePacing,
  })

  // Validate traitChanges against unified runtimeConfig and freeze.
  if (data.traitChanges.kind !== 'runtimeTraitChanges') {
    throw new Error('Serialized traitChanges kind mismatch')
  }
  if (!Array.isArray(data.traitChanges.history) || data.traitChanges.history.length > MAX_RUNTIME_CHANGE_HISTORY) {
    throw new RangeError(`Serialized traitChanges history exceeds limit of ${MAX_RUNTIME_CHANGE_HISTORY}`)
  }
  const validatedDeltas: Record<string, number> = {}
  for (const [traitId, delta] of Object.entries(data.traitChanges.intensityDeltas)) {
    const safeDelta = assertFinite(delta, `traitChanges.intensityDeltas.${traitId}`)
    if (safeDelta < -1 || safeDelta > 1) {
      throw new RangeError(`Serialized traitChanges delta out of bounds for ${traitId}: ${safeDelta}`)
    }
    validatedDeltas[traitId] = safeDelta
  }
  const traitChanges = Object.freeze({
    kind: 'runtimeTraitChanges' as const,
    intensityDeltas: Object.freeze(validatedDeltas),
    history: Object.freeze(data.traitChanges.history.map((h) => Object.freeze({ ...h }))),
    appliedCount: assertTick(data.traitChanges.appliedCount, 'traitChanges.appliedCount'),
  })
  resolveEffectiveTraits(state.runtimeConfig, traitChanges)

  return {
    ...state,
    evolutionPacing: effectivePacing,
    memory,
    actionStats,
    strategyMemory,
    evidenceIngestion,
    practice,
    traitDrift,
    alliances,
    emergence,
    traitChanges,
    nextEventSeq: Math.max(1, assertTick(data.nextEventSeq, 'learning.nextEventSeq')),
    lastUpdateTick: assertTick(data.lastUpdateTick, 'learning.lastUpdateTick'),
    events: [],
  }
}
