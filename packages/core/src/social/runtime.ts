import type { AgentId, ObjectId } from '@traitverse/schema/index'
import type { BeliefState } from '../memory/beliefs/types'
import {
  clearCoordinationNotesForCommitment,
  createSharedMemoryState,
  decaySharedMemory,
  ensureSharedScope,
  integrateClueIntoBeliefs,
  postCoordinationNote,
  removeMemberFromScope,
  restoreSharedMemoryState,
  serializeSharedMemoryState,
} from '../memory/shared/store'
import type { ClueIntegrationOutcome, SharedMemoryConfig } from '../memory/shared/types'
import { byLexicalId } from '../perception/authoritative'
import { defaultSensorConfig } from '../perception/sensor'
import type { SensorConfig } from '../perception/types'
import type { Point } from '../physics/movement'
import {
  acceptProposalRecord,
  advanceCoordination,
  allocateProposalId,
  createCoordinationState,
  createProposalRecord,
  departAllianceRecord,
  evaluateProposal,
  getActiveAllianceBetween,
  pushReplanSignal,
  refuseProposalRecord,
  restoreCoordinationState,
  serializeCoordinationState,
} from './coordination'
import {
  cloneDialogueEvent,
  createDialogueState,
  drainDialogueEvents as drainDialogueBuffer,
  emitDialogueEvent,
  getActiveDialogueBubbles as getActiveBubblesFromState,
  restoreDialogueState,
  serializeDialogueState,
} from './dialogue'
import {
  createInformationExchangeState,
  expireInformationClaims,
  recordReceivedInformation,
  restoreInformationExchangeState,
  serializeInformationExchangeState,
  verifyInformationWithObservation,
} from './exchange'
import type { InformationVerificationInput, VerifyInformationResult } from './exchange'
import {
  createInteractionMemoryState,
  pruneInteractionMemory,
  recordInteraction,
  restoreInteractionMemory,
  serializeInteractionMemory,
} from './memory'
import {
  acceptNegotiation,
  advanceNegotiations,
  createNegotiationState,
  declineNegotiation,
  openNegotiation,
  restoreNegotiationState,
  serializeNegotiationState,
} from './negotiation'
import {
  createReliabilityState,
  decayReliability,
  getExtendedRelationshipProfile,
  getObservedReliability,
  recordReliabilityOutcome,
  restoreReliabilityState,
  serializeReliabilityState,
} from './reliability'
import type { ExtendedRelationshipProfile } from './reliability'
import { emitGroundedDialogue } from './speech'
import {
  advanceMessages,
  createMessagingState,
  restoreMessagingState,
  sendMessage,
  serializeMessagingState,
} from './messaging'
import type { EnqueueMessageResult } from './messaging'
import {
  applyRelationshipOutcome,
  computeEffectiveCooperationPropensity,
  createRelationshipState,
  decayRelationships,
  getRelationshipSnapshot,
  restoreRelationshipState,
  serializeRelationshipState,
} from './relationships'
import type {
  AllianceId,
  AllianceProposalRecord,
  AllianceRecord,
  AllianceScope,
  ClueMessage,
  DialogueEvent,
  MessageWorldView,
  ProposalEvaluationContext,
  ProposalEvaluationResult,
  ProposalId,
  SendSocialMessageInput,
  SerializedSocialRuntimeState,
  SocialLifecycleEvent,
  SocialMessage,
  SocialRuntimeConfig,
  SocialRuntimeState,
  SynchronizedPositionCommitment,
  SynchronizedPositionSpec,
} from './types'

const DEFAULT_MAX_LIFECYCLE_EVENTS = 256

export function createSocialRuntime(config: SocialRuntimeConfig = {}): SocialRuntimeState {
  const runId = config.runId ?? null
  const sharedMemoryConfig: Partial<SharedMemoryConfig> = {
    ...(config.messaging?.maxClueHops !== undefined && config.sharedMemory?.maxClueHops === undefined
      ? { maxClueHops: config.messaging.maxClueHops }
      : {}),
    ...(config.messaging?.maxClueAgeTicks !== undefined && config.sharedMemory?.maxClueAgeTicks === undefined
      ? { maxClueAgeTicks: config.messaging.maxClueAgeTicks }
      : {}),
    ...config.sharedMemory,
  }
  return {
    runId,
    agents: new Set(),
    relationships: createRelationshipState(config.relationships),
    reliability: createReliabilityState(config.reliability),
    interactionMemory: createInteractionMemoryState(config.interactionMemory),
    informationExchange: createInformationExchangeState({
      ...(config.messaging?.maxClueHops !== undefined && config.informationExchange?.maxHops === undefined
        ? { maxHops: config.messaging.maxClueHops }
        : {}),
      ...(config.messaging?.maxClueAgeTicks !== undefined && config.informationExchange?.maxAgeTicks === undefined
        ? { maxAgeTicks: config.messaging.maxClueAgeTicks }
        : {}),
      ...config.informationExchange,
    }),
    negotiations: createNegotiationState({
      ...(config.coordination?.cooperationAllowed !== undefined && config.negotiations?.cooperationAllowed === undefined
        ? { cooperationAllowed: config.coordination.cooperationAllowed }
        : {}),
      ...config.negotiations,
    }),
    messaging: createMessagingState(runId, config.messaging),
    coordination: createCoordinationState(config.coordination),
    sharedMemory: createSharedMemoryState(sharedMemoryConfig),
    dialogue: createDialogueState(runId, config.dialogue),
    eventOutbox: [],
    maxLifecycleEvents: Math.max(16, Math.floor(config.maxLifecycleEvents ?? DEFAULT_MAX_LIFECYCLE_EVENTS)),
    lastTick: 0,
  }
}

export function registerSocialAgent(state: SocialRuntimeState, agentId: AgentId): void {
  state.agents.add(agentId)
}

function emitLifecycleEvent(state: SocialRuntimeState, event: SocialLifecycleEvent): void {
  state.eventOutbox.push(event)
  if (state.eventOutbox.length > state.maxLifecycleEvents) {
    state.eventOutbox.splice(0, state.eventOutbox.length - state.maxLifecycleEvents)
  }
}

function emitDialogue(
  state: SocialRuntimeState,
  input: Parameters<typeof emitDialogueEvent>[1],
): DialogueEvent {
  const dialogue = emitDialogueEvent(state.dialogue, input)
  emitLifecycleEvent(state, { type: 'dialogueEmitted', tick: input.tick, dialogue })
  return dialogue
}

