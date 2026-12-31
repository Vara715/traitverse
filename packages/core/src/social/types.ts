import type { AgentId, ObjectId, RunId } from '@traitverse/schema/index'
import type { DecayMode } from '../memory/beliefs/types'
import type { CluePayload, SerializedSharedMemoryState, SharedMemoryConfig, SharedMemoryState } from '../memory/shared/types'
import type { DimensionVector } from '../personality/types'
import type { Point } from '../physics/movement'
import type { InformationExchangeConfig, InformationExchangeState, SerializedInformationExchangeState } from './exchange'
import type { InteractionMemoryConfig, InteractionMemoryState, SerializedInteractionMemoryState } from './memory'
import type { NegotiationConfig, NegotiationState, SerializedNegotiationState } from './negotiation'
import type { ReliabilityConfig, ReliabilityState, SerializedReliabilityState } from './reliability'

export type MessageId = `msg:${string}`
export type ProposalId = `prop:${string}`
export type AllianceId = `ally:${string}`
export type CommitmentId = `comm:${string}`
export type DialogueEventId = `dlg:${string}`

export type RelationshipMetric =
  | 'trust'
  | 'familiarity'
  | 'respect'
  | 'rivalry'
  | 'cooperationPropensity'

export type RelationshipOutcome =
  | 'encounter'
  | 'messageDelivered'
  | 'clueIntegrated'
  | 'clueVerified'
  | 'clueContradicted'
  | 'requestAccepted'
  | 'requestRefused'
  | 'offerAccepted'
  | 'offerRefused'
  | 'allianceAccepted'
  | 'allianceRefused'
  | 'allianceDepartedClean'
  | 'allianceDepartedBreaking'
  | 'commitmentFulfilled'
  | 'commitmentBroken'
  | 'commitmentExpired'
  | 'cooperationSuccess'
  | 'competitiveWin'
  | 'competitiveLoss'

export type RelationshipDelta = Readonly<Partial<Record<RelationshipMetric, number>>>

export interface RelationshipConfig {
  readonly decayMode: DecayMode
  readonly trustBaseline: number
  readonly familiarityBaseline: number
  readonly respectBaseline: number
  readonly rivalryBaseline: number
  readonly cooperationPropensityBaseline: number
  readonly trustHalfLifeTicks: number
  readonly familiarityHalfLifeTicks: number
  readonly respectHalfLifeTicks: number
  readonly rivalryHalfLifeTicks: number
  readonly cooperationPropensityHalfLifeTicks: number
  readonly trustLinearDecayPerTick: number
  readonly familiarityLinearDecayPerTick: number
  readonly respectLinearDecayPerTick: number
  readonly rivalryLinearDecayPerTick: number
  readonly cooperationPropensityLinearDecayPerTick: number
  readonly maxStepDelta: number
  readonly maxEdges: number
  readonly maxHistoryPerEdge: number
}

export interface RelationshipHistoryEntry {
  readonly tick: number
  readonly reason: string
  readonly deltas: RelationshipDelta
  readonly clamped: boolean
}

export interface DirectionalRelationship {
  readonly from: AgentId
  readonly to: AgentId
  trust: number
  familiarity: number
  respect: number
  rivalry: number
  cooperationPropensity: number
  lastUpdateTick: number
  lastDecayTick: number
  interactionCount: number
  positiveCount: number
  negativeCount: number
  keptCommitments: number
  brokenCommitments: number
  history: RelationshipHistoryEntry[]
}

export interface RelationshipState {
  readonly config: RelationshipConfig
  readonly edges: Map<string, DirectionalRelationship>
  lastDecayTick: number
}

export interface RelationshipUpdateResult {
  readonly relationship: DirectionalRelationship
  readonly appliedDeltas: Record<RelationshipMetric, number>
  readonly clamped: boolean
}

export type SocialMessageType = 'request' | 'offer' | 'clue' | 'acknowledgment' | 'allianceProposal'

export type RequestKind =
  | 'helpSwitch'
  | 'shareClue'
  | 'syncPosition'
  | 'yieldTarget'
  | 'shareResource'
  | 'custom'

export type OfferKind =
  | 'helpSwitch'
  | 'shareClue'
  | 'syncPosition'
  | 'escort'
  | 'shareResource'
  | 'custom'

export type AcknowledgmentStatus =
  | 'received'
  | 'accepted'
  | 'refused'
  | 'deferred'
  | 'departed'
  | 'expired'

