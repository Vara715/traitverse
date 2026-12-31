import type {
  AgentId,
  CharacterTemplate,
  RunId,
  TraitDefinition,
} from '@traitverse/schema/index'
import type {
  Episode,
  EpisodeKind,
  EpisodeOutcome,
  EpisodicMemoryConfig,
  EpisodicMemorySnapshot,
  EpisodicMemoryState,
  RecordEpisodeInput,
  SerializedEpisodicMemory,
} from '../memory/episodic/types'
import type {
  Capabilities,
  CapabilityKey,
  CharacterPersonalityConfig,
  EffectiveDimensions,
  EffectiveTraitAssignment,
  RuntimeTraitChanges,
  TemporaryState,
} from '../personality/types'

import type {
  EvolutionPacingConfig,
  EvolutionPacingMode,
  EvolutionPacingProfile,
} from '../evolution/pacing'
import type {
  EvidenceIngestionConfig,
  EvidenceIngestionSnapshot,
  EvidenceIngestionState,
  SerializedEvidenceIngestion,
} from './evidence-ingestion'
import type {
  SerializedStrategyMemory,
  StrategyActionFamily,
  StrategyMemoryConfig,
  StrategyMemorySnapshot,
  StrategyMemoryState,
  StrategyOutcomeClass,
  StrategyReconsiderationStatus,
} from './strategy-memory'

export const LEARNING_LIMITS = Object.freeze({
  hardMaxActionContexts: 512,
  hardMaxTraitDriftRules: 64,
  hardMaxEmergenceRules: 64,
  hardMaxEvidenceRefs: 64,
  hardMaxEventBuffer: 512,
  hardMaxRelations: 32,
  hardMaxStrategyEntries: 512,
  hardMaxConsumedIds: 1024,
  hardMaxDedupKeys: 1024,
})

export type AlphaSchedule = 'hybrid' | 'constant' | 'sampleAverage'

export interface ActionContextFeatures {
  readonly actionId: string
  readonly targetKind?: string | null | undefined
  readonly energyBucket?: 'low' | 'medium' | 'high' | undefined
  readonly crowded?: boolean | undefined
  readonly stuck?: boolean | undefined
  readonly mode?: string | undefined
}

export interface ActionStatsConfig {
  readonly retention?: number
  readonly maxActionContexts: number
  readonly rewardMin: number
  readonly rewardMax: number
  readonly priorValue: number
  readonly baseAlpha: number
  readonly alphaMin: number
  readonly alphaMax: number
  readonly alphaSchedule: AlphaSchedule
  readonly alphaDecay: number
  readonly learningRateDimensionFactor: number
  readonly maxStepDelta: number
  readonly uncertaintyPriorCount: number
  readonly uncertaintyVarianceWeight: number
  readonly uncertaintyStalenessWeight: number
  readonly stalenessHalfLifeTicks: number
  readonly minUncertainty: number
}

export interface ActionContextStats {
  readonly actionId: string
  readonly contextKey: string
  readonly count: number
  readonly successCount: number
  readonly failureCount: number
  readonly partialCount: number
  readonly neutralCount: number
  readonly estimatedValue: number
  readonly meanReward: number
  readonly m2: number
  readonly variance: number
  readonly uncertainty: number
  readonly lastReward: number
  readonly lastAlpha: number
  readonly firstTick: number
  readonly lastTick: number
  readonly lastEpisodeId: string | null
}

export interface ActionAggregateStats {
  readonly actionId: string
  readonly contextCount: number
  readonly totalCount: number
  readonly successCount: number
  readonly failureCount: number
  readonly estimatedValue: number
  readonly meanReward: number
  readonly uncertainty: number
  readonly lastTick: number
}

export interface ActionValueEstimate {
  readonly actionId: string
  readonly contextKey: string | null
  readonly value: number
  readonly uncertainty: number
  readonly confidence: number
  readonly count: number
  readonly source: ContextualActionValueEstimate['source']
}

