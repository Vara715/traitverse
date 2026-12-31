import { createBoundedPolicyHistory } from './history'
import type { DecisionRecord } from '@traitverse/schema/index'
import type { DecisionEvidence } from '../../decision/evidence'
import { canonicalJson, fnv1a32 } from '../../replay/checksum'
import {
  ACTION_SCHEMA_VERSION,
  DEFAULT_TABULAR_Q_HYPERPARAMETERS,
  OBSERVATION_SCHEMA_VERSION,
  POLICY_ACTION_IDS,
  POLICY_LIMITS,
  POLICY_NON_SCIENTIFIC_DISCLAIMER,
  POLICY_SCHEMA_VERSION,
  REWARD_SCHEMA_VERSION,
  TABULAR_Q_POLICY_ID,
} from './types'
import type {
  BoundedPolicyHistory,
  FeasibleActionCandidate,
  PolicyActionId,
  PolicyInferenceStats,
  PolicySelectionResult,
  QActionEntry,
  QStateEntry,
  RewardConfig,
  TabularQHyperparameters,
  TabularQInferenceOptions,
  TabularQPolicyArtifact,
  TabularQTrainingRecord,
  TrainingBudgetSummary,
  TrainingConvergenceSummary,
} from './types'
import {
  createRewardConfig,
  encodeObservation,
  isPolicyActionId,
  mapFeasibleActions,
  serializeObservationKey,
} from './encoding'

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const VERSION_PATTERN = /^[a-zA-Z0-9._-]{1,48}$/
const CHECKSUM_PATTERN = /^[0-9a-f]{8}$/
const STATE_KEY_PATTERN = /^e=(low|mid|high)\|g=(unseen|far|mid|near)\|i=[01]\|r=[01]\|b=[01]\|c=[01]\|p=(none|move|interact|rest|wait)$/
const MAX_SEED = 0xffff_ffff

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value
}

function lexicalCompare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function isPlainObject(input: unknown): input is Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false
  const proto: unknown = Object.getPrototypeOf(input)
  if (proto !== Object.prototype && proto !== null) return false
  for (const key of Object.keys(input)) {
    if (FORBIDDEN_KEYS.has(key)) return false
  }
  return true
}

function readFiniteNumber(obj: Record<string, unknown>, key: string, min: number, max: number): number {
  const value = obj[key]
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`Invalid field "${key}": expected finite number in [${min}, ${max}]`)
  }
  return normalizeZero(value)
}

function readNullableFiniteNumber(obj: Record<string, unknown>, key: string, min: number, max: number): number | null {
  const value = obj[key]
  if (value === null) return null
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`Invalid field "${key}": expected null or finite number in [${min}, ${max}]`)
  }
  return normalizeZero(value)
}

function readNonNegativeInt(obj: Record<string, unknown>, key: string, max = Number.MAX_SAFE_INTEGER): number {
  const value = obj[key]
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > max) {
    throw new Error(`Invalid field "${key}": expected integer in [0, ${max}]`)
  }
  return normalizeZero(value)
}

function readString(obj: Record<string, unknown>, key: string, maxLen = 256): string {
  const value = obj[key]
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLen) {
    throw new Error(`Invalid field "${key}": expected non-empty string up to ${maxLen} chars`)
  }
  return value
}

function readSeedArray(value: unknown, key: string): number[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > POLICY_LIMITS.maxSeeds) {
    throw new Error(`Invalid field "${key}": expected 1..${POLICY_LIMITS.maxSeeds} seeds`)
  }
  const seen = new Set<number>()
  const out: number[] = []
  for (const item of value) {
    if (typeof item !== 'number' || !Number.isInteger(item) || item < 0 || item > MAX_SEED) {
      throw new Error(`Invalid seed in "${key}": ${String(item)}`)
    }
    if (seen.has(item)) {
      throw new Error(`Duplicate seed ${item} in "${key}"`)
    }
    seen.add(item)
    out.push(normalizeZero(item))
  }
  return out
}