export type AllianceScope = 'temporary' | 'objective' | 'syncPosition'

export type DeliveryStatus = 'pending' | 'delivered' | 'rejected' | 'expired'

export type MessageRejectionReason =
  | 'selfTarget'
  | 'unknownSender'
  | 'unknownRecipient'
  | 'inactiveSender'
  | 'inactiveRecipient'
  | 'outOfRange'
  | 'occluded'
  | 'cooldown'
  | 'rateLimited'
  | 'queueFull'
  | 'invalidMessage'
  | 'cooperationDisabled'
  | 'staleClue'
  | 'maxHopsExceeded'
  | 'invalidReplyTarget'
  | 'invalidPosition'
  | 'expiredAtSend'
  | 'recipientLostRange'

export interface DeliveryProvenance {
  readonly messageId: MessageId
  readonly runId: RunId | null
  readonly channel: 'direct' | 'relay'
  readonly sentTick: number
  readonly deliveredTick: number | null
  readonly expiresAtTick: number
  readonly distanceAtSend: number
  readonly maxRange: number
  readonly lineOfSightClear: boolean | null
  readonly senderPosition: Point
  readonly recipientPosition: Point
  readonly originAgentId: AgentId
  readonly hops: number
  readonly forwardedFromMessageId: MessageId | null
  readonly latencyTicks: number
  readonly status: DeliveryStatus
  readonly rejectionReason: MessageRejectionReason | null
}

export interface SynchronizedPositionSpec {
  readonly targetPositions: Readonly<Record<AgentId, Point>>
  readonly toleranceRadius: number
  readonly windowStartTick: number
  readonly expiresAtTick: number
  readonly requiredHoldTicks: number
  readonly allowReenter?: boolean | undefined
  readonly objectiveId?: string | null | undefined
  readonly label?: string | undefined
}

interface SocialMessageBase {
  readonly id: MessageId
  readonly from: AgentId
  readonly to: AgentId
  readonly sentTick: number
  readonly ttlTicks: number
  readonly expiresAtTick: number
  readonly provenance: DeliveryProvenance
  readonly sourceActionId: string | null
}

export interface RequestMessage extends SocialMessageBase {
  readonly type: 'request'
  readonly requestKind: RequestKind
  readonly targetObjectId: ObjectId | null
  readonly targetPosition: Point | null
  readonly commitmentSpec: SynchronizedPositionSpec | null
  readonly note: string | null
}

export interface OfferMessage extends SocialMessageBase {
  readonly type: 'offer'
  readonly offerKind: OfferKind
  readonly targetObjectId: ObjectId | null
  readonly targetPosition: Point | null
  readonly commitmentSpec: SynchronizedPositionSpec | null
  readonly note: string | null
}

export interface ClueMessage extends SocialMessageBase {
  readonly type: 'clue'
  readonly clue: CluePayload
  readonly relayChain?: readonly AgentId[] | undefined
}

export interface AcknowledgmentMessage extends SocialMessageBase {
  readonly type: 'acknowledgment'
  readonly inReplyTo: MessageId
  readonly status: AcknowledgmentStatus
  readonly reason: string | null
  readonly proposalId: ProposalId | null
  readonly commitmentId: CommitmentId | null
}

export interface AllianceProposalMessage extends SocialMessageBase {
  readonly type: 'allianceProposal'
  readonly proposalId: ProposalId
  readonly scope: AllianceScope
  readonly objectiveId: string | null
  readonly commitmentSpec: SynchronizedPositionSpec | null
  readonly expectedCooperationGain: number
  readonly expectedCost: number
  readonly terms: string | null
}

export type SocialMessage =
  | RequestMessage
  | OfferMessage
  | ClueMessage
  | AcknowledgmentMessage
  | AllianceProposalMessage

export interface MessagingConfig {
  readonly maxRange: number
  readonly requireLineOfSight: boolean
  readonly rangeByType: Readonly<Partial<Record<SocialMessageType, number>>>
  readonly globalCooldownTicks: number
  readonly pairCooldownTicks: number
  readonly perTypeCooldownTicks: Readonly<Partial<Record<SocialMessageType, number>>>
  readonly maxMessagesPerTickPerSender: number
  readonly defaultTtlTicks: number
  readonly maxTtlTicks: number
  readonly deliveryLatencyTicks: number
  readonly enforceRangeOnDelivery: boolean
  readonly maxClueHops: number
  readonly maxClueAgeTicks: number
  readonly maxPendingMessages: number
  readonly maxInboxPerAgent: number
  readonly maxMessageHistory: number
}