export interface ContextualActionValueEstimate {
  readonly actionId: string
  readonly contextKey: string | null
  readonly matchedActionId: string | null
  readonly matchedContextKey: string | null
  readonly actionFamily: StrategyActionFamily
  readonly value: number
  readonly uncertainty: number
  readonly confidence: number
  readonly count: number
  readonly similarity: number
  readonly transferDiscountApplied: number
  readonly source: 'context' | 'similarContext' | 'familyTransfer' | 'actionAggregate' | 'prior'
}

export interface ContextualEstimateOptions {
  readonly minSimilarity?: number | undefined
  readonly transferDiscount?: number | undefined
  readonly familyTransferDiscount?: number | undefined
  readonly blendThreshold?: number | undefined
  readonly maxCandidates?: number | undefined
}

export interface ContextFailurePressure {
  readonly count: number
  readonly failureCount: number
  readonly successCount: number
  readonly failureRatio: number
  readonly lastTick: number | null
  readonly stale: boolean
}

export interface ActionStatsState {
  /** Agent-owned stats can consult strategy memory during contextual decisions. */
  readonly strategyMemory?: StrategyMemoryState
  readonly config: ActionStatsConfig
  readonly contexts: Map<string, ActionContextStats>
  evictedContexts: number
  totalUpdates: number
  lastUpdateTick: number
}

export interface ActionUpdateInput {
  readonly tick: number
  readonly actionId: string
  readonly contextKey?: string | undefined
  readonly outcome: EpisodeOutcome
  readonly reward: number
  readonly episodeId?: string | null | undefined
  readonly learningRateDimension?: number | undefined
  readonly learningCapacity?: number | undefined
}

export interface ActionUpdateResult {
  readonly stats: ActionContextStats
  readonly previousValue: number
  readonly nextValue: number
  readonly rawReward: number
  readonly clampedReward: number
  readonly rewardClamped: boolean
  readonly tdError: number
  readonly alphaApplied: number
  readonly delta: number
  readonly deltaClamped: boolean
  readonly previousUncertainty: number
  readonly nextUncertainty: number
  readonly evictedKey: string | null
}

export interface ActionStatsSnapshot {
  readonly kind: 'actionStatsSnapshot'
  readonly tick: number
  readonly capacity: number
  readonly contextCount: number
  readonly evictedContexts: number
  readonly totalUpdates: number
  readonly contexts: readonly ActionContextStats[]
  readonly aggregates: readonly ActionAggregateStats[]
}

export interface PracticeConfig {
  readonly baseRate: number
  readonly maxStepGain: number
  readonly maxRunGainPerCapability: number
  readonly maxTotalRunGain: number
  readonly minIntervalTicks: number
  readonly learningRateDimensionFactor: number
  readonly outcomeFactors: Readonly<Record<EpisodeOutcome, number>>
}

export interface CapabilityPracticeRecord {
  readonly capability: CapabilityKey
  readonly baseValue: number
  readonly cumulativeGain: number
  readonly effectiveValue: number
  readonly practiceCount: number
  readonly lastTick: number | null
  readonly lastEpisodeId: string | null
  readonly lastDelta: number
  readonly runCapProgress: number
}

export type PracticeBlockReason =
  | 'disabled'
  | 'cooldown'
  | 'runCapReached'
  | 'totalRunCapReached'
  | 'capabilityAtMax'
  | 'ineligibleOutcome'
  | 'zeroGain'

export interface PracticeUpdateInput {
  readonly tick: number
  readonly capability: CapabilityKey
  readonly outcome: EpisodeOutcome
  readonly intensity?: number | undefined
  readonly episodeId?: string | null | undefined
  readonly learningRateDimension?: number | undefined
  readonly learningCapacity?: number | undefined
}

