import type { Configuration, Event, Snapshot } from '../../schema/src/index'

export type RunStatus = 'completed' | 'incomplete' | 'cancelled' | 'failed'
export type EndReason = 'completed' | 'tickLimit' | 'stopped'
export type AgentRunStatus = 'finished' | 'dnf' | 'active' | 'notStarted'
export type ActionCategory = 'move' | 'wait' | 'rest' | 'resource' | 'puzzle' | 'switch' | 'interact' | 'other'

export interface Point2D {
  readonly x: number
  readonly y: number
}

export interface StartAssignment {
  readonly templateId: string
  readonly agentId: string
  readonly name: string
  readonly color: string
  readonly startIndex: number
  readonly slot: number
  readonly baselineStartIndex: number
  readonly baselineTemplateId: string
  readonly position: Point2D
}

export interface ExperimentJob {
  readonly index: number
  readonly runId: string
  readonly seed: number
  readonly rotation: number
  readonly startAssignments: readonly StartAssignment[]
  readonly config: Configuration
}

export interface ExperimentPlan {
  readonly scenarioId: string
  readonly scenarioName: string
  readonly seedSet: readonly number[]
  readonly rotations: readonly number[]
  readonly startCount: number
  readonly runCount: number
  readonly runs: readonly ExperimentJob[]
}

export interface ExperimentPlanRequest {
  readonly config: Configuration
  readonly seeds: readonly number[] | string
  readonly rotations?: number | readonly number[] | null
  readonly rotationCount?: number | null
}

export interface ActionCatalogEntry {
  readonly id: string
  readonly name: string
  readonly handler: string
  readonly category: ActionCategory
}

export interface ActionCategoryCounts {
  readonly move: number
  readonly wait: number
  readonly rest: number
  readonly resource: number
  readonly puzzle: number
  readonly switch: number
  readonly interact: number
  readonly other: number
}

export interface AgentActionSummary {
  readonly agentId: string
  readonly decisions: number
  readonly selections: number
  readonly nullSelections: number
  readonly counts: Readonly<Record<string, number>>
  readonly categoryCounts: ActionCategoryCounts
}

export interface AgentRunMetrics {
  readonly agentId: string
  readonly templateId: string
  readonly name: string
  readonly color: string
  readonly startIndex: number
  readonly status: AgentRunStatus
  readonly finishTick: number | null
  readonly rank: number | null
  readonly tied: boolean
  readonly energyFinal: number | null
  readonly energyMin: number | null
  readonly energyMean: number | null
  readonly energyDelta: number | null
  readonly progressFinal: number | null
  readonly progressArea: number | null
  readonly distanceTraveled: number | null
  readonly decisions: number
  readonly selections: number
  readonly nullSelections: number
  readonly actionCounts: Readonly<Record<string, number>>
  readonly categoryCounts: ActionCategoryCounts
  readonly resourceActions: number
}

export interface TrajectoryAgentSample {
  readonly agentId: string
  readonly x: number
  readonly y: number
  readonly energy: number
  readonly status: 'active' | 'finished' | 'dnf'
}

export interface TrajectorySample {
  readonly tick: number
  readonly agents: readonly TrajectoryAgentSample[]
}

export interface TrajectorySummaryPoint {
  readonly tick: number
  readonly progressMean: number | null
  readonly energyMean: number | null
  readonly finishedShare: number
  readonly activeShare: number
}

export interface TieGroup {
  readonly finishTick: number
  readonly agentIds: readonly string[]
  readonly rank: number
}

export interface ResourceRunState {
  readonly id: string
  readonly activeInitial: boolean
  readonly activeFinal: boolean | null
  readonly consumed: boolean | null
  readonly observed: boolean
}

export interface ActionBucket {
  readonly index: number
  readonly startTick: number
  readonly endTick: number
  readonly decisions: number
  readonly selections: number
  readonly nullSelections: number
  readonly resourceActions: number
  readonly moveActions: number
  readonly restActions: number
}

export interface AllianceEdge {
  readonly from: string
  readonly to: string
  readonly count: number
  readonly firstTick: number
  readonly lastTick: number
  readonly aboutAgents: number
}

export interface RunActionMetrics {
  readonly decisions: number
  readonly selections: number
  readonly nullSelections: number
  readonly selectionRate: number | null
  readonly catalog: readonly ActionCatalogEntry[]
  readonly counts: Readonly<Record<string, number>>
  readonly categoryCounts: ActionCategoryCounts
  readonly byAgent: readonly AgentActionSummary[]
  readonly resourceActions: number
  readonly moveActions: number
  readonly restActions: number
  readonly waitActions: number
  readonly switchActions: number
  readonly puzzleActions: number
  readonly interactActions: number
  readonly otherActions: number
  readonly alternativeEvaluations: number
  readonly feasibleAlternatives: number
  readonly selectedUtilitySum: number
  readonly selectedUtilityMean: number | null
  readonly socialUtilitySum: number
  readonly positiveSocialSelections: number
  readonly reportObservations: number
}