function safePosition(worldView: MessageWorldView, agentId: AgentId): Point {
  const pos = worldView.positions.get(agentId)
  return pos ? { x: pos.x, y: pos.y } : { x: 0, y: 0 }
}

function proposalMessageDelivered(state: SocialRuntimeState, proposal: AllianceProposalRecord): boolean {
  if (!proposal.messageId) return true
  const message = state.messaging.messageIndex.get(proposal.messageId)
  if (!message) return true
  return message.provenance.status === 'delivered'
}

function applyAndRecordRelationship(
  state: SocialRuntimeState,
  from: AgentId,
  to: AgentId,
  outcome: Parameters<typeof applyRelationshipOutcome>[3],
  tick: number,
  scale = 1,
): void {
  if (from === to) return
  const result = applyRelationshipOutcome(state.relationships, from, to, outcome, tick, scale)
  emitLifecycleEvent(state, {
    type: 'relationshipUpdated',
    tick,
    from,
    to,
    reason: outcome,
    deltas: { ...result.appliedDeltas },
  })
}

function integrateDeliveredClue(
  state: SocialRuntimeState,
  msg: ClueMessage,
  tick: number,
  beliefStates?: ReadonlyMap<AgentId, BeliefState>,
  sensorConfig?: SensorConfig,
): ClueIntegrationOutcome | null {
  const recorded = recordReceivedInformation(state.informationExchange, state.reliability, {
    messageId: msg.id,
    recipientId: msg.to,
    directFrom: msg.from,
    originAgentId: msg.clue.originAgentId,
    relayChain: msg.relayChain,
    hops: msg.clue.hops,
    subject: msg.clue.subject,
    position: msg.clue.position,
    observedTick: msg.clue.observedTick,
    receivedTick: msg.provenance.deliveredTick ?? tick,
    rawConfidence: msg.clue.confidence,
  })
  if (!recorded.ok) return null
  recordInteraction(state.interactionMemory, {
    tick,
    observerId: msg.to,
    counterpartId: msg.from,
    kind: 'infoReceived',
    outcome: 'neutral',
    subjectId: msg.clue.subject,
    referenceId: recorded.claim.claimId,
    observedReliability: recorded.claim.effectiveReliability,
    evidenceTick: msg.clue.observedTick,
    summary: `clue-received:${msg.clue.subject}`,
  })

  const recipientBeliefs = beliefStates?.get(msg.to)
  if (!recipientBeliefs || recipientBeliefs.agentId !== msg.to) return null
  const effectiveSensorConfig = sensorConfig ?? defaultSensorConfig()
  const rel = getRelationshipSnapshot(state.relationships, msg.to, msg.from)
  const direct = getObservedReliability(state.reliability, msg.to, msg.from, 'information')
  const directTrust = direct.sampleCount > 0 ? 0.5 * (rel.trust + direct.score) : rel.trust
  let trustFactor = directTrust
  if (msg.clue.originAgentId !== msg.from) {
    const originRel = getRelationshipSnapshot(state.relationships, msg.to, msg.clue.originAgentId)
    const origin = getObservedReliability(state.reliability, msg.to, msg.clue.originAgentId, 'information')
    const originTrust = origin.sampleCount > 0 ? 0.5 * (originRel.trust + origin.score) : originRel.trust
    trustFactor = Math.min(directTrust, 0.5 * directTrust + 0.5 * originTrust)
  }
  const alliance = getActiveAllianceBetween(state.coordination, msg.from, msg.to)
  const delivery = {
    id: msg.id,
    from: msg.from,
    to: msg.to,
    sentTick: msg.sentTick,
    deliveredTick: msg.provenance.deliveredTick ?? tick,
    distanceAtSend: msg.provenance.distanceAtSend,
    clue: msg.clue,
  }
  const outcome = integrateClueIntoBeliefs(recipientBeliefs, delivery, tick, effectiveSensorConfig, {
    trustFactor,
    sharedMemory: state.sharedMemory,
    ...(alliance ? { scopeId: alliance.scopeId } : {}),
  })

  emitLifecycleEvent(state, {
    type: 'clueIntegrated',
    tick,
    recipientId: msg.to,
    from: msg.from,
    originAgentId: msg.clue.originAgentId,
    subject: msg.clue.subject,
    applied: outcome.integrated,
    contradicted: outcome.contradictionCount > 0,
  })
  if (outcome.integrated && outcome.contradictionCount === 0) {
    applyAndRecordRelationship(state, msg.to, msg.from, 'clueIntegrated', tick)
  } else if (outcome.contradictionCount > 0) {
    const entry = msg.clue.subject.startsWith('object:')
      ? recipientBeliefs.objects.get(msg.clue.subject as ObjectId)
      : recipientBeliefs.agents.get(msg.clue.subject as AgentId)
    const sight = entry?.observation
    if (sight?.source.type === 'sight' && sight.subject === msg.clue.subject && sight.tick === tick &&
        Math.hypot(sight.position.x - msg.clue.position.x, sight.position.y - msg.clue.position.y) > recipientBeliefs.config.positionConflictTolerance) {
      verifySocialInformation(state, msg.to, { observerId: msg.to, ...sight }, tick, {
        positionTolerance: recipientBeliefs.config.positionConflictTolerance,
      })
    }
  }
  return outcome
}