export interface PracticeUpdateResult {
  readonly capability: CapabilityKey
  readonly applied: boolean
  readonly previousValue: number
  readonly nextValue: number
  readonly delta: number
  readonly cumulativeGain: number
  readonly blockedReason: PracticeBlockReason | null
  readonly record: CapabilityPracticeRecord
}

export interface PracticeState {
  readonly config: PracticeConfig
  readonly pacing?: EvolutionPacingProfile | null | undefined
  readonly deltas: Partial<Record<CapabilityKey, number>>
  readonly counts: Partial<Record<CapabilityKey, number>>
  readonly lastTicks: Partial<Record<CapabilityKey, number>>
  readonly lastEpisodeIds: Partial<Record<CapabilityKey, string>>
  readonly lastDeltas: Partial<Record<CapabilityKey, number>>
  totalGain: number
  totalEvents: number
  lastUpdateTick: number
}

export interface PracticeSnapshot {
  readonly kind: 'practiceSnapshot'
  readonly tick: number
  readonly baseCapabilities: Capabilities
  readonly effectiveCapabilities: Capabilities
  readonly totalGain: number
  readonly maxTotalRunGain: number
  readonly maxRunGainPerCapability: number
  readonly totalEvents: number
  readonly capabilities: readonly CapabilityPracticeRecord[]
}

export interface TraitDriftConfig {
  readonly minEvidenceCount: number
  readonly minDistinctTicks: number
  readonly minSpanTicks: number
  readonly driftThreshold: number
  readonly maxStepDelta: number
  readonly maxDeltaPerTraitPerRun: number
  readonly maxTotalDeltaPerRun: number
  readonly maxChangesPerRun: number
  readonly cooldownTicks: number
  readonly maxEvidenceRefs: number
}

export interface TraitEvidenceEntry {
  readonly episodeId: string
  readonly tick: number
  readonly eventSequence: number | null
  readonly signedStrength: number
  readonly reason: string
}

export interface TraitEvidenceState {
  readonly traitId: string
  readonly buffer: TraitEvidenceEntry[]
  readonly consumedEpisodeIds: string[]
  readonly positiveCount: number
  readonly negativeCount: number
  readonly netScore: number
  readonly cumulativeDelta: number
  readonly totalAbsDelta: number
  readonly driftCount: number
  readonly lastDriftTick: number | null
  readonly lastAppliedEpisodeIds: readonly string[]
}

export interface TraitEvidenceInput {
  readonly traitId: string
  readonly tick: number
  readonly signedStrength: number
  readonly episodeId: string
  readonly eventSequence?: number | null | undefined
  readonly reason: string
}

export type TraitDriftBlockReason =
  | 'disabled'
  | 'beforeMinElapsedTick'
  | 'insufficientCount'
  | 'insufficientDistinctTicks'
  | 'insufficientSpan'
  | 'belowThreshold'
  | 'cooldown'
  | 'traitCapReached'
  | 'totalCapReached'
  | 'changeCountCapReached'
  | 'intensityBoundReached'

export interface TraitDriftProgress {
  readonly traitId: string
  readonly bufferedCount: number
  readonly minEvidenceCount: number
  readonly distinctTickCount: number
  readonly minDistinctTicks: number
  readonly spanTicks: number
  readonly minSpanTicks: number
  readonly netScore: number
  readonly driftThreshold: number
  readonly progress: number
  readonly cooldownRemainingTicks: number
  readonly cumulativeDelta: number
  readonly maxDeltaPerTraitPerRun: number
  readonly driftCount: number
  readonly evidenceEpisodeIds: readonly string[]
  readonly lastAppliedEpisodeIds: readonly string[]
  readonly blockedReasons: readonly TraitDriftBlockReason[]
}

export interface TraitDriftState {
  readonly config: TraitDriftConfig
  readonly pacing?: EvolutionPacingProfile | null | undefined
  readonly traits: Map<string, TraitEvidenceState>
  totalAbsDelta: number
  totalChanges: number
  lastUpdateTick: number
}