function readRotationArray(value: unknown, key: string): number[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 64) {
    throw new Error(`Invalid field "${key}": expected 1..64 rotation indices`)
  }
  const seen = new Set<number>()
  const out: number[] = []
  for (const item of value) {
    if (typeof item !== 'number' || !Number.isInteger(item) || item < 0 || item > 63) {
      throw new Error(`Invalid rotation in "${key}": ${String(item)}`)
    }
    if (seen.has(item)) {
      throw new Error(`Duplicate rotation ${item} in "${key}"`)
    }
    seen.add(item)
    out.push(normalizeZero(item))
  }
  return out
}

function utf8ByteLength(text: string): number {
  let bytes = 0
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0
    bytes += cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4
  }
  return bytes
}

export function emptyActionClassCounts(): Record<PolicyActionId, number> {
  return {
    collect: 0,
    explore: 0,
    inspect: 0,
    navigate_goal: 0,
    navigate_object: 0,
    navigate_other: 0,
    replan: 0,
    rest: 0,
    social: 0,
    wait: 0,
  }
}

export function createPolicyInferenceStats(): PolicyInferenceStats {
  return {
    decisions: 0,
    seenStateDecisions: 0,
    unseenStateDecisions: 0,
    policySelections: 0,
    fallbackSelections: 0,
    nullSelections: 0,
    rngDraws: 0,
    actionClassCounts: emptyActionClassCounts(),
  }
}

export function clonePolicyInferenceStats(stats: Readonly<PolicyInferenceStats>): PolicyInferenceStats {
  return {
    decisions: stats.decisions,
    seenStateDecisions: stats.seenStateDecisions,
    unseenStateDecisions: stats.unseenStateDecisions,
    policySelections: stats.policySelections,
    fallbackSelections: stats.fallbackSelections,
    nullSelections: stats.nullSelections,
    rngDraws: 0,
    actionClassCounts: { ...stats.actionClassCounts },
  }
}

export function createTabularQHyperparameters(
  overrides?: Partial<TabularQHyperparameters> | undefined,
): TabularQHyperparameters {
  const alpha = overrides?.alpha ?? DEFAULT_TABULAR_Q_HYPERPARAMETERS.alpha
  if (!Number.isFinite(alpha) || alpha <= 0 || alpha > 1) {
    throw new RangeError(`alpha must be within (0, 1]; received ${String(alpha)}`)
  }
  const gamma = overrides?.gamma ?? DEFAULT_TABULAR_Q_HYPERPARAMETERS.gamma
  if (!Number.isFinite(gamma) || gamma < 0 || gamma >= 1) {
    throw new RangeError(`gamma must be within [0, 1); received ${String(gamma)}`)
  }
  const epsilonStart = overrides?.epsilonStart ?? DEFAULT_TABULAR_Q_HYPERPARAMETERS.epsilonStart
  const epsilonEnd = overrides?.epsilonEnd ?? DEFAULT_TABULAR_Q_HYPERPARAMETERS.epsilonEnd
  if (
    !Number.isFinite(epsilonStart) ||
    !Number.isFinite(epsilonEnd) ||
    epsilonEnd < 0 ||
    epsilonEnd > epsilonStart ||
    epsilonStart > 1
  ) {
    throw new RangeError('epsilon bounds must satisfy 0 <= epsilonEnd <= epsilonStart <= 1')
  }
  const epsilonDecayEpisodes = overrides?.epsilonDecayEpisodes ?? DEFAULT_TABULAR_Q_HYPERPARAMETERS.epsilonDecayEpisodes
  if (!Number.isInteger(epsilonDecayEpisodes) || epsilonDecayEpisodes < 1 || epsilonDecayEpisodes > POLICY_LIMITS.maxEpisodes) {
    throw new RangeError(`epsilonDecayEpisodes must be an integer in [1, ${POLICY_LIMITS.maxEpisodes}]`)
  }
  const maxStates = overrides?.maxStates ?? DEFAULT_TABULAR_Q_HYPERPARAMETERS.maxStates
  if (!Number.isInteger(maxStates) || maxStates < 1 || maxStates > POLICY_LIMITS.maxStates) {
    throw new RangeError(`maxStates must be an integer in [1, ${POLICY_LIMITS.maxStates}]`)
  }
  const qMin = overrides?.qMin ?? DEFAULT_TABULAR_Q_HYPERPARAMETERS.qMin
  const qMax = overrides?.qMax ?? DEFAULT_TABULAR_Q_HYPERPARAMETERS.qMax
  if (!Number.isFinite(qMin) || !Number.isFinite(qMax) || qMin >= qMax || qMin < -100 || qMax > 100) {
    throw new RangeError('Q bounds must satisfy -100 <= qMin < qMax <= 100')
  }
  const maxStepDelta = overrides?.maxStepDelta ?? DEFAULT_TABULAR_Q_HYPERPARAMETERS.maxStepDelta
  if (!Number.isFinite(maxStepDelta) || maxStepDelta <= 0 || maxStepDelta > qMax - qMin) {
    throw new RangeError('maxStepDelta must be within (0, qMax - qMin]')
  }
  const tieTolerance = overrides?.tieTolerance ?? DEFAULT_TABULAR_Q_HYPERPARAMETERS.tieTolerance
  if (!Number.isFinite(tieTolerance) || tieTolerance < 0 || tieTolerance > 1e-3) {
    throw new RangeError('tieTolerance must be within [0, 1e-3]')
  }
  const minVisitsForInference = overrides?.minVisitsForInference ?? DEFAULT_TABULAR_Q_HYPERPARAMETERS.minVisitsForInference
  if (!Number.isInteger(minVisitsForInference) || minVisitsForInference < 0 || minVisitsForInference > 1_000_000) {
    throw new RangeError('minVisitsForInference must be a non-negative integer')
  }
  return Object.freeze({
    alpha: normalizeZero(alpha),
    gamma: normalizeZero(gamma),
    epsilonStart: normalizeZero(epsilonStart),
    epsilonEnd: normalizeZero(epsilonEnd),
    epsilonDecayEpisodes,
    maxStates,
    qMin: normalizeZero(qMin),
    qMax: normalizeZero(qMax),
    maxStepDelta: normalizeZero(maxStepDelta),
    tieTolerance: normalizeZero(tieTolerance),
    minVisitsForInference,
  })
}