function integrateDeliveredMessage(
  state: SocialRuntimeState,
  message: SocialMessage,
  tick: number,
  beliefStates?: ReadonlyMap<AgentId, BeliefState>,
  sensorConfig?: SensorConfig,
): ClueIntegrationOutcome | null {
  emitLifecycleEvent(state, { type: 'messageDelivered', tick, message })
  applyAndRecordRelationship(state, message.to, message.from, 'messageDelivered', tick, 0.5)
  if (message.type === 'clue') return integrateDeliveredClue(state, message, tick, beliefStates, sensorConfig)
  if (message.type === 'request' || message.type === 'offer') {
    const assistance = {
      targetObjectId: message.targetObjectId,
      targetPosition: message.targetPosition,
      expiresAtTick: message.expiresAtTick,
    }
    openNegotiation(state.negotiations, {
      sourceMessageId: message.id,
      initiatorId: message.from,
      targetId: message.to,
      ttlTicks: message.expiresAtTick - tick,
      terms: {
        scope: message.commitmentSpec ? 'syncPosition' : 'temporary',
        commitmentSpec: message.commitmentSpec,
        summary: message.note,
      },
      ...(message.type === 'request'
        ? { kind: 'assistanceRequest', assistanceRequest: { ...assistance, requestKind: message.requestKind } }
        : { kind: 'assistanceOffer', assistanceOffer: { ...assistance, offerKind: message.offerKind } }),
    }, tick, state)
  } else if (message.type === 'acknowledgment' && (message.status === 'accepted' || message.status === 'refused')) {
    for (const negotiation of state.negotiations.negotiations.values()) {
      if (negotiation.sourceMessageId !== message.inReplyTo || negotiation.status !== 'open' ||
          negotiation.currentRound !== 1 || negotiation.responderId !== message.from) continue
      const resolve = message.status === 'accepted' ? acceptNegotiation : declineNegotiation
      resolve(state.negotiations, negotiation.id, message.from, tick, { hooks: state, reason: message.reason ?? undefined })
      break
    }
  }
  return null
}

function emitDialogueForSentMessage(
  state: SocialRuntimeState,
  msg: SocialMessage,
  tick: number,
  worldView: MessageWorldView,
): DialogueEvent {
  const rel = getRelationshipSnapshot(state.relationships, msg.from, msg.to)
  const pos = safePosition(worldView, msg.from)
  switch (msg.type) {
    case 'request':
      return emitDialogue(state, {
        tick,
        speakerId: msg.from,
        recipientId: msg.to,
        position: pos,
        speechKind: 'request',
        messageId: msg.id,
        subjectId: msg.targetObjectId,
        label: msg.requestKind,
        reason: msg.note,
        sourceActionId: msg.sourceActionId,
        cooperationPropensity: rel.cooperationPropensity,
      })
    case 'offer':
      return emitDialogue(state, {
        tick,
        speakerId: msg.from,
        recipientId: msg.to,
        position: pos,
        speechKind: 'offer',
        messageId: msg.id,
        subjectId: msg.targetObjectId,
        label: msg.offerKind,
        reason: msg.note,
        sourceActionId: msg.sourceActionId,
        cooperationPropensity: rel.cooperationPropensity,
      })
    case 'clue':
      return emitDialogue(state, {
        tick,
        speakerId: msg.from,
        recipientId: msg.to,
        position: pos,
        speechKind: 'clue',
        messageId: msg.id,
        originAgentId: msg.clue.originAgentId,
        hops: msg.clue.hops,
        subjectId: msg.clue.subject,
        subjectPosition: msg.clue.position,
        sourceActionId: msg.sourceActionId,
        cooperationPropensity: rel.cooperationPropensity,
      })
    case 'acknowledgment': {
      const speechKind =
        msg.status === 'accepted'
          ? 'accept'
          : msg.status === 'refused'
            ? 'refuse'
            : msg.status === 'departed'
              ? 'depart'
              : msg.status === 'expired'
                ? 'expired'
                : 'acknowledge'
      return emitDialogue(state, {
        tick,
        speakerId: msg.from,
        recipientId: msg.to,
        position: pos,
        speechKind,
        messageId: msg.id,
        proposalId: msg.proposalId,
        commitmentId: msg.commitmentId,
        reason: msg.reason,
        sourceActionId: msg.sourceActionId,
        cooperationPropensity: rel.cooperationPropensity,
      })
    }
    case 'allianceProposal':
      return emitDialogue(state, {
        tick,
        speakerId: msg.from,
        recipientId: msg.to,
        position: pos,
        speechKind: 'proposal',
        messageId: msg.id,
        proposalId: msg.proposalId,
        label: msg.commitmentSpec?.label ?? msg.scope,
        reason: msg.terms,
        sourceActionId: msg.sourceActionId,
        cooperationPropensity: rel.cooperationPropensity,
      })
  }
}

export interface SendRuntimeMessageResult {
  readonly result: EnqueueMessageResult
  readonly dialogue: DialogueEvent | null
  readonly clueOutcome: ClueIntegrationOutcome | null
}

/**
 * Send a typed social message through the runtime enforcing range, cooldown,
 * LOS, TTL, and provenance rules. Real dialogue events are emitted ONLY for
 * accepted sends.
 */
export function sendSocialMessage(
  state: SocialRuntimeState,
  input: SendSocialMessageInput,
  tick: number,
  worldView: MessageWorldView,
  options?: {
    readonly beliefStates?: ReadonlyMap<AgentId, BeliefState> | undefined
    readonly sensorConfig?: SensorConfig | undefined
    readonly bypassCooldown?: boolean | undefined
  },
): SendRuntimeMessageResult {
  const allocatedProposalId =
    input.type === 'allianceProposal' && !input.proposalId
      ? allocateProposalId(state.coordination, tick)
      : undefined
  const result = sendMessage(state.messaging, input, tick, worldView, {
    informationExchange: state.informationExchange,
    cooperationAllowed: state.coordination.config.cooperationAllowed,
    ...(allocatedProposalId !== undefined ? { allocatedProposalId } : {}),
    ...(options?.bypassCooldown !== undefined ? { bypassCooldown: options.bypassCooldown } : {}),
  })
  if (!result.ok) {
    emitLifecycleEvent(state, {
      type: 'messageRejected',
      tick,
      from: input.from,
      to: input.to,
      messageType: input.type,
      provenance: result.provenance,
    })
    return { result, dialogue: null, clueOutcome: null }
  }

  const msg = result.message
  emitLifecycleEvent(state, { type: 'messageSent', tick, message: msg })
  if (msg.type === 'request' || msg.type === 'offer' || msg.type === 'clue') {
    recordInteraction(state.interactionMemory, {
      tick,
      observerId: msg.from,
      counterpartId: msg.to,
      kind: msg.type === 'request' ? 'requestSent' : msg.type === 'offer' ? 'offerSent' : 'infoShared',
      outcome: 'neutral',
      subjectId: msg.type === 'clue' ? msg.clue.subject : msg.targetObjectId,
      referenceId: msg.id,
      observedReliability: getObservedReliability(state.reliability, msg.from, msg.to).score,
      evidenceTick: msg.type === 'clue' ? msg.clue.observedTick : tick,
      summary: msg.type === 'clue' ? `shared:${msg.clue.subject}` : `${msg.type}:sent`,
    })
  }
  const dialogue = emitDialogueForSentMessage(state, msg, tick, worldView)
  const clueOutcome = result.deliveredImmediately
    ? integrateDeliveredMessage(state, msg, tick, options?.beliefStates, options?.sensorConfig)
    : null
  if (tick > state.lastTick) state.lastTick = tick
  return { result, dialogue, clueOutcome }
}