export interface TraitDriftOutcome {
  readonly traitId: string
  readonly applied: boolean
  readonly delta: number
  readonly previousIntensity: number
  readonly nextIntensity: number
  readonly evidenceEpisodeIds: readonly string[]
  readonly eventSequences: readonly number[]
  readonly blockedReasons: readonly TraitDriftBlockReason[]
  readonly nextTraitChanges: RuntimeTraitChanges
}

export interface TraitDriftSnapshot {
  readonly kind: 'traitDriftSnapshot'
  readonly tick: number
  readonly totalAbsDelta: number
  readonly maxTotalDeltaPerRun: number
  readonly totalChanges: number
  readonly maxChangesPerRun: number
  readonly traits: readonly TraitDriftProgress[]
}

export interface AllianceConfig {
  readonly maxRelations: number
  readonly formThreshold: number
  readonly breakThreshold: number
  readonly trustAlpha: number
  readonly maxTrustStepDelta: number
  readonly cooldownTicks: number
  readonly maxEvidenceRefs: number
}

export interface AllianceRelation {
  readonly counterpartAgentId: AgentId
  readonly trust: number
  readonly allied: boolean
  readonly interactionCount: number
  readonly cooperationCount: number
  readonly conflictCount: number
  readonly formedAtTick: number | null
  readonly brokenAtTick: number | null
  readonly lastTransitionTick: number | null
  readonly lastInteractionTick: number
  readonly evidenceEpisodeIds: readonly string[]
}

export interface AllianceUpdateInput {
  readonly tick: number
  readonly counterpartAgentId: AgentId
  readonly kind: 'cooperation' | 'conflict' | 'neutral'
  readonly reward: number
  readonly episodeId: string
}

export interface AllianceUpdateResult {
  readonly relation: AllianceRelation
  readonly previousTrust: number
  readonly nextTrust: number
  readonly delta: number
  readonly transition: 'formed' | 'broken' | null
  readonly evictedAgentId: AgentId | null
}

export interface AllianceState {
  readonly config: AllianceConfig
  readonly relations: Map<AgentId, AllianceRelation>
  totalTransitions: number
  lastUpdateTick: number
}

export interface AllianceSnapshot {
  readonly kind: 'allianceSnapshot'
  readonly tick: number
  readonly relationCount: number
  readonly activeAllyCount: number
  readonly totalTransitions: number
  readonly relations: readonly AllianceRelation[]
}

export interface EmergenceMatchCriteria {
  readonly kinds?: readonly EpisodeKind[] | undefined
  readonly outcomes?: readonly EpisodeOutcome[] | undefined
  readonly actionIds?: readonly string[] | undefined
  readonly anyTags?: readonly string[] | undefined
  readonly allTags?: readonly string[] | undefined
  readonly minReward?: number | undefined
  readonly maxReward?: number | undefined
  readonly minSalience?: number | undefined
  readonly minConfidence?: number | undefined
  readonly requireCounterpart?: boolean | undefined
  readonly evidenceWeight: number
  readonly useSalienceConfidenceWeight: boolean
}

export interface EmergenceRule {
  readonly id: string
  readonly traitId: string
  readonly name: string
  readonly description: string
  readonly enabled: boolean
  readonly match: EmergenceMatchCriteria
  readonly minEpisodeCount: number
  readonly minDistinctTicks: number
  readonly minSpanTicks: number
  readonly minDistinctCounterparts: number
  readonly activationThreshold: number
  readonly deactivationThreshold: number
  readonly decayPerTick: number
  readonly evidenceWindowTicks: number
  readonly cooldownTicks: number
  readonly stepDelta: number
  readonly deactivationStepDelta: number
  readonly maxIntensity: number
  readonly maxActivationsPerRun: number
  readonly maxDeactivationsPerRun: number
}

export interface EmergenceLimits {
  readonly maxEmergentTraitsPerRun: number
  readonly maxActivationsPerTraitPerRun: number
  readonly maxTotalActivationsPerRun: number
  readonly maxTotalIntensityDeltaPerRun: number
  readonly maxEvidenceRefsPerRule: number
}

