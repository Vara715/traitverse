import type { AgentId, DecisionRecord, ObjectId, WorldObject } from '@traitverse/schema/index'
import type { BeliefState } from '../memory/beliefs/types'
import { createBeliefState, integratePerception } from '../memory/beliefs/index'
import type { AuthoritativeWorldState, SensorConfig } from '../perception/index'
import { defaultSensorConfig, perceiveWorld } from '../perception/index'
import type { Point } from '../physics/movement'
import type { DecisionEvidence } from '../decision/evidence'
import { defineAction } from '../actions/registry'
import {
  SOCIAL_ACTION_IDS,
  buildSocialBeliefInputs,
  createSocialActionDefinitions,
  createSocialActionRegistry,
  createSocialDecisionHook,
  defineSocialAction,
  evaluateSocialActionCandidates,
  executeSocialAction,
} from '../actions/social/index'
import {
  buildCluePayloadFromBelief,
  createSharedMemoryState,
  ensureSharedScope,
  getBeliefInputsForAgent,
  getClueProvenanceForAgent,
  getSharedBeliefs,
  integrateClueIntoBeliefs,
} from '../memory/shared/index'
import type { ClueDeliveryLike } from '../memory/shared/index'
import {
  acceptAllianceProposal,
  advanceMessages,
  applyRelationshipOutcome,
  computeEffectiveCooperationPropensity,
  createMessagingState,
  createProposalRecord,
  createRelationshipState,
  createSocialRuntime,
  decayRelationships,
  defaultMessagingConfig,
  departAlliance,
  drainDialogueEvents,
  emitDialogueEvent,
  evaluateAllianceProposal,
  getActiveDialogueBubbles,
  getActiveAlliancesForAgent,
  getActiveCommitmentsForAgent,
  getInbox,
  getMessageCooldownStatus,
  getRelationshipSnapshot,
  getReplanSignals,
  proposeAlliance,
  refuseAllianceProposal,
  restoreMessagingState,
  restoreSocialRuntime,
  sendMessage,
  sendSocialMessage,
  serializeMessagingState,
  serializeSocialRuntime,
  stepSocialRuntime,
  updateDirectionalRelationship,
  validateDialogueEvent,
} from './index'
import type { MessageWorldView, SocialRuntimeState } from './index'

const testRunner = 'vitest'
const { describe, expect, it } = await import(testRunner)

const adaId: AgentId = 'agent:ada'
const solId: AgentId = 'agent:sol'
const eveId: AgentId = 'agent:eve'
const crateSubject: ObjectId = 'object:crate'

function makeObj(id: string, kind: WorldObject['kind'], x: number, y: number): WorldObject {
  return { id, kind, position: { x, y }, width: 1, height: 1, active: true, actionIds: [] }
}

function sensorConfig(): SensorConfig {
  return {
    ...defaultSensorConfig(0.5),
    range: 20,
    fovRadians: Math.PI * 2,
    minSightConfidence: 1,
    maxSightConfidence: 1,
    rayCount: 48,
  }
}

function perceiveBelief(agentId: AgentId, world: AuthoritativeWorldState, tick: number): BeliefState {
  const belief = createBeliefState(agentId, world.width, world.height, { cellSize: 1 })
  const actor = world.agents.find(a => a.id === agentId)
  if (actor) {
    const frame = perceiveWorld(
      { id: actor.id, position: actor.position, radius: actor.radius, heading: 0 },
      world,
      tick,
      sensorConfig(),
    )
    integratePerception(belief, frame, actor.radius)
  }
  return belief
}

function clueWorld(): AuthoritativeWorldState {
  return {
    width: 32,
    height: 16,
    objects: [makeObj('crate', 'resource', 10, 8)],
    agents: [
      { id: adaId, position: { x: 4, y: 8 }, radius: 0.5 },
      { id: solId, position: { x: 6, y: 8 }, radius: 0.5 },
    ],
  }
}

function makeView(
  entries: readonly (readonly [AgentId, Point])[],
  options?: {
    readonly active?: readonly AgentId[]
    readonly los?: (from: Point, to: Point) => boolean
  },
): MessageWorldView {
  const positions = new Map<AgentId, Point>(entries.map(([id, pos]) => [id, { x: pos.x, y: pos.y }]))
  const activeAgents = new Set<AgentId>(options?.active ?? entries.map(([id]) => id))
  return {
    positions,
    activeAgents,
    ...(options?.los ? { isLineOfSightClear: options.los } : {}),
  }
}

function twoAgentView(a: Point = { x: 1, y: 1 }, b: Point = { x: 4, y: 1 }): MessageWorldView {
  return makeView([
    [adaId, a],
    [solId, b],
  ])
}