export interface ProposeAllianceInput {
  readonly proposerId: AgentId
  readonly recipientId: AgentId
  readonly scope: AllianceScope
  readonly objectiveId?: string | null | undefined
  readonly commitmentSpec?: SynchronizedPositionSpec | null | undefined
  readonly expectedCooperationGain?: number | undefined
  readonly expectedCost?: number | undefined
  readonly terms?: string | null | undefined
  readonly ttlTicks?: number | undefined
  readonly sourceActionId?: string | null | undefined
}

export function proposeAlliance(
  state: SocialRuntimeState,
  input: ProposeAllianceInput,
  tick: number,
  worldView: MessageWorldView,
):
  | { readonly ok: true; readonly proposal: AllianceProposalRecord; readonly message: SocialMessage; readonly dialogue: DialogueEvent }
  | { readonly ok: false; readonly reason: string; readonly dialogue: null } {
  const ttlTicks = input.ttlTicks ?? state.coordination.config.defaultProposalTtlTicks
  const proposalId = allocateProposalId(state.coordination, tick)
  const sent = sendSocialMessage(
    state,
    {
      type: 'allianceProposal',
      from: input.proposerId,
      to: input.recipientId,
      proposalId,
      scope: input.scope,
      objectiveId: input.objectiveId,
      commitmentSpec: input.commitmentSpec,
      expectedCooperationGain: input.expectedCooperationGain,
      expectedCost: input.expectedCost,
      terms: input.terms,
      ttlTicks,
      sourceActionId: input.sourceActionId,
    },
    tick,
    worldView,
  )
  if (!sent.result.ok) {
    return { ok: false, reason: sent.result.reason, dialogue: null }
  }
  const proposal = createProposalRecord(state.coordination, {
    id: proposalId,
    messageId: sent.result.message.id,
    proposerId: input.proposerId,
    recipientId: input.recipientId,
    scope: input.scope,
    objectiveId: input.objectiveId,
    commitmentSpec: input.commitmentSpec,
    expectedCooperationGain: input.expectedCooperationGain,
    expectedCost: input.expectedCost,
    terms: input.terms,
    createdTick: tick,
    expiresAtTick: sent.result.message.expiresAtTick,
  })
  emitLifecycleEvent(state, {
    type: 'proposalCreated',
    tick,
    proposalId: proposal.id,
    proposerId: proposal.proposerId,
    recipientId: proposal.recipientId,
    expiresAtTick: proposal.expiresAtTick,
  })
  return { ok: true, proposal, message: sent.result.message, dialogue: sent.dialogue! }
}

export function evaluateAllianceProposal(
  state: SocialRuntimeState,
  proposalId: ProposalId,
  agentId: AgentId,
  input: Omit<ProposalEvaluationContext, 'relationship' | 'effectiveCooperationPropensity' | 'cooperationAllowed'>,
): ProposalEvaluationResult | null {
  const proposal = state.coordination.proposals.get(proposalId)
  if (!proposal || proposal.recipientId !== agentId) return null
  if (!proposalMessageDelivered(state, proposal)) return null
  const relationship = getRelationshipSnapshot(state.relationships, agentId, proposal.proposerId)
  const cooperationAllowed = state.coordination.config.cooperationAllowed
  const effectiveCooperationPropensity = computeEffectiveCooperationPropensity(relationship, {
    dimensions: input.dimensions,
    cooperationAllowed,
    reliability: getObservedReliability(state.reliability, agentId, proposal.proposerId).score,
  })
  const evaluation = evaluateProposal(
    proposal,
    {
      ...input,
      cooperationAllowed,
      relationship,
      effectiveCooperationPropensity,
    },
    state.coordination.config,
  )
  emitLifecycleEvent(state, { type: 'proposalEvaluated', tick: input.tick, agentId, evaluation })
  return evaluation
}