export interface EmergenceRegistry {
  readonly kind: 'emergenceRegistry'
  readonly registryVersion: 1
  readonly limits: EmergenceLimits
  readonly traits: readonly TraitDefinition[]
  readonly rules: readonly EmergenceRule[]
}

export interface EmergenceValidationIssue {
  readonly path: readonly (string | number)[]
  readonly message: string
}

export type EmergenceValidationResult =
  | { readonly ok: true; readonly registry: EmergenceRegistry }
  | { readonly ok: false; readonly issues: readonly EmergenceValidationIssue[] }

export interface EmergenceProvenanceRecord {
  readonly ruleId: string
  readonly traitId: string
  readonly transition: 'activated' | 'reinforced' | 'steppedDown' | 'deactivated'
  readonly tick: number
  readonly delta: number
  readonly nextIntensity: number
  readonly episodeIds: readonly string[]
  readonly eventSequences: readonly number[]
  readonly distinctTicks: number
  readonly spanTicks: number
  readonly score: number
  readonly threshold: number
}

export type EmergenceBlockReason =
  | 'disabled'
  | 'beforeMinElapsedTick'
  | 'insufficientMeaningfulEvidence'
  | 'insufficientFreshScore'
  | 'insufficientCount'
  | 'insufficientDistinctTicks'
  | 'insufficientSpan'
  | 'insufficientCounterparts'
  | 'belowThreshold'
  | 'noFreshEvidence'
  | 'inHysteresisBand'
  | 'cooldown'
  | 'traitCapReached'
  | 'runTraitLimitReached'
  | 'runActivationLimitReached'
  | 'runIntensityBudgetReached'

export interface EmergenceRuleProgress {
  readonly ruleId: string
  readonly traitId: string
  readonly status: 'inactive' | 'active'
  readonly episodeCount: number
  readonly freshEpisodeCount: number
  readonly minEpisodeCount: number
  readonly countProgress: number
  readonly distinctTickCount: number
  readonly minDistinctTicks: number
  readonly tickProgress: number
  readonly spanTicks: number
  readonly minSpanTicks: number
  readonly spanProgress: number
  readonly distinctCounterparts: number
  readonly minDistinctCounterparts: number
  readonly counterpartProgress: number
  readonly score: number
  readonly rawWindowScore: number
  readonly activationThreshold: number
  readonly deactivationThreshold: number
  readonly scoreProgress: number
  readonly overall: number
  readonly inHysteresisBand: boolean
  readonly cooldownRemainingTicks: number
  readonly activeIntensity: number
  readonly maxIntensity: number
  readonly activations: number
  readonly maxActivationsPerRun: number
  readonly deactivations: number
  readonly maxDeactivationsPerRun: number
  readonly qualifyingEpisodeIds: readonly string[]
  readonly blockedReasons: readonly EmergenceBlockReason[]
  readonly filteredRoutineCount?: number | undefined
  readonly effectiveMinElapsedTick?: number | undefined
}

export interface EmergenceRuleRuntimeState {
  readonly ruleId: string
  readonly traitId: string
  status: 'inactive' | 'active'
  activeIntensity: number
  decayedScore: number
  lastUpdateTick: number
  lastTransitionTick: number | null
  activations: number
  deactivations: number
  /** High-water mark survives eviction of detailed provenance. */
  consumedThroughSequence: number
  readonly consumedEpisodeIds: Set<string>
  readonly provenance: EmergenceProvenanceRecord[]
  latestProgress: EmergenceRuleProgress
}

export interface EmergenceRuntimeState {
  readonly registry: EmergenceRegistry
  readonly pacing?: EvolutionPacingProfile | null | undefined
  readonly maxConsumedEpisodeIds?: number | undefined
  readonly rules: Map<string, EmergenceRuleRuntimeState>
  everActivatedTraits: Set<string>
  totalActivations: number
  totalDeactivations: number
  totalIntensityDelta: number
  lastUpdateTick: number
}