describe('directional social relationships', () => {
  it('bounds directional updates, decays toward baseline, and can disable cooperation', () => {
    const state = createRelationshipState({
      maxStepDelta: 0.1,
      trustHalfLifeTicks: 100,
      decayMode: 'exponential',
    })
    const result = updateDirectionalRelationship(state, adaId, solId, { trust: 1 }, 0, 'test')
    expect(result.clamped).toBe(true)
    expect(result.appliedDeltas.trust).toBeCloseTo(0.1, 9)
    expect(result.relationship.trust).toBeCloseTo(0.6, 9)
    expect(result.relationship.interactionCount).toBe(1)

    const reverse = getRelationshipSnapshot(state, solId, adaId)
    expect(reverse.trust).toBeCloseTo(0.5, 9)
    expect(reverse.history).toHaveLength(0)

    decayRelationships(state, 100)
    const decayed = getRelationshipSnapshot(state, adaId, solId)
    expect(decayed.trust).toBeCloseTo(0.55, 9)

    applyRelationshipOutcome(state, adaId, solId, 'commitmentFulfilled', 120)
    const fulfilled = getRelationshipSnapshot(state, adaId, solId)
    expect(fulfilled.keptCommitments).toBe(1)
    expect(fulfilled.history.some(h => h.reason === 'commitmentFulfilled')).toBe(true)

    expect(computeEffectiveCooperationPropensity(decayed, { cooperationAllowed: false })).toBe(0)
    const enabled = computeEffectiveCooperationPropensity(decayed, { cooperationAllowed: true })
    expect(enabled).toBeGreaterThanOrEqual(0)
    expect(enabled).toBeLessThanOrEqual(1)
  })
})

describe('typed messaging delivery, provenance, and timeouts', () => {
  it('merges per-type cooldown overrides and preserves pair cooldown defaults', () => {
    const config = defaultMessagingConfig({ pairCooldownTicks: 10 })
    expect(config.perTypeCooldownTicks.acknowledgment).toBe(0)
    expect(config.perTypeCooldownTicks.allianceProposal).toBe(18)
    expect(config.perTypeCooldownTicks.request).toBeUndefined()
    expect(config.perTypeCooldownTicks.offer).toBeUndefined()
    expect(config.perTypeCooldownTicks.clue).toBeUndefined()

    const state = createMessagingState(null, { pairCooldownTicks: 10, globalCooldownTicks: 0 })
    const view = twoAgentView()
    const sent = sendMessage(state, { type: 'request', from: adaId, to: solId, requestKind: 'helpSwitch' }, 0, view)
    expect(sent.ok).toBe(true)
    const cd = getMessageCooldownStatus(state, adaId, solId, 'request', 0)
    expect(cd.blocked).toBe(true)
    expect(cd.reason).toBe('pairType')
    expect(cd.readyAtTick).toBe(10)
  })

  it('enforces range, LOS, cooldown, and delivery-time constraints with provenance', () => {
    const state = createMessagingState(null, {
      maxRange: 5,
      requireLineOfSight: true,
      deliveryLatencyTicks: 2,
      globalCooldownTicks: 0,
      pairCooldownTicks: 4,
    })
    const inRange = makeView(
      [
        [adaId, { x: 1, y: 1 }],
        [solId, { x: 4, y: 1 }],
        [eveId, { x: 10, y: 1 }],
      ],
      { los: () => false },
    )
    const occluded = sendMessage(state, { type: 'request', from: adaId, to: solId, requestKind: 'helpSwitch' }, 0, inRange)
    expect(occluded.ok).toBe(false)
    expect(occluded.ok ? '' : occluded.reason).toBe('occluded')
    expect(occluded.ok ? null : occluded.provenance.lineOfSightClear).toBe(false)

    const open = makeView([
      [adaId, { x: 1, y: 1 }],
      [solId, { x: 4, y: 1 }],
      [eveId, { x: 10, y: 1 }],
    ])
    const far = sendMessage(state, { type: 'request', from: adaId, to: eveId, requestKind: 'shareClue' }, 0, open)
    expect(far.ok).toBe(false)
    expect(far.ok ? '' : far.reason).toBe('outOfRange')

    const sent = sendMessage(state, { type: 'request', from: adaId, to: solId, requestKind: 'helpSwitch' }, 0, open)
    expect(sent.ok).toBe(true)
    if (!sent.ok) return
    expect(sent.deliveredImmediately).toBe(false)
    expect(sent.message.provenance.status).toBe('pending')
    expect(sent.message.provenance.latencyTicks).toBe(2)
    expect(sent.message.provenance.maxRange).toBe(5)
    expect(getInbox(state, solId, 1)).toHaveLength(0)

    const cooldown = sendMessage(state, { type: 'request', from: adaId, to: solId, requestKind: 'shareClue' }, 0, open)
    expect(cooldown.ok).toBe(false)
    expect(cooldown.ok ? '' : cooldown.reason).toBe('cooldown')

    const before = advanceMessages(state, 1, open)
    expect(before.delivered).toHaveLength(0)
    expect(state.inTransit).toHaveLength(1)

    const arrived = advanceMessages(state, 2, open)
    expect(arrived.delivered).toHaveLength(1)
    expect(arrived.delivered[0]!.provenance.status).toBe('delivered')
    expect(arrived.delivered[0]!.provenance.deliveredTick).toBe(2)
    expect(state.history[0]!.provenance.status).toBe('delivered')
    expect(getInbox(state, solId, 2)).toHaveLength(1)

    const lateState = createMessagingState(null, {
      maxRange: 5,
      deliveryLatencyTicks: 2,
      globalCooldownTicks: 0,
      pairCooldownTicks: 0,
    })
    const lateSent = sendMessage(lateState, { type: 'offer', from: adaId, to: solId, offerKind: 'escort' }, 0, open)
    expect(lateSent.ok).toBe(true)
    const moved = makeView([
      [adaId, { x: 1, y: 1 }],
      [solId, { x: 20, y: 1 }],
    ])
    const lost = advanceMessages(lateState, 2, moved)
    expect(lost.delivered).toHaveLength(0)
    expect(lost.rejected).toHaveLength(1)
    expect(lost.rejected[0]!.provenance.status).toBe('rejected')
    expect(lost.rejected[0]!.provenance.rejectionReason).toBe('recipientLostRange')
    expect(getInbox(lateState, solId, 2)).toHaveLength(0)
    expect(lateState.rejectedHistory).toHaveLength(1)
  })

  it('tracks acknowledgments, expires unanswered requests, and validates reply targets', () => {
    const state = createMessagingState(null, {
      defaultTtlTicks: 3,
      globalCooldownTicks: 0,
      pairCooldownTicks: 0,
    })
    const view = twoAgentView()
    const request = sendMessage(state, { type: 'request', from: adaId, to: solId, requestKind: 'helpSwitch' }, 0, view)
    expect(request.ok).toBe(true)
    if (!request.ok) return
    expect(state.pendingTrackers.get(request.message.id)?.status).toBe('pending')

    const badAck = sendMessage(
      state,
      { type: 'acknowledgment', from: adaId, to: solId, inReplyTo: request.message.id, status: 'received' },
      1,
      view,
    )
    expect(badAck.ok).toBe(false)
    expect(badAck.ok ? '' : badAck.reason).toBe('invalidReplyTarget')

    const ack = sendMessage(
      state,
      { type: 'acknowledgment', from: solId, to: adaId, inReplyTo: request.message.id, status: 'accepted' },
      1,
      view,
    )
    expect(ack.ok).toBe(true)
    expect(state.pendingTrackers.get(request.message.id)?.status).toBe('acknowledged')

    const second = sendMessage(state, { type: 'offer', from: adaId, to: solId, offerKind: 'escort' }, 1, view)
    expect(second.ok).toBe(true)
    if (!second.ok) return
    const noExpiryYet = advanceMessages(state, 2, view)
    expect(noExpiryYet.expiredTrackers).toHaveLength(0)
    const expired = advanceMessages(state, 4, view)
    expect(expired.expiredTrackers).toHaveLength(1)
    expect(expired.expiredTrackers[0]!.messageId).toBe(second.message.id)
    expect(expired.expired.some(e => e.messageId === second.message.id)).toBe(true)
    expect(state.pendingTrackers.has(second.message.id)).toBe(false)

    const roundtrip = restoreMessagingState(serializeMessagingState(state))
    expect(serializeMessagingState(roundtrip)).toEqual(serializeMessagingState(state))
  })
})

