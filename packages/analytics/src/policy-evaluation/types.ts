import type { Configuration, Replay, RunId, Snapshot } from '../../../schema/src/index'
import type { CoreEvent } from '../../../core/src/index'
import type {
  PolicyInferenceStats,
  PolicyMetadataRef,
  PolicyReplayEnvelope,
  PolicyRunMetadata,
  TabularQInferenceOptions,
  TabularQPolicyArtifact,
  TrainingBudgetSummary,
} from '../../../core/src/learning/policies/types'
import type { ExperimentAggregate, ExperimentPlan, RateMetric, RunRecord, SummaryStats } from '../types'

export const POLICY_EVALUATION_SCHEMA_VERSION = 1

export type ComparisonDirection = 'lowerIsBetter' | 'higherIsBetter' | 'neutral'

export interface DistributionStats extends SummaryStats {
  readonly p10: number | null
  readonly p25: number | null
  readonly p75: number | null
  readonly p90: number | null
  readonly iqr: number | null
}

export interface PairedMetricSample {
  readonly seed: number
  readonly rotation: number
  readonly baseline: number | null
  readonly policy: number | null
}

export interface PairedComparisonMetric {
  readonly metric: string
  readonly direction: ComparisonDirection
  readonly confidence: number
  readonly nPairs: number
  readonly meanDelta: number | null
  readonly medianDelta: number | null
  readonly sdDelta: number | null
  readonly stderrDelta: number | null
  readonly lower: number | null
  readonly upper: number | null
  readonly policyWins: number
  readonly baselineWins: number
  readonly ties: number
  readonly method: 'normal-paired-difference'
}

export interface EvaluationConditionBudget {
  readonly runCount: number
  readonly seedCount: number
  readonly rotationCount: number
  readonly tickLimit: number
  readonly sampleInterval: number
  readonly inferenceDeterministic: true
  readonly rngDrawsDuringInference: 0
}

export interface BudgetParityChecks {
  readonly sameEvaluationSeeds: boolean
  readonly sameRotations: boolean
  readonly sameRunCount: boolean
  readonly sameTickLimit: boolean
  readonly sameSampleInterval: boolean
  readonly sameStartAssignments: boolean
  readonly allMatch: boolean
}

export interface PolicyEvaluationBudgets {
  readonly training: TrainingBudgetSummary
  readonly baselineEvaluation: EvaluationConditionBudget
  readonly policyEvaluation: EvaluationConditionBudget
  readonly parityChecks: BudgetParityChecks
}

export interface PolicyReplaySummary {
  readonly condition: 'baseline' | 'policy'
  readonly runId: RunId
  readonly seed: number
  readonly rotation: number
  readonly throughTick: number
  readonly policy: PolicyMetadataRef
  readonly baseline: PolicyMetadataRef
  readonly replayChecksum: string
  readonly envelopeChecksum: string
}

export interface PolicyEvaluationRunEntry {
  readonly condition: 'baseline' | 'policy'
  readonly record: RunRecord
  readonly metadata: PolicyRunMetadata
  readonly inference: PolicyInferenceStats
  readonly replaySummary: PolicyReplaySummary | null
  readonly replayEnvelope: PolicyReplayEnvelope | null
}

export interface PolicyInferenceCoverage {
  readonly totalDecisions: number
  readonly seenStateDecisions: number
  readonly unseenStateDecisions: number
  readonly seenStateRate: RateMetric
  readonly policySelections: number
  readonly policySelectionRate: RateMetric
  readonly fallbackSelections: number
  readonly fallbackRate: RateMetric
  readonly nullSelections: number
  readonly rngDraws: 0
  readonly actionClassCounts: Readonly<Record<string, number>>
}

export interface PolicyStartSlotDistribution {
  readonly startIndex: number
  readonly terminalRuns: number
  readonly completedRuns: number
  readonly finishCount: number
  readonly wins: number
  readonly winRate: RateMetric
  readonly finishTick: DistributionStats
  readonly progressFinal: DistributionStats
}