export interface EmergenceSnapshot {
  readonly kind: 'emergenceSnapshot'
  readonly tick: number
  readonly registryVersion: 1
  readonly activeTraitCount: number
  readonly everActivatedTraitCount: number
  readonly maxEmergentTraitsPerRun: number
  readonly totalActivations: number
  readonly maxTotalActivationsPerRun: number
  readonly totalDeactivations: number
  readonly totalIntensityDelta: number
  readonly maxTotalIntensityDeltaPerRun: number
  readonly rules: readonly EmergenceRuleProgress[]
  readonly provenance: readonly EmergenceProvenanceRecord[]
}

export type LearningEvent =
  | {
      readonly type: 'episodeRecorded'
      readonly runId: RunId
      readonly agentId: AgentId
      readonly tick: number
      readonly sequence: number
      readonly episodeId: string
      readonly kind: EpisodeKind
      readonly outcome: EpisodeOutcome
      readonly actionId: string | null
      readonly contextKey: string
      readonly reward: number
      readonly rewardClamped: boolean
      readonly eventSequence: number | null
    }
  | {
      readonly type: 'actionStatsUpdated'
      readonly runId: RunId
      readonly agentId: AgentId
      readonly tick: number
      readonly sequence: number
      readonly actionId: string
      readonly contextKey: string
      readonly previousValue: number
      readonly nextValue: number
      readonly reward: number
      readonly alphaApplied: number
      readonly uncertainty: number
      readonly count: number
      readonly episodeId: string | null
    }
  | {
      readonly type: 'practiceGainApplied'
      readonly runId: RunId
      readonly agentId: AgentId
      readonly tick: number
      readonly sequence: number
      readonly capability: CapabilityKey
      readonly previousValue: number
      readonly nextValue: number
      readonly delta: number
      readonly cumulativeGain: number
      readonly episodeId: string | null
    }
  | {
      readonly type: 'traitDrifted'
      readonly runId: RunId
      readonly agentId: AgentId
      readonly tick: number
      readonly sequence: number
      readonly traitId: string
      readonly previousIntensity: number
      readonly nextIntensity: number
      readonly delta: number
      readonly episodeIds: readonly string[]
      readonly eventSequences: readonly number[]
    }
  | {
      readonly type: 'allianceChanged'
      readonly runId: RunId
      readonly agentId: AgentId
      readonly tick: number
      readonly sequence: number
      readonly counterpartAgentId: AgentId
      readonly transition: 'formed' | 'broken'
      readonly trust: number
      readonly evidenceEpisodeIds: readonly string[]
    }
  | {
      readonly type: 'emergenceTransition'
      readonly runId: RunId
      readonly agentId: AgentId
      readonly tick: number
      readonly sequence: number
      readonly ruleId: string
      readonly traitId: string
      readonly transition: EmergenceProvenanceRecord['transition']
      readonly delta: number
      readonly nextIntensity: number
      readonly score: number
      readonly threshold: number
      readonly episodeIds: readonly string[]
      readonly eventSequences: readonly number[]
    }
  | {
      readonly type: 'strategyUpdated'
      readonly runId: RunId
      readonly agentId: AgentId
      readonly tick: number
      readonly sequence: number
      readonly strategyKey: string
      readonly actionId: string
      readonly outcomeClass: StrategyOutcomeClass
      readonly smoothedValue: number
      readonly reconsiderationStatus: StrategyReconsiderationStatus
      readonly episodeId: string | null
    }
  | {
      readonly type: 'strategyInvalidated'
      readonly runId: RunId
      readonly agentId: AgentId
      readonly tick: number
      readonly sequence: number
      readonly reason: string
      readonly invalidatedKeys: readonly string[]
    }
  | {
      readonly type: 'evidenceIngested'
      readonly runId: RunId
      readonly agentId: AgentId
      readonly tick: number
      readonly sequence: number
      readonly source: string
      readonly eventType: string
      readonly effectiveConfidence: number
      readonly accepted: boolean
      readonly subjectId: string | null
    }
  | {
      readonly type: 'learningReset'
      readonly runId: RunId
      readonly agentId: AgentId
      readonly tick: number
      readonly sequence: number
      readonly previousRunId: RunId
    }