export function acceptAllianceProposal(
  state: SocialRuntimeState,
  proposalId: ProposalId,
  responderId: AgentId,
  tick: number,
  worldView: MessageWorldView,
  options?: { readonly reason?: string | undefined; readonly sourceActionId?: string | null | undefined },
):
  | {
      readonly ok: true
      readonly proposal: AllianceProposalRecord
      readonly alliance: AllianceRecord
      readonly commitment: SynchronizedPositionCommitment | null
      readonly acknowledgmentDelivered: boolean
      readonly message: SocialMessage | null
      readonly dialogue: DialogueEvent | null
    }
  | { readonly ok: false; readonly reason: string } {
  const proposal = state.coordination.proposals.get(proposalId)
  if (!proposal) return { ok: false, reason: 'unknownProposal' }
  if (proposal.recipientId !== responderId) return { ok: false, reason: 'notRecipient' }
  if (proposal.status !== 'pending') return { ok: false, reason: 'proposalNotPending' }
  if (!proposalMessageDelivered(state, proposal)) return { ok: false, reason: 'proposalNotDelivered' }
  if (tick >= proposal.expiresAtTick) {
    acceptProposalRecord(state.coordination, proposalId, responderId, tick)
    emitLifecycleEvent(state, {
      type: 'proposalExpired',
      tick,
      proposalId: proposal.id,
      proposerId: proposal.proposerId,
      recipientId: proposal.recipientId,
    })
    return { ok: false, reason: 'proposalExpired' }
  }
  if (!state.coordination.config.cooperationAllowed) return { ok: false, reason: 'cooperationDisabled' }

  let ackDelivered = false
  let ackMessage: SocialMessage | null = null
  let dialogue: DialogueEvent | null = null
  if (proposal.messageId) {
    const ack = sendSocialMessage(
      state,
      {
        type: 'acknowledgment',
        from: responderId,
        to: proposal.proposerId,
        inReplyTo: proposal.messageId,
        status: 'accepted',
        proposalId: proposal.id,
        reason: options?.reason ?? 'accepted',
        sourceActionId: options?.sourceActionId,
      },
      tick,
      worldView,
      { bypassCooldown: true },
    )
    if (!ack.result.ok) {
      // Do not form phantom alliances/commitments if acceptance cannot be delivered.
      return { ok: false, reason: ack.result.reason }
    }
    ackDelivered = ack.result.deliveredImmediately
    ackMessage = ack.result.message
    dialogue = ack.dialogue
  }

  const accepted = acceptProposalRecord(
    state.coordination,
    proposalId,
    responderId,
    tick,
    options?.reason ?? 'accepted',
  )
  if (!accepted.ok) return accepted

  ensureSharedScope(state.sharedMemory, accepted.alliance.scopeId, accepted.alliance.memberIds, tick)
  if (accepted.commitment) {
    for (const participant of accepted.commitment.participantIds) {
      postCoordinationNote(state.sharedMemory, accepted.alliance.scopeId, participant, 'syncReady', tick, {
        position: accepted.commitment.targetPositions[participant],
        commitmentId: accepted.commitment.id,
        summary: accepted.commitment.label ?? 'synchronized-position',
        ttlTicks: Math.max(1, accepted.commitment.expiresAtTick - tick),
      })
    }
    emitLifecycleEvent(state, {
      type: 'commitmentCreated',
      tick,
      commitmentId: accepted.commitment.id,
      participantIds: accepted.commitment.participantIds,
      expiresAtTick: accepted.commitment.expiresAtTick,
    })
  }

  if (!accepted.reusedAlliance) {
    emitLifecycleEvent(state, {
      type: 'allianceFormed',
      tick,
      allianceId: accepted.alliance.id,
      memberIds: accepted.alliance.memberIds,
    })
  }
  emitLifecycleEvent(state, {
    type: 'proposalAccepted',
    tick,
    proposalId: accepted.proposal.id,
    allianceId: accepted.alliance.id,
    commitmentId: accepted.commitment?.id ?? null,
  })

  applyAndRecordRelationship(state, proposal.proposerId, responderId, 'allianceAccepted', tick)
  applyAndRecordRelationship(state, responderId, proposal.proposerId, 'allianceAccepted', tick)
  for (const [observerId, counterpartId] of [[proposal.proposerId, responderId], [responderId, proposal.proposerId]] as const) {
    recordInteraction(state.interactionMemory, {
      tick,
      observerId,
      counterpartId,
      kind: 'allianceFormed',
      outcome: 'positive',
      referenceId: accepted.alliance.id,
      observedReliability: getObservedReliability(state.reliability, observerId, counterpartId).score,
      evidenceTick: tick,
      summary: `alliance-formed:${accepted.alliance.scope}`,
    })
  }

  return {
    ok: true,
    proposal: accepted.proposal,
    alliance: accepted.alliance,
    commitment: accepted.commitment,
    acknowledgmentDelivered: ackDelivered,
    message: ackMessage,
    dialogue,
  }
}

export function refuseAllianceProposal(
  state: SocialRuntimeState,
  proposalId: ProposalId,
  responderId: AgentId,
  tick: number,
  worldView: MessageWorldView,
  options?: { readonly reason?: string | undefined; readonly sourceActionId?: string | null | undefined },
):
  | {
      readonly ok: true
      readonly proposal: AllianceProposalRecord
      readonly acknowledgmentSent: boolean
      readonly message: SocialMessage | null
      readonly dialogue: DialogueEvent | null
    }
  | { readonly ok: false; readonly reason: string } {
  const reason = options?.reason ?? 'refused'
  const proposal = state.coordination.proposals.get(proposalId)
  if (!proposal) return { ok: false, reason: 'unknownProposal' }
  if (proposal.recipientId !== responderId) return { ok: false, reason: 'notRecipient' }
  if (proposal.status !== 'pending') return { ok: false, reason: 'proposalNotPending' }
  if (!proposalMessageDelivered(state, proposal)) return { ok: false, reason: 'proposalNotDelivered' }
  const refused = refuseProposalRecord(state.coordination, proposalId, responderId, tick, reason)
  if (!refused.ok) {
    if (refused.reason === 'proposalExpired') {
      emitLifecycleEvent(state, {
        type: 'proposalExpired',
        tick,
        proposalId: proposal.id,
        proposerId: proposal.proposerId,
        recipientId: proposal.recipientId,
      })
    }
    return refused
  }

  let acknowledgmentSent = false
  let ackMessage: SocialMessage | null = null
  let dialogue: DialogueEvent | null = null
  if (refused.proposal.messageId) {
    const ack = sendSocialMessage(
      state,
      {
        type: 'acknowledgment',
        from: responderId,
        to: refused.proposal.proposerId,
        inReplyTo: refused.proposal.messageId,
        status: 'refused',
        proposalId: refused.proposal.id,
        reason,
        sourceActionId: options?.sourceActionId,
      },
      tick,
      worldView,
      { bypassCooldown: true },
    )
    acknowledgmentSent = ack.result.ok
    if (ack.result.ok) ackMessage = ack.result.message
    dialogue = ack.dialogue
  }
  // Unilateral refusal always emits a local real refusal dialogue event if partner was unreachable.
  if (!dialogue && worldView.activeAgents.has(responderId)) {
    dialogue = emitDialogue(state, {
      tick,
      speakerId: responderId,
      recipientId: refused.proposal.proposerId,
      position: safePosition(worldView, responderId),
      speechKind: 'refuse',
      proposalId: refused.proposal.id,
      reason,
      sourceActionId: options?.sourceActionId,
    })
  }

  emitLifecycleEvent(state, {
    type: 'proposalRefused',
    tick,
    proposalId: refused.proposal.id,
    responderId,
    reason,
  })
  applyAndRecordRelationship(state, refused.proposal.proposerId, responderId, 'allianceRefused', tick)
  recordInteraction(state.interactionMemory, {
    tick,
    observerId: refused.proposal.proposerId,
    counterpartId: responderId,
    kind: 'negotiationDeclined',
    outcome: 'negative',
    referenceId: refused.proposal.id,
    evidenceTick: tick,
    summary: `proposal-refused:${reason}`,
  })
  recordInteraction(state.interactionMemory, {
    tick,
    observerId: responderId,
    counterpartId: refused.proposal.proposerId,
    kind: 'negotiationDeclined',
    outcome: 'neutral',
    referenceId: refused.proposal.id,
    evidenceTick: tick,
    summary: `proposal-refused-by-self:${reason}`,
  })
  return { ok: true, proposal: refused.proposal, acknowledgmentSent, message: ackMessage, dialogue }
}