export function hashSeedSet(seeds: readonly number[]): string {
  return fnv1a32(canonicalJson([...seeds]))
}

export function computePolicyArtifactChecksum(
  artifact: Omit<TabularQPolicyArtifact, 'checksum'>,
): string {
  return fnv1a32(canonicalJson(artifact))
}

export function verifyPolicyArtifactChecksum(artifact: Readonly<TabularQPolicyArtifact>): boolean {
  const { checksum, ...body } = artifact
  return CHECKSUM_PATTERN.test(checksum) && computePolicyArtifactChecksum(body) === checksum
}

export function buildSignedPolicyArtifact(
  body: Omit<TabularQPolicyArtifact, 'checksum'>,
): TabularQPolicyArtifact {
  const checksum = computePolicyArtifactChecksum(body)
  return { ...body, checksum }
}

/** Validate and normalize a serialized or in-memory tabular Q-learning policy artifact. */
export function parsePolicyArtifact(input: unknown): TabularQPolicyArtifact {
  if (!isPlainObject(input)) throw new Error('Policy artifact must be a plain object')
  const serialized = JSON.stringify(input)
  if (utf8ByteLength(serialized) > POLICY_LIMITS.maxArtifactBytes) {
    throw new Error(`Policy artifact exceeds ${POLICY_LIMITS.maxArtifactBytes} bytes`)
  }
  if (input['kind'] !== 'policyArtifact') throw new Error('Expected kind "policyArtifact"')
  if (input['schemaVersion'] !== POLICY_SCHEMA_VERSION) {
    throw new Error(`Unsupported policy schemaVersion: ${String(input['schemaVersion'])}`)
  }
  if (input['algorithm'] !== 'tabular-q-learning') {
    throw new Error(`Unsupported policy algorithm: ${String(input['algorithm'])}`)
  }
  if (input['observationSchemaVersion'] !== OBSERVATION_SCHEMA_VERSION) {
    throw new Error(`Unsupported observationSchemaVersion: ${String(input['observationSchemaVersion'])}`)
  }
  if (input['actionSchemaVersion'] !== ACTION_SCHEMA_VERSION) {
    throw new Error(`Unsupported actionSchemaVersion: ${String(input['actionSchemaVersion'])}`)
  }
  if (input['rewardSchemaVersion'] !== REWARD_SCHEMA_VERSION) {
    throw new Error(`Unsupported rewardSchemaVersion: ${String(input['rewardSchemaVersion'])}`)
  }

  const rawPolicy = input['policy']
  if (!isPlainObject(rawPolicy)) throw new Error('Invalid field "policy"')
  if (rawPolicy['id'] !== TABULAR_Q_POLICY_ID || rawPolicy['kind'] !== 'tabular-q') {
    throw new Error(`Invalid policy identity: expected ${TABULAR_Q_POLICY_ID} / tabular-q`)
  }
  const version = readString(rawPolicy, 'version', POLICY_LIMITS.maxVersionLength)
  if (!VERSION_PATTERN.test(version)) {
    throw new Error(`Invalid policy version "${version}"`)
  }

  const rawReward = input['rewardConfig']
  if (!isPlainObject(rawReward)) throw new Error('Invalid field "rewardConfig"')
  if (rawReward['schemaVersion'] !== REWARD_SCHEMA_VERSION) {
    throw new Error('Mismatched rewardConfig.schemaVersion')
  }
  const rewardConfig: RewardConfig = createRewardConfig({
    stepPenalty: readFiniteNumber(rawReward, 'stepPenalty', -1, 1),
    progressWeight: readFiniteNumber(rawReward, 'progressWeight', 0, 10),
    maxProgressDelta: readFiniteNumber(rawReward, 'maxProgressDelta', Number.EPSILON, 1),
    energyDeltaWeight: readFiniteNumber(rawReward, 'energyDeltaWeight', 0, 5),
    failurePenalty: readFiniteNumber(rawReward, 'failurePenalty', -5, 0),
    finishBonus: readFiniteNumber(rawReward, 'finishBonus', 0, 10),
    dnfPenalty: readFiniteNumber(rawReward, 'dnfPenalty', -10, 0),
    rewardMin: readFiniteNumber(rawReward, 'rewardMin', -10, 0),
    rewardMax: readFiniteNumber(rawReward, 'rewardMax', 0, 10),
  })

  const rawHyp = input['hyperparameters']
  if (!isPlainObject(rawHyp)) throw new Error('Invalid field "hyperparameters"')
  const hyperparameters = createTabularQHyperparameters({
    alpha: readFiniteNumber(rawHyp, 'alpha', Number.EPSILON, 1),
    gamma: readFiniteNumber(rawHyp, 'gamma', 0, 1 - Number.EPSILON),
    epsilonStart: readFiniteNumber(rawHyp, 'epsilonStart', 0, 1),
    epsilonEnd: readFiniteNumber(rawHyp, 'epsilonEnd', 0, 1),
    epsilonDecayEpisodes: readNonNegativeInt(rawHyp, 'epsilonDecayEpisodes', POLICY_LIMITS.maxEpisodes),
    maxStates: readNonNegativeInt(rawHyp, 'maxStates', POLICY_LIMITS.maxStates),
    qMin: readFiniteNumber(rawHyp, 'qMin', -100, 100),
    qMax: readFiniteNumber(rawHyp, 'qMax', -100, 100),
    maxStepDelta: readFiniteNumber(rawHyp, 'maxStepDelta', Number.EPSILON, 200),
    tieTolerance: readFiniteNumber(rawHyp, 'tieTolerance', 0, 1e-3),
    minVisitsForInference: readNonNegativeInt(rawHyp, 'minVisitsForInference', 1_000_000),
  })

  const rawTraining = input['training']
  if (!isPlainObject(rawTraining)) throw new Error('Invalid field "training"')
  const trainingSeeds = readSeedArray(rawTraining['trainingSeeds'], 'training.trainingSeeds')
  const trainingSeedHash = readString(rawTraining, 'trainingSeedHash', 16)
  if (trainingSeedHash !== hashSeedSet(trainingSeeds)) {
    throw new Error('training.trainingSeedHash does not match training.trainingSeeds')
  }
  const rotations = readRotationArray(rawTraining['rotations'], 'training.rotations')

  const rawBudget = rawTraining['budgetSummary']
  if (!isPlainObject(rawBudget)) throw new Error('Invalid field "training.budgetSummary"')
  const budgetSummary: TrainingBudgetSummary = {
    maxEpisodes: readNonNegativeInt(rawBudget, 'maxEpisodes', POLICY_LIMITS.maxEpisodes),
    maxTicksPerEpisode: readNonNegativeInt(rawBudget, 'maxTicksPerEpisode', POLICY_LIMITS.maxTicksPerEpisode),
    maxDecisionUpdates: readNonNegativeInt(rawBudget, 'maxDecisionUpdates', POLICY_LIMITS.maxTotalDecisionUpdates),
    maxStates: readNonNegativeInt(rawBudget, 'maxStates', POLICY_LIMITS.maxStates),
    episodesExecuted: readNonNegativeInt(rawBudget, 'episodesExecuted', POLICY_LIMITS.maxEpisodes),
    ticksExecuted: readNonNegativeInt(rawBudget, 'ticksExecuted'),
    decisionUpdatesApplied: readNonNegativeInt(rawBudget, 'decisionUpdatesApplied', POLICY_LIMITS.maxTotalDecisionUpdates),
    totalUpdatesBudgetUsed: readFiniteNumber(rawBudget, 'totalUpdatesBudgetUsed', 0, 1),
  }

  const rawConv = rawTraining['convergence']
  if (!isPlainObject(rawConv)) throw new Error('Invalid field "training.convergence"')
  const rawHistory = rawConv['rewardHistory']
  if (!Array.isArray(rawHistory) || rawHistory.length > POLICY_LIMITS.maxRewardHistory) {
    throw new Error('Invalid field "training.convergence.rewardHistory"')
  }
  const rewardHistory = rawHistory.map(value => {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error('Non-finite value in training.convergence.rewardHistory')
    }
    return normalizeZero(value)
  })
  const convergence: TrainingConvergenceSummary = {
    firstEpisodeMeanReward: readNullableFiniteNumber(rawConv, 'firstEpisodeMeanReward', -100, 100),
    lastEpisodeMeanReward: readNullableFiniteNumber(rawConv, 'lastEpisodeMeanReward', -100, 100),
    finalAbsTdErrorMean: readNullableFiniteNumber(rawConv, 'finalAbsTdErrorMean', 0, 100),
    rewardHistory,
  }

  const statesDiscovered = readNonNegativeInt(rawTraining, 'statesDiscovered', hyperparameters.maxStates)
  const stateUpdatesDropped = readNonNegativeInt(rawTraining, 'stateUpdatesDropped')
  const rawEvicted = rawTraining['statesEvicted']
  const statesEvicted = rawEvicted === undefined ? undefined : readNonNegativeInt(rawTraining, 'statesEvicted')
  const rawEvictionPolicy = rawTraining['evictionPolicy']
  if (
    rawEvictionPolicy !== undefined &&
    rawEvictionPolicy !== 'dropNew' &&
    rawEvictionPolicy !== 'leastVisitedOldest'
  ) {
    throw new Error(`Invalid field "training.evictionPolicy": ${String(rawEvictionPolicy)}`)
  }

  const training: TabularQTrainingRecord = {
    trainingSeeds,
    trainingSeedHash,
    rotations,
    scenarioId: readString(rawTraining, 'scenarioId', 64),
    scenarioName: readString(rawTraining, 'scenarioName', 120),
    episodesPlanned: readNonNegativeInt(rawTraining, 'episodesPlanned', POLICY_LIMITS.maxEpisodes),
    episodesCompleted: readNonNegativeInt(rawTraining, 'episodesCompleted', POLICY_LIMITS.maxEpisodes),
    episodesIncomplete: readNonNegativeInt(rawTraining, 'episodesIncomplete', POLICY_LIMITS.maxEpisodes),
    totalTicks: readNonNegativeInt(rawTraining, 'totalTicks'),
    maxTicksPerEpisode: readNonNegativeInt(rawTraining, 'maxTicksPerEpisode', POLICY_LIMITS.maxTicksPerEpisode),
    maxDecisionUpdates: readNonNegativeInt(rawTraining, 'maxDecisionUpdates', POLICY_LIMITS.maxTotalDecisionUpdates),
    decisionUpdatesApplied: readNonNegativeInt(rawTraining, 'decisionUpdatesApplied', POLICY_LIMITS.maxTotalDecisionUpdates),
    statesDiscovered,
    stateUpdatesDropped,
    ...(statesEvicted !== undefined ? { statesEvicted } : {}),
    ...(rawEvictionPolicy !== undefined ? { evictionPolicy: rawEvictionPolicy } : {}),
    budgetSummary,
    convergence,
  }

  const rawTable = input['qTable']
  if (!Array.isArray(rawTable) || rawTable.length > hyperparameters.maxStates) {
    throw new Error(`Invalid field "qTable": exceeds maxStates (${hyperparameters.maxStates})`)
  }
  const qTable: QStateEntry[] = []
  let previousStateKey: string | null = null
  for (const rawEntry of rawTable) {
    if (!isPlainObject(rawEntry)) throw new Error('Invalid Q-table state entry')
    const stateKey = readString(rawEntry, 'stateKey', 128)
    if (!STATE_KEY_PATTERN.test(stateKey)) {
      throw new Error(`Invalid Q-table stateKey "${stateKey}"`)
    }
    if (previousStateKey !== null && lexicalCompare(previousStateKey, stateKey) >= 0) {
      throw new Error(`Q-table stateKeys must be strictly sorted and unique: "${stateKey}"`)
    }
    previousStateKey = stateKey
    const rawActions = rawEntry['actions']
    if (!Array.isArray(rawActions) || rawActions.length > POLICY_ACTION_IDS.length) {
      throw new Error(`Invalid actions array for state "${stateKey}"`)
    }
    const actions: QActionEntry[] = []
    let previousAction: string | null = null
    let sumVisits = 0
    for (const rawAction of rawActions) {
      if (!isPlainObject(rawAction)) throw new Error(`Invalid Q-action entry in state "${stateKey}"`)
      const action = readString(rawAction, 'action', 32)
      if (!isPolicyActionId(action)) {
        throw new Error(`Unknown policy action "${action}" in state "${stateKey}"`)
      }
      if (previousAction !== null && lexicalCompare(previousAction, action) >= 0) {
        throw new Error(`Q-action entries must be strictly sorted and unique in state "${stateKey}"`)
      }
      previousAction = action
      const value = readFiniteNumber(rawAction, 'value', hyperparameters.qMin, hyperparameters.qMax)
      const visits = readNonNegativeInt(rawAction, 'visits')
      sumVisits += visits
      actions.push({ action, value, visits })
    }
    const totalVisits = readNonNegativeInt(rawEntry, 'totalVisits')
    if (totalVisits !== sumVisits) {
      throw new Error(`Q-table totalVisits mismatch in state "${stateKey}"`)
    }
    qTable.push({ stateKey, actions, totalVisits })
  }

  const disclaimer = readString(input, 'disclaimer', 512)
  const checksum = readString(input, 'checksum', 16)
  if (!CHECKSUM_PATTERN.test(checksum)) {
    throw new Error(`Invalid policy artifact checksum "${checksum}"`)
  }

  const artifact: TabularQPolicyArtifact = {
    kind: 'policyArtifact',
    schemaVersion: POLICY_SCHEMA_VERSION,
    algorithm: 'tabular-q-learning',
    policy: { id: TABULAR_Q_POLICY_ID, version, kind: 'tabular-q' },
    observationSchemaVersion: OBSERVATION_SCHEMA_VERSION,
    actionSchemaVersion: ACTION_SCHEMA_VERSION,
    rewardSchemaVersion: REWARD_SCHEMA_VERSION,
    rewardConfig,
    hyperparameters,
    training,
    qTable,
    checksum,
    disclaimer,
  }
  if (!verifyPolicyArtifactChecksum(artifact)) {
    throw new Error('Policy artifact checksum mismatch')
  }
  return artifact
}