export interface LearningConfig {
  readonly episodic?: Partial<EpisodicMemoryConfig> | undefined
  readonly actionStats?: Partial<ActionStatsConfig> | undefined
  readonly practice?: Partial<PracticeConfig> | undefined
  readonly traitDrift?: Partial<TraitDriftConfig> | undefined
  readonly alliances?: Partial<AllianceConfig> | undefined
  readonly strategyMemory?: Partial<StrategyMemoryConfig> | undefined
  readonly evidenceIngestion?: Partial<EvidenceIngestionConfig> | undefined
  readonly evolutionPacing?: EvolutionPacingMode | EvolutionPacingConfig | undefined
  readonly maxEventBuffer?: number | undefined
  readonly actionCapabilityMap?: Readonly<Record<string, CapabilityKey>> | undefined
}

export interface LearningEpisodeInput extends RecordEpisodeInput {
  readonly practiceCapability?: CapabilityKey | null | undefined
  readonly practiceIntensity?: number | undefined
  readonly allianceInteraction?: 'cooperation' | 'conflict' | 'neutral' | null | undefined
  readonly traitEvidence?: readonly Omit<TraitEvidenceInput, 'tick' | 'episodeId' | 'eventSequence'>[] | undefined
  readonly temporaryState?: TemporaryState | undefined
  readonly learningRateDimension?: number | undefined
  readonly failureReason?: string | null | undefined
  readonly problemDomain?: string | undefined
}

export interface AgentLearningState {
  readonly runId: RunId
  readonly agentId: AgentId
  /** Exact untouched authored configuration supplied at creation; never mutated across runs. */
  readonly baseConfig: CharacterPersonalityConfig
  /** Derived configuration whose catalog also includes validated emergent traits. */
  readonly runtimeConfig: CharacterPersonalityConfig
  readonly emergenceRegistry: EmergenceRegistry
  readonly evolutionPacing: EvolutionPacingProfile | null
  readonly config: LearningConfig
  readonly actionCapabilityMap: Readonly<Record<string, CapabilityKey>>
  readonly maxEventBuffer: number
  readonly memory: EpisodicMemoryState
  readonly actionStats: ActionStatsState
  readonly strategyMemory: StrategyMemoryState
  readonly evidenceIngestion: EvidenceIngestionState
  readonly practice: PracticeState
  readonly traitDrift: TraitDriftState
  readonly alliances: AllianceState
  readonly emergence: EmergenceRuntimeState
  traitChanges: RuntimeTraitChanges
  nextEventSeq: number
  lastUpdateTick: number
  events: LearningEvent[]
}

export interface AgentLearningSnapshot {
  readonly kind: 'agentLearningSnapshot'
  readonly runId: RunId
  readonly agentId: AgentId
  readonly tick: number
  readonly evolutionPacing: EvolutionPacingMode | 'legacy'
  readonly originalTemplate: CharacterTemplate
  readonly temporaryState: TemporaryState
  readonly episodicMemory: EpisodicMemorySnapshot
  readonly actionStats: ActionStatsSnapshot
  readonly strategyMemory: StrategyMemorySnapshot
  readonly evidenceIngestion: EvidenceIngestionSnapshot
  readonly practice: PracticeSnapshot
  readonly traitChanges: RuntimeTraitChanges
  readonly traitDrift: TraitDriftSnapshot
  readonly alliances: AllianceSnapshot
  readonly emergence: EmergenceSnapshot
  readonly effectiveTraits: readonly EffectiveTraitAssignment[]
  readonly effectiveDimensions: EffectiveDimensions
}

