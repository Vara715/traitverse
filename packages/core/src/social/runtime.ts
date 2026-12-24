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
  const recipientBeliefs = beliefStates?.get(msg.to)
  if (!recipientBeliefs) return null
  const effectiveSensorConfig = sensorConfig ?? defaultSensorConfig()
  const rel = getRelationshipSnapshot(state.relationships, msg.to, msg.from)
  const directTrust = rel.trust
  let trustFactor = directTrust
  if (msg.clue.originAgentId !== msg.from && msg.clue.originAgentId !== msg.to) {
    const originRel = getRelationshipSnapshot(state.relationships, msg.to, msg.clue.originAgentId)
    trustFactor = Math.min(directTrust, 0.5 * directTrust + 0.5 * originRel.trust)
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
  if (outcome.contradictionCount > 0) {
    applyAndRecordRelationship(state, msg.to, msg.from, 'clueContradicted', tick)
  } else if (outcome.integrated) {
    applyAndRecordRelationship(state, msg.to, msg.from, 'clueVerified', tick, 0.5)
  }
  return outcome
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
  const dialogue = emitDialogueForSentMessage(state, msg, tick, worldView)
  let clueOutcome: ClueIntegrationOutcome | null = null

  if (result.deliveredImmediately) {
    emitLifecycleEvent(state, { type: 'messageDelivered', tick, message: msg })
    applyAndRecordRelationship(state, msg.to, msg.from, 'messageDelivered', tick, 0.5)
    if (msg.type === 'clue') {
      clueOutcome = integrateDeliveredClue(state, msg, tick, options?.beliefStates, options?.sensorConfig)
    }
  }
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
  decaySharedMemory(state.sharedMemory, tick)

  const msgStep = advanceMessages(state.messaging, tick, worldView)
  const integratedClues: ClueIntegrationOutcome[] = []

  for (const msg of msgStep.delivered) {
    emitLifecycleEvent(state, { type: 'messageDelivered', tick, message: msg })
    applyAndRecordRelationship(state, msg.to, msg.from, 'messageDelivered', tick, 0.5)
    if (msg.type === 'clue') {
      const outcome = integrateDeliveredClue(state, msg, tick, options?.beliefStates, options?.sensorConfig)
      if (outcome) integratedClues.push(outcome)
    }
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
        if (a !== b) applyAndRecordRelationship(state, a, b, 'commitmentFulfilled', tick)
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
        if (p !== c.brokenBy) applyAndRecordRelationship(state, p, c.brokenBy, 'commitmentBroken', tick)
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
        if (a !== b) applyAndRecordRelationship(state, a, b, 'commitmentExpired', tick)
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
    messaging: restoreMessagingState(data.messaging),
    coordination: restoreCoordinationState(data.coordination),
    sharedMemory: restoreSharedMemoryState(data.sharedMemory),
    dialogue: restoreDialogueState(data.dialogue),
    eventOutbox: [...data.eventOutbox],
    maxLifecycleEvents: data.maxLifecycleEvents,
    lastTick: data.lastTick,
  }
}