export function serializePolicyArtifact(artifact: Readonly<TabularQPolicyArtifact>): string {
  const verified = parsePolicyArtifact(artifact)
  return canonicalJson(verified)
}

export function deserializePolicyArtifact(json: string): TabularQPolicyArtifact {
  if (utf8ByteLength(json) > POLICY_LIMITS.maxArtifactBytes) {
    throw new Error(`Serialized policy artifact exceeds ${POLICY_LIMITS.maxArtifactBytes} bytes`)
  }
  const parsed: unknown = JSON.parse(json)
  return parsePolicyArtifact(parsed)
}

/** Deterministic lookup index constructed once from a validated TabularQPolicyArtifact. */
export interface TabularQIndex {
  readonly artifact: TabularQPolicyArtifact
  readonly states: ReadonlyMap<string, ReadonlyMap<PolicyActionId, QActionEntry>>
}

export function buildTabularQIndex(artifact: Readonly<TabularQPolicyArtifact>): TabularQIndex {
  const verified = parsePolicyArtifact(artifact)
  const states = new Map<string, ReadonlyMap<PolicyActionId, QActionEntry>>()
  for (const state of verified.qTable) {
    const actionMap = new Map<PolicyActionId, QActionEntry>()
    for (const action of state.actions) {
      actionMap.set(action.action, action)
    }
    states.set(state.stateKey, actionMap)
  }
  return { artifact: verified, states }
}