/**
 * Unilaterally depart an active alliance. Always succeeds locally even when
 * partners are out of range so remaining agents can immediately replan.
 */
export function departAlliance(
  state: SocialRuntimeState,
  allianceId: AllianceId,
  agentId: AgentId,
  tick: number,
  worldView: MessageWorldView,
  options?: { readonly reason?: string | undefined; readonly sourceActionId?: string | null | undefined },
):
  | {
      readonly ok: true
      readonly alliance: AllianceRecord
      readonly brokenCommitments: SynchronizedPositionCommitment[]
      readonly message: SocialMessage | null
      readonly dialogue: DialogueEvent | null
    }
  | { readonly ok: false; readonly reason: string } {
  const reason = options?.reason ?? 'departed'
  const departed = departAllianceRecord(state.coordination, allianceId, agentId, tick, reason)
  if (!departed.ok) return departed

  removeMemberFromScope(state.sharedMemory, departed.alliance.scopeId, agentId, tick)
  for (const broken of departed.brokenCommitments) {
    clearCoordinationNotesForCommitment(state.sharedMemory, broken.id)
    emitLifecycleEvent(state, {
      type: 'commitmentBroken',
      tick,
      commitmentId: broken.id,
      brokenBy: agentId,
      reason: broken.resolutionReason ?? reason,
    })
  }

  const brokeCommitment = departed.brokenCommitments.length > 0
  const proposal = state.coordination.proposals.get(departed.alliance.formedFromProposalId)
  let dialogue: DialogueEvent | null = null
  let noticeMessage: SocialMessage | null = null

  for (const partner of departed.remainingMembers) {
    if (proposal?.messageId) {
      const notice = sendSocialMessage(
        state,
        {
          type: 'acknowledgment',
          from: agentId,
          to: partner,
          inReplyTo: proposal.messageId,
          status: 'departed',
          proposalId: proposal.id,
          reason,
          sourceActionId: options?.sourceActionId,
        },
        tick,
        worldView,
        { bypassCooldown: true },
      )
      if (notice.result.ok && !noticeMessage) noticeMessage = notice.result.message
      if (!dialogue && notice.dialogue) dialogue = notice.dialogue
    }
    if (brokeCommitment) {
      recordReliabilityOutcome(state.reliability, {
        from: partner,
        to: agentId,
        outcome: 'commitmentBroken',
        tick,
        evidenceId: allianceId,
      })
    }
    recordInteraction(state.interactionMemory, {
      tick,
      observerId: partner,
      counterpartId: agentId,
      kind: brokeCommitment ? 'commitmentBroken' : 'allianceDeparted',
      outcome: brokeCommitment ? 'negative' : 'neutral',
      referenceId: allianceId,
      observedReliability: getObservedReliability(state.reliability, partner, agentId).score,
      evidenceTick: tick,
      summary: brokeCommitment ? `alliance-broken:${reason}` : `alliance-departed:${reason}`,
    })
    applyAndRecordRelationship(
      state,
      partner,
      agentId,
      brokeCommitment ? 'allianceDepartedBreaking' : 'allianceDepartedClean',
      tick,
    )
  }

  if (!dialogue && worldView.activeAgents.has(agentId)) {
    dialogue = emitDialogue(state, {
      tick,
      speakerId: agentId,
      recipientId: departed.remainingMembers[0] ?? null,
      position: safePosition(worldView, agentId),
      speechKind: brokeCommitment ? 'syncBroken' : 'depart',
      reason,
      sourceActionId: options?.sourceActionId,
    })
  }

  emitLifecycleEvent(state, {
    type: 'allianceDeparted',
    tick,
    allianceId,
    agentId,
    reason,
    brokeCommitment,
  })
  return {
    ok: true,
    alliance: departed.alliance,
    brokenCommitments: departed.brokenCommitments,
    message: noticeMessage,
    dialogue,
  }
}

export interface StepSocialRuntimeResult {
  readonly deliveredMessages: SocialMessage[]
  readonly integratedClues: ClueIntegrationOutcome[]
  readonly expiredProposals: AllianceProposalRecord[]
  readonly synchronizedCommitments: SynchronizedPositionCommitment[]
  readonly fulfilledCommitments: SynchronizedPositionCommitment[]
  readonly brokenCommitments: SynchronizedPositionCommitment[]
  readonly expiredCommitments: SynchronizedPositionCommitment[]
  readonly dialogueEvents: DialogueEvent[]
}

/**
 * Deterministically advance relationships, shared memory, in-transit messages,
 * unanswered proposals, and synchronized-position commitments for `tick`.
 */
