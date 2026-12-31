import type { AgentId, Configuration, DecisionRecord, RunId } from '@traitverse/schema/index'
import type { DecisionEvidence } from '../../decision/evidence'
import { createSimulation } from '../../index'
import type { CoreSimulation } from '../../index'
import { RandomStream } from '../../random/stream'
import type {
  AgentPendingTransition,
  FeasibleActionCandidate,
  PolicyActionId,
  PolicyEvictionPolicy,
  QActionEntry,
  QStateEntry,
  RewardConfig,
  RewardObservationState,
  TabularQHyperparameters,
  TabularQPolicyArtifact,
} from './types'
import {
  ACTION_SCHEMA_VERSION,
  DEFAULT_TABULAR_Q_POLICY_VERSION,
  OBSERVATION_SCHEMA_VERSION,
  POLICY_LIMITS,
  POLICY_NON_SCIENTIFIC_DISCLAIMER,
  POLICY_SCHEMA_VERSION,
  REWARD_SCHEMA_VERSION,
  TABULAR_Q_POLICY_ID,
} from './types'
import {
  applyStartRotationToConfig,
  computeGoalProgress,
  computeTransitionReward,
  createRewardConfig,
  encodeObservation,
  mapFeasibleActions,
  serializeObservationKey,
} from './encoding'
import {
  buildSignedPolicyArtifact,
  createTabularQHyperparameters,
  hashSeedSet,
  parsePolicyArtifact,
} from './tabular-q'
import { assertDisjointSeedSets } from './metadata'

export interface TrainTabularQPolicyOptions {
  readonly config: Configuration
  readonly trainingSeeds: readonly number[]
  readonly reservedEvaluationSeeds?: readonly number[] | undefined
  readonly rotations?: readonly number[] | undefined
  readonly policyVersion?: string | undefined
  readonly maxEpisodes?: number | undefined
  readonly maxTicksPerEpisode?: number | undefined
  readonly maxDecisionUpdates?: number | undefined
  readonly evictionPolicy?: PolicyEvictionPolicy | undefined
  readonly hyperparameters?: Partial<TabularQHyperparameters> | undefined
  readonly rewardConfig?: Partial<Omit<RewardConfig, 'schemaVersion'>> | undefined
  readonly createSimulationFn?:
    | ((
        config: Configuration,
        runId: RunId,
        hook?: (record: Readonly<DecisionRecord>, evidence: Readonly<DecisionEvidence>) => string | null,
      ) => CoreSimulation)
    | undefined
}

interface MutableQAction {
  value: number
  visits: number
}

interface MutableQState {
  readonly actions: Map<PolicyActionId, MutableQAction>
  totalVisits: number
  lastUpdatedEpisode: number
}

const MAX_SEED = 0xffff_ffff

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value
}

function lexicalCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function clampValue(value: number, min: number, max: number): number {
  if (value < min) return normalizeZero(min)
  if (value > max) return normalizeZero(max)
  return normalizeZero(value)
}

function validateTrainingSeeds(seeds: readonly number[]): number[] {
  if (seeds.length === 0) throw new Error('At least one training seed is required')
  if (seeds.length > POLICY_LIMITS.maxSeeds) {
    throw new Error(`Training seed set exceeds ${POLICY_LIMITS.maxSeeds} seeds`)
  }
  const seen = new Set<number>()
  const unique: number[] = []
  for (const seed of seeds) {
    if (!Number.isInteger(seed) || seed < 0 || seed > MAX_SEED) {
      throw new RangeError(`Training seed must be an integer in [0, ${MAX_SEED}]; received ${String(seed)}`)
    }
    if (seen.has(seed)) continue
    seen.add(seed)
    unique.push(normalizeZero(seed))
  }
  return unique
}

