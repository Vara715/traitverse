import type { AgentId, ObjectId, RunId } from '@traitverse/schema/index'
import type { Point } from '../../physics/movement'

export const EPISODE_KINDS = [
  'actionOutcome',
  'discovery',
  'interaction',
  'milestone',
  'setback',
  'social',
  'rest',
  'observation',
] as const

export type EpisodeKind = (typeof EPISODE_KINDS)[number]

export const EPISODE_OUTCOMES = ['success', 'failure', 'neutral', 'partial'] as const
export type EpisodeOutcome = (typeof EPISODE_OUTCOMES)[number]

export const EPISODE_SOURCES = ['self', 'sight', 'report', 'social'] as const
export type EpisodeSource = (typeof EPISODE_SOURCES)[number]

export const EPISODE_DECAY_MODES = ['exponential', 'linear'] as const
export type EpisodeDecayMode = (typeof EPISODE_DECAY_MODES)[number]

export const EPISODE_EVICTION_POLICIES = ['salienceRecency', 'fifo'] as const
export type EpisodeEvictionPolicy = (typeof EPISODE_EVICTION_POLICIES)[number]

export const EPISODIC_MEMORY_LIMITS = Object.freeze({
  hardMaxEpisodes: 512,
  minCapacity: 16,
  maxCapacity: 112,
  defaultBaseCapacity: 64,
  maxTagsPerEpisode: 8,
  maxTagLength: 32,
  maxDetailLength: 240,
  maxContextKeyLength: 96,
  maxEventBuffer: 256,
  maxQueryResults: 128,
  defaultRewardMin: -1,
  defaultRewardMax: 1,
})

export interface EpisodeEvidenceRef {
  readonly decisionTick: number | null
  readonly eventSequence: number | null
  readonly detail: string | null
}

export interface Episode {
  readonly id: string
  readonly runId: RunId
  readonly agentId: AgentId
  readonly tick: number
  readonly sequence: number
  readonly kind: EpisodeKind
  readonly contextKey: string
  readonly actionId: string | null
  readonly subjectId: ObjectId | AgentId | null
  readonly counterpartAgentId: AgentId | null
  readonly position: Point | null
  readonly outcome: EpisodeOutcome
  readonly reward: number
  readonly salience: number
  readonly initialConfidence: number
  readonly confidence: number
  readonly lastDecayTick: number
  readonly tags: readonly string[]
  readonly source: EpisodeSource
  readonly evidenceRef: EpisodeEvidenceRef
  readonly detail: string
}

export interface EpisodicMemoryConfig {
  /** Minimum episode capacity when `scaleByCapability` is enabled. */
  readonly minCapacity: number
  /** Maximum episode capacity when `scaleByCapability` is enabled (<= hardMaxEpisodes). */
  readonly maxCapacity: number
  /** Fixed capacity used when `scaleByCapability` is false. */
  readonly baseCapacity: number
  /** Scale capacity smoothly between `minCapacity` and `maxCapacity` from `memoryCapacity`. */
  readonly scaleByCapability: boolean
  /** Confidence decay curve applied across elapsed ticks. */
  readonly decayMode: EpisodeDecayMode
  /** Half-life in ticks for exponential confidence decay. */
  readonly halfLifeTicks: number
  /** Confidence lost per tick in linear decay mode. */
  readonly linearDecayPerTick: number
  /** Episodes strictly below this confidence are forgotten during decay. */
  readonly forgetThreshold: number
  /** Deterministic eviction strategy when recording beyond capacity. */
  readonly evictionPolicy: EpisodeEvictionPolicy
  /** Lower bound applied to recorded episode rewards. */
  readonly rewardMin: number
  /** Upper bound applied to recorded episode rewards. */
  readonly rewardMax: number
  /** Maximum retained events in the memory event buffer. */
  readonly maxEventBuffer: number
}

export type EpisodicMemoryEvent =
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
      readonly salience: number
      readonly tags: readonly string[]
      readonly eventSequence: number | null
    }
  | {
      readonly type: 'episodeEvicted'
      readonly runId: RunId
      readonly agentId: AgentId
      readonly tick: number
      readonly sequence: number
      readonly episodeId: string
      readonly reason: 'capacity' | 'decay'
    }
  | {
      readonly type: 'memoryCleared'
      readonly runId: RunId
      readonly agentId: AgentId
      readonly tick: number
      readonly sequence: number
      readonly clearedCount: number
    }