export interface PendingRequestTracker {
  readonly messageId: MessageId
  readonly from: AgentId
  readonly to: AgentId
  readonly type: 'request' | 'offer'
  readonly sentTick: number
  readonly expiresAtTick: number
  status: 'pending' | 'acknowledged' | 'expired'
}

export interface MessagingState {
  readonly config: MessagingConfig
  readonly runId: RunId | null
  readonly inTransit: SocialMessage[]
  readonly inboxByAgent: Map<AgentId, SocialMessage[]>
  readonly messageIndex: Map<MessageId, SocialMessage>
  readonly history: SocialMessage[]
  readonly rejectedHistory: DeliveryProvenance[]
  readonly pendingTrackers: Map<MessageId, PendingRequestTracker>
  readonly lastSentTickBySender: Map<AgentId, number>
  readonly lastSentTickByPairType: Map<string, number>
  readonly sentCountThisTick: Map<AgentId, { tick: number; count: number }>
  nextMessageSeq: number
  lastTick: number
}

export interface MessageWorldView {
  readonly positions: ReadonlyMap<AgentId, Point>
  readonly activeAgents: ReadonlySet<AgentId>
  readonly isLineOfSightClear?: ((from: Point, to: Point) => boolean) | undefined
}

export type SendSocialMessageInput =
  | {
      readonly type: 'request'
      readonly from: AgentId
      readonly to: AgentId
      readonly requestKind: RequestKind
      readonly targetObjectId?: ObjectId | null | undefined
      readonly targetPosition?: Point | null | undefined
      readonly commitmentSpec?: SynchronizedPositionSpec | null | undefined
      readonly note?: string | null | undefined
      readonly ttlTicks?: number | undefined
      readonly sourceActionId?: string | null | undefined
    }
  | {
      readonly type: 'offer'
      readonly from: AgentId
      readonly to: AgentId
      readonly offerKind: OfferKind
      readonly targetObjectId?: ObjectId | null | undefined
      readonly targetPosition?: Point | null | undefined
      readonly commitmentSpec?: SynchronizedPositionSpec | null | undefined
      readonly note?: string | null | undefined
      readonly ttlTicks?: number | undefined
      readonly sourceActionId?: string | null | undefined
    }
  | {
      readonly type: 'clue'
      readonly from: AgentId
      readonly to: AgentId
      readonly clue: CluePayload
      readonly forwardedFromMessageId?: MessageId | null | undefined
      readonly ttlTicks?: number | undefined
      readonly sourceActionId?: string | null | undefined
    }
  | {
      readonly type: 'acknowledgment'
      readonly from: AgentId
      readonly to: AgentId
      readonly inReplyTo: MessageId
      readonly status: AcknowledgmentStatus
      readonly reason?: string | null | undefined
      readonly proposalId?: ProposalId | null | undefined
      readonly commitmentId?: CommitmentId | null | undefined
      readonly ttlTicks?: number | undefined
      readonly sourceActionId?: string | null | undefined
    }
  | {
      readonly type: 'allianceProposal'
      readonly from: AgentId
      readonly to: AgentId
      readonly proposalId?: ProposalId | undefined
      readonly scope: AllianceScope
      readonly objectiveId?: string | null | undefined
      readonly commitmentSpec?: SynchronizedPositionSpec | null | undefined
      readonly expectedCooperationGain?: number | undefined
      readonly expectedCost?: number | undefined
      readonly terms?: string | null | undefined
      readonly ttlTicks?: number | undefined
      readonly sourceActionId?: string | null | undefined
    }

export type ProposalStatus = 'pending' | 'accepted' | 'refused' | 'departed' | 'expired' | 'cancelled'
export type ProposalDecision = 'accept' | 'refuse' | 'defer'

export interface AllianceProposalRecord {
  readonly id: ProposalId
  readonly messageId: MessageId | null
  readonly proposerId: AgentId
  readonly recipientId: AgentId
  readonly scope: AllianceScope
  readonly objectiveId: string | null
  readonly commitmentSpec: SynchronizedPositionSpec | null
  readonly expectedCooperationGain: number
  readonly expectedCost: number
  readonly terms: string | null
  readonly createdTick: number
  readonly expiresAtTick: number
  status: ProposalStatus
  decidedTick: number | null
  decisionReason: string | null
  allianceId: AllianceId | null
  commitmentId: CommitmentId | null
}