describe('clue belief integration and shared memory', () => {
  it('creates sourced beliefs, provenance, hop limits, and scoped shared memory', () => {
    const senderBelief = perceiveBelief(adaId, clueWorld(), 0)
    const recipientBelief = createBeliefState(solId, 32, 16, { cellSize: 1 })
    const clue = buildCluePayloadFromBelief(senderBelief, crateSubject, 2, { maxClueHops: 2 })
    expect(clue).not.toBeNull()
    if (!clue) return
    expect(clue.source).toBe('sight')
    expect(clue.originAgentId).toBe(adaId)
    expect(clue.hops).toBe(0)
    expect(clue.object?.id).toBe('crate')

    const agentClue = buildCluePayloadFromBelief(senderBelief, solId, 2, { maxClueHops: 2 })
    expect(agentClue?.source).toBe('sight')
    expect(agentClue?.originAgentId).toBe(adaId)

    const shared = createSharedMemoryState({ maxClueAgeTicks: 10 })
    ensureSharedScope(shared, 'ally:test', [adaId, solId], 2)
    const delivery: ClueDeliveryLike = {
      id: 'msg:test:1',
      from: adaId,
      to: solId,
      sentTick: 2,
      deliveredTick: 2,
      distanceAtSend: 3,
      clue,
    }
    const outcome = integrateClueIntoBeliefs(recipientBelief, delivery, 2, defaultSensorConfig(0.5), {
      trustFactor: 0.8,
      sharedMemory: shared,
      scopeId: 'ally:test',
    })
    expect(outcome.integrated).toBe(true)
    expect(outcome.provenance.applied).toBe(true)
    expect(outcome.provenance.scaledConfidence).toBeCloseTo(0.8, 9)
    expect(outcome.provenance.rejectionReason).toBeNull()
    const integratedBelief = recipientBelief.objects.get(crateSubject)
    expect(integratedBelief).toBeDefined()
    expect(integratedBelief!.observation.source).toEqual({ type: 'report', from: adaId })
    expect(integratedBelief!.confidence).toBeGreaterThan(0)

    expect(getSharedBeliefs(shared, 'ally:test', solId, 2)).toHaveLength(1)
    expect(getSharedBeliefs(shared, 'ally:test', eveId, 2)).toHaveLength(0)
    expect(getClueProvenanceForAgent(shared, solId)).toHaveLength(1)
    expect(getBeliefInputsForAgent(shared, eveId, 2).sharedBeliefs).toHaveLength(0)

    const duplicate = integrateClueIntoBeliefs(recipientBelief, delivery, 2, defaultSensorConfig(0.5), {
      trustFactor: 0.8,
    })
    expect(duplicate.integrated).toBe(false)
    expect(duplicate.rejectionReason).toBe('beliefRejected')

    const relay = buildCluePayloadFromBelief(recipientBelief, crateSubject, 3, {
      priorProvenance: outcome.provenance,
      maxClueHops: 2,
    })
    expect(relay?.source).toBe('report')
    expect(relay?.originAgentId).toBe(adaId)
    expect(relay?.hops).toBe(1)
    const relayFallback = buildCluePayloadFromBelief(recipientBelief, crateSubject, 3, { maxClueHops: 2 })
    expect(relayFallback?.originAgentId).toBe(adaId)
    expect(relayFallback?.hops).toBe(1)
    const tooManyHops = buildCluePayloadFromBelief(recipientBelief, crateSubject, 3, {
      priorProvenance: { ...outcome.provenance, hops: 2 },
      maxClueHops: 2,
    })
    expect(tooManyHops).toBeNull()

    const staleRecipient = createBeliefState(solId, 32, 16, { cellSize: 1 })
    const stale = integrateClueIntoBeliefs(staleRecipient, delivery, 20, defaultSensorConfig(0.5), {
      trustFactor: 0.8,
      sharedMemory: shared,
    })
    expect(stale.integrated).toBe(false)
    expect(stale.rejectionReason).toBe('staleClue')
    expect(getClueProvenanceForAgent(shared, solId)).toHaveLength(2)

    const selfSent = integrateClueIntoBeliefs(recipientBelief, { ...delivery, from: solId }, 2, defaultSensorConfig(0.5))
    expect(selfSent.rejectionReason).toBe('selfSender')
  })
})

