import type { AgentId, ObjectId, WorldObject } from '@traitverse/schema/index'
import type { Point } from '../../physics/movement'

export type ClueSourceKind = 'sight' | 'report'

/**
 * Structural subset of a delivered clue message so shared memory stays free
 * of circular imports with the social runtime.
 */
export interface CluePayload {
  readonly subject: ObjectId | AgentId
  readonly position: Point
  readonly observedTick: number
  readonly confidence: number
  readonly source: ClueSourceKind
  readonly originAgentId: AgentId
  readonly hops: number
  readonly object?: WorldObject | undefined
}

export interface ClueDeliveryLike {
  readonly id: string
  readonly from: AgentId
  readonly to: AgentId
  readonly sentTick: number
  readonly deliveredTick: number
  readonly distanceAtSend: number
  readonly clue: CluePayload
}

export interface ClueProvenance {
  readonly messageId: string
  readonly directFrom: AgentId
  readonly recipientId: AgentId
  readonly originAgentId: AgentId
  readonly subject: ObjectId | AgentId
  readonly hops: number
  readonly sentTick: number
  readonly deliveredTick: number
  readonly observedTick: number
  readonly distanceAtSend: number
  readonly rawConfidence: number
  readonly effectiveTrust: number
  readonly scaledConfidence: number
  readonly applied: boolean
  readonly contradicted: boolean
  readonly rejectionReason: ClueRejectionReason | null
}

export type ClueRejectionReason =
  | 'selfOrigin'
  | 'selfSender'
  | 'invalidTick'
  | 'staleClue'
  | 'maxHopsExceeded'
  | 'invalidConfidence'
  | 'invalidPosition'
  | 'untrusted'
  | 'beliefRejected'

export interface SharedBeliefEntry {
  readonly id: string
  readonly scopeId: string
  readonly subject: ObjectId | AgentId
  readonly position: Point
  readonly observedTick: number
  readonly sharedTick: number
  readonly expiresAtTick: number
  readonly confidence: number
  readonly object?: WorldObject | undefined
  readonly sharedBy: AgentId
  readonly provenance: ClueProvenance
}

export type CoordinationNoteKind =
  | 'targetClaim'
  | 'switchWait'
  | 'syncReady'
  | 'hazard'
  | 'resource'
  | 'departure'

export interface SharedCoordinationNote {
  readonly id: string
  readonly scopeId: string
  readonly authorId: AgentId
  readonly kind: CoordinationNoteKind
  readonly subject: ObjectId | AgentId | null
  readonly position: Point | null
  readonly commitmentId: string | null
  readonly summary: string
  readonly createdTick: number
  readonly expiresAtTick: number
}

export interface SharedMemoryConfig {
  readonly maxScopes: number
  readonly maxEntriesPerScope: number
  readonly maxNotesPerScope: number
  readonly maxProvenancePerAgent: number
  readonly defaultEntryTtlTicks: number
  readonly defaultNoteTtlTicks: number
  readonly maxClueHops: number
  readonly maxClueAgeTicks: number
  readonly trustWeightFloor: number
  readonly trustWeightCeiling: number
  readonly minDeliveredConfidence: number
}

export interface SharedMemoryScope {
  readonly scopeId: string
  readonly memberIds: Set<AgentId>
  readonly beliefs: Map<ObjectId | AgentId, SharedBeliefEntry>
  readonly notes: Map<string, SharedCoordinationNote>
  lastUpdateTick: number
}

export interface SharedMemoryState {
  readonly config: SharedMemoryConfig
  readonly scopes: Map<string, SharedMemoryScope>
  readonly provenanceByAgent: Map<AgentId, ClueProvenance[]>
  nextEntrySeq: number
  nextNoteSeq: number
  lastUpdateTick: number
}

export interface ClueIntegrationOutcome {
  readonly integrated: boolean
  readonly provenance: ClueProvenance
  readonly updatedSubjects: readonly (ObjectId | AgentId)[]
  readonly contradictionCount: number
  readonly geometryRevisionChanged: boolean
  readonly rejectionReason: ClueRejectionReason | null
}

export interface SharedBeliefInputsView {
  readonly agentId: AgentId
  readonly tick: number
  readonly recentClues: readonly ClueProvenance[]
  readonly sharedBeliefs: readonly SharedBeliefEntry[]
  readonly activeNotes: readonly SharedCoordinationNote[]
}

export interface SerializedSharedMemoryScope {
  readonly scopeId: string
  readonly memberIds: AgentId[]
  readonly beliefs: SharedBeliefEntry[]
  readonly notes: SharedCoordinationNote[]
  readonly lastUpdateTick: number
}

export interface SerializedSharedMemoryState {
  readonly config: SharedMemoryConfig
  readonly scopes: SerializedSharedMemoryScope[]
  readonly provenanceByAgent: { agentId: AgentId; entries: ClueProvenance[] }[]
  readonly nextEntrySeq: number
  readonly nextNoteSeq: number
  readonly lastUpdateTick: number
}
