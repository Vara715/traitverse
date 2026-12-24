import type { ActionDefinition, AgentId, DecisionRecord, ObjectId, Observation } from '@traitverse/schema/index'
import type { RegisteredAction } from '../registry'
import type { BeliefState } from '../../memory/beliefs/types'
import type { ClueProvenance, SharedBeliefEntry, SharedCoordinationNote } from '../../memory/shared/types'
import type { DimensionVector } from '../../personality/types'
import type { Point } from '../../physics/movement'
import type { SensorConfig } from '../../perception/types'
import type {
  AcknowledgmentStatus,
  AllianceId,
  AllianceProposalRecord,
  AllianceRecord,
  AllianceScope,
  DialogueEvent,
  DirectionalRelationship,
  MessageId,
  MessageWorldView,
  OfferKind,
  ProposalEvaluationResult,
  ProposalId,
  ReplanSignal,
  RequestKind,
  SocialMessage,
  SocialRuntimeState,
  SynchronizedPositionCommitment,
  SynchronizedPositionSpec,
} from '../../social/types'

export type SocialActionKind =
  | 'request'
  | 'offer'
  | 'shareClue'
  | 'acknowledge'
  | 'proposeAlliance'
  | 'acceptProposal'
  | 'refuseProposal'
  | 'departAlliance'
  | 'syncPosition'
  | 'syncHold'

export interface SocialActionEntry extends RegisteredAction {
  readonly socialKind: SocialActionKind
  readonly requiresTargetAgent: boolean
  readonly requiresRange: boolean
  readonly requiresCooperationAllowed: boolean
  readonly defaultCooldownTicks: number
}

export interface SocialActionOptions {
  readonly id?: string | undefined
  readonly name?: string | undefined
  readonly energyCost?: number | undefined
  readonly durationTicks?: number | undefined
  readonly interruptible?: boolean | undefined
  readonly precondition?: ActionDefinition['precondition'] | undefined
  readonly effects?: ActionDefinition['effects'] | undefined
  readonly defaultCooldownTicks?: number | undefined
}

export interface SocialBeliefInputs {
  readonly agentId: AgentId
  readonly tick: number
  readonly cooperationAllowed: boolean
  readonly observations: readonly Observation[]
  readonly clueProvenance: readonly ClueProvenance[]
  readonly sharedBeliefs: readonly SharedBeliefEntry[]
  readonly activeNotes: readonly SharedCoordinationNote[]
  readonly relationships: readonly DirectionalRelationship[]
  readonly pendingIncomingMessages: readonly SocialMessage[]
  readonly incomingProposals: readonly AllianceProposalRecord[]
  readonly outgoingProposals: readonly AllianceProposalRecord[]
  readonly activeAlliances: readonly AllianceRecord[]
  readonly activeCommitments: readonly SynchronizedPositionCommitment[]
  readonly replanSignals: readonly ReplanSignal[]
}

export interface SocialCandidateContext {
  readonly agentId: AgentId
  readonly tick: number
  readonly beliefState: BeliefState
  readonly worldView: MessageWorldView
  readonly energy: number
  readonly dimensions?: DimensionVector | undefined
  readonly targetAgentId?: AgentId | null | undefined
  readonly clueSubject?: ObjectId | AgentId | null | undefined
  readonly independentPlayUtility?: number | undefined
  readonly expectedCooperationGain?: number | undefined
  readonly expectedCost?: number | undefined
  readonly worldDiagonal?: number | undefined
  readonly draw?: number | undefined
}

export interface SocialActionCandidateEvaluation {
  readonly actionId: string
  readonly socialKind: SocialActionKind
  readonly alternative: DecisionRecord['alternatives'][number]
  readonly targetAgentId: AgentId | null
  readonly proposalEvaluation: ProposalEvaluationResult | null
  readonly targetPosition: Point | null
  readonly recommended: boolean
}

export interface SocialActionSelectionSummary {
  readonly bestSocialAction: SocialActionCandidateEvaluation | null
  readonly independentPlayUtility: number
  readonly selectedMode: 'cooperation' | 'independent'
  readonly candidates: readonly SocialActionCandidateEvaluation[]
}