describe('coordination proposals, alliances, and synchronized positions', () => {
  it('evaluates, accepts, fulfills commitments, and records relationship updates', () => {
    const runtime = createSocialRuntime({
      messaging: { globalCooldownTicks: 0, pairCooldownTicks: 0 },
      coordination: { defaultProposalTtlTicks: 20, defaultCommitmentTtlTicks: 20 },
    })
    runtime.agents.add(adaId)
    runtime.agents.add(solId)
    const view = twoAgentView()
    const spec = {
      targetPositions: { [adaId]: { x: 2, y: 2 }, [solId]: { x: 3, y: 2 } },
      toleranceRadius: 0.5,
      windowStartTick: 2,
      expiresAtTick: 20,
      requiredHoldTicks: 1,
      label: 'pair-up',
    } as const
    const proposed = proposeAlliance(
      runtime,
      { proposerId: adaId, recipientId: solId, scope: 'syncPosition', commitmentSpec: spec },
      0,
      view,
    )
    expect(proposed.ok).toBe(true)
    if (!proposed.ok) return
    expect(proposed.proposal.status).toBe('pending')
    expect(proposed.dialogue.speechKind).toBe('proposal')

    const evaluation = evaluateAllianceProposal(runtime, proposed.proposal.id, solId, {
      tick: 1,
      energy: 1,
      hasConflictingCommitment: false,
      independentGain: 0.2,
    })
    expect(evaluation?.decision).toBe('accept')

    const accepted = acceptAllianceProposal(runtime, proposed.proposal.id, solId, 1, view)
    expect(accepted.ok).toBe(true)
    if (!accepted.ok) return
    expect(accepted.alliance.memberIds).toEqual([adaId, solId])
    expect(accepted.commitment?.status).toBe('active')
    expect(accepted.acknowledgmentDelivered).toBe(true)
    expect(accepted.message?.type).toBe('acknowledgment')
    expect(accepted.dialogue?.speechKind).toBe('accept')
    expect(getActiveAlliancesForAgent(runtime.coordination, adaId)).toHaveLength(1)
    expect(getActiveCommitmentsForAgent(runtime.coordination, solId)).toHaveLength(1)
    expect(runtime.sharedMemory.scopes.size).toBe(1)

    const arrivedView = twoAgentView({ x: 2, y: 2 }, { x: 3, y: 2 })
    const stepped = stepSocialRuntime(runtime, 2, arrivedView)
    expect(stepped.fulfilledCommitments).toHaveLength(1)
    expect(stepped.fulfilledCommitments[0]!.status).toBe('fulfilled')
    expect(getActiveCommitmentsForAgent(runtime.coordination, adaId)).toHaveLength(0)
    expect(getRelationshipSnapshot(runtime.relationships, adaId, solId).keptCommitments).toBe(1)
    expect(stepped.dialogueEvents.some(d => d.speechKind === 'syncReady')).toBe(true)
    expect(stepped.dialogueEvents.some(d => d.speechKind === 'syncComplete')).toBe(true)
    expect(runtime.sharedMemory.scopes.get(accepted.alliance.scopeId)?.notes.size).toBe(0)
  })

  it('expires unanswered proposals and commitments with replan signals', () => {
    const runtime = createSocialRuntime({
      messaging: { globalCooldownTicks: 0, pairCooldownTicks: 0 },
      coordination: { defaultProposalTtlTicks: 5, defaultCommitmentTtlTicks: 5 },
    })
    runtime.agents.add(adaId)
    runtime.agents.add(solId)
    const view = twoAgentView()
    const proposed = proposeAlliance(
      runtime,
      { proposerId: adaId, recipientId: solId, scope: 'temporary', ttlTicks: 5 },
      0,
      view,
    )
    expect(proposed.ok).toBe(true)
    if (!proposed.ok) return

    const stepped = stepSocialRuntime(runtime, 5, view)
    expect(stepped.expiredProposals).toHaveLength(1)
    expect(runtime.coordination.proposals.get(proposed.proposal.id)?.status).toBe('expired')
    expect(getReplanSignals(runtime.coordination, adaId).some(s => s.cause === 'proposalExpired')).toBe(true)
    expect(getReplanSignals(runtime.coordination, solId).some(s => s.cause === 'proposalExpired')).toBe(true)
    expect(stepped.dialogueEvents.some(d => d.speechKind === 'expired')).toBe(true)
    expect(getRelationshipSnapshot(runtime.relationships, adaId, solId).trust).toBeLessThan(0.5)

    const refusedProposal = proposeAlliance(
      runtime,
      { proposerId: adaId, recipientId: solId, scope: 'temporary', ttlTicks: 5 },
      20,
      view,
    )
    expect(refusedProposal.ok).toBe(true)
    if (!refusedProposal.ok) return
    const refused = refuseAllianceProposal(runtime, refusedProposal.proposal.id, solId, 21, view, { reason: 'no thanks' })
    expect(refused.ok).toBe(true)
    if (!refused.ok) return
    expect(refused.proposal.status).toBe('refused')
    expect(refused.acknowledgmentSent).toBe(true)
    expect(refused.dialogue?.speechKind).toBe('refuse')
    expect(getReplanSignals(runtime.coordination, adaId).some(s => s.cause === 'proposalRefused')).toBe(true)

    const lateProposal = proposeAlliance(
      runtime,
      { proposerId: adaId, recipientId: solId, scope: 'temporary', ttlTicks: 2 },
      40,
      view,
    )
    expect(lateProposal.ok).toBe(true)
    if (!lateProposal.ok) return
    const lateRefuse = refuseAllianceProposal(runtime, lateProposal.proposal.id, solId, 42, view)
    expect(lateRefuse.ok).toBe(false)
    expect(lateRefuse.ok ? '' : lateRefuse.reason).toBe('proposalExpired')
    expect(runtime.coordination.proposals.get(lateProposal.proposal.id)?.status).toBe('expired')
    expect(getReplanSignals(runtime.coordination, adaId).some(s => s.cause === 'proposalExpired')).toBe(true)
  })

  it('disables alliance proposals when cooperation is disallowed and expires sync commitments', () => {
    const disabled = createSocialRuntime({ coordination: { cooperationAllowed: false } })
    disabled.agents.add(adaId)
    disabled.agents.add(solId)
    const view = twoAgentView()
    const blocked = proposeAlliance(
      disabled,
      { proposerId: adaId, recipientId: solId, scope: 'temporary' },
      0,
      view,
    )
    expect(blocked.ok).toBe(false)
    expect(blocked.ok ? '' : blocked.reason).toBe('cooperationDisabled')
    const manual = createProposalRecord(disabled.coordination, {
      messageId: null,
      proposerId: adaId,
      recipientId: solId,
      scope: 'temporary',
      createdTick: 0,
      expiresAtTick: 10,
    })
    const evalDisabled = evaluateAllianceProposal(disabled, manual.id, solId, {
      tick: 1,
      energy: 1,
      hasConflictingCommitment: false,
      independentGain: 0.1,
    })
    expect(evalDisabled?.decision).toBe('refuse')
    expect(evalDisabled?.reasons).toContain('cooperationDisabled')
    const acceptDisabled = acceptAllianceProposal(disabled, manual.id, solId, 1, view)
    expect(acceptDisabled.ok).toBe(false)
    expect(acceptDisabled.ok ? '' : acceptDisabled.reason).toBe('cooperationDisabled')

    const runtime = createSocialRuntime({
      messaging: { globalCooldownTicks: 0, pairCooldownTicks: 0 },
      coordination: { defaultProposalTtlTicks: 20, defaultCommitmentTtlTicks: 20 },
    })
    runtime.agents.add(adaId)
    runtime.agents.add(solId)
    const proposed = proposeAlliance(
      runtime,
      {
        proposerId: adaId,
        recipientId: solId,
        scope: 'syncPosition',
        ttlTicks: 20,
        commitmentSpec: {
          targetPositions: { [adaId]: { x: 2, y: 2 }, [solId]: { x: 3, y: 2 } },
          toleranceRadius: 0.5,
          windowStartTick: 2,
          expiresAtTick: 5,
          requiredHoldTicks: 2,
        },
      },
      0,
      view,
    )
    expect(proposed.ok).toBe(true)
    if (!proposed.ok) return
    const accepted = acceptAllianceProposal(runtime, proposed.proposal.id, solId, 1, view)
    expect(accepted.ok).toBe(true)
    const stepped = stepSocialRuntime(runtime, 5, twoAgentView({ x: 2, y: 2 }, { x: 3, y: 2 }))
    expect(stepped.expiredCommitments).toHaveLength(1)
    expect(getReplanSignals(runtime.coordination, adaId).some(s => s.cause === 'commitmentExpired')).toBe(true)
    expect(getReplanSignals(runtime.coordination, solId).some(s => s.cause === 'commitmentExpired')).toBe(true)
  })

  it('departing an alliance breaks linked commitments and signals replanning', () => {
    const runtime = createSocialRuntime({
      messaging: { globalCooldownTicks: 0, pairCooldownTicks: 0 },
      coordination: { defaultProposalTtlTicks: 30, defaultCommitmentTtlTicks: 30 },
    })
    runtime.agents.add(adaId)
    runtime.agents.add(solId)
    const view = twoAgentView()
    const proposed = proposeAlliance(
      runtime,
      {
        proposerId: adaId,
        recipientId: solId,
        scope: 'syncPosition',
        ttlTicks: 30,
        commitmentSpec: {
          targetPositions: { [adaId]: { x: 2, y: 2 }, [solId]: { x: 3, y: 2 } },
          toleranceRadius: 0.5,
          windowStartTick: 2,
          expiresAtTick: 30,
          requiredHoldTicks: 2,
        },
      },
      0,
      view,
    )
    expect(proposed.ok).toBe(true)
    if (!proposed.ok) return
    const accepted = acceptAllianceProposal(runtime, proposed.proposal.id, solId, 1, view)
    expect(accepted.ok).toBe(true)
    if (!accepted.ok) return

    const departed = departAlliance(runtime, accepted.alliance.id, solId, 2, view, { reason: 'leaving' })
    expect(departed.ok).toBe(true)
    if (!departed.ok) return
    expect(departed.alliance.memberIds).toEqual([adaId])
    expect(departed.alliance.status).toBe('departed')
    expect(departed.brokenCommitments).toHaveLength(1)
    expect(departed.brokenCommitments[0]!.brokenBy).toBe(solId)
    expect(getReplanSignals(runtime.coordination, adaId).some(s => s.cause === 'commitmentBroken')).toBe(true)
    expect(getReplanSignals(runtime.coordination, adaId).some(s => s.cause === 'allianceDeparted')).toBe(true)
    expect(getRelationshipSnapshot(runtime.relationships, adaId, solId).brokenCommitments).toBe(1)
    expect(runtime.sharedMemory.scopes.get(accepted.alliance.scopeId)?.memberIds.has(solId)).toBe(false)
  })
})

