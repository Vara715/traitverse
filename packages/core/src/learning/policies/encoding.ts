import type { Configuration, DecisionRecord, WorldObject } from '@traitverse/schema/index'
import type { DecisionEvidence } from '../../decision/evidence'
import {
  DEFAULT_REWARD_CONFIG,
  OBSERVATION_SCHEMA_VERSION,
  POLICY_ACTION_IDS,
  REWARD_SCHEMA_VERSION,
} from './types'
import type {
  EnergyBucket,
  FeasibleActionCandidate,
  GoalRelation,
  IncumbentKind,
  PolicyActionId,
  PolicyEvidenceOption,
  PolicyObservation,
  RewardBreakdown,
  RewardConfig,
  RewardObservationState,
} from './types'

const POLICY_ACTION_SET = new Set<string>(POLICY_ACTION_IDS)

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value
}

function clampFinite(value: number, min: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${label} must be a finite number`)
  }
  if (value < min) return normalizeZero(min)
  if (value > max) return normalizeZero(max)
  return normalizeZero(value)
}

function lexicalCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function distanceToRect(x: number, y: number, object: WorldObject): number {
  const dx = Math.max(0, object.position.x - x, x - (object.position.x + object.width))
  const dy = Math.max(0, object.position.y - y, y - (object.position.y + object.height))
  return Math.hypot(dx, dy)
}

export function isPolicyActionId(value: string): value is PolicyActionId {
  return POLICY_ACTION_SET.has(value)
}

export function createRewardConfig(overrides?: Partial<Omit<RewardConfig, 'schemaVersion'>> | undefined): RewardConfig {
  const rewardMin = clampFinite(overrides?.rewardMin ?? DEFAULT_REWARD_CONFIG.rewardMin, -10, 0, 'rewardMin')
  const rewardMax = clampFinite(overrides?.rewardMax ?? DEFAULT_REWARD_CONFIG.rewardMax, 0, 10, 'rewardMax')
  if (rewardMin >= rewardMax) {
    throw new RangeError(`rewardMin (${rewardMin}) must be strictly less than rewardMax (${rewardMax})`)
  }
  const maxProgressDelta = overrides?.maxProgressDelta ?? DEFAULT_REWARD_CONFIG.maxProgressDelta
  if (!Number.isFinite(maxProgressDelta) || maxProgressDelta <= 0 || maxProgressDelta > 1) {
    throw new RangeError(`maxProgressDelta must be within (0, 1]; received ${String(maxProgressDelta)}`)
  }
  const stepPenalty = clampFinite(overrides?.stepPenalty ?? DEFAULT_REWARD_CONFIG.stepPenalty, -1, 1, 'stepPenalty')
  const progressWeight = clampFinite(overrides?.progressWeight ?? DEFAULT_REWARD_CONFIG.progressWeight, 0, 10, 'progressWeight')
  const energyDeltaWeight = clampFinite(overrides?.energyDeltaWeight ?? DEFAULT_REWARD_CONFIG.energyDeltaWeight, 0, 5, 'energyDeltaWeight')
  const failurePenalty = clampFinite(overrides?.failurePenalty ?? DEFAULT_REWARD_CONFIG.failurePenalty, -5, 0, 'failurePenalty')
  const finishBonus = clampFinite(overrides?.finishBonus ?? DEFAULT_REWARD_CONFIG.finishBonus, 0, 10, 'finishBonus')
  const dnfPenalty = clampFinite(overrides?.dnfPenalty ?? DEFAULT_REWARD_CONFIG.dnfPenalty, -10, 0, 'dnfPenalty')
  return Object.freeze({
    schemaVersion: REWARD_SCHEMA_VERSION,
    stepPenalty,
    progressWeight,
    maxProgressDelta: normalizeZero(maxProgressDelta),
    energyDeltaWeight,
    failurePenalty,
    finishBonus,
    dnfPenalty,
    rewardMin,
    rewardMax,
  })
}

function energyToBucket(energy: number): EnergyBucket {
  if (energy < 0.3) return 'low'
  if (energy < 0.7) return 'mid'
  return 'high'
}

function goalDistanceToRelation(evidence: Readonly<DecisionEvidence>): GoalRelation {
  const activeGoals = evidence.knownObjects.filter(object => object.kind === 'goal' && object.active)
  if (activeGoals.length === 0) return 'unseen'
  let minDistance = Infinity
  for (const goal of activeGoals) {
    const distance = distanceToRect(evidence.position.x, evidence.position.y, goal)
    if (distance < minDistance) minDistance = distance
  }
  const radius = Math.max(0.5, evidence.radius)
  if (minDistance <= radius * 8) return 'near'
  if (minDistance <= radius * 24) return 'mid'
  return 'far'
}

function classifyIncumbent(incumbent: string | null, evidence: Readonly<DecisionEvidence>): IncumbentKind {
  if (incumbent === null) return 'none'
  const option = evidence.options.find(entry => entry.id === incumbent)
  const kind = option?.inputs?.kind
  if (kind === 'navigate' || kind === 'explore') return 'move'
  if (kind === 'inspect' || kind === 'collect') return 'interact'
  if (kind === 'rest') return 'rest'
  if (kind === 'wait' || kind === 'replan') return 'wait'
  if (incumbent === 'walk' || incumbent === 'explore' || incumbent === 'navigate') return 'move'
  if (incumbent.startsWith('rest')) return 'rest'
  if (incumbent === 'wait' || incumbent === 'replan') return 'wait'
  return 'interact'
}

/**
 * Classify a concrete feasible action into the finite canonical policy action space.
 * Uses only local decision evidence so policies generalize across scenarios and rotations.
 */
export function classifyAction(
  option: Readonly<PolicyEvidenceOption>,
  knownById: ReadonlyMap<string, WorldObject>,
): PolicyActionId {
  const kind = option.inputs?.kind
  if (!kind) return 'social'
  switch (kind) {
    case 'collect':
      return 'collect'
    case 'explore':
      return 'explore'
    case 'inspect':
      return 'inspect'
    case 'replan':
      return 'replan'
    case 'rest':
      return 'rest'
    case 'wait':
      return 'wait'
    case 'navigate': {
      if (option.targetId !== null) {
        const target = knownById.get(option.targetId)
        if (target?.kind === 'goal') return 'navigate_goal'
        if (target) return 'navigate_object'
      }
      return 'navigate_other'
    }
  }
}

/**
 * Map all feasible alternatives in a decision record to canonical action classes.
 * When multiple concrete actions share a canonical class, keeps the highest-utility
 * alternative (breaking ties by lexical concrete actionId).
 */
export function mapFeasibleActions(
  record: Readonly<DecisionRecord>,
  evidence: Readonly<DecisionEvidence>,
): ReadonlyMap<PolicyActionId, FeasibleActionCandidate> {
  const optionById = new Map<string, PolicyEvidenceOption>()
  for (const option of evidence.options) {
    optionById.set(option.id, option)
  }
  const knownById = new Map<string, WorldObject>()
  for (const object of evidence.knownObjects) {
    knownById.set(object.id, object)
  }
  const mapped = new Map<PolicyActionId, FeasibleActionCandidate>()
  for (const alt of record.alternatives) {
    if (!alt.feasible) continue
    const option = optionById.get(alt.actionId)
    const actionClass = option ? classifyAction(option, knownById) : 'social'
    const existing = mapped.get(actionClass)
    if (
      !existing ||
      alt.utility > existing.utility ||
      (alt.utility === existing.utility && lexicalCompare(alt.actionId, existing.actionId) < 0)
    ) {
      mapped.set(actionClass, { actionClass, actionId: alt.actionId, utility: alt.utility })
    }
  }
  return mapped
}

/**
 * Encode a bounded, purely local discrete observation from DecisionRecord and DecisionEvidence.
 * Contains no omniscient world state and no character identity features.
 */
export function encodeObservation(
  record: Readonly<DecisionRecord>,
  evidence: Readonly<DecisionEvidence>,
): PolicyObservation {
  const feasibleMap = mapFeasibleActions(record, evidence)
  const hasInteractable = feasibleMap.has('inspect') || feasibleMap.has('collect')
  const needsRest = evidence.stats.energy < 0.45 && feasibleMap.has('rest')
  const blocked = evidence.lastFailure !== null && evidence.tick - evidence.lastFailure.tick <= 24
  const crowdRadius = Math.max(0.5, evidence.radius) * 4
  const crowded = record.observations.some(observation => {
    if (!observation.subject.startsWith('agent:') || observation.subject === record.agentId) return false
    return Math.hypot(
      observation.position.x - evidence.position.x,
      observation.position.y - evidence.position.y,
    ) <= crowdRadius
  })
  return {
    schemaVersion: OBSERVATION_SCHEMA_VERSION,
    energyBucket: energyToBucket(evidence.stats.energy),
    goalRelation: goalDistanceToRelation(evidence),
    hasInteractable,
    needsRest,
    blocked,
    crowded,
    incumbentKind: classifyIncumbent(evidence.incumbent, evidence),
  }
}

/** Serialize a PolicyObservation into its canonical unique state key. */
export function serializeObservationKey(observation: Readonly<PolicyObservation>): string {
  return [
    `e=${observation.energyBucket}`,
    `g=${observation.goalRelation}`,
    `i=${observation.hasInteractable ? '1' : '0'}`,
    `r=${observation.needsRest ? '1' : '0'}`,
    `b=${observation.blocked ? '1' : '0'}`,
    `c=${observation.crowded ? '1' : '0'}`,
    `p=${observation.incumbentKind}`,
  ].join('|')
}

/** Compute normalized Euclidean progress toward the nearest active goal in the scenario configuration. */
export function computeGoalProgress(
  position: { readonly x: number; readonly y: number },
  config: Pick<Configuration, 'scenario'>,
): number | null {
  const goals = config.scenario.objects.filter(object => object.kind === 'goal' && object.active)
  if (goals.length === 0) return null
  const diagonal = Math.hypot(config.scenario.width, config.scenario.height)
  if (!Number.isFinite(diagonal) || diagonal <= 0) return null
  let minDistance = Infinity
  for (const goal of goals) {
    const distance = distanceToRect(position.x, position.y, goal)
    if (distance < minDistance) minDistance = distance
  }
  return clampFinite(1 - minDistance / diagonal, 0, 1, 'goalProgress')
}

/**
 * Compute an explicit, bounded transition reward decomposition from observable state changes.
 * Only used during training; inference never receives the scenario goal positions or rewards.
 */
export function computeTransitionReward(
  previous: Readonly<RewardObservationState>,
  next: Readonly<RewardObservationState>,
  config: RewardConfig = DEFAULT_REWARD_CONFIG,
): RewardBreakdown {
  const step = normalizeZero(config.stepPenalty)
  const progressRaw =
    previous.progress !== null && next.progress !== null
      ? clampFinite(next.progress - previous.progress, -config.maxProgressDelta, config.maxProgressDelta, 'progressDelta')
      : 0
  const progress = normalizeZero(config.progressWeight * progressRaw)
  const energyDelta = clampFinite(next.energy - previous.energy, -1, 1, 'energyDelta')
  const energy = normalizeZero(config.energyDeltaWeight * energyDelta)
  const failed = next.lastFailureTick !== null && next.lastFailureTick !== previous.lastFailureTick
  const failure = failed ? normalizeZero(config.failurePenalty) : 0
  const terminal =
    next.status === 'finished'
      ? normalizeZero(config.finishBonus)
      : next.status === 'dnf'
        ? normalizeZero(config.dnfPenalty)
        : 0
  const raw = normalizeZero(step + progress + energy + failure + terminal)
  const total = clampFinite(raw, config.rewardMin, config.rewardMax, 'reward')
  return {
    step,
    progress,
    energy,
    failure,
    terminal,
    raw,
    total,
    clamped: total !== raw,
  }
}

/** Apply a deterministic physical start-slot rotation to a scenario configuration. */
export function applyStartRotationToConfig(config: Configuration, rotation: number): Configuration {
  const starts = config.scenario.starts
  const startCount = starts.length
  if (!Number.isInteger(rotation) || rotation < 0 || rotation >= startCount) {
    throw new RangeError(`Rotation must be an integer in [0, ${startCount - 1}]; received ${String(rotation)}`)
  }
  if (starts.length !== config.characters.length) {
    throw new Error(`Expected ${config.characters.length} starts, received ${starts.length}`)
  }
  const baselineIndex = new Map<string, number>()
  for (let i = 0; i < starts.length; i += 1) {
    const start = starts[i]
    if (!start) continue
    if (baselineIndex.has(start.templateId)) {
      throw new Error(`Duplicate scenario start for character "${start.templateId}"`)
    }
    baselineIndex.set(start.templateId, i)
  }
  const rotatedStarts = config.characters.map(character => {
    const base = baselineIndex.get(character.id)
    if (base === undefined) {
      throw new Error(`Character "${character.id}" has no matching scenario start`)
    }
    const slot = (base + rotation) % startCount
    const target = starts[slot]
    if (!target) {
      throw new Error(`Missing scenario start slot ${slot}`)
    }
    return {
      templateId: character.id,
      slot,
      position: { x: target.position.x, y: target.position.y },
    }
  })
  rotatedStarts.sort((a, b) => (a.slot !== b.slot ? a.slot - b.slot : lexicalCompare(a.templateId, b.templateId)))
  return {
    ...config,
    scenario: {
      ...config.scenario,
      starts: rotatedStarts.map(({ templateId, position }) => ({ templateId, position })),
    },
  }
}
