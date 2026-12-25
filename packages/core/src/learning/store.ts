import { AgentIdSchema, LIMITS, RunIdSchema } from '@traitverse/schema/index'
import type { AgentId, RunId } from '@traitverse/schema/index'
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

  return {
    runId: parsedRunId,
    agentId,
    baseConfig,
    runtimeConfig,
    emergenceRegistry,
    config,
    actionCapabilityMap,
    maxEventBuffer,
    memory: createEpisodicMemory(agentId, parsedRunId, {
      config: config.episodic,
      memoryCapacity,
    }),
    actionStats: createActionStatsState(config.actionStats),
    practice: createPracticeState(config.practice),
    traitDrift: createTraitDriftState(config.traitDrift),
    alliances: createAllianceState(config.alliances),
    emergence: createEmergenceRuntimeState(emergenceRegistry),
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
  if (input.traitEvidence && input.traitEvidence.length > 0) {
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

/**
 * Return a deeply frozen, detached snapshot exposing original template identity,
 * episodic memory, contextual action stats, bounded practice gains, runtime trait changes,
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
    originalTemplate: state.baseConfig.template,
    episodicMemory: snapshotEpisodicMemory(state.memory),
    actionStats: snapshotActionStats(state.actionStats, safeTick),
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

export function serializeAgentLearning(state: AgentLearningState): SerializedAgentLearningState {
  return Object.freeze({
    kind: 'agentLearningState',
    version: 1,
    runId: state.runId,
    agentId: state.agentId,
    characterId: state.baseConfig.characterId,
    nextEventSeq: state.nextEventSeq,
    lastUpdateTick: state.lastUpdateTick,
    memory: serializeEpisodicMemory(state.memory),
    actionStats: serializeActionStats(state.actionStats),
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
  const state = createAgentLearningState(baseConfig, data.runId, options)
  const memory = restoreEpisodicMemory(data.memory)
  if (memory.runId !== state.runId || memory.agentId !== state.agentId) {
    throw new Error('Serialized episodic memory identity mismatch')
  }
  const actionStats = restoreActionStats(data.actionStats)
  const practice = restorePracticeState(data.practice)
  const traitDrift = restoreTraitDriftState(data.traitDrift)
  const alliances = restoreAllianceState(data.alliances, state.agentId)
  const emergence = restoreEmergenceRuntimeState(data.emergence, state.emergenceRegistry)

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
    memory,
    actionStats,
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