export interface RunAllianceMetrics {
  readonly reportObservations: number
  readonly edges: readonly AllianceEdge[]
  readonly receivedByAgent: Readonly<Record<string, number>>
  readonly givenByAgent: Readonly<Record<string, number>>
  readonly uniquePairs: number
}

export interface RunMetrics {
  readonly progressFinalMean: number | null
  readonly progressFinalMin: number | null
  readonly progressAreaMean: number | null
  readonly energyFinalMean: number | null
  readonly energyFinalMin: number | null
  readonly energyMinAcrossAgents: number | null
  readonly energyDeltaMean: number | null
  readonly totalEnergyDelta: number | null
  readonly finishRate: number
  readonly resourcesTotal: number
  readonly resourcesConsumed: number
  readonly resourcesObserved: number
}

/** Bounded end-of-run observations from the same simulation as the metrics. */
export interface RunInsights {
  readonly seed: number
  readonly endTick: number
  readonly finishedCount: number
  readonly totalAgents: number
  readonly coopGateOpen: boolean | null
  readonly messagesSent: number
  readonly messagesDelivered: number
  readonly activeAlliances: number
  readonly puzzleSolved: boolean | null
  readonly collectedResources: readonly string[]
  readonly totalLearningEpisodes: number
  readonly traitChanges: number
  readonly activations: number
  readonly practiceGain: number
  readonly mode: string
  readonly leaders: readonly string[]
}

export interface RunRecord {
  readonly insights?: RunInsights
  readonly id: string
  readonly runId: string
  readonly index: number | null
  readonly seed: number
  readonly rotation: number
  readonly scenario: { readonly id: string; readonly name: string; readonly tickLimit: number | null }
  readonly status: RunStatus
  readonly endReason: EndReason | null
  readonly started: boolean
  readonly terminal: boolean
  readonly partial: boolean
  readonly completed: boolean
  readonly incomplete: boolean
  readonly cancelled: boolean
  readonly failed: boolean
  readonly error: string | null
  readonly ticksSimulated: number
  readonly terminalTick: number | null
  readonly durationMs: number
  readonly startedAtMs: number | null
  readonly finishedAtMs: number | null
  readonly cancelledAtTick: number | null
  readonly startAssignments: readonly StartAssignment[]
  readonly agents: readonly AgentRunMetrics[]
  readonly winners: readonly string[]
  readonly topTie: boolean
  readonly tieGroups: readonly TieGroup[]
  readonly finishedCount: number
  readonly dnfCount: number
  readonly activeCount: number
  readonly notStartedCount: number
  readonly rankByAgent: Readonly<Record<string, number | null>>
  readonly finishTicks: Readonly<Record<string, number | null>>
  readonly actionCatalog: readonly ActionCatalogEntry[]
  readonly actionCounts: Readonly<Record<string, number>>
  readonly categoryCounts: ActionCategoryCounts
  readonly actions: RunActionMetrics
  readonly alliances: RunAllianceMetrics
  readonly resources: readonly ResourceRunState[]
  readonly actionBuckets: readonly ActionBucket[]
  readonly trajectory: readonly TrajectorySummaryPoint[]
  readonly metrics: RunMetrics
  readonly eventCounts: Readonly<Record<string, number>>
  readonly firstGoalTick: number | null
  readonly lastGoalTick: number | null
  readonly createdAtMs: number
}

export interface CreateRunRecordInput {
  readonly recordId?: string
  readonly runId: string
  readonly index?: number | null
  readonly seed: number
  readonly rotation: number
  readonly startAssignments?: readonly StartAssignment[]
  readonly config: Configuration
  readonly events?: readonly Event[]
  readonly finalSnapshot?: Snapshot | null
  readonly trajectory?: readonly TrajectorySample[]
  readonly status?: RunStatus
  readonly started?: boolean
  readonly endReason?: EndReason | null
  readonly terminalTick?: number | null
  readonly ticksSimulated?: number
  readonly durationMs?: number
  readonly startedAtMs?: number | null
  readonly finishedAtMs?: number | null
  readonly cancelledAtTick?: number | null
  readonly error?: string | null
  readonly createdAtMs?: number
}