function chooseBestQCandidate(
  candidates: readonly FeasibleActionCandidate[],
  stateActions: ReadonlyMap<PolicyActionId, QActionEntry>,
  minVisits: number,
  tieTolerance: number,
): { readonly candidate: FeasibleActionCandidate; readonly entry: QActionEntry } | null {
  let best: { candidate: FeasibleActionCandidate; entry: QActionEntry } | null = null
  for (const candidate of candidates) {
    const entry = stateActions.get(candidate.actionClass)
    if (!entry || entry.visits < minVisits) continue
    if (!best) {
      best = { candidate, entry }
      continue
    }
    const diff = entry.value - best.entry.value
    if (diff > tieTolerance) {
      best = { candidate, entry }
    } else if (
      Math.abs(diff) <= tieTolerance &&
      (lexicalCompare(candidate.actionClass, best.candidate.actionClass) < 0 ||
        (candidate.actionClass === best.candidate.actionClass &&
          lexicalCompare(candidate.actionId, best.candidate.actionId) < 0))
    ) {
      best = { candidate, entry }
    }
  }
  return best
}

function selectFirstFeasible(
  feasibleMap: ReadonlyMap<PolicyActionId, FeasibleActionCandidate>,
): FeasibleActionCandidate | null {
  const ordered = [...feasibleMap.values()].sort(
    (a, b) => lexicalCompare(a.actionClass, b.actionClass) || lexicalCompare(a.actionId, b.actionId),
  )
  return ordered[0] ?? null
}