export function stepSocialRuntime(
  state: SocialRuntimeState,
  tick: number,
  worldView: MessageWorldView,
  options?: {
    readonly beliefStates?: ReadonlyMap<AgentId, BeliefState> | undefined
    readonly sensorConfig?: SensorConfig | undefined
  },
): StepSocialRuntimeResult {
  if (!Number.isInteger(tick) || tick < 0) {
    throw new RangeError('Social runtime tick must be a non-negative integer')
  }
  const dialogueSequenceStart = state.dialogue.nextSequence
  decayRelationships(state.relationships, tick)
  decayReliability(state.reliability, tick)
  pruneInteractionMemory(state.interactionMemory, tick)
  expireInformationClaims(state.informationExchange, tick)
  advanceNegotiations(state.negotiations, tick, state)
  decaySharedMemory(state.sharedMemory, tick)

  const msgStep = advanceMessages(state.messaging, tick, worldView)
  const integratedClues: ClueIntegrationOutcome[] = []

  for (const msg of msgStep.delivered) {
    const outcome = integrateDeliveredMessage(state, msg, tick, options?.beliefStates, options?.sensorConfig)
    if (outcome) integratedClues.push(outcome)
  }
  for (const rej of msgStep.rejected) {
    emitLifecycleEvent(state, {
      type: 'messageRejected',
      tick,
      from: rej.from,
      to: rej.to,
      messageType: rej.type,
      provenance: rej.provenance,
    })
  }
  for (const exp of msgStep.expired) {
    emitLifecycleEvent(state, {
      type: 'messageExpired',
      tick,
      messageId: exp.messageId,
      from: exp.from,
      to: exp.to,
      messageType: exp.type,
    })
  }
  for (const tracker of msgStep.expiredTrackers) {
    pushReplanSignal(state.coordination, {
      agentId: tracker.from,
      tick,
      cause: 'messageExpired',
      referenceId: tracker.messageId,
      partnerId: tracker.to,
      reason: 'timeout',
    })
    if (worldView.activeAgents.has(tracker.from)) {
      emitDialogue(state, {
        tick,
        speakerId: tracker.from,
        recipientId: tracker.to,
        position: safePosition(worldView, tracker.from),
        speechKind: 'expired',
        messageId: tracker.messageId,
        reason: `${tracker.type} timeout`,
      })
    }
  }

  const coordStep = advanceCoordination(state.coordination, tick, worldView.positions, worldView.activeAgents)

  for (const prop of coordStep.expiredProposals) {
    emitLifecycleEvent(state, {
      type: 'proposalExpired',
      tick,
      proposalId: prop.id,
      proposerId: prop.proposerId,
      recipientId: prop.recipientId,
    })
    applyAndRecordRelationship(state, prop.proposerId, prop.recipientId, 'commitmentExpired', tick, 0.5)
    if (worldView.activeAgents.has(prop.proposerId)) {
      emitDialogue(state, {
        tick,
        speakerId: prop.proposerId,
        recipientId: prop.recipientId,
        position: safePosition(worldView, prop.proposerId),
        speechKind: 'expired',
        proposalId: prop.id,
        reason: prop.decisionReason ?? 'proposal timeout',
      })
    }
  }

  for (const c of coordStep.synchronizedCommitments) {
    emitLifecycleEvent(state, {
      type: 'commitmentSynchronized',
      tick,
      commitmentId: c.id,
      participantIds: c.participantIds,
      holdProgressTicks: c.holdProgressTicks,
    })
    const speaker = c.participantIds[0]
    if (speaker && worldView.activeAgents.has(speaker)) {
      emitDialogue(state, {
        tick,
        speakerId: speaker,
        recipientId: c.participantIds[1] ?? null,
        position: safePosition(worldView, speaker),
        speechKind: 'syncReady',
        commitmentId: c.id,
        label: c.label ?? undefined,
      })
    }
  }

  for (const c of coordStep.fulfilledCommitments) {
    clearCoordinationNotesForCommitment(state.sharedMemory, c.id)
    emitLifecycleEvent(state, {
      type: 'commitmentFulfilled',
      tick,
      commitmentId: c.id,
      participantIds: c.participantIds,
    })
    for (const a of c.participantIds) {
      for (const b of c.participantIds) {
        if (a === b) continue
        const relUpdate = recordReliabilityOutcome(state.reliability, {
          from: a,
          to: b,
          outcome: 'commitmentFulfilled',
          tick,
          evidenceId: c.id,
        })
        recordInteraction(state.interactionMemory, {
          tick,
          observerId: a,
          counterpartId: b,
          kind: 'commitmentFulfilled',
          outcome: 'positive',
          referenceId: c.id,
          observedReliability: relUpdate.domainScoreAfter,
          evidenceTick: tick,
          summary: `commitment-fulfilled:${c.label ?? c.id}`,
        })
        applyAndRecordRelationship(state, a, b, 'commitmentFulfilled', tick)
      }
    }
    const speaker = c.participantIds[0]
    if (speaker && worldView.activeAgents.has(speaker)) {
      emitDialogue(state, {
        tick,
        speakerId: speaker,
        recipientId: c.participantIds[1] ?? null,
        position: safePosition(worldView, speaker),
        speechKind: 'syncComplete',
        commitmentId: c.id,
        label: c.label ?? undefined,
      })
    }
  }

  for (const c of coordStep.brokenCommitments) {
    clearCoordinationNotesForCommitment(state.sharedMemory, c.id)
    emitLifecycleEvent(state, {
      type: 'commitmentBroken',
      tick,
      commitmentId: c.id,
      brokenBy: c.brokenBy,
      reason: c.resolutionReason ?? 'broken',
    })
    if (c.brokenBy) {
      for (const p of c.participantIds) {
        if (p === c.brokenBy) continue
        const relUpdate = recordReliabilityOutcome(state.reliability, {
          from: p,
          to: c.brokenBy,
          outcome: 'commitmentBroken',
          tick,
          evidenceId: c.id,
        })
        recordInteraction(state.interactionMemory, {
          tick,
          observerId: p,
          counterpartId: c.brokenBy,
          kind: 'commitmentBroken',
          outcome: 'negative',
          referenceId: c.id,
          observedReliability: relUpdate.domainScoreAfter,
          evidenceTick: tick,
          summary: `commitment-broken:${c.resolutionReason ?? 'broken'}`,
        })
        applyAndRecordRelationship(state, p, c.brokenBy, 'commitmentBroken', tick)
      }
    }
    const speaker = c.participantIds.find(id => id !== c.brokenBy && worldView.activeAgents.has(id))
    if (speaker) {
      emitDialogue(state, {
        tick,
        speakerId: speaker,
        recipientId: c.brokenBy,
        position: safePosition(worldView, speaker),
        speechKind: 'syncBroken',
        commitmentId: c.id,
        reason: c.resolutionReason ?? 'broken',
      })
    }
  }

  for (const c of coordStep.expiredCommitments) {
    clearCoordinationNotesForCommitment(state.sharedMemory, c.id)
    emitLifecycleEvent(state, {
      type: 'commitmentExpired',
      tick,
      commitmentId: c.id,
      participantIds: c.participantIds,
    })
    for (const a of c.participantIds) {
      for (const b of c.participantIds) {
        if (a === b) continue
        const relUpdate = recordReliabilityOutcome(state.reliability, {
          from: a,
          to: b,
          outcome: 'commitmentExpired',
          tick,
          evidenceId: c.id,
        })
        recordInteraction(state.interactionMemory, {
          tick,
          observerId: a,
          counterpartId: b,
          kind: 'commitmentExpired',
          outcome: 'negative',
          referenceId: c.id,
          observedReliability: relUpdate.domainScoreAfter,
          evidenceTick: tick,
          summary: 'commitment-expired',
        })
        applyAndRecordRelationship(state, a, b, 'commitmentExpired', tick)
      }
    }
    const speaker = c.participantIds.find(id => worldView.activeAgents.has(id))
    if (speaker) {
      emitDialogue(state, {
        tick,
        speakerId: speaker,
        recipientId: c.participantIds.find(id => id !== speaker) ?? null,
        position: safePosition(worldView, speaker),
        speechKind: 'expired',
        commitmentId: c.id,
        reason: 'sync timeout',
      })
    }
  }

  if (tick > state.lastTick) state.lastTick = tick
  const dialogueEvents = state.dialogue.history
    .filter(event => event.sequence >= dialogueSequenceStart)
    .map(cloneDialogueEvent)
  return {
    deliveredMessages: msgStep.delivered,
    integratedClues,
    expiredProposals: coordStep.expiredProposals,
    synchronizedCommitments: coordStep.synchronizedCommitments,
    fulfilledCommitments: coordStep.fulfilledCommitments,
    brokenCommitments: coordStep.brokenCommitments,
    expiredCommitments: coordStep.expiredCommitments,
    dialogueEvents,
  }
}