function resolveTrainingRotations(rotations: readonly number[] | undefined, startCount: number): number[] {
  if (!Number.isInteger(startCount) || startCount < 2) {
    throw new RangeError('Training requires at least two scenario start slots')
  }
  if (!rotations) {
    return Array.from({ length: startCount }, (_, idx) => idx)
  }
  if (rotations.length === 0) throw new Error('At least one rotation is required')
  const seen = new Set<number>()
  const out: number[] = []
  for (const rotation of rotations) {
    if (!Number.isInteger(rotation) || rotation < 0 || rotation >= startCount) {
      throw new RangeError(`Rotation must be an integer in [0, ${startCount - 1}]; received ${String(rotation)}`)
    }
    if (seen.has(rotation)) continue
    seen.add(rotation)
    out.push(normalizeZero(rotation))
  }
  return out
}

function maxQValue(
  state: MutableQState | undefined,
  candidates: readonly FeasibleActionCandidate[],
): number {
  if (!state || candidates.length === 0) return 0
  let best = -Infinity
  let found = false
  for (const candidate of candidates) {
    const entry = state.actions.get(candidate.actionClass)
    if (!entry) continue
    if (!found || entry.value > best) {
      best = entry.value
      found = true
    }
  }
  return found ? best : 0
}

function pickExplorationAction(
  candidates: readonly FeasibleActionCandidate[],
  state: MutableQState | undefined,
  epsilon: number,
  tieTolerance: number,
  rng: RandomStream,
): FeasibleActionCandidate | null {
  if (candidates.length === 0) return null
  if (rng.next() < epsilon) {
    const idx = Math.min(candidates.length - 1, Math.floor(rng.next() * candidates.length))
    return candidates[idx] ?? candidates[0] ?? null
  }
  let best: FeasibleActionCandidate | null = null
  let bestValue = -Infinity
  for (const candidate of candidates) {
    const value = state?.actions.get(candidate.actionClass)?.value ?? 0
    if (!best) {
      best = candidate
      bestValue = value
      continue
    }
    const diff = value - bestValue
    if (diff > tieTolerance) {
      best = candidate
      bestValue = value
    } else if (
      Math.abs(diff) <= tieTolerance &&
      (lexicalCompare(candidate.actionClass, best.actionClass) < 0 ||
        (candidate.actionClass === best.actionClass && lexicalCompare(candidate.actionId, best.actionId) < 0))
    ) {
      best = candidate
      bestValue = value
    }
  }
  return best
}

function exportSortedQTable(table: ReadonlyMap<string, MutableQState>): QStateEntry[] {
  const stateKeys = [...table.keys()].sort(lexicalCompare)
  const out: QStateEntry[] = []
  for (const stateKey of stateKeys) {
    const state = table.get(stateKey)
    if (!state) continue
    const actionEntries: QActionEntry[] = [...state.actions.entries()]
      .sort(([a], [b]) => lexicalCompare(a, b))
      .map(([action, entry]) => ({
        action,
        value: normalizeZero(entry.value),
        visits: entry.visits,
      }))
    out.push({
      stateKey,
      actions: actionEntries,
      totalVisits: state.totalVisits,
    })
  }
  return out
}

/**
 * Train a bounded, versioned tabular Q-learning policy using headless simulation episodes.
 * Guarantees deterministic training given identical configuration, seeds, rotations, and budgets.
 */