export interface RecordLearningEpisodeResult {
  readonly episode: Episode
  readonly actionUpdate: ActionUpdateResult | null
  readonly practiceUpdate: PracticeUpdateResult | null
  readonly allianceUpdate: AllianceUpdateResult | null
  readonly traitDriftOutcomes: readonly TraitDriftOutcome[]
  readonly emergenceTransitions: readonly EmergenceProvenanceRecord[]
  readonly eventsEmitted: number
}

export interface SerializedAgentLearningState {
  readonly kind: 'agentLearningState'
  readonly version: 1
  readonly runId: RunId
  readonly agentId: AgentId
  readonly characterId: string
  readonly nextEventSeq: number
  readonly lastUpdateTick: number
  readonly evolutionPacing?: EvolutionPacingConfig | null | undefined
  readonly maxEventBuffer?: number | undefined
  readonly actionCapabilityMap?: Readonly<Record<string, CapabilityKey>> | undefined
  readonly memory: SerializedEpisodicMemory
  readonly actionStats: {
    readonly config: ActionStatsConfig
    readonly contexts: readonly ActionContextStats[]
    readonly evictedContexts: number
    readonly totalUpdates: number
    readonly lastUpdateTick: number
  }
  readonly strategyMemory?: SerializedStrategyMemory | undefined
  readonly evidenceIngestion?: SerializedEvidenceIngestion | undefined
  readonly practice: {
    readonly config: PracticeConfig
    readonly deltas: Readonly<Partial<Record<CapabilityKey, number>>>
    readonly counts: Readonly<Partial<Record<CapabilityKey, number>>>
    readonly lastTicks: Readonly<Partial<Record<CapabilityKey, number>>>
    readonly lastEpisodeIds: Readonly<Partial<Record<CapabilityKey, string>>>
    readonly lastDeltas: Readonly<Partial<Record<CapabilityKey, number>>>
    readonly totalGain: number
    readonly totalEvents: number
    readonly lastUpdateTick: number
  }
  readonly traitChanges: RuntimeTraitChanges
  readonly traitDrift: {
    readonly config: TraitDriftConfig
    readonly traits: readonly {
      readonly traitId: string
      readonly buffer: readonly TraitEvidenceEntry[]
      readonly consumedEpisodeIds?: readonly string[] | undefined
      readonly positiveCount: number
      readonly negativeCount: number
      readonly netScore: number
      readonly cumulativeDelta: number
      readonly totalAbsDelta: number
      readonly driftCount: number
      readonly lastDriftTick: number | null
      readonly lastAppliedEpisodeIds: readonly string[]
    }[]
    readonly totalAbsDelta: number
    readonly totalChanges: number
    readonly lastUpdateTick: number
  }
  readonly alliances: {
    readonly config: AllianceConfig
    readonly relations: readonly AllianceRelation[]
    readonly totalTransitions: number
    readonly lastUpdateTick: number
  }
  readonly emergence: {
    readonly registryVersion: 1
    readonly pacingMode?: EvolutionPacingMode | null | undefined
    readonly maxConsumedEpisodeIds?: number | undefined
    readonly everActivatedTraits: readonly string[]
    readonly totalActivations: number
    readonly totalDeactivations: number
    readonly totalIntensityDelta: number
    readonly lastUpdateTick: number
    readonly rules: readonly {
      readonly ruleId: string
      readonly traitId: string
      readonly status: 'inactive' | 'active'
      readonly activeIntensity: number
      readonly decayedScore: number
      readonly lastUpdateTick: number
      readonly lastTransitionTick: number | null
      readonly activations: number
      readonly deactivations: number
      readonly consumedThroughSequence?: number | undefined
      readonly consumedEpisodeIds: readonly string[]
      readonly provenance: readonly EmergenceProvenanceRecord[]
      readonly latestProgress: EmergenceRuleProgress
    }[]
  }
}