export interface RunHeadlessResult {
  readonly insights?: RunInsights
  readonly runId: string
  readonly seed: number
  readonly rotation: number
  readonly startAssignments: readonly StartAssignment[]
  readonly config: Configuration
  readonly status: RunStatus
  readonly started: boolean
  readonly endReason: EndReason | null
  readonly terminalTick: number | null
  readonly ticksSimulated: number
  readonly durationMs: number
  readonly startedAtMs: number
  readonly finishedAtMs: number
  readonly events: readonly Event[]
  readonly finalSnapshot: Snapshot | null
  readonly trajectory: readonly TrajectorySample[]
  readonly error: string | null
  readonly cancelledAtTick: number | null
}

export interface ExperimentBatchProgress {
  readonly total: number
  readonly completed: number
  readonly queued: number
  readonly active: number
  readonly terminal: number
  readonly failed: number
  readonly cancelled: number
  readonly partial: number
  readonly activeJobs: readonly {
    readonly runId: string
    readonly index: number
    readonly seed: number
    readonly rotation: number
    readonly tick: number
    readonly tickLimit: number | null
  }[]
}

export interface ExperimentBatchOptions {
  readonly maxWorkers?: number
  readonly signal?: AbortSignal
  readonly sampleInterval?: number
  readonly yieldEveryMs?: number
  readonly onProgress?: (progress: ExperimentBatchProgress) => void
}

export interface ExperimentBatchResult {
  readonly plan: ExperimentPlan
  readonly records: readonly RunRecord[]
  readonly orderedRecords: readonly RunRecord[]
  readonly aggregate: ExperimentAggregate
  readonly progress: ExperimentBatchProgress
  readonly cancelled: boolean
  readonly cleanup: {
    readonly maxWorkers: number
    readonly workersCreated: number
    readonly workersReleased: number
    readonly activeWorkers: number
    readonly queuedCancelled: number
    readonly disposed: boolean
  }
}

export type ExperimentDataset = ExperimentBatchResult

export interface ExperimentExportOptions {
  readonly includeIncomplete?: boolean
  readonly includeCancelled?: boolean
  readonly includeFailed?: boolean
  readonly includePartial?: boolean
  readonly includeAgents?: boolean
  readonly generatedAt?: string
}

export interface SummaryStats {
  readonly n: number
  readonly mean: number | null
  readonly median: number | null
  readonly min: number | null
  readonly max: number | null
  readonly sd: number | null
  readonly stderr: number | null
  readonly lower: number | null
  readonly upper: number | null
}

export interface RateMetric {
  readonly numerator: number
  readonly denominator: number
  readonly denominatorName: string
  readonly value: number | null
  readonly lower: number | null
  readonly upper: number | null
  readonly method: 'wilson'
  readonly confidence: number
}

export interface AgentAggregate {
  readonly agentId: string
  readonly name: string | null
  readonly color: string | null
  readonly runsStarted: number
  readonly runsTerminal: number
  readonly runsCompleted: number
  readonly finishes: number
  readonly dnf: number
  readonly dnfRate: RateMetric
  readonly wins: number
  readonly winRate: RateMetric
  readonly ties: number
  readonly topTieCount: number
  readonly finishTick: SummaryStats
  readonly rank: SummaryStats
  readonly completionTime: SummaryStats
  readonly progressFinal: SummaryStats
  readonly progressArea: SummaryStats
  readonly energyFinal: SummaryStats
  readonly energyMin: SummaryStats
  readonly energyDelta: SummaryStats
  readonly resourceActions: SummaryStats
  readonly actionCounts: Readonly<Record<string, number>>
  readonly categoryCounts: ActionCategoryCounts
  readonly actionRates: Readonly<Record<string, number>>
  readonly decisions: number
  readonly selections: number
  readonly nullSelections: number
  readonly reportsGiven: number
  readonly reportsReceived: number
}

export interface ActionAggregate {
  readonly actionId: string
  readonly name: string | null
  readonly category: ActionCategory
  readonly count: number
  readonly terminalRuns: number
  readonly meanPerRun: number
  readonly share: number
  readonly agentCounts: Readonly<Record<string, number>>
}

export interface AlliancePairAggregate {
  readonly from: string
  readonly to: string
  readonly count: number
  readonly runsWithReport: number
  readonly firstTick: SummaryStats
  readonly lastTick: SummaryStats
}

export interface BucketAggregate {
  readonly index: number
  readonly startTick: number
  readonly endTick: number
  readonly decisions: number
  readonly selections: number
  readonly nullSelections: number
  readonly resourceActions: number
  readonly moveActions: number
  readonly restActions: number
  readonly meanDecisions: number
  readonly meanResourceActions: number
  readonly selectionRate: number | null
}