export interface EpisodicMemorySummary {
  readonly count: number
  readonly capacity: number
  readonly utilization: number
  readonly totalRecorded: number
  readonly totalEvicted: number
  readonly totalDecayed: number
  readonly averageConfidence: number
  readonly averageSalience: number
  readonly averageReward: number
  readonly countsByKind: Readonly<Record<EpisodeKind, number>>
  readonly countsByOutcome: Readonly<Record<EpisodeOutcome, number>>
  readonly countsByTag: Readonly<Record<string, number>>
}

export interface EpisodicMemorySnapshot {
  readonly kind: 'episodicMemorySnapshot'
  readonly runId: RunId
  readonly agentId: AgentId
  readonly tick: number
  readonly capacity: number
  readonly count: number
  readonly totalRecorded: number
  readonly totalEvicted: number
  readonly totalDecayed: number
  readonly lastUpdateTick: number
  readonly episodes: readonly Episode[]
  readonly summary: EpisodicMemorySummary
}

export interface EpisodicMemoryState {
  readonly runId: RunId
  readonly agentId: AgentId
  readonly config: EpisodicMemoryConfig
  readonly memoryCapacity: number
  readonly capacity: number
  readonly entries: Episode[]
  nextEpisodeSeq: number
  nextEventSeq: number
  totalRecorded: number
  totalEvicted: number
  totalDecayed: number
  lastUpdateTick: number
  events: EpisodicMemoryEvent[]
}

export interface RecordEpisodeInput {
  readonly tick: number
  readonly kind: EpisodeKind
  readonly contextKey?: string | undefined
  readonly actionId?: string | null | undefined
  readonly subjectId?: ObjectId | AgentId | null | undefined
  readonly counterpartAgentId?: AgentId | null | undefined
  readonly position?: Point | null | undefined
  readonly outcome: EpisodeOutcome
  readonly reward: number
  readonly salience?: number | undefined
  readonly confidence?: number | undefined
  readonly tags?: readonly string[] | undefined
  readonly source?: EpisodeSource | undefined
  readonly evidenceRef?: Partial<EpisodeEvidenceRef> | undefined
  readonly detail?: string | undefined
}

export interface RecordEpisodeResult {
  readonly episode: Episode
  readonly evicted: readonly Episode[]
  readonly decayed: readonly Episode[]
  readonly rewardClamped: boolean
  readonly salienceClamped: boolean
  readonly confidenceClamped: boolean
}

export interface EpisodeQuery {
  readonly kinds?: readonly EpisodeKind[] | undefined
  readonly outcomes?: readonly EpisodeOutcome[] | undefined
  readonly actionId?: string | undefined
  readonly contextKey?: string | undefined
  readonly subjectId?: ObjectId | AgentId | undefined
  readonly counterpartAgentId?: AgentId | undefined
  readonly anyTags?: readonly string[] | undefined
  readonly allTags?: readonly string[] | undefined
  readonly minTick?: number | undefined
  readonly maxTick?: number | undefined
  readonly minSalience?: number | undefined
  readonly minConfidence?: number | undefined
  readonly order?: 'recent' | 'salience' | 'chronological' | undefined
  readonly limit?: number | undefined
}

export interface CreateEpisodicMemoryOptions {
  readonly config?: Partial<EpisodicMemoryConfig> | undefined
  readonly memoryCapacity?: number | undefined
}

export interface SerializedEpisodicMemory {
  readonly kind: 'episodicMemory'
  readonly version: 1
  readonly runId: RunId
  readonly agentId: AgentId
  readonly config: EpisodicMemoryConfig
  readonly memoryCapacity: number
  readonly capacity: number
  readonly nextEpisodeSeq: number
  readonly nextEventSeq: number
  readonly totalRecorded: number
  readonly totalEvicted: number
  readonly totalDecayed: number
  readonly lastUpdateTick: number
  readonly entries: readonly Episode[]
}
