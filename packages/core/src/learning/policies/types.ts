import type { AgentId, Replay, RunId } from '@traitverse/schema/index'
import type { DecisionEvidence } from '../../decision/evidence'

export const POLICY_SCHEMA_VERSION = 1
export const POLICY_REPLAY_ENVELOPE_VERSION = 1
export const OBSERVATION_SCHEMA_VERSION = '1.0.0'
export const ACTION_SCHEMA_VERSION = '1.0.0'
export const REWARD_SCHEMA_VERSION = '1.0.0'

export const HEURISTIC_POLICY_ID = 'heuristic-utility'
export const HEURISTIC_POLICY_VERSION = '1.0.0'
export const TABULAR_Q_POLICY_ID = 'tabular-q-learning'
export const DEFAULT_TABULAR_Q_POLICY_VERSION = '1.0.0'

export const POLICY_NON_SCIENTIFIC_DISCLAIMER =
  'All policies, observations, actions, rewards, Q-values, traits, and evaluation metrics in Traitverse are fictional game mechanics for reproducible sandbox comparisons and make no scientific claims about human or animal personality.'

export const POLICY_LIMITS = Object.freeze({
  maxStates: 4096,
  maxActionsPerState: 64,
  maxEpisodes: 500,
  maxTicksPerEpisode: 3600,
  maxTotalDecisionUpdates: 100_000,
  maxArtifactBytes: 2 * 1024 * 1024,
  maxSeeds: 1000,
  maxRewardHistory: 500,
  maxHistoryEntries: 512,
  maxRegisteredPolicies: 16,
  maxVersionLength: 48,
})

export type PolicyEvictionPolicy = 'dropNew' | 'leastVisitedOldest'

export interface PolicyDecisionHistoryEntry {
  readonly sequence: number
  readonly tick: number
  readonly agentId: string
  readonly policyId: string
  readonly policyVersion: string
  readonly stateKey: string | null
  readonly selectedActionId: string | null
  readonly selectedActionClass: PolicyActionId | null
  readonly usedPolicy: boolean
  readonly usedFallback: boolean
  readonly stateSeen: boolean
}

export interface PolicyHistorySnapshot {
  readonly kind: 'policyHistorySnapshot'
  readonly maxEntries: number
  readonly count: number
  readonly totalRecorded: number
  readonly evictedEntries: number
  readonly entries: readonly PolicyDecisionHistoryEntry[]
}

export interface BoundedPolicyHistory {
  readonly maxEntries: number
  record(entry: Omit<PolicyDecisionHistoryEntry, 'sequence'>): PolicyDecisionHistoryEntry
  snapshot(): PolicyHistorySnapshot
  clear(): void
}

export const POLICY_ACTION_IDS = Object.freeze([
  'collect',
  'explore',
  'inspect',
  'navigate_goal',
  'navigate_object',
  'navigate_other',
  'replan',
  'rest',
  'social',
  'wait',
] as const)

export type PolicyActionId = (typeof POLICY_ACTION_IDS)[number]
export type PolicyKind = 'heuristic' | 'tabular-q'

export type EnergyBucket = 'low' | 'mid' | 'high'
export type GoalRelation = 'unseen' | 'far' | 'mid' | 'near'
export type IncumbentKind = 'none' | 'move' | 'interact' | 'rest' | 'wait'

export interface PolicyObservation {
  readonly schemaVersion: typeof OBSERVATION_SCHEMA_VERSION
  readonly energyBucket: EnergyBucket
  readonly goalRelation: GoalRelation
  readonly hasInteractable: boolean
  readonly needsRest: boolean
  readonly blocked: boolean
  readonly crowded: boolean
  readonly incumbentKind: IncumbentKind
}

export interface RewardConfig {
  readonly schemaVersion: typeof REWARD_SCHEMA_VERSION
  readonly stepPenalty: number
  readonly progressWeight: number
  readonly maxProgressDelta: number
  readonly energyDeltaWeight: number
  readonly failurePenalty: number
  readonly finishBonus: number
  readonly dnfPenalty: number
  readonly rewardMin: number
  readonly rewardMax: number
}