export interface EvolutionPoint {
  readonly tick: number
  readonly progressMean: number | null
  readonly energyMean: number | null
  readonly finishedShare: number
  readonly activeShare: number
  readonly runs: number
}

export interface MetricEvolution {
  readonly progressFinal: SummaryStats
  readonly progressArea: SummaryStats
  readonly energyFinal: SummaryStats
  readonly energyMin: SummaryStats
  readonly resourceActions: SummaryStats
  readonly actionsPerRun: SummaryStats
  readonly decisionsPerRun: SummaryStats
}

export interface ExperimentAggregate {
  readonly generatedAtMs: number
  readonly counts: {
    readonly planned: number
    readonly records: number
    readonly started: number
    readonly terminal: number
    readonly completed: number
    readonly incomplete: number
    readonly cancelled: number
    readonly failed: number
    readonly partial: number
  }
  readonly statusBreakdown: Readonly<Record<RunStatus, number>>
  readonly endReasonBreakdown: Readonly<Record<string, number>>
  readonly rates: {
    readonly started: RateMetric
    readonly terminal: RateMetric
    readonly completed: RateMetric
    readonly incomplete: RateMetric
    readonly cancelled: RateMetric
    readonly failed: RateMetric
    readonly partial: RateMetric
  }
  readonly denominators: {
    readonly completed: string
    readonly terminal: string
    readonly planned: string
    readonly terminalRuns: number
    readonly completedRuns: number
    readonly incompleteRuns: number
    readonly cancelledRuns: number
    readonly failedRuns: number
  }
  readonly outcome: {
    readonly finishedAgents: number
    readonly dnfAgents: number
    readonly completedRunWinRate: RateMetric
    readonly completedRunTieRate: RateMetric
    readonly completedRunTopTieRate: RateMetric
    readonly completedRunFinishRate: RateMetric
    readonly completionTime: SummaryStats
    readonly winners: readonly {
      readonly agentId: string
      readonly wins: number
      readonly winRate: RateMetric
      readonly topTies: number
      readonly ties: number
    }[]
  }
  readonly agents: readonly AgentAggregate[]
  readonly progress: {
    readonly progressFinalMeanOverCompleted: SummaryStats
    readonly progressFinal: SummaryStats
    readonly progressArea: SummaryStats
    readonly energyFinal: SummaryStats
    readonly energyMin: SummaryStats
    readonly energyDelta: SummaryStats
    readonly resourceActions: SummaryStats
    readonly decisionsPerRun: SummaryStats
    readonly actionsPerRun: SummaryStats
    readonly resourcesConsumed: SummaryStats
  }
  readonly actions: {
    readonly terminalRuns: number
    readonly totalDecisions: number
    readonly totalSelections: number
    readonly totalNullSelections: number
    readonly selectionRate: number | null
    readonly catalog: readonly ActionAggregate[]
    readonly counts: Readonly<Record<string, number>>
    readonly categoryCounts: ActionCategoryCounts
    readonly categoryShares: Readonly<Record<ActionCategory, number>>
    readonly utility: {
      readonly selectedUtilityMean: SummaryStats
      readonly feasibleAlternativesMean: SummaryStats
      readonly positiveSocialSelections: number
      readonly socialUtilitySum: number
    }
  }
  readonly resources: {
    readonly runsObserved: number
    readonly totalResources: number
    readonly consumed: number
    readonly consumptionRate: RateMetric
    readonly byResource: readonly {
      readonly id: string
      readonly observedRuns: number
      readonly consumedRuns: number
      readonly consumptionRate: RateMetric
    }[]
  }
  readonly alliances: {
    readonly terminalRuns: number
    readonly totalReports: number
    readonly reportRuns: RateMetric
    readonly reportsPerRun: SummaryStats
    readonly uniquePairs: SummaryStats
    readonly edges: readonly AlliancePairAggregate[]
  }
  readonly buckets: readonly BucketAggregate[]
  readonly evolution: readonly EvolutionPoint[]
  readonly metricEvolution: MetricEvolution
  readonly startSlots: readonly StartSlotAggregate[]
  readonly runs: readonly RunRecord[]
  readonly limitations: readonly string[]
}

export interface StartSlotAggregate {
  readonly startIndex: number
  readonly runs: number
  readonly wins: number
  readonly winRate: RateMetric
  readonly finishTick: SummaryStats
  readonly progressFinal: SummaryStats
}

export interface CreateSimulationLike {
  step: () => void
  snapshot: () => Snapshot
  events: () => readonly Event[]
}
