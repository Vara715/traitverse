import { describe, expect, it } from 'vitest'
import type { AgentId, ObjectId, Observation, TraitDefinition } from '../../../packages/schema/src/index'
import { createAgentLearningState, snapshotAgentLearning } from '../../../packages/core/src/learning/index'
import { createBeliefState, integratePerception } from '../../../packages/core/src/memory/beliefs/index'
import { buildCluePayloadFromBelief } from '../../../packages/core/src/memory/shared/index'
import { defaultSensorConfig, perceiveWorld } from '../../../packages/core/src/perception/index'
import { createPersonalityConfig } from '../../../packages/core/src/personality/index'
import {
  acceptNegotiation,
  advanceNegotiations,
  assignAllianceRoles,
  buildRelayedInformation,
  cancelNegotiation,
  createInformationExchangeState,
  createInteractionMemoryState,
  createNegotiationState,
  createPresentationCache,
  createRelationshipState,
  createReliabilityState,
  createSocialRuntime,
  declineNegotiation,
  dissolveManagedAlliance,
  emitGroundedDialogue,
  evaluateNegotiation,
  formatGroundedSpeech,
  getActiveManagedAlliances,
  getExtendedRelationshipProfile,
  getInformationClaimsForAgent,
  getInteractionsForObserver,
  getInteractionsForPair,
  getObservedReliability,
  getOutstandingNegotiations,
  getRelationshipSnapshot,
  getSocialRelationshipProfile,
  ingestSharedInfoIntoLearning,
  ingestVerificationIntoLearning,
  learnFromSocialPerception,
  openNegotiation,
  paraphraseGroundedDialogue,
  recordAssistanceOutcome,
  recordInteraction,
  recordNegotiationOutcomeInLearning,
  recordReceivedInformation,
  recordReliabilityOutcome,
  recordRoleOutcome,
  recordSocialInteractionInLearning,
  registerSocialAgent,
  renegotiateActiveAlliance,
  renegotiateNegotiation,
  restoreSocialRuntime,
  sendSocialMessage,
  serializeSocialRuntime,
  stepSocialRuntime,
  syncAvailableSocialEvidenceToLearning,
  updateDirectionalRelationship,
  validatePresentationParaphrase,
  verifyInformationWithObservation,
  verifySocialInformation,
} from '../../../packages/core/src/social/index'
import { validTaskInput, validTaskOutput } from '../../../packages/ai-providers/src/wire.mjs'

const ada: AgentId = 'agent:ada'
const sol: AgentId = 'agent:sol'
const eve: AgentId = 'agent:eve'
const crate: ObjectId = 'object:crate'
const sw: ObjectId = 'object:switch_a'
const nearby = {
  positions: new Map([[ada, { x: 2, y: 8 }], [sol, { x: 4, y: 8 }], [eve, { x: 6, y: 8 }]]),
  activeAgents: new Set([ada, sol, eve]),
}
const directClue = {
  subject: crate, position: { x: 6, y: 7 }, observedTick: 1, confidence: 0.8,
  source: 'sight', originAgentId: ada, hops: 0,
} as const

function sightObs(
  observerId: AgentId,
  subject: ObjectId | AgentId,
  x: number,
  y: number,
  tick: number,
): Observation & { readonly observerId: AgentId } {
  return { observerId, subject, position: { x, y }, tick, confidence: 1, source: { type: 'sight' } }
}

function makeLearningAgent(id: string) {
  const catalog: readonly TraitDefinition[] = [
    {
      id: 'discipline',
      name: 'Discipline',
      description: 'Structured planning.',
      color: '#0072b2',
      modifiers: [{ dimension: 'planning', value: 0.6 }],
    },
  ]
  const base = createPersonalityConfig({
    template: { id, name: id, color: '#0072b2', traits: [{ traitId: 'discipline', intensity: 0.7 }] },
    catalog,
  })
  return createAgentLearningState(base, 'run:social-v3')
}