export interface ProposalEvaluationContext {
  readonly tick: number
  readonly cooperationAllowed: boolean
  readonly energy: number
  readonly minEnergyForCommitment?: number | undefined
  readonly hasConflictingCommitment: boolean
  readonly independentGain: number
  readonly travelDistance?: number | undefined
  readonly worldDiagonal?: number | undefined
  readonly dimensions?: DimensionVector | undefined
  readonly relationship: DirectionalRelationship
  readonly effectiveCooperationPropensity: number
  readonly acceptThreshold?: number | undefined
  readonly deferMargin?: number | undefined
  readonly deferMinRemainingTicks?: number | undefined
}

export interface ProposalEvaluationResult {
  readonly proposalId: ProposalId
  readonly decision: ProposalDecision
  readonly cooperationScore: number
  readonly independentScore: number
  readonly netScore: number
  readonly factors: {
    readonly propensity: number
    readonly trust: number
    readonly familiarity: number
    readonly respect: number
    readonly rivalryPenalty: number
    readonly gain: number
    readonly costPenalty: number
    readonly distancePenalty: number
    readonly energyPenalty: number
    readonly conflictPenalty: number
  }
  readonly reasons: readonly string[]
}

export type AllianceStatus = 'active' | 'departed' | 'dissolved'

export interface AllianceRecord {
  readonly id: AllianceId
  readonly scopeId: string
  readonly scope: AllianceScope
  readonly objectiveId: string | null
  memberIds: AgentId[]
  readonly createdTick: number
  readonly formedFromProposalId: ProposalId
  status: AllianceStatus
  departedMembers: { agentId: AgentId; tick: number; reason: string }[]
  endedTick: number | null
}

export type CommitmentStatus =
  | 'pending'
  | 'active'
  | 'synchronized'
  | 'fulfilled'
  | 'broken'
  | 'expired'
  | 'cancelled'

export interface SynchronizedPositionCommitment {
  readonly id: CommitmentId
  readonly allianceId: AllianceId | null
  readonly proposalId: ProposalId | null
  readonly participantIds: AgentId[]
  readonly acceptedBy: Set<AgentId>
  readonly targetPositions: Record<AgentId, Point>
  readonly toleranceRadius: number
  readonly windowStartTick: number
  readonly expiresAtTick: number
  readonly requiredHoldTicks: number
  readonly allowReenter: boolean
  readonly objectiveId: string | null
  readonly label: string | null
  readonly createdTick: number
  status: CommitmentStatus
  holdProgressTicks: number
  firstSynchronizedTick: number | null
  resolvedTick: number | null
  brokenBy: AgentId | null
  resolutionReason: string | null
}

export interface ReplanSignal {
  readonly agentId: AgentId
  readonly tick: number
  readonly cause: 'messageExpired' | 'proposalExpired' | 'proposalRefused' | 'allianceDeparted' | 'commitmentBroken' | 'commitmentExpired'
  readonly referenceId: string
  readonly partnerId: AgentId | null
  readonly reason: string
}

export interface CoordinationConfig {
  readonly cooperationAllowed: boolean
  readonly defaultProposalTtlTicks: number
  readonly defaultCommitmentTtlTicks: number
  readonly defaultToleranceRadius: number
  readonly defaultRequiredHoldTicks: number
  readonly minEnergyForCommitment: number
  readonly acceptThreshold: number
  readonly deferMargin: number
  readonly deferMinRemainingTicks: number
  readonly maxProposals: number
  readonly maxAlliances: number
  readonly maxCommitments: number
  readonly maxReplanSignalsPerAgent: number
}

export interface CoordinationState {
  readonly config: CoordinationConfig
  readonly proposals: Map<ProposalId, AllianceProposalRecord>
  readonly alliances: Map<AllianceId, AllianceRecord>
  readonly commitments: Map<CommitmentId, SynchronizedPositionCommitment>
  readonly replanSignalsByAgent: Map<AgentId, ReplanSignal[]>
  nextProposalSeq: number
  nextAllianceSeq: number
  nextCommitmentSeq: number
  lastTick: number
}

export type SpeechKind =
  | 'request'
  | 'offer'
  | 'clue'
  | 'acknowledge'
  | 'proposal'
  | 'accept'
  | 'refuse'
  | 'depart'
  | 'syncReady'
  | 'syncComplete'
  | 'syncBroken'
  | 'expired'

export type DialogueTone = 'cooperative' | 'neutral' | 'cautious' | 'firm' | 'urgent'