describe('dialogue events and runtime stepping', () => {
  it('emits only for accepted sends, prunes bubbles, and filters step events by sequence', () => {
    const runtime = createSocialRuntime({
      messaging: { globalCooldownTicks: 0, pairCooldownTicks: 0, defaultTtlTicks: 2 },
      dialogue: { maxHistorySize: 2, defaultDisplayDurationTicks: 5, maxBufferSize: 8 },
    })
    const view = twoAgentView()
    const rejected = sendSocialMessage(
      runtime,
      { type: 'request', from: adaId, to: solId, requestKind: 'helpSwitch' },
      0,
      makeView([]),
    )
    expect(rejected.result.ok).toBe(false)
    expect(rejected.dialogue).toBeNull()
    expect(runtime.dialogue.history).toHaveLength(0)

    const sent = sendSocialMessage(
      runtime,
      { type: 'request', from: adaId, to: solId, requestKind: 'helpSwitch', note: 'please' },
      0,
      view,
    )
    expect(sent.result.ok).toBe(true)
    expect(sent.dialogue?.speechKind).toBe('request')
    expect(sent.dialogue?.provenance.messageId).toBe(sent.result.ok ? sent.result.message.id : null)

    emitDialogueEvent(runtime.dialogue, {
      tick: 1,
      speakerId: adaId,
      recipientId: solId,
      position: { x: 1, y: 1 },
      speechKind: 'acknowledge',
    })
    const newest = emitDialogueEvent(runtime.dialogue, {
      tick: 1,
      speakerId: solId,
      recipientId: adaId,
      position: { x: 4, y: 1 },
      speechKind: 'acknowledge',
    })
    expect(runtime.dialogue.history).toHaveLength(2)
    expect(runtime.dialogue.history[1]!.id).toBe(newest.id)
    expect(getActiveDialogueBubbles(runtime, 2)).toHaveLength(2)
    expect(getActiveDialogueBubbles(runtime, 6)).toHaveLength(0)
    expect(validateDialogueEvent(newest).ok).toBe(true)
    expect(validateDialogueEvent({ ...newest, text: ' ' }).ok).toBe(false)

    const stepped = stepSocialRuntime(runtime, 2, view)
    expect(stepped.dialogueEvents).toHaveLength(1)
    expect(stepped.dialogueEvents[0]!.sequence).toBe(4)
    expect(stepped.dialogueEvents[0]!.speechKind).toBe('expired')
    expect(runtime.dialogue.history).toHaveLength(2)

    const drained = drainDialogueEvents(runtime)
    expect(drained.length).toBeGreaterThan(0)
    expect(drainDialogueEvents(runtime)).toHaveLength(0)
  })

  it('integrates delivered clues during runtime steps using default sensor config', () => {
    const runtime = createSocialRuntime({
      messaging: {
        globalCooldownTicks: 0,
        pairCooldownTicks: 0,
        deliveryLatencyTicks: 1,
        defaultTtlTicks: 10,
      },
    })
    const senderBelief = perceiveBelief(adaId, clueWorld(), 0)
    const recipientBelief = createBeliefState(solId, 32, 16, { cellSize: 1 })
    const clue = buildCluePayloadFromBelief(senderBelief, crateSubject, 0, { maxClueHops: 2 })
    expect(clue).not.toBeNull()
    if (!clue) return
    const view = twoAgentView({ x: 4, y: 8 }, { x: 6, y: 8 })
    const sent = sendSocialMessage(
      runtime,
      { type: 'clue', from: adaId, to: solId, clue },
      0,
      view,
      { beliefStates: new Map([[solId, recipientBelief]]) },
    )
    expect(sent.result.ok).toBe(true)
    expect(recipientBelief.objects.has(crateSubject)).toBe(false)

    const stepped = stepSocialRuntime(runtime, 1, view, {
      beliefStates: new Map([[solId, recipientBelief]]),
    })
    expect(stepped.deliveredMessages).toHaveLength(1)
    expect(stepped.integratedClues).toHaveLength(1)
    expect(stepped.integratedClues[0]!.integrated).toBe(true)
    expect(recipientBelief.objects.get(crateSubject)?.observation.source).toEqual({ type: 'report', from: adaId })
  })
})