export interface RewardObservationState {
  readonly energy: number
  readonly progress: number | null
  readonly lastFailureTick: number | null
  readonly status: 'active' | 'finished' | 'dnf'
}

export interface RewardBreakdown {
  readonly step: number
  readonly progress: number
  readonly energy: number
  readonly failure: number
  readonly terminal: number
  readonly raw: number
  readonly total: number
  readonly clamped: boolean
}

export interface TabularQHyperparameters {
  readonly alpha: number
  readonly gamma: number
  readonly epsilonStart: number
  readonly epsilonEnd: number
  readonly epsilonDecayEpisodes: number
  readonly maxStates: number
  readonly qMin: number
  readonly qMax: number
  readonly maxStepDelta: number
  readonly tieTolerance: number
  readonly minVisitsForInference: number
}

export interface QActionEntry {
  readonly action: PolicyActionId
  readonly value: number
  readonly visits: number
}

export interface QStateEntry {
  readonly stateKey: string
  readonly actions: readonly QActionEntry[]
  readonly totalVisits: number
}

export interface PolicyRef {
  readonly id: string
  readonly version: string
  readonly kind: PolicyKind
}

export interface PolicyMetadataRef extends PolicyRef {
  readonly artifactChecksum: string | null
  readonly observationSchemaVersion: string | null
  readonly actionSchemaVersion: string | null
  readonly rewardSchemaVersion: string | null
}

export interface TrainingBudgetSummary {
  readonly maxEpisodes: number
  readonly maxTicksPerEpisode: number
  readonly maxDecisionUpdates: number
  readonly maxStates: number
  readonly episodesExecuted: number
  readonly ticksExecuted: number
  readonly decisionUpdatesApplied: number
  readonly totalUpdatesBudgetUsed: number
}

export interface TrainingConvergenceSummary {
  readonly firstEpisodeMeanReward: number | null
  readonly lastEpisodeMeanReward: number | null
  readonly finalAbsTdErrorMean: number | null
  readonly rewardHistory: readonly number[]
}

export interface TabularQTrainingRecord {
  readonly trainingSeeds: readonly number[]
  readonly trainingSeedHash: string
  readonly rotations: readonly number[]
  readonly scenarioId: string
  readonly scenarioName: string
  readonly episodesPlanned: number
  readonly episodesCompleted: number
  readonly episodesIncomplete: number
  readonly totalTicks: number
  readonly maxTicksPerEpisode: number
  readonly maxDecisionUpdates: number
  readonly decisionUpdatesApplied: number
  readonly statesDiscovered: number
  readonly stateUpdatesDropped: number
  readonly statesEvicted?: number | undefined
  readonly evictionPolicy?: PolicyEvictionPolicy | undefined
  readonly budgetSummary: TrainingBudgetSummary
  readonly convergence: TrainingConvergenceSummary
}

export interface TabularQPolicyArtifact {
  readonly kind: 'policyArtifact'
  readonly schemaVersion: typeof POLICY_SCHEMA_VERSION
  readonly algorithm: 'tabular-q-learning'
  readonly policy: {
    readonly id: typeof TABULAR_Q_POLICY_ID
    readonly version: string
    readonly kind: 'tabular-q'
  }
  readonly observationSchemaVersion: typeof OBSERVATION_SCHEMA_VERSION
  readonly actionSchemaVersion: typeof ACTION_SCHEMA_VERSION
  readonly rewardSchemaVersion: typeof REWARD_SCHEMA_VERSION
  readonly rewardConfig: RewardConfig
  readonly hyperparameters: TabularQHyperparameters
  readonly training: TabularQTrainingRecord
  readonly qTable: readonly QStateEntry[]
  readonly checksum: string
  readonly disclaimer: string
}