export interface DialogueProvenance {
  readonly messageId: MessageId | null
  readonly proposalId: ProposalId | null
  readonly commitmentId: CommitmentId | null
  readonly originAgentId: AgentId | null
  readonly hops: number
  readonly subjectId: ObjectId | AgentId | null
  readonly sourceActionId: string | null
  readonly reason: string | null
}

export interface DialogueEvent {
  readonly type: 'dialogue'
  readonly id: DialogueEventId
  readonly runId: RunId | null
  readonly tick: number
  readonly sequence: number
  readonly speakerId: AgentId
  readonly recipientId: AgentId | null
  readonly position: Point
  readonly speechKind: SpeechKind
  readonly tone: DialogueTone
  readonly text: string
  readonly displayDurationTicks: number
  readonly expiresAtTick: number
  readonly provenance: DialogueProvenance
}

export interface DialogueConfig {
  readonly defaultDisplayDurationTicks: number
  readonly maxBufferSize: number
  readonly maxHistorySize: number
  readonly maxTextLength: number
}

export interface DialogueState {
  readonly config: DialogueConfig
  readonly runId: RunId | null
  readonly outbox: DialogueEvent[]
  readonly history: DialogueEvent[]
  nextSequence: number
}

export type SocialLifecycleEvent =
  | { readonly type: 'messageSent'; readonly tick: number; readonly message: SocialMessage }
  | { readonly type: 'messageDelivered'; readonly tick: number; readonly message: SocialMessage }
  | { readonly type: 'messageRejected'; readonly tick: number; readonly from: AgentId; readonly to: AgentId; readonly messageType: SocialMessageType; readonly provenance: DeliveryProvenance }
  | { readonly type: 'messageExpired'; readonly tick: number; readonly messageId: MessageId; readonly from: AgentId; readonly to: AgentId; readonly messageType: SocialMessageType }
  | { readonly type: 'clueIntegrated'; readonly tick: number; readonly recipientId: AgentId; readonly from: AgentId; readonly originAgentId: AgentId; readonly subject: ObjectId | AgentId; readonly applied: boolean; readonly contradicted: boolean }
  | { readonly type: 'proposalCreated'; readonly tick: number; readonly proposalId: ProposalId; readonly proposerId: AgentId; readonly recipientId: AgentId; readonly expiresAtTick: number }
  | { readonly type: 'proposalEvaluated'; readonly tick: number; readonly agentId: AgentId; readonly evaluation: ProposalEvaluationResult }
  | { readonly type: 'proposalAccepted'; readonly tick: number; readonly proposalId: ProposalId; readonly allianceId: AllianceId; readonly commitmentId: CommitmentId | null }
  | { readonly type: 'proposalRefused'; readonly tick: number; readonly proposalId: ProposalId; readonly responderId: AgentId; readonly reason: string }
  | { readonly type: 'proposalExpired'; readonly tick: number; readonly proposalId: ProposalId; readonly proposerId: AgentId; readonly recipientId: AgentId }
  | { readonly type: 'allianceFormed'; readonly tick: number; readonly allianceId: AllianceId; readonly memberIds: readonly AgentId[] }
  | { readonly type: 'allianceDeparted'; readonly tick: number; readonly allianceId: AllianceId; readonly agentId: AgentId; readonly reason: string; readonly brokeCommitment: boolean }
  | { readonly type: 'commitmentCreated'; readonly tick: number; readonly commitmentId: CommitmentId; readonly participantIds: readonly AgentId[]; readonly expiresAtTick: number }
  | { readonly type: 'commitmentSynchronized'; readonly tick: number; readonly commitmentId: CommitmentId; readonly participantIds: readonly AgentId[]; readonly holdProgressTicks: number }
  | { readonly type: 'commitmentFulfilled'; readonly tick: number; readonly commitmentId: CommitmentId; readonly participantIds: readonly AgentId[] }
  | { readonly type: 'commitmentBroken'; readonly tick: number; readonly commitmentId: CommitmentId; readonly brokenBy: AgentId | null; readonly reason: string }
  | { readonly type: 'commitmentExpired'; readonly tick: number; readonly commitmentId: CommitmentId; readonly participantIds: readonly AgentId[] }
  | { readonly type: 'relationshipUpdated'; readonly tick: number; readonly from: AgentId; readonly to: AgentId; readonly reason: string; readonly deltas: Record<RelationshipMetric, number> }
  | { readonly type: 'dialogueEmitted'; readonly tick: number; readonly dialogue: DialogueEvent }