describe('social actions, candidate selection, and decision hook', () => {
  it('registers social primitives alongside base actions and exposes belief inputs', () => {
    const { registry, socialEntries } = createSocialActionRegistry([defineAction('wait').definition])
    expect(socialEntries.size).toBe(10)
    expect(registry).toHaveLength(12)
    expect(registry.some(r => r.definition.id === 'replan')).toBe(true)
    expect(registry.some(r => r.definition.id === SOCIAL_ACTION_IDS.shareClue)).toBe(true)
    expect(registry.some(r => r.definition.id === SOCIAL_ACTION_IDS.syncPosition && r.kind === 'navigate')).toBe(true)
    expect(createSocialActionDefinitions({ kinds: ['request'] })).toHaveLength(1)

    const custom = defineSocialAction('request', { id: 'custom_request', energyCost: 0.5 })
    expect(custom.definition.id).toBe('custom_request')
    expect(custom.definition.energyCost).toBe(0.5)
    expect(custom.requiresRange).toBe(true)
    expect(custom.requiresTargetAgent).toBe(true)

    const runtime = createSocialRuntime({ messaging: { globalCooldownTicks: 0, pairCooldownTicks: 0 } })
    const senderBelief = perceiveBelief(adaId, clueWorld(), 0)
    const inputs = buildSocialBeliefInputs(runtime, adaId, senderBelief, 1)
    expect(inputs.agentId).toBe(adaId)
    expect(inputs.cooperationAllowed).toBe(true)
    expect(inputs.observations.length).toBeGreaterThan(0)
  })

  it('evaluates cooperation and independent play, executes actions, and gates on cooperation config', () => {
    const senderBelief = perceiveBelief(adaId, clueWorld(), 0)
    const view = makeView([
      [adaId, { x: 4, y: 8 }],
      [solId, { x: 6, y: 8 }],
    ])
    const runtime = createSocialRuntime({ messaging: { globalCooldownTicks: 0, pairCooldownTicks: 6 } })
    const entries = createSocialActionRegistry([defineAction('wait').definition]).socialEntries
    const cooperative = evaluateSocialActionCandidates(
      runtime,
      {
        agentId: adaId,
        tick: 0,
        beliefState: senderBelief,
        worldView: view,
        energy: 1,
        expectedCooperationGain: 0.9,
        expectedCost: 0.05,
        independentPlayUtility: 0.1,
        draw: 0.5,
      },
      entries,
    )
    expect(cooperative.selectedMode).toBe('cooperation')
    expect(cooperative.bestSocialAction).not.toBeNull()
    expect(cooperative.bestSocialAction!.alternative.feasible).toBe(true)
    expect(cooperative.candidates.find(c => c.socialKind === 'shareClue')?.alternative.feasible).toBe(true)

    const independent = evaluateSocialActionCandidates(
      runtime,
      {
        agentId: adaId,
        tick: 0,
        beliefState: senderBelief,
        worldView: view,
        energy: 1,
        expectedCooperationGain: 0.9,
        expectedCost: 0.05,
        independentPlayUtility: 0.99,
        draw: 0.5,
      },
      entries,
    )
    expect(independent.selectedMode).toBe('independent')
    expect(independent.candidates.every(c => !c.recommended)).toBe(true)

    const disabledRuntime = createSocialRuntime({
      messaging: { globalCooldownTicks: 0, pairCooldownTicks: 0 },
      coordination: { cooperationAllowed: false },
    })
    const disabled = evaluateSocialActionCandidates(
      disabledRuntime,
      {
        agentId: adaId,
        tick: 0,
        beliefState: senderBelief,
        worldView: view,
        energy: 1,
        expectedCooperationGain: 0.9,
        expectedCost: 0.05,
        independentPlayUtility: 0.1,
        draw: 0.5,
      },
      entries,
    )
    expect(disabled.selectedMode).toBe('independent')
    expect(disabled.candidates.find(c => c.socialKind === 'proposeAlliance')?.alternative.feasible).toBe(false)

    const executed = executeSocialAction(
      runtime,
      { socialKind: 'request', actorId: adaId, targetAgentId: solId, requestKind: 'helpSwitch' },
      0,
      view,
    )
    expect(executed.status).toBe('applied')
    expect(executed.message?.type).toBe('request')
    expect(executed.dialogue?.speechKind).toBe('request')
    const repeated = executeSocialAction(
      runtime,
      { socialKind: 'request', actorId: adaId, targetAgentId: solId, requestKind: 'helpSwitch' },
      0,
      view,
    )
    expect(repeated.status).toBe('rejected')
    expect(repeated.reason).toBe('cooldown')

    const far = executeSocialAction(
      runtime,
      { socialKind: 'offer', actorId: adaId, targetAgentId: solId, offerKind: 'escort' },
      10,
      makeView([
        [adaId, { x: 1, y: 1 }],
        [solId, { x: 30, y: 1 }],
      ]),
    )
    expect(far.status).toBe('rejected')
    expect(far.reason).toBe('outOfRange')

    const clueRuntime = createSocialRuntime({ messaging: { globalCooldownTicks: 0, pairCooldownTicks: 0 } })
    const recipientBelief = createBeliefState(solId, 32, 16, { cellSize: 1 })
    const shared = executeSocialAction(
      clueRuntime,
      {
        socialKind: 'shareClue',
        actorId: adaId,
        targetAgentId: solId,
        subject: crateSubject,
        senderBeliefs: senderBelief,
        recipientBeliefs: recipientBelief,
        sensorConfig: defaultSensorConfig(0.5),
      },
      0,
      view,
    )
    expect(shared.status).toBe('applied')
    expect(shared.message?.type).toBe('clue')
    expect(shared.dialogue?.speechKind).toBe('clue')
    expect(recipientBelief.objects.get(crateSubject)?.observation.source).toEqual({ type: 'report', from: adaId })

    const waitFactors = {
      progress: 0,
      personality: 0,
      learned: 0,
      social: 0,
      information: 0,
      cost: 0,
      uncertainty: 0,
      repeatedFailure: 0,
      noise: 0,
    }
    const record: DecisionRecord = {
      tick: 0,
      agentId: adaId,
      observations: [],
      selected: 'wait',
      alternatives: [
        { feasible: true, actionId: 'wait', utility: 0.1, factors: waitFactors },
        ...Object.values(SOCIAL_ACTION_IDS).map(actionId => ({
          feasible: true as const,
          actionId,
          utility: 0.1,
          factors: waitFactors,
        })),
      ],
    }
    const evidence: DecisionEvidence = {
      tick: 0,
      agentId: adaId,
      position: { x: 4, y: 8 },
      radius: 0.5,
      stats: { energy: 1, morale: 1, focus: 1, confidence: 1 },
      incumbent: 'wait',
      remainingTicks: 0,
      proposed: null,
      lastFailure: null,
      knownObjects: [],
      options: [],
    }
    const hookRuntime = createSocialRuntime({ messaging: { globalCooldownTicks: 0, pairCooldownTicks: 0 } })
    const hook = createSocialDecisionHook({
      runtime: hookRuntime,
      beliefStates: new Map([[adaId, senderBelief]]),
      getWorldView: () => view,
      socialEntries: entries,
    })
    const chosen = hook(record, evidence)
    expect(chosen).not.toBeNull()
    expect(chosen).not.toBe('wait')

    const blockedHook = createSocialDecisionHook({
      runtime: disabledRuntime,
      beliefStates: new Map([[adaId, senderBelief]]),
      getWorldView: () => view,
      socialEntries: entries,
    })
    expect(blockedHook(record, evidence)).toBe('wait')
  })
})