export function drainDialogueEvents(state: SocialRuntimeState): DialogueEvent[] {
  return drainDialogueBuffer(state.dialogue)
}

export function getActiveDialogueBubbles(state: SocialRuntimeState, tick: number): DialogueEvent[] {
  return getActiveBubblesFromState(state.dialogue, tick)
}

export function drainSocialEvents(state: SocialRuntimeState): SocialLifecycleEvent[] {
  const drained = [...state.eventOutbox]
  state.eventOutbox.length = 0
  return drained
}

export function getKnownClueSubjects(beliefState: BeliefState): (ObjectId | AgentId)[] {
  const subjects: (ObjectId | AgentId)[] = []
  for (const entry of beliefState.objects.values()) {
    if (entry.status !== 'removed' && entry.confidence >= beliefState.config.forgetThreshold) {
      subjects.push(entry.subject)
    }
  }
  for (const entry of beliefState.agents.values()) {
    if (entry.status !== 'removed' && entry.confidence >= beliefState.config.forgetThreshold) {
      subjects.push(entry.subject)
    }
  }
  return subjects.sort(byLexicalId)
}

export function serializeSocialRuntime(state: SocialRuntimeState): SerializedSocialRuntimeState {
  return {
    runId: state.runId,
    agents: [...state.agents].sort(byLexicalId),
    relationships: serializeRelationshipState(state.relationships),
    reliability: serializeReliabilityState(state.reliability),
    interactionMemory: serializeInteractionMemory(state.interactionMemory),
    informationExchange: serializeInformationExchangeState(state.informationExchange),
    negotiations: serializeNegotiationState(state.negotiations),
    messaging: serializeMessagingState(state.messaging),
    coordination: serializeCoordinationState(state.coordination),
    sharedMemory: serializeSharedMemoryState(state.sharedMemory),
    dialogue: serializeDialogueState(state.dialogue),
    eventOutbox: [...state.eventOutbox],
    maxLifecycleEvents: state.maxLifecycleEvents,
    lastTick: state.lastTick,
  }
}

export function restoreSocialRuntime(data: SerializedSocialRuntimeState): SocialRuntimeState {
  return {
    runId: data.runId,
    agents: new Set(data.agents),
    relationships: restoreRelationshipState(data.relationships),
    reliability: data.reliability
      ? restoreReliabilityState(data.reliability)
      : createReliabilityState(),
    interactionMemory: data.interactionMemory
      ? restoreInteractionMemory(data.interactionMemory)
      : createInteractionMemoryState(),
    informationExchange: data.informationExchange
      ? restoreInformationExchangeState(data.informationExchange)
      : createInformationExchangeState({
          maxHops: data.messaging.config.maxClueHops,
          maxAgeTicks: data.messaging.config.maxClueAgeTicks,
        }),
    negotiations: data.negotiations
      ? restoreNegotiationState(data.negotiations)
      : createNegotiationState({
          cooperationAllowed: data.coordination.config.cooperationAllowed,
        }),
    messaging: restoreMessagingState(data.messaging),
    coordination: restoreCoordinationState(data.coordination),
    sharedMemory: restoreSharedMemoryState(data.sharedMemory),
    dialogue: restoreDialogueState(data.dialogue),
    eventOutbox: [...data.eventOutbox],
    maxLifecycleEvents: data.maxLifecycleEvents,
    lastTick: data.lastTick,
  }
}

/**
 * Verify unverified shared information received by `observerId` strictly
 * against a direct `'sight'` observation, updating directional reliability,
 * relationships, interaction memory, and optionally emitting grounded speech.
 */
export function verifySocialInformation(
  state: SocialRuntimeState,
  observerId: AgentId,
  observation: InformationVerificationInput['observation'],
  currentTick: number,
  options?: {
    readonly positionTolerance?: number | undefined
    readonly emitDialogue?: boolean | undefined
    readonly speakerPosition?: Point | undefined
  },
): VerifyInformationResult & { readonly dialogueEvents: readonly DialogueEvent[] } {
  const result = verifyInformationWithObservation(
    state.informationExchange,
    state.reliability,
    state.relationships,
    state.interactionMemory,
    {
      observerId,
      observation,
      currentTick,
      positionTolerance: options?.positionTolerance,
    },
  )
  const dialogueEvents: DialogueEvent[] = []
  if (result.accepted && options?.emitDialogue && options.speakerPosition) {
    for (const outcome of result.outcomes) {
      const event = emitGroundedDialogue(
        state.dialogue,
        {
          kind: outcome.outcome === 'verified' ? 'informationVerified' : 'informationContradicted',
          tick: currentTick,
          speakerId: observerId,
          recipientId: outcome.claim.directFrom,
          claim: outcome.claim,
          reliabilityAfter: outcome.directReliabilityAfter,
        },
        options.speakerPosition,
      )
      emitLifecycleEvent(state, { type: 'dialogueEmitted', tick: currentTick, dialogue: event })
      dialogueEvents.push(event)
    }
  }
  return { ...result, dialogueEvents }
}

export function getSocialRelationshipProfile(
  state: SocialRuntimeState,
  from: AgentId,
  to: AgentId,
): ExtendedRelationshipProfile {
  return getExtendedRelationshipProfile(state.relationships, state.reliability, from, to, {
    cooperationAllowed: state.coordination.config.cooperationAllowed,
  })
}