describe('v3 social systems', () => {
  it('only acts on delivered assistance messages and binds outcomes to the actual helper', () => {
    const runtime = createSocialRuntime({ messaging: { deliveryLatencyTicks: 2, globalCooldownTicks: 0 } })
    const sent = sendSocialMessage(runtime, { type: 'offer', from: ada, to: sol, offerKind: 'escort' }, 1, nearby)
    if (!sent.result.ok) throw new Error(sent.result.reason)
    const reply = { type: 'acknowledgment', from: sol, to: ada, inReplyTo: sent.result.message.id, status: 'accepted' } as const
    expect(getOutstandingNegotiations(runtime.negotiations)).toHaveLength(0)
    expect(sendSocialMessage(runtime, reply, 2, nearby).result.ok).toBe(false)
    stepSocialRuntime(runtime, 3, nearby)
    const pending = getOutstandingNegotiations(runtime.negotiations, sol)[0]!
    expect(pending.assistanceOffer?.offerKind).toBe('escort')
    expect(sendSocialMessage(runtime, reply, 4, nearby).result.ok).toBe(true)
    expect(runtime.messaging.pendingTrackers.get(reply.inReplyTo)?.status).toBe('pending')
    const dropped = restoreSocialRuntime(serializeSocialRuntime(runtime))
    stepSocialRuntime(dropped, 6, { ...nearby, activeAgents: new Set([ada]) })
    expect(getOutstandingNegotiations(dropped.negotiations, sol)).toHaveLength(1)
    expect(dropped.messaging.pendingTrackers.get(reply.inReplyTo)?.status).toBe('pending')
    stepSocialRuntime(runtime, 6, nearby)
    expect(runtime.negotiations.negotiations.get(pending.id)?.status).toBe('accepted')
    const outcome = { negotiationId: pending.id, observerId: sol, helperId: ada, tick: 7, outcome: 'honored' } as const
    expect(recordAssistanceOutcome(runtime.negotiations, { ...outcome, observerId: ada, helperId: sol }, runtime).ok).toBe(false)
    expect(recordAssistanceOutcome(runtime.negotiations, outcome, runtime).ok).toBe(true)
    expect(getSocialRelationshipProfile(runtime, sol, ada).reliability).toBeGreaterThan(0.5)
    expect(getSocialRelationshipProfile(runtime, ada, sol).reliability).toBe(0.5)
  })

  it('retains provenance without belief stores and rejects invented or cyclic relays before speech', () => {
    const runtime = createSocialRuntime({ messaging: { globalCooldownTicks: 0, pairCooldownTicks: 0 } })
    const first = sendSocialMessage(runtime, { type: 'clue', from: ada, to: sol, clue: directClue }, 1, nearby)
    if (!first.result.ok) throw new Error(first.result.reason)
    const relay = { ...directClue, source: 'report', hops: 1, confidence: 0.3 } as const
    const input = { type: 'clue', from: sol, to: eve, clue: relay, forwardedFromMessageId: first.result.message.id } as const
    expect(sendSocialMessage(runtime, { ...input, clue: { ...relay, subject: sw } }, 2, nearby).dialogue).toBeNull()
    const second = sendSocialMessage(runtime, input, 2, nearby)
    expect(second.dialogue?.text).toContain('ada reported')
    const claim = getInformationClaimsForAgent(runtime.informationExchange, eve)[0]!
    expect(claim.relayChain).toEqual([ada, sol])
    expect(claim.directReliabilityAtReceipt).toBe(0.5)
    expect(sendSocialMessage(runtime, { type: 'clue', from: eve, to: sol, clue: { ...relay, hops: 2 } }, 3, nearby).result.ok).toBe(false)
    expect(getSocialRelationshipProfile(runtime, eve, sol).reliabilitySamples).toBe(0)
  })

  it('rejects missing, invalid, or future evidence and learns only from the recipient’s sensor frame', () => {
    const runtime = createSocialRuntime({ runId: 'run:social-v3' })
    const learning = makeLearningAgent('sol')
    sendSocialMessage(runtime, { type: 'clue', from: ada, to: sol, clue: directClue }, 3, nearby)
    const sight = sightObs(sol, crate, 6, 7, 2)
    const unbound: Observation = { subject: crate, position: sight.position, confidence: 1, tick: 2, source: { type: 'sight' } }
    expect(verifySocialInformation(runtime, sol, unbound, 3).rejectionReason).toBe('wrongObserver')
    expect(verifySocialInformation(runtime, sol, sight, 2).outcomes).toHaveLength(0)
    expect(verifySocialInformation(runtime, sol, { ...sight, confidence: 0 }, 3).accepted).toBe(false)
    expect(verifySocialInformation(runtime, sol, { ...sight, position: { x: NaN, y: 1 } }, 3).accepted).toBe(false)
    const actor = { id: sol, position: { x: 2, y: 8 }, radius: 0.5, heading: 0 }
    const obj = { id: 'crate', kind: 'resource' as const, active: true, position: { x: 6, y: 7 }, width: 1, height: 2, actionIds: [] }
    const frame = perceiveWorld(actor, { width: 32, height: 16, agents: [actor], objects: [obj] }, 4, defaultSensorConfig(0.5))
    expect(() => learnFromSocialPerception(runtime, learning, { ...frame, observerId: eve }, 4)).toThrow()
    expect(() => learnFromSocialPerception(runtime, learning, frame, 3)).toThrow()
    expect(learnFromSocialPerception(runtime, learning, frame, 4).episodesRecorded).toBe(1)
    expect(learnFromSocialPerception(runtime, learning, frame, 4).episodesRecorded).toBe(0)
    expect(learning.memory.entries[0]?.confidence).toBe(frame.observations[0]?.confidence)
    expect(getSocialRelationshipProfile(runtime, sol, ada).reliabilitySamples).toBe(1)
    const claim = getInformationClaimsForAgent(runtime.informationExchange, sol)[0]!
    expect(ingestSharedInfoIntoLearning(learning, claim, { tick: 3 })).toEqual({ skipped: 'futureEvidence' })
    const entry = getInteractionsForPair(runtime.interactionMemory, sol, ada)[0]!
    expect(syncAvailableSocialEvidenceToLearning(learning, { interactions: [entry, entry] }, 5).deduplicatedCount).toBe(1)
  })

  it('distinguishes a same-tick sight conflict from an old belief or a competing report', () => {
    const actor = { id: sol, position: { x: 2, y: 8 }, radius: 0.5, heading: 0 }
    const obj = { id: 'crate', kind: 'resource' as const, active: true, position: { x: 6, y: 7 }, width: 1, height: 2, actionIds: [] }
    for (const source of ['current', 'old', 'report']) {
      const runtime = createSocialRuntime()
      const beliefs = createBeliefState(sol, 32, 16)
      const options = { beliefStates: new Map([[sol, beliefs]]) }
      if (source === 'report') {
        sendSocialMessage(runtime, { type: 'clue', from: eve, to: sol, clue: { ...directClue, object: obj, originAgentId: eve } }, 1, nearby, options)
      } else {
        const frame = perceiveWorld(actor, { width: 32, height: 16, agents: [actor], objects: [obj] }, source === 'current' ? 2 : 1, defaultSensorConfig(0.5))
        integratePerception(beliefs, frame, actor.radius)
      }
      const clue = { ...directClue, observedTick: 2, position: { x: 20, y: 7 } }
      const delivered = sendSocialMessage(runtime, { type: 'clue', from: ada, to: sol, clue }, 2, nearby, options)
      expect(delivered.clueOutcome?.contradictionCount).toBe(1)
      expect(getSocialRelationshipProfile(runtime, sol, ada).reliabilitySamples).toBe(source === 'current' ? 1 : 0)
      const claim = getInformationClaimsForAgent(runtime.informationExchange, sol).find(item => item.directFrom === ada)
      expect(claim?.status).toBe(source === 'current' ? 'contradicted' : 'unverified')
    }
  })

  it('does not silently replace active alliances or revive expired roles through a counteroffer', () => {
    const state = createNegotiationState({ maxAlliances: 1 })
    const input = { kind: 'alliance', initiatorId: ada, targetId: sol, terms: { durationTicks: 4 } } as const
    const first = openNegotiation(state, input, 1)
    if (!first.ok) throw new Error(first.reason)
    const accepted = acceptNegotiation(state, first.negotiation.id, sol, 2)
    if (!accepted.ok || !accepted.alliance) throw new Error('Expected alliance')
    const replacement = openNegotiation(state, { ...input, targetId: eve }, 3)
    if (!replacement.ok) throw new Error(replacement.reason)
    expect(acceptNegotiation(state, replacement.negotiation.id, eve, 3)).toEqual({ ok: false, reason: 'allianceLimitReached' })
    const ren = renegotiateActiveAlliance(state, accepted.alliance.id, sol, { durationTicks: 10 }, 4)
    if (!ren.ok) throw new Error(ren.reason)
    expect(acceptNegotiation(state, ren.negotiation.id, ada, 3).ok).toBe(false)
    expect(acceptNegotiation(state, ren.negotiation.id, ada, 6).ok).toBe(false)
    expect(recordRoleOutcome(state, { allianceId: accepted.alliance.id, observerId: sol, agentId: ada, outcome: 'fulfilled', tick: 6 }, {}).ok).toBe(false)
    expect(getOutstandingNegotiations(state).map(item => item.id)).toEqual([replacement.negotiation.id])
    expect(acceptNegotiation(state, replacement.negotiation.id, eve, 6).ok).toBe(true)
    expect(getActiveManagedAlliances(state)[0]?.memberIds).toEqual([ada, eve])
  })

  it('expires interaction memory on ordinary ticks and retains new evidence at the edge limit', () => {
    const runtime = createSocialRuntime({ interactionMemory: { maxAgeTicks: 2 }, relationships: { maxEdges: 1 }, reliability: { maxEdges: 1 } })
    for (const [counterpart, tick] of [[sol, 1], [eve, 2]] as const) {
      recordInteraction(runtime.interactionMemory, { observerId: ada, counterpartId: counterpart, tick, kind: 'roleFailed', outcome: 'negative' })
      recordReliabilityOutcome(runtime.reliability, { from: ada, to: counterpart, outcome: 'roleFailed', tick })
      updateDirectionalRelationship(runtime.relationships, ada, counterpart, { trust: -0.1 }, tick, 'roleFailed')
    }
    expect(getSocialRelationshipProfile(runtime, ada, eve).trust).toBeLessThan(0.5)
    expect(getSocialRelationshipProfile(runtime, ada, eve).reliability).toBeLessThan(0.5)
    stepSocialRuntime(runtime, 4, nearby)
    expect(getInteractionsForObserver(runtime.interactionMemory, ada).map(entry => entry.tick)).toEqual([2])
    const restored = restoreSocialRuntime(serializeSocialRuntime(runtime))
    stepSocialRuntime(restored, 5, nearby)
    expect(restored.interactionMemory.totalEntries).toBe(0)
  })

  it('falls back on invented prose, contradictory decisions and accessor payloads', async () => {
    const runtime = createSocialRuntime()
    const { dialogue } = sendSocialMessage(runtime, { type: 'request', from: ada, to: sol, requestKind: 'helpSwitch', targetObjectId: sw }, 1, nearby)
    if (!dialogue) throw new Error('Expected request')
    const before = serializeSocialRuntime(runtime)
    for (const response of [{ text: 'Sol accepted the alliance.' }, { text: 'The switch is broken.' }, { text: 'Meet at tick 300' },
      { get text() { throw new Error('Unexpected property access') } }]) {
      const result = await paraphraseGroundedDialogue(dialogue, { runtime, enabled: true, adapter: () => response })
      expect(result.displayText).toBe(dialogue.text)
      expect(result.source).toBe('offline-template')
    }
    expect(serializeSocialRuntime(runtime)).toEqual(before)
  })

  it('tracks asymmetric directional trust, familiarity, respect, rivalry, reliability, and willingness to cooperate', () => {
    const relationships = createRelationshipState({ maxHistoryPerEdge: 8 })
    const reliability = createReliabilityState({ maxHistoryPerEdge: 8 })

    updateDirectionalRelationship(relationships, ada, sol, { trust: 0.2, respect: 0.2, familiarity: 0.15 }, 1, 'cooperated')
    updateDirectionalRelationship(relationships, sol, ada, { trust: -0.2, rivalry: 0.25, familiarity: 0.1 }, 1, 'distrust')
    recordReliabilityOutcome(reliability, { from: ada, to: sol, outcome: 'commitmentFulfilled', tick: 2, evidenceId: 'comm:1' })
    recordReliabilityOutcome(reliability, { from: sol, to: ada, outcome: 'commitmentBroken', tick: 2, evidenceId: 'comm:1' })

    const forward = getExtendedRelationshipProfile(relationships, reliability, ada, sol)
    const backward = getExtendedRelationshipProfile(relationships, reliability, sol, ada)
    expect(forward.trust).toBeGreaterThan(backward.trust)
    expect(forward.respect).toBeGreaterThan(backward.respect)
    expect(forward.rivalry).toBeLessThan(backward.rivalry)
    expect(forward.reliability).toBeGreaterThan(0.5)
    expect(backward.reliability).toBeLessThan(0.5)
    expect(forward.willingnessToCooperate).toBeGreaterThan(backward.willingnessToCooperate)
    expect(getExtendedRelationshipProfile(relationships, reliability, ada, sol, { cooperationAllowed: false }).willingnessToCooperate).toBe(0)
  })

  it('bounds interaction memory, preserves directionality, and keeps high-salience memories', () => {
    const mem = createInteractionMemoryState({ maxEntriesPerPair: 3, maxEntriesPerObserver: 4, maxTotalEntries: 6, evictionPolicy: 'salienceRecency' })
    recordInteraction(mem, { tick: 1, observerId: ada, counterpartId: sol, kind: 'commitmentBroken', outcome: 'negative', salience: 1 })
    for (let t = 2; t <= 8; t += 1) {
      recordInteraction(mem, { tick: t, observerId: ada, counterpartId: sol, kind: 'requestSent', outcome: 'neutral', salience: 0.1 })
    }
    expect(getInteractionsForPair(mem, ada, sol)).toHaveLength(3)
    expect(getInteractionsForPair(mem, ada, sol).some(e => e.kind === 'commitmentBroken')).toBe(true)
    expect(getInteractionsForPair(mem, sol, ada)).toHaveLength(0)
    recordInteraction(mem, { tick: 9, observerId: ada, counterpartId: eve, kind: 'infoVerified', outcome: 'positive' })
    recordInteraction(mem, { tick: 10, observerId: ada, counterpartId: eve, kind: 'offerAccepted', outcome: 'positive' })
    expect(getInteractionsForObserver(mem, ada).length).toBeLessThanOrEqual(4)
  })

  it('retains source provenance and updates reliability solely from direct sight observations', () => {
    const exchange = createInformationExchangeState({ maxHops: 2 })
    const reliability = createReliabilityState()
    const relationships = createRelationshipState()
    const memory = createInteractionMemoryState()

    const hop0 = recordReceivedInformation(exchange, reliability, {
      messageId: 'msg:1:1',
      recipientId: sol,
      directFrom: ada,
      originAgentId: ada,
      hops: 0,
      subject: crate,
      position: { x: 10, y: 10 },
      observedTick: 1,
      receivedTick: 2,
      rawConfidence: 0.9,
    })
    expect(hop0.ok).toBe(true)
    if (!hop0.ok) return
    const relay = buildRelayedInformation(hop0.claim, sol, 2, { nextRecipientId: eve })
    expect(relay.ok).toBe(true)
    if (!relay.ok) return
    const hop1 = recordReceivedInformation(exchange, reliability, {
      messageId: 'msg:3:2',
      recipientId: eve,
      directFrom: relay.draft.directFrom,
      originAgentId: relay.draft.originAgentId,
      relayChain: relay.draft.relayChain,
      hops: relay.draft.hops,
      subject: relay.draft.subject,
      position: relay.draft.position,
      observedTick: relay.draft.observedTick,
      receivedTick: 3,
      rawConfidence: relay.draft.rawConfidence,
    })
    expect(hop1.ok).toBe(true)
    if (!hop1.ok) return
    expect(hop1.claim.relayChain).toEqual([ada, sol])

    expect(verifyInformationWithObservation(exchange, reliability, relationships, memory, {
      observerId: eve,
      observation: { ...sightObs(eve, crate, 10, 10, 5), source: { type: 'report', from: sol } },
      currentTick: 5,
    }).rejectionReason).toBe('notDirectSight')

    const verified = verifyInformationWithObservation(exchange, reliability, relationships, memory, {
      observerId: eve,
      observation: sightObs(eve, crate, 10, 10, 5),
      currentTick: 5,
    })
    expect(verified.outcomes).toHaveLength(1)
    expect(verified.outcomes[0]?.outcome).toBe('verified')
    expect(getObservedReliability(reliability, eve, sol, 'information').score).toBeGreaterThan(0.5)
    expect(getObservedReliability(reliability, eve, ada, 'information').score).toBeGreaterThan(0.5)
    expect(getObservedReliability(reliability, sol, eve, 'information').score).toBe(0.5)
  })

  it('bounds outstanding negotiations and supports accept, decline, renegotiate, roles, assistance, and dissolution', () => {
    const state = createNegotiationState({ maxOutstandingNegotiations: 2, maxOutstandingPerPair: 1, maxRounds: 2, maxNegotiationHistory: 4 })
    const relationships = createRelationshipState()
    const reliability = createReliabilityState()
    const memory = createInteractionMemoryState()
    const hooks = { relationships, reliability, interactionMemory: memory }

    const opened = openNegotiation(state, {
      kind: 'alliance',
      initiatorId: ada,
      targetId: sol,
      terms: { scope: 'objective', objectiveId: 'gate', durationTicks: 20, expectedMutualGain: 0.55, expectedCostByAgent: { [ada]: 0.05, [sol]: 0.6 } },
    }, 1, hooks)
    expect(opened.ok).toBe(true)
    if (!opened.ok) return
    const evaluation = evaluateNegotiation(state, opened.negotiation.id, sol, {
      tick: 2,
      energy: 0.9,
      independentGain: 0.45,
      relationship: getRelationshipSnapshot(relationships, sol, ada),
      reliabilityScore: 0.5,
    })
    expect(evaluation?.decision).toBe('renegotiate')
    const countered = renegotiateNegotiation(state, opened.negotiation.id, sol, evaluation?.suggestedTerms ?? {}, 2, { hooks })
    expect(countered.ok).toBe(true)
    expect(renegotiateNegotiation(state, opened.negotiation.id, ada, { expectedMutualGain: 0.9 }, 3)).toEqual({ ok: false, reason: 'maxRoundsExceeded' })

    const accepted = acceptNegotiation(state, opened.negotiation.id, ada, 4, { hooks })
    expect(accepted.ok).toBe(true)
    if (!accepted.ok || !accepted.alliance) return
    expect(recordRoleOutcome(state, { allianceId: accepted.alliance.id, agentId: sol, observerId: ada, outcome: 'fulfilled', tick: 5 }, hooks).ok).toBe(true)

    const ren = renegotiateActiveAlliance(state, accepted.alliance.id, ada, { durationTicks: 40, roles: { [ada]: 'scout', [sol]: 'anchor' } }, 6, { hooks })
    expect(ren.ok).toBe(true)
    if (!ren.ok) return
    expect(acceptNegotiation(state, ren.negotiation.id, sol, 7, { hooks }).ok).toBe(true)
    expect(dissolveManagedAlliance(state, accepted.alliance.id, sol, 8, { kind: 'mutual', hooks }).ok).toBe(true)
    expect(getActiveManagedAlliances(state)).toHaveLength(0)

    const assist = openNegotiation(state, {
      kind: 'assistanceRequest',
      initiatorId: ada,
      targetId: eve,
      terms: { scope: 'temporary' },
      assistanceRequest: { requestKind: 'helpSwitch', targetObjectId: sw },
    }, 9, hooks)
    expect(assist.ok).toBe(true)
    if (!assist.ok) return
    expect(acceptNegotiation(state, assist.negotiation.id, eve, 10, { hooks }).ok).toBe(true)
    expect(recordAssistanceOutcome(state, { negotiationId: assist.negotiation.id, observerId: ada, helperId: eve, outcome: 'honored', tick: 11 }, hooks).ok).toBe(true)

    const decl = openNegotiation(state, { kind: 'assistanceOffer', initiatorId: sol, targetId: eve, terms: { scope: 'temporary' }, assistanceOffer: { offerKind: 'escort' } }, 12)
    expect(decl.ok).toBe(true)
    if (!decl.ok) return
    expect(declineNegotiation(state, decl.negotiation.id, eve, 13).ok).toBe(true)

    const cancel = openNegotiation(state, { kind: 'alliance', initiatorId: ada, targetId: sol, terms: { scope: 'temporary' } }, 14)
    expect(cancel.ok).toBe(true)
    if (!cancel.ok) return
    expect(getOutstandingNegotiations(state)).toHaveLength(1)
    expect(cancelNegotiation(state, cancel.negotiation.id, ada, 15).ok).toBe(true)
    expect(advanceNegotiations(state, 50).expiredNegotiations).toHaveLength(0)
    expect(state.negotiations.size).toBeLessThanOrEqual(4)

    const roles = assignAllianceRoles([sol, eve, ada], {
      profiles: [
        { agentId: eve, capabilities: { perceptionRange: 0.95, moveSpeed: 0.9 } },
        { agentId: ada, capabilities: { puzzleProficiency: 0.95, planningCapacity: 0.9 } },
        { agentId: sol, capabilities: { maxEnergy: 0.95, memoryCapacity: 0.9 } },
      ],
    })
    expect(roles.get(eve)?.role).toBe('scout')
    expect(roles.get(ada)?.role).toBe('solver')
    expect(roles.get(sol)?.role).toBe('anchor')
  })

  it('connects grounded templates and presentation-only paraphrasing without mutating authoritative state', async () => {
    const runtime = createSocialRuntime({ runId: 'run:speech', messaging: { globalCooldownTicks: 0, pairCooldownTicks: 0 } })
    registerSocialAgent(runtime, ada)
    registerSocialAgent(runtime, sol)
    const sent = sendSocialMessage(runtime, { type: 'request', from: ada, to: sol, requestKind: 'helpSwitch', targetObjectId: sw }, 1, {
      positions: new Map([[ada, { x: 2, y: 2 }], [sol, { x: 4, y: 2 }]]),
      activeAgents: new Set([ada, sol]),
    })
    expect(sent.result.ok && sent.dialogue !== null).toBe(true)
    if (!sent.result.ok || !sent.dialogue) return

    const formatted = formatGroundedSpeech({
      kind: 'informationShared',
      tick: 2,
      speakerId: ada,
      recipientId: sol,
      claim: { messageId: sent.result.message.id, originAgentId: ada, hops: 0, subject: crate, reportedPosition: { x: 10, y: 12 }, effectiveReliability: 0.72 },
    })
    expect(validTaskInput('dialogue-paraphrase', { messageId: sent.result.message.id, text: formatted.text, tone: formatted.tone, speechKind: formatted.speechKind })).toBe(true)
    expect(validTaskOutput('dialogue-paraphrase', { messageId: sent.result.message.id, text: formatted.text }, { text: formatted.text })).toBe(true)

    const grounded = emitGroundedDialogue(runtime.dialogue, {
      kind: 'informationShared',
      tick: 2,
      speakerId: ada,
      recipientId: sol,
      claim: { messageId: sent.result.message.id, originAgentId: ada, hops: 0, subject: crate, reportedPosition: { x: 10, y: 12 }, effectiveReliability: 0.72 },
    }, { x: 2, y: 2 })
    expect(validatePresentationParaphrase({ text: 'At (55, 55)!' }, grounded).reason).toBe('injectedCoordinate')
    expect(validatePresentationParaphrase({ text: 'Rel 99%!' }, grounded).reason).toBe('injectedMetric')

    const snapshotBefore = serializeSocialRuntime(runtime)
    const view = await paraphraseGroundedDialogue(sent.dialogue, {
      enabled: true,
      runtime,
      adapter: async () => ({ text: 'Could you help with the switch?' }),
    })
    expect(view.source).toBe('paraphrase')
    const cache = createPresentationCache()
    expect(cache.set(sent.dialogue, view)).toBe(true)
    expect(cache.resolveText(sent.dialogue)).toBe('Could you help with the switch?')
    expect(cache.resolveText({ ...sent.dialogue, runId: 'run:other' })).toBe(sent.dialogue.text)
    expect(serializeSocialRuntime(runtime)).toEqual(snapshotBefore)
  })

  it('connects available social evidence to learning through established interfaces and round-trips runtime state', () => {
    const actor = { id: ada, position: { x: 2, y: 8 }, radius: 0.5, heading: 0 }
    const obj = { id: 'crate', kind: 'resource' as const, active: true, position: { x: 6, y: 7 }, width: 1, height: 2, actionIds: [] }
    const senderBelief = createBeliefState(ada, 32, 16)
    integratePerception(senderBelief, perceiveWorld(actor, { width: 32, height: 16, agents: [actor], objects: [obj] }, 1, defaultSensorConfig(0.5)), actor.radius)
    const clue = buildCluePayloadFromBelief(senderBelief, crate, 1, { maxClueHops: 2 })
    expect(clue).not.toBeNull()
    if (!clue) return

    const runtime = createSocialRuntime({ runId: 'run:bridge', messaging: { globalCooldownTicks: 0, pairCooldownTicks: 0 } })
    registerSocialAgent(runtime, ada)
    registerSocialAgent(runtime, sol)
    const receiverBelief = createBeliefState(sol, 32, 16)
    sendSocialMessage(runtime, { type: 'clue', from: ada, to: sol, clue }, 2, {
      positions: new Map([[ada, { x: 2, y: 8 }], [sol, { x: 4, y: 8 }]]),
      activeAgents: new Set([ada, sol]),
    }, { beliefStates: new Map([[sol, receiverBelief]]) })

    const verified = verifySocialInformation(runtime, sol, sightObs(sol, crate, 6, 7, 5), 5)
    expect(verified.outcomes).toHaveLength(1)
    expect(getSocialRelationshipProfile(runtime, sol, ada).reliability).toBeGreaterThan(0.5)

    const solLearning = makeLearningAgent('sol')
    const adaLearning = makeLearningAgent('ada')
    const claims = getInformationClaimsForAgent(runtime.informationExchange, sol)
    expect('skipped' in ingestSharedInfoIntoLearning(adaLearning, claims[0]!, { tick: 6 })).toBe(true)
    expect('skipped' in ingestVerificationIntoLearning(adaLearning, verified.outcomes[0]!, { tick: 6 })).toBe(true)

    const synced = syncAvailableSocialEvidenceToLearning(solLearning, {
      claims,
      verifications: verified.outcomes,
      interactions: getInteractionsForPair(runtime.interactionMemory, sol, ada),
    }, 6)
    expect(synced.ingestedCount).toBeGreaterThanOrEqual(1)
    expect(synced.episodesRecorded).toBeGreaterThanOrEqual(1)
    expect(snapshotAgentLearning(solLearning, undefined, 6).practice.totalGain).toBe(0)

    const solEntry = getInteractionsForPair(runtime.interactionMemory, sol, ada)[0]!
    expect('skipped' in recordSocialInteractionInLearning(adaLearning, solEntry, { tick: 6 })).toBe(true)

    const neg = openNegotiation(runtime.negotiations, { kind: 'alliance', initiatorId: ada, targetId: sol, terms: { scope: 'temporary' } }, 6)
    expect(neg.ok).toBe(true)
    if (!neg.ok) return
    expect('skipped' in recordNegotiationOutcomeInLearning(solLearning, neg.negotiation, { tick: 6 })).toBe(true)

    const saved = JSON.parse(JSON.stringify(serializeSocialRuntime(runtime))) as ReturnType<typeof serializeSocialRuntime>
    const restored = restoreSocialRuntime(saved)
    expect(serializeSocialRuntime(restored)).toEqual(serializeSocialRuntime(runtime))
  })
})