export interface PolicyInferenceStats {
  decisions: number
  seenStateDecisions: number
  unseenStateDecisions: number
  policySelections: number
  fallbackSelections: number
  nullSelections: number
  rngDraws: 0
  readonly actionClassCounts: Record<PolicyActionId, number>
}

export interface PolicySelectionResult {
  readonly selectedActionId: string | null
  readonly selectedActionClass: PolicyActionId | null
  readonly stateKey: string
  readonly observation: PolicyObservation
  readonly usedPolicy: boolean
  readonly usedFallback: boolean
  readonly stateSeen: boolean
  readonly qValue: number | null
  readonly visits: number
}

export type UnseenStateFallback = 'heuristic' | 'firstFeasible'

export interface TabularQInferenceOptions {
  readonly fallback?: UnseenStateFallback | undefined
  readonly minVisits?: number | undefined
  readonly tieTolerance?: number | undefined
  readonly maxHistoryEntries?: number | undefined
}

export interface PolicyRunMetadata {
  readonly schemaVersion: typeof POLICY_SCHEMA_VERSION
  readonly policy: PolicyMetadataRef
  readonly baseline: PolicyMetadataRef
  readonly runId: RunId
  readonly seed: number
  readonly rotation: number
  readonly tickLimit: number | null
  readonly trainingSeeds: readonly number[] | null
  readonly trainingSeedHash: string | null
  readonly evaluationSeedHash: string | null
  readonly inference: PolicyInferenceStats
  readonly disclaimer: string
}

export interface PolicyReplayEnvelope {
  readonly kind: 'policyReplayEnvelope'
  readonly envelopeVersion: typeof POLICY_REPLAY_ENVELOPE_VERSION
  readonly metadata: PolicyRunMetadata
  readonly replay: Replay
  readonly replayChecksum: string
  readonly envelopeChecksum: string
}

export interface SeedDisjointnessResult {
  readonly disjoint: boolean
  readonly trainingCount: number
  readonly evaluationCount: number
  readonly overlap: readonly number[]
  readonly trainingSeedHash: string
  readonly evaluationSeedHash: string
}

export interface FeasibleActionCandidate {
  readonly actionClass: PolicyActionId
  readonly actionId: string
  readonly utility: number
}

export interface AgentPendingTransition {
  readonly agentId: AgentId
  readonly stateKey: string
  readonly actionClass: PolicyActionId
  readonly rewardState: RewardObservationState
  readonly tick: number
}

export type PolicyEvidenceOption = DecisionEvidence['options'][number]

export const HEURISTIC_POLICY_REF: PolicyRef = Object.freeze({
  id: HEURISTIC_POLICY_ID,
  version: HEURISTIC_POLICY_VERSION,
  kind: 'heuristic',
})

export const HEURISTIC_POLICY_METADATA_REF: PolicyMetadataRef = Object.freeze({
  id: HEURISTIC_POLICY_ID,
  version: HEURISTIC_POLICY_VERSION,
  kind: 'heuristic',
  artifactChecksum: null,
  observationSchemaVersion: null,
  actionSchemaVersion: null,
  rewardSchemaVersion: null,
})

export const DEFAULT_REWARD_CONFIG: RewardConfig = Object.freeze({
  schemaVersion: REWARD_SCHEMA_VERSION,
  stepPenalty: -0.01,
  progressWeight: 0.5,
  maxProgressDelta: 0.2,
  energyDeltaWeight: 0.05,
  failurePenalty: -0.1,
  finishBonus: 1,
  dnfPenalty: -0.5,
  rewardMin: -1,
  rewardMax: 1,
})

export const DEFAULT_TABULAR_Q_HYPERPARAMETERS: TabularQHyperparameters = Object.freeze({
  alpha: 0.2,
  gamma: 0.95,
  epsilonStart: 0.35,
  epsilonEnd: 0.05,
  epsilonDecayEpisodes: 24,
  maxStates: 1024,
  qMin: -5,
  qMax: 5,
  maxStepDelta: 0.5,
  tieTolerance: 1e-12,
  minVisitsForInference: 1,
})