/**
 * Pure, deterministic inference for a tabular Q-learning policy.
 * Never mutates the policy table and never draws random numbers.
 */
export function selectTabularQAction(
  index: TabularQIndex,
  record: Readonly<DecisionRecord>,
  evidence: Readonly<DecisionEvidence>,
  options?: TabularQInferenceOptions | undefined,
): PolicySelectionResult {
  const observation = encodeObservation(record, evidence)
  const stateKey = serializeObservationKey(observation)
  const feasibleMap = mapFeasibleActions(record, evidence)
  const candidates = [...feasibleMap.values()].sort((a, b) => lexicalCompare(a.actionClass, b.actionClass))
  const fallbackMode = options?.fallback ?? 'heuristic'
  const minVisits = options?.minVisits ?? index.artifact.hyperparameters.minVisitsForInference
  const tieTolerance = options?.tieTolerance ?? index.artifact.hyperparameters.tieTolerance
  const stateActions = index.states.get(stateKey)

  if (stateActions && candidates.length > 0) {
    const best = chooseBestQCandidate(candidates, stateActions, minVisits, tieTolerance)
    if (best) {
      return {
        selectedActionId: best.candidate.actionId,
        selectedActionClass: best.candidate.actionClass,
        stateKey,
        observation,
        usedPolicy: true,
        usedFallback: false,
        stateSeen: true,
        qValue: best.entry.value,
        visits: best.entry.visits,
      }
    }
  }

  // Deterministic fallback when state or feasible actions lack sufficient visit coverage.
  let fallbackCandidate: FeasibleActionCandidate | null = null
  if (fallbackMode === 'heuristic') {
    if (record.selected !== null) {
      for (const candidate of candidates) {
        if (candidate.actionId === record.selected) {
          fallbackCandidate = candidate
          break
        }
      }
      if (!fallbackCandidate) {
        const alt = record.alternatives.find(entry => entry.feasible && entry.actionId === record.selected)
        if (alt) {
          return {
            selectedActionId: alt.actionId,
            selectedActionClass: null,
            stateKey,
            observation,
            usedPolicy: false,
            usedFallback: true,
            stateSeen: stateActions !== undefined,
            qValue: null,
            visits: 0,
          }
        }
      }
    }
  } else {
    fallbackCandidate = selectFirstFeasible(feasibleMap)
  }

  return {
    selectedActionId: fallbackCandidate?.actionId ?? null,
    selectedActionClass: fallbackCandidate?.actionClass ?? null,
    stateKey,
    observation,
    usedPolicy: false,
    usedFallback: fallbackCandidate !== null,
    stateSeen: stateActions !== undefined,
    qValue: null,
    visits: 0,
  }
}