export interface SocialRuntimeConfig {
  readonly runId?: RunId | null | undefined
  readonly relationships?: Partial<RelationshipConfig> | undefined
  readonly reliability?: Partial<ReliabilityConfig> | undefined
  readonly interactionMemory?: Partial<InteractionMemoryConfig> | undefined
  readonly informationExchange?: Partial<InformationExchangeConfig> | undefined
  readonly negotiations?: Partial<NegotiationConfig> | undefined
  readonly messaging?: Partial<MessagingConfig> | undefined
  readonly coordination?: Partial<CoordinationConfig> | undefined
  readonly sharedMemory?: Partial<SharedMemoryConfig> | undefined
  readonly dialogue?: Partial<DialogueConfig> | undefined
  readonly maxLifecycleEvents?: number | undefined
}

export interface SocialRuntimeState {
  readonly runId: RunId | null
  readonly agents: Set<AgentId>
  readonly relationships: RelationshipState
  readonly reliability: ReliabilityState
  readonly interactionMemory: InteractionMemoryState
  readonly informationExchange: InformationExchangeState
  readonly negotiations: NegotiationState
  readonly messaging: MessagingState
  readonly coordination: CoordinationState
  readonly sharedMemory: SharedMemoryState
  readonly dialogue: DialogueState
  readonly eventOutbox: SocialLifecycleEvent[]
  readonly maxLifecycleEvents: number
  lastTick: number
}

export interface SerializedCommitment {
  readonly id: CommitmentId
  readonly allianceId: AllianceId | null
  readonly proposalId: ProposalId | null
  readonly participantIds: AgentId[]
  readonly acceptedBy: AgentId[]
  readonly targetPositions: Record<AgentId, Point>
  readonly toleranceRadius: number
  readonly windowStartTick: number
  readonly expiresAtTick: number
  readonly requiredHoldTicks: number
  readonly allowReenter: boolean
  readonly objectiveId: string | null
  readonly label: string | null
  readonly createdTick: number
  readonly status: CommitmentStatus
  readonly holdProgressTicks: number
  readonly firstSynchronizedTick: number | null
  readonly resolvedTick: number | null
  readonly brokenBy: AgentId | null
  readonly resolutionReason: string | null
}

export interface SerializedSocialRuntimeState {
  readonly runId: RunId | null
  readonly agents: AgentId[]
  readonly relationships: {
    readonly config: RelationshipConfig
    readonly edges: DirectionalRelationship[]
    readonly lastDecayTick: number
  }
  readonly reliability?: SerializedReliabilityState | undefined
  readonly interactionMemory?: SerializedInteractionMemoryState | undefined
  readonly informationExchange?: SerializedInformationExchangeState | undefined
  readonly negotiations?: SerializedNegotiationState | undefined
  readonly messaging: {
    readonly config: MessagingConfig
    readonly runId: RunId | null
    readonly inTransit: SocialMessage[]
    readonly inboxByAgent: { agentId: AgentId; messages: SocialMessage[] }[]
    readonly messageIndex: SocialMessage[]
    readonly history: SocialMessage[]
    readonly rejectedHistory: DeliveryProvenance[]
    readonly pendingTrackers: PendingRequestTracker[]
    readonly lastSentTickBySender: { agentId: AgentId; tick: number }[]
    readonly lastSentTickByPairType: { key: string; tick: number }[]
    readonly sentCountThisTick: { agentId: AgentId; tick: number; count: number }[]
    readonly nextMessageSeq: number
    readonly lastTick: number
  }
  readonly coordination: {
    readonly config: CoordinationConfig
    readonly proposals: AllianceProposalRecord[]
    readonly alliances: AllianceRecord[]
    readonly commitments: SerializedCommitment[]
    readonly replanSignalsByAgent: { agentId: AgentId; signals: ReplanSignal[] }[]
    readonly nextProposalSeq: number
    readonly nextAllianceSeq: number
    readonly nextCommitmentSeq: number
    readonly lastTick: number
  }
  readonly sharedMemory: SerializedSharedMemoryState
  readonly dialogue: {
    readonly config: DialogueConfig
    readonly runId: RunId | null
    readonly outbox: DialogueEvent[]
    readonly history: DialogueEvent[]
    readonly nextSequence: number
  }
  readonly eventOutbox: SocialLifecycleEvent[]
  readonly maxLifecycleEvents: number
  readonly lastTick: number
}