export function trainTabularQPolicy(options: TrainTabularQPolicyOptions): TabularQPolicyArtifact {
  const trainingSeeds = validateTrainingSeeds(options.trainingSeeds)
  if (options.reservedEvaluationSeeds !== undefined) {
    assertDisjointSeedSets(trainingSeeds, options.reservedEvaluationSeeds)
  }
  const rotations = resolveTrainingRotations(options.rotations, options.config.scenario.starts.length)
  const policyVersion = options.policyVersion ?? DEFAULT_TABULAR_Q_POLICY_VERSION
  const hyperparameters = createTabularQHyperparameters(options.hyperparameters)
  const rewardConfig = createRewardConfig(options.rewardConfig)
  const factory = options.createSimulationFn ?? createSimulation

  const availableEpisodes = trainingSeeds.length * rotations.length
  const maxEpisodes = options.maxEpisodes ?? Math.min(availableEpisodes, POLICY_LIMITS.maxEpisodes)
  if (!Number.isInteger(maxEpisodes) || maxEpisodes < 1 || maxEpisodes > POLICY_LIMITS.maxEpisodes) {
    throw new RangeError(`maxEpisodes must be an integer in [1, ${POLICY_LIMITS.maxEpisodes}]`)
  }
  const defaultTicks = options.config.scenario.tickLimit ?? 600
  const maxTicksPerEpisode = options.maxTicksPerEpisode ?? Math.min(defaultTicks, POLICY_LIMITS.maxTicksPerEpisode)
  if (!Number.isInteger(maxTicksPerEpisode) || maxTicksPerEpisode < 1 || maxTicksPerEpisode > POLICY_LIMITS.maxTicksPerEpisode) {
    throw new RangeError(`maxTicksPerEpisode must be an integer in [1, ${POLICY_LIMITS.maxTicksPerEpisode}]`)
  }
  const maxDecisionUpdates = options.maxDecisionUpdates ?? POLICY_LIMITS.maxTotalDecisionUpdates
  if (!Number.isInteger(maxDecisionUpdates) || maxDecisionUpdates < 1 || maxDecisionUpdates > POLICY_LIMITS.maxTotalDecisionUpdates) {
    throw new RangeError(`maxDecisionUpdates must be an integer in [1, ${POLICY_LIMITS.maxTotalDecisionUpdates}]`)
  }

  const episodesPlanned = Math.min(availableEpisodes, maxEpisodes)
  const qTable = new Map<string, MutableQState>()
  const rewardHistory: number[] = []

  let episodesExecuted = 0
  let episodesCompleted = 0
  let episodesIncomplete = 0
  let totalTicks = 0
  let decisionUpdatesApplied = 0
  let stateUpdatesDropped = 0
  let statesEvicted = 0
  let finalAbsTdErrorSum = 0
  let finalAbsTdErrorCount = 0
  const evictionPolicy: PolicyEvictionPolicy = options.evictionPolicy ?? 'dropNew'

  const selectEvictionKey = (): string | null => {
    let victimKey: string | null = null
    let victimVisits = Infinity
    let victimEpisode = Infinity
    for (const [key, entry] of qTable.entries()) {
      if (
        entry.totalVisits < victimVisits ||
        (entry.totalVisits === victimVisits && entry.lastUpdatedEpisode < victimEpisode) ||
        (entry.totalVisits === victimVisits && entry.lastUpdatedEpisode === victimEpisode && lexicalCompare(key, victimKey!) < 0)
      ) {
        victimKey = key
        victimVisits = entry.totalVisits
        victimEpisode = entry.lastUpdatedEpisode
      }
    }
    return victimKey
  }

  const applyUpdate = (
    pending: AgentPendingTransition,
    nextRewardState: RewardObservationState,
    nextMaxQ: number,
    isFinalEpisode: boolean,
    currentEpisodeIndex: number,
  ): number | null => {
    if (decisionUpdatesApplied >= maxDecisionUpdates) return null
    let state = qTable.get(pending.stateKey)
    if (!state) {
      if (qTable.size >= hyperparameters.maxStates) {
        if (evictionPolicy === 'leastVisitedOldest') {
          const victimKey = selectEvictionKey()
          if (victimKey !== null) {
            qTable.delete(victimKey)
            statesEvicted += 1
          } else {
            stateUpdatesDropped += 1
            return null
          }
        } else {
          stateUpdatesDropped += 1
          return null
        }
      }
      state = { actions: new Map<PolicyActionId, MutableQAction>(), totalVisits: 0, lastUpdatedEpisode: currentEpisodeIndex }
      qTable.set(pending.stateKey, state)
    }
    let actionEntry = state.actions.get(pending.actionClass)
    if (!actionEntry) {
      actionEntry = { value: 0, visits: 0 }
      state.actions.set(pending.actionClass, actionEntry)
    }
    const breakdown = computeTransitionReward(pending.rewardState, nextRewardState, rewardConfig)
    const target = breakdown.total + hyperparameters.gamma * nextMaxQ
    const tdError = target - actionEntry.value
    const effectiveAlpha = hyperparameters.alpha / Math.sqrt(1 + actionEntry.visits * 0.05)
    const delta = clampValue(effectiveAlpha * tdError, -hyperparameters.maxStepDelta, hyperparameters.maxStepDelta)
    actionEntry.value = clampValue(actionEntry.value + delta, hyperparameters.qMin, hyperparameters.qMax)
    actionEntry.visits += 1
    state.totalVisits += 1
    state.lastUpdatedEpisode = currentEpisodeIndex
    decisionUpdatesApplied += 1
    if (isFinalEpisode) {
      finalAbsTdErrorSum += Math.abs(tdError)
      finalAbsTdErrorCount += 1
    }
    return breakdown.total
  }

  let episodeIndex = 0
  for (const seed of trainingSeeds) {
    if (episodeIndex >= episodesPlanned || decisionUpdatesApplied >= maxDecisionUpdates) break
    for (const rotation of rotations) {
      if (episodeIndex >= episodesPlanned || decisionUpdatesApplied >= maxDecisionUpdates) break
      const isFinalEpisode = episodeIndex === episodesPlanned - 1
      const progressRatio =
        hyperparameters.epsilonDecayEpisodes <= 1
          ? 1
          : Math.min(1, episodeIndex / (hyperparameters.epsilonDecayEpisodes - 1))
      const epsilon = hyperparameters.epsilonStart + (hyperparameters.epsilonEnd - hyperparameters.epsilonStart) * progressRatio
      const rng = RandomStream.named(seed, `train-q:${episodeIndex}:r${rotation}`)

      const rotatedBase = applyStartRotationToConfig(options.config, rotation)
      const episodeConfig: Configuration = {
        ...rotatedBase,
        seed,
        scenario: {
          ...rotatedBase.scenario,
          tickLimit: Math.min(rotatedBase.scenario.tickLimit ?? maxTicksPerEpisode, maxTicksPerEpisode),
        },
      }
      const runId = `run:train-q-${String(episodeIndex).padStart(4, '0')}-s${seed}-r${rotation}` as RunId
      const pendingByAgent = new Map<AgentId, AgentPendingTransition>()
      let episodeRewardSum = 0
      let episodeRewardCount = 0

      const hook = (record: Readonly<DecisionRecord>, evidence: Readonly<DecisionEvidence>): string | null => {
        const obs = encodeObservation(record, evidence)
        const stateKey = serializeObservationKey(obs)
        const feasibleMap = mapFeasibleActions(record, evidence)
        const candidates = [...feasibleMap.values()].sort(
          (a, b) => lexicalCompare(a.actionClass, b.actionClass) || lexicalCompare(a.actionId, b.actionId),
        )
        const rewardState: RewardObservationState = {
          energy: evidence.stats.energy,
          progress: computeGoalProgress(evidence.position, episodeConfig),
          lastFailureTick: evidence.lastFailure?.tick ?? null,
          status: 'active',
        }
        const prev = pendingByAgent.get(evidence.agentId)
        if (prev) {
          const nextMaxQ = maxQValue(qTable.get(stateKey), candidates)
          const r = applyUpdate(prev, rewardState, nextMaxQ, isFinalEpisode, episodeIndex)
          if (r !== null) {
            episodeRewardSum += r
            episodeRewardCount += 1
          }
        }
        const chosen = pickExplorationAction(candidates, qTable.get(stateKey), epsilon, hyperparameters.tieTolerance, rng)
        if (chosen) {
          pendingByAgent.set(evidence.agentId, {
            agentId: evidence.agentId,
            stateKey,
            actionClass: chosen.actionClass,
            rewardState,
            tick: evidence.tick,
          })
          return chosen.actionId
        }
        pendingByAgent.delete(evidence.agentId)
        return null
      }

      const sim = factory(episodeConfig, runId, hook)
      let endedReason: 'completed' | 'tickLimit' | 'stopped' | null = null
      let ticks = 0
      while (ticks < maxTicksPerEpisode) {
        sim.step()
        ticks += 1
        const events = sim.events()
        const endEvent = events.find(event => event.type === 'ended')
        if (endEvent && endEvent.type === 'ended') {
          endedReason = endEvent.reason
          break
        }
      }
      const finalSnapshot = sim.snapshot()
      const agentsById = new Map(finalSnapshot.agents.map(agent => [agent.id, agent]))
      for (const [agentId, pending] of pendingByAgent.entries()) {
        const finalAgent = agentsById.get(agentId)
        if (!finalAgent) continue
        const terminalRewardState: RewardObservationState = {
          energy: finalAgent.energy,
          progress: computeGoalProgress(finalAgent.position, episodeConfig),
          lastFailureTick: pending.rewardState.lastFailureTick,
          status: finalAgent.result.status,
        }
        const r = applyUpdate(pending, terminalRewardState, 0, isFinalEpisode, episodeIndex)
        if (r !== null) {
          episodeRewardSum += r
          episodeRewardCount += 1
        }
      }

      totalTicks += ticks
      episodesExecuted += 1
      if (endedReason === 'completed') episodesCompleted += 1
      else episodesIncomplete += 1
      if (rewardHistory.length < POLICY_LIMITS.maxRewardHistory) {
        rewardHistory.push(episodeRewardCount > 0 ? normalizeZero(episodeRewardSum / episodeRewardCount) : 0)
      }
      episodeIndex += 1
    }
  }

  const firstEpisodeMeanReward = rewardHistory.length > 0 ? (rewardHistory[0] ?? null) : null
  const lastEpisodeMeanReward = rewardHistory.length > 0 ? (rewardHistory[rewardHistory.length - 1] ?? null) : null
  const finalAbsTdErrorMean =
    finalAbsTdErrorCount > 0 ? normalizeZero(finalAbsTdErrorSum / finalAbsTdErrorCount) : null

  const artifact = buildSignedPolicyArtifact({
    kind: 'policyArtifact',
    schemaVersion: POLICY_SCHEMA_VERSION,
    algorithm: 'tabular-q-learning',
    policy: {
      id: TABULAR_Q_POLICY_ID,
      version: policyVersion,
      kind: 'tabular-q',
    },
    observationSchemaVersion: OBSERVATION_SCHEMA_VERSION,
    actionSchemaVersion: ACTION_SCHEMA_VERSION,
    rewardSchemaVersion: REWARD_SCHEMA_VERSION,
    rewardConfig,
    hyperparameters,
    training: {
      trainingSeeds,
      trainingSeedHash: hashSeedSet(trainingSeeds),
      rotations,
      scenarioId: options.config.scenario.id,
      scenarioName: options.config.scenario.name,
      episodesPlanned,
      episodesCompleted,
      episodesIncomplete,
      totalTicks,
      maxTicksPerEpisode,
      maxDecisionUpdates,
      decisionUpdatesApplied,
      statesDiscovered: qTable.size,
      stateUpdatesDropped,
      ...(evictionPolicy !== 'dropNew' || statesEvicted > 0 ? { statesEvicted, evictionPolicy } : {}),
      budgetSummary: {
        maxEpisodes,
        maxTicksPerEpisode,
        maxDecisionUpdates,
        maxStates: hyperparameters.maxStates,
        episodesExecuted,
        ticksExecuted: totalTicks,
        decisionUpdatesApplied,
        totalUpdatesBudgetUsed: clampValue(decisionUpdatesApplied / maxDecisionUpdates, 0, 1),
      },
      convergence: {
        firstEpisodeMeanReward,
        lastEpisodeMeanReward,
        finalAbsTdErrorMean,
        rewardHistory,
      },
    },
    qTable: exportSortedQTable(qTable),
    disclaimer: POLICY_NON_SCIENTIFIC_DISCLAIMER,
  })

  return parsePolicyArtifact(artifact)
}