export type SocialActionExecutionPayload =
  | {
      readonly socialKind: 'request'
      readonly actorId: AgentId
      readonly targetAgentId: AgentId
      readonly requestKind: RequestKind
      readonly targetObjectId?: ObjectId | null | undefined
      readonly targetPosition?: Point | null | undefined
      readonly commitmentSpec?: SynchronizedPositionSpec | null | undefined
      readonly note?: string | null | undefined
      readonly ttlTicks?: number | undefined
    }
  | {
      readonly socialKind: 'offer'
      readonly actorId: AgentId
      readonly targetAgentId: AgentId
      readonly offerKind: OfferKind
      readonly targetObjectId?: ObjectId | null | undefined
      readonly targetPosition?: Point | null | undefined
      readonly commitmentSpec?: SynchronizedPositionSpec | null | undefined
      readonly note?: string | null | undefined
      readonly ttlTicks?: number | undefined
    }
  | {
      readonly socialKind: 'shareClue'
      readonly actorId: AgentId
      readonly targetAgentId: AgentId
      readonly subject: ObjectId | AgentId
      readonly senderBeliefs: BeliefState
      readonly recipientBeliefs?: BeliefState | undefined
      readonly sensorConfig?: SensorConfig | undefined
      readonly priorProvenance?: ClueProvenance | undefined
      readonly forwardedFromMessageId?: MessageId | null | undefined
      readonly ttlTicks?: number | undefined
    }
  | {
      readonly socialKind: 'acknowledge'
      readonly actorId: AgentId
      readonly targetAgentId: AgentId
      readonly inReplyTo: MessageId
      readonly status: AcknowledgmentStatus
      readonly reason?: string | null | undefined
      readonly proposalId?: ProposalId | null | undefined
      readonly commitmentId?: string | null | undefined
    }
  | {
      readonly socialKind: 'proposeAlliance'
      readonly actorId: AgentId
      readonly targetAgentId: AgentId
      readonly scope: AllianceScope
      readonly objectiveId?: string | null | undefined
      readonly commitmentSpec?: SynchronizedPositionSpec | null | undefined
      readonly expectedCooperationGain?: number | undefined
      readonly expectedCost?: number | undefined
      readonly terms?: string | null | undefined
      readonly ttlTicks?: number | undefined
    }
  | {
      readonly socialKind: 'acceptProposal'
      readonly actorId: AgentId
      readonly proposalId: ProposalId
      readonly reason?: string | undefined
    }
  | {
      readonly socialKind: 'refuseProposal'
      readonly actorId: AgentId
      readonly proposalId: ProposalId
      readonly reason?: string | undefined
    }
  | {
      readonly socialKind: 'departAlliance'
      readonly actorId: AgentId
      readonly allianceId: AllianceId
      readonly reason?: string | undefined
    }
  | {
      readonly socialKind: 'syncPosition'
      readonly actorId: AgentId
      readonly commitmentId?: string | undefined
    }
  | {
      readonly socialKind: 'syncHold'
      readonly actorId: AgentId
      readonly commitmentId?: string | undefined
    }

export interface SocialActionExecutionResult {
  readonly status: 'applied' | 'rejected'
  readonly actionId: string
  readonly socialKind: SocialActionKind
  readonly reason: string | null
  readonly message: SocialMessage | null
  readonly proposal: AllianceProposalRecord | null
  readonly alliance: AllianceRecord | null
  readonly commitment: SynchronizedPositionCommitment | null
  readonly targetPosition: Point | null
  readonly dialogue: DialogueEvent | null
  readonly replanRequired: boolean
}

export interface SocialDecisionHookOptions {
  readonly runtime: SocialRuntimeState
  readonly beliefStates: ReadonlyMap<AgentId, BeliefState>
  readonly getWorldView: (tick: number) => MessageWorldView
  readonly getDimensions?: ((agentId: AgentId) => DimensionVector | undefined) | undefined
  readonly switchMargin?: number | undefined
  readonly socialEntries?: ReadonlyMap<string, SocialActionEntry> | undefined
}
