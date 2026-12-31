import { AgentIdSchema, ContentIdSchema, LIMITS, RunIdSchema } from '@traitverse/schema/index'
import type { AgentId, ObjectId, RunId } from '@traitverse/schema/index'
import {
  getEvolutionPacingProfile,
  resolveEvolutionPacingConfig,
  isEpisodeMeaningfulForPacing,
} from '../evolution/pacing'
import type { Run } from '../simulation/run'
import type { EvolutionPacingConfig, EvolutionPacingMode, EvolutionPacingProfile } from '../evolution/pacing'
import {
  canonicalizeContextKey,
  canonicalizeEpisodeTags,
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
import { CAPABILITY_KEYS } from '../personality/types'
import type {
  CapabilityKey,
  CharacterPersonalityConfig,
  TemporaryState,
} from '../personality/types'
import {
  clearActionStats,
  createActionStatsState,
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
  clearStrategyMemory,
  createStrategyMemoryState,
  invalidateFailedStrategiesForEvidence,
  recordStrategyOutcome,
  restoreStrategyMemory,
  serializeStrategyMemory,
  snapshotStrategyMemory,
} from './strategy-memory'
import { LEARNING_LIMITS } from './types'
import type {
  AgentLearningSnapshot,
  AgentLearningState,
  AllianceUpdateResult,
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
  // The original two-argument store API is the V1 compatibility entry point.
  // Simulation spawning and the public learning module use the run factory.
  return options === undefined
    ? initializeLearning(baseConfig, runId, {}, null)
    : createRunLearningState(baseConfig, runId, options)
}

export function createRunLearningState(
  baseConfig: CharacterPersonalityConfig,
  runId: RunId,
  options: CreateAgentLearningOptions = {},
): AgentLearningState {
  const pacing = resolveEvolutionPacingConfig(options.config?.evolutionPacing)
  return initializeLearning(baseConfig, runId, options, pacing)
}

/**
 * Apply a pacing selection to an entire newly spawned simulation. Keep the
 * scenario's custom rules and per-agent memory budgets. Never reset a live run.
 */
export function initializeRunLearning<T extends Pick<Run, 'actors' | 'tick' | 'id'>>(
  run: T,
  pacing: EvolutionPacingMode | EvolutionPacingConfig,
): T {
  if (run.tick !== 0 || run.actors.some(actor => actor.learning.nextEventSeq !== 1)) {
    throw new Error('Choose evolution pacing before the first learning event or simulation step')
  }
  const selection = resolveEvolutionPacingConfig(pacing)
  const states = run.actors.map(({ learning }) => initializeLearning(
    learning.baseConfig, run.id,
    { emergenceRegistry: learning.emergenceRegistry, config: learning.config },
    selection,
  ))
  run.actors.forEach((actor, index) => { actor.learning = states[index]! })
  return run
}

function initializeLearning(
  baseConfig: CharacterPersonalityConfig,
  runId: RunId,
  options: CreateAgentLearningOptions,
  pacing: EvolutionPacingConfig | null,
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
  const { evolutionPacing: _ignored, ...settings } = options.config ?? {}
  const config: LearningConfig = Object.freeze({
    ...settings,
    ...(settings.actionCapabilityMap && { actionCapabilityMap: Object.freeze({ ...settings.actionCapabilityMap }) }),
    ...(pacing && { evolutionPacing: pacing }),
  })
  const maxEventBuffer = config.maxEventBuffer ?? 256
  if (!Number.isInteger(maxEventBuffer) || maxEventBuffer < 1 || maxEventBuffer > LEARNING_LIMITS.hardMaxEventBuffer) {
    throw new RangeError(`learning.maxEventBuffer must be within [1, ${LEARNING_LIMITS.hardMaxEventBuffer}]`)
  }
  const customMappings = Object.entries(config.actionCapabilityMap ?? {})
  if (customMappings.filter(([id]) => !Object.hasOwn(DEFAULT_ACTION_CAPABILITY_MAP, id)).length > LIMITS.actions ||
      customMappings.some(([id, capability]) =>
        !ContentIdSchema.safeParse(id).success || !CAPABILITY_KEYS.includes(capability))) {
    throw new RangeError('Invalid learning action capability mapping')
  }
  const actionCapabilityMap = Object.freeze({
    ...DEFAULT_ACTION_CAPABILITY_MAP,
    ...config.actionCapabilityMap,
  })
  const memoryCapacity = assertUnit(baseConfig.capabilities.values.memoryCapacity, 'capabilities.memoryCapacity')
  const evolutionPacing = pacing && getEvolutionPacingProfile(pacing)
  const strategyMemory = createStrategyMemoryState(config.strategyMemory)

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
    actionStats: { ...createActionStatsState(config.actionStats), strategyMemory },
    strategyMemory,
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
  // A bare observation with no reward is not an attempt. In particular it
  // must not clear consecutive failures or dilute an established preference.
  if (episode.actionId !== null && episode.confidence > 0 &&
      (episode.kind !== 'observation' || episode.outcome !== 'neutral')) {
    actionUpdate = updateActionContextStats(state.actionStats, {
      tick: episode.tick,
      actionId: episode.actionId,
      contextKey: episode.contextKey,
      outcome: episode.outcome,
      reward: episode.reward * episode.confidence,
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
  }

  // Other agents' outcomes can inform preferences without being mistaken
  // for this agent's attempts, successful retries or practice.
  if (actionUpdate && episode.actionId !== null && episode.kind !== 'observation' &&
      (episode.source === 'self' || episode.kind === 'social')) {
    const strategyRes = recordStrategyOutcome(state.strategyMemory, {
      tick: episode.tick,
      actionId: episode.actionId,
      contextKey: episode.contextKey,
      outcome: episode.outcome,
      reward: episode.reward * episode.confidence,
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
    : input.practiceCapability ?? (episode.actionId && Object.hasOwn(state.actionCapabilityMap, episode.actionId)
      ? state.actionCapabilityMap[episode.actionId]! : null)
  // Actual movement ("travel") is practice even without a discovery.
  // A routine dispatch, idle rest or second-hand report is not practice.
  const meaningful = isEpisodeMeaningfulForPacing(episode, state.evolutionPacing).meaningful
  const movement = episode.tags.includes('travel') && episode.outcome === 'success'
  if (capability !== null && episode.source === 'self' && episode.confidence > 0 &&
      (meaningful || movement || state.evolutionPacing?.mode === 'disabled')) {
    practiceUpdate = applyPracticeGain(state.practice, state.baseConfig.capabilities, {
      tick: episode.tick,
      capability,
      outcome: episode.outcome,
      intensity: assertUnit(input.practiceIntensity ?? 1, 'practice.intensity') * episode.confidence,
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
      reward: episode.reward * episode.confidence,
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
    meaningful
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
  // Validate optional episode data before reserving a dedup key or lifting
  // a failure hold. A malformed report must not partially update the agent.
  if (input.recordEpisode) {
    canonicalizeContextKey(input.contextKey ?? undefined)
    canonicalizeEpisodeTags(input.tags)
    assertFinite(input.rewardHint ?? 0, 'evidence.rewardHint')
    assertUnit(input.salience ?? 0.5, 'evidence.salience')
  }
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
    subjectId: ingestion.record?.subjectId ?? null,
  })

  let invalidatedStrategyKeys: readonly string[] = Object.freeze([])
  let episodeResult: RecordLearningEpisodeResult | null = null

  if (ingestion.accepted && ingestion.record !== null) {
    const rec = ingestion.record
    state.lastUpdateTick = Math.max(state.lastUpdateTick, rec.tick)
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
          observedTick: rec.observedTick,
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
      const epSource = rec.source === 'contact' ? 'sight' : rec.source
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
        practiceCapability: null,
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

export { getActionRecommendation } from './action-stats'
export type { ActionRecommendation } from './action-stats'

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
    temporaryState: Object.freeze({ ...temporaryState }),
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
  const fresh = createRunLearningState(state.baseConfig, parsedRunId, {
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
    maxEventBuffer: state.maxEventBuffer,
    actionCapabilityMap: state.actionCapabilityMap,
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
  // A pre-pacing V1 save (missing field) and an explicit null both retain
  // the recorded rules, even when the host was spawned with standard pacing.
  const pacing = data.evolutionPacing == null ? null : resolveEvolutionPacingConfig(data.evolutionPacing)
  const state = initializeLearning(baseConfig, data.runId, {
    ...options,
    config: {
      ...options?.config,
      maxEventBuffer: data.maxEventBuffer ?? options?.config?.maxEventBuffer,
      actionCapabilityMap: data.actionCapabilityMap ?? options?.config?.actionCapabilityMap,
    },
  }, pacing)
  if (data.agentId !== state.agentId) throw new Error('Serialized learning agent identity mismatch')
  const effectivePacing = state.evolutionPacing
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
    config: Object.freeze({
      ...state.config,
      episodic: memory.config,
      actionStats: actionStats.config,
      practice: practice.config,
      traitDrift: traitDrift.config,
      alliances: alliances.config,
      strategyMemory: strategyMemory.config,
      evidenceIngestion: evidenceIngestion.config,
    }),
    memory,
    actionStats: { ...actionStats, strategyMemory },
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