export interface PolicyConditionSummary {
  readonly condition: 'baseline' | 'policy'
  readonly policy: PolicyMetadataRef
  readonly aggregate: ExperimentAggregate
  readonly rates: {
    readonly completed: RateMetric
    readonly incomplete: RateMetric
    readonly completedRunTopTie: RateMetric
    readonly finishAcrossAgentRuns: RateMetric
  }
  readonly distributions: {
    readonly completionTime: DistributionStats
    readonly finishTick: DistributionStats
    readonly progressFinal: DistributionStats
    readonly progressArea: DistributionStats
    readonly energyFinal: DistributionStats
    readonly energyDelta: DistributionStats
    readonly decisionsPerRun: DistributionStats
    readonly resourcesConsumed: DistributionStats
  }
  readonly startSlots: readonly PolicyStartSlotDistribution[]
  readonly inference: PolicyInferenceCoverage
}

export interface RepeatabilityCheck {
  readonly checked: boolean
  readonly seed: number | null
  readonly rotation: number | null
  readonly baselineMatch: boolean | null
  readonly policyMatch: boolean | null
  readonly baselineChecksum: string | null
  readonly policyChecksum: string | null
}

export interface PairedPolicyComparison {
  readonly completedRateDelta: number | null
  readonly metrics: {
    readonly completedRun: PairedComparisonMetric
    readonly terminalTick: PairedComparisonMetric
    readonly progressFinalMean: PairedComparisonMetric
    readonly progressAreaMean: PairedComparisonMetric
    readonly energyFinalMean: PairedComparisonMetric
    readonly decisionsPerRun: PairedComparisonMetric
    readonly finishRate: PairedComparisonMetric
  }
  readonly repeatability: RepeatabilityCheck
}

export interface PolicyEvaluationPlan {
  readonly scenarioId: string
  readonly scenarioName: string
  readonly tickLimit: number
  readonly sampleInterval: number
  readonly trainingSeeds: readonly number[]
  readonly evaluationSeeds: readonly number[]
  readonly trainingSeedHash: string
  readonly evaluationSeedHash: string
  readonly disjoint: true
  readonly rotations: readonly number[]
  readonly baselinePlan: ExperimentPlan
  readonly policyPlan: ExperimentPlan
  readonly parityChecks: BudgetParityChecks
}

export interface SimulationLike {
  step: () => void
  snapshot: () => Snapshot
  events: () => readonly CoreEvent[]
  serializeReplay: () => Replay
}

export interface PolicyEvaluationRequest {
  readonly config: Configuration
  readonly artifact: Readonly<TabularQPolicyArtifact>
  readonly evaluationSeeds: readonly number[] | string
  readonly trainingSeeds?: readonly number[] | string | undefined
  readonly rotations?: number | readonly number[] | null | undefined
  readonly rotationCount?: number | null | undefined
  readonly tickLimit?: number | undefined
  readonly sampleInterval?: number | undefined
  readonly confidence?: number | undefined
  readonly captureReplays?: boolean | undefined
  readonly verifyRepeatability?: boolean | undefined
  readonly inferenceOptions?: TabularQInferenceOptions | undefined
  readonly generatedAt?: string | null | undefined
  readonly includeFullReplayEnvelopes?: boolean | undefined
}

export interface PolicyEvaluationReport {
  readonly kind: 'policyEvaluationReport'
  readonly schemaVersion: typeof POLICY_EVALUATION_SCHEMA_VERSION
  readonly generatedAt: string | null
  readonly confidence: number
  readonly scenario: {
    readonly id: string
    readonly name: string
    readonly width: number
    readonly height: number
    readonly participantCount: number
    readonly startCount: number
    readonly tickLimit: number
  }
  readonly policy: PolicyMetadataRef
  readonly baseline: PolicyMetadataRef
  readonly seeds: {
    readonly trainingSeeds: readonly number[]
    readonly evaluationSeeds: readonly number[]
    readonly trainingSeedHash: string
    readonly evaluationSeedHash: string
    readonly disjoint: true
    readonly overlap: readonly []
  }
  readonly rotations: readonly number[]
  readonly budgets: PolicyEvaluationBudgets
  readonly baselineSummary: PolicyConditionSummary
  readonly policySummary: PolicyConditionSummary
  readonly comparison: PairedPolicyComparison
  readonly runs: {
    readonly baseline: readonly PolicyEvaluationRunEntry[]
    readonly policy: readonly PolicyEvaluationRunEntry[]
  }
  readonly replayRecords: readonly PolicyReplaySummary[]
  readonly limitations: readonly string[]
  readonly disclaimer: string
}