describe('social runtime serialization', () => {
  it('round-trips plain state and continues stepping after restore', () => {
    const runtime = createSocialRuntime({
      runId: 'run:social',
      messaging: {
        globalCooldownTicks: 0,
        pairCooldownTicks: 0,
        deliveryLatencyTicks: 1,
        defaultTtlTicks: 10,
      },
      coordination: { defaultProposalTtlTicks: 20, defaultCommitmentTtlTicks: 20 },
      dialogue: { maxHistorySize: 16 },
    })
    runtime.agents.add(adaId)
    runtime.agents.add(solId)
    const view = twoAgentView({ x: 2, y: 2 }, { x: 3, y: 2 })
    sendSocialMessage(runtime, { type: 'request', from: adaId, to: solId, requestKind: 'syncPosition' }, 0, view)
    const proposed = proposeAlliance(
      runtime,
      {
        proposerId: adaId,
        recipientId: solId,
        scope: 'syncPosition',
        ttlTicks: 20,
        commitmentSpec: {
          targetPositions: { [adaId]: { x: 2, y: 2 }, [solId]: { x: 3, y: 2 } },
          toleranceRadius: 0.5,
          windowStartTick: 1,
          expiresAtTick: 20,
          requiredHoldTicks: 2,
          label: 'sync',
        },
      },
      0,
      view,
    )
    expect(proposed.ok).toBe(true)
    if (!proposed.ok) return
    const deliveryStep = stepSocialRuntime(runtime, 1, view)
    expect(deliveryStep.deliveredMessages.length).toBeGreaterThanOrEqual(1)
    const accepted = acceptAllianceProposal(runtime, proposed.proposal.id, solId, 1, view)
    expect(accepted.ok).toBe(true)
    const syncStep = stepSocialRuntime(runtime, 2, view)
    expect(syncStep.synchronizedCommitments).toHaveLength(1)
    expect(syncStep.dialogueEvents.some(d => d.speechKind === 'syncReady')).toBe(true)
    expect([...runtime.coordination.commitments.values()][0]?.status).toBe('synchronized')

    const serialized = serializeSocialRuntime(runtime)
    const plain = JSON.parse(JSON.stringify(serialized)) as ReturnType<typeof serializeSocialRuntime>
    const restored = restoreSocialRuntime(plain)
    expect(serializeSocialRuntime(restored)).toEqual(serialized)
    const restoredInbox = getInbox(restored.messaging, solId, 2)
    expect(restoredInbox).toHaveLength(2)
    expect(restoredInbox.some(m => m.type === 'request')).toBe(true)
    expect(restoredInbox.some(m => m.type === 'allianceProposal')).toBe(true)
    expect(restored.sharedMemory.scopes.size).toBeGreaterThan(0)

    const resumed = stepSocialRuntime(restored, 3, view)
    expect(resumed.fulfilledCommitments).toHaveLength(1)
    expect(restored.lastTick).toBe(3)
    expect(drainSocialEvents(restored).length).toBeGreaterThan(0)
  })
})

function drainSocialEvents(state: SocialRuntimeState): unknown[] {
  return state.eventOutbox.splice(0, state.eventOutbox.length)
}