/**
 * Create a deterministic DecisionHook backed by an immutable validated tabular Q-learning artifact.
 * Tracks decision coverage, policy vs. fallback counts, and zero RNG draws.
 */
export function createTabularQLearningHook(
  artifact: Readonly<TabularQPolicyArtifact>,
  options?: TabularQInferenceOptions | undefined,
): {
  readonly index: TabularQIndex
  readonly history: BoundedPolicyHistory
  readonly stats: PolicyInferenceStats
  readonly hook: (
    record: Readonly<DecisionRecord>,
    evidence: Readonly<DecisionEvidence>,
    onSelection?: ((selection: PolicySelectionResult) => void) | undefined,
  ) => string | null
} {
  const index = buildTabularQIndex(artifact)
  const stats = createPolicyInferenceStats()
  const history = createBoundedPolicyHistory(options?.maxHistoryEntries)
  const hook = (
    record: Readonly<DecisionRecord>,
    evidence: Readonly<DecisionEvidence>,
    onSelection?: ((selection: PolicySelectionResult) => void) | undefined,
  ): string | null => {
    const selection = selectTabularQAction(index, record, evidence, options)
    stats.decisions += 1
    if (selection.stateSeen) stats.seenStateDecisions += 1
    else stats.unseenStateDecisions += 1
    if (selection.usedPolicy) stats.policySelections += 1
    if (selection.usedFallback) stats.fallbackSelections += 1
    if (selection.selectedActionId === null) stats.nullSelections += 1
    if (selection.selectedActionClass !== null) {
      stats.actionClassCounts[selection.selectedActionClass] += 1
    }
    history.record({
      tick: record.tick,
      agentId: record.agentId,
      policyId: index.artifact.policy.id,
      policyVersion: index.artifact.policy.version,
      stateKey: selection.stateKey,
      selectedActionId: selection.selectedActionId,
      selectedActionClass: selection.selectedActionClass,
      usedPolicy: selection.usedPolicy,
      usedFallback: selection.usedFallback,
      stateSeen: selection.stateSeen,
    })
    onSelection?.(selection)
    return selection.selectedActionId
  }
  return { index, stats, history, hook }
}

/** Export canonical default disclaimer helper for callers constructing reports or artifacts. */
export function getPolicyDisclaimer(): string {
  return POLICY_NON_SCIENTIFIC_DISCLAIMER
}
