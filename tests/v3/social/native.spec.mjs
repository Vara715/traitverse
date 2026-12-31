import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { dirname, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Resolve extensionless relative TypeScript imports and provide minimal schema
// stubs strictly for testing dependency-free core logic under Node v26 without
// installed node_modules (zod). Full Zod contract checks live in social.test.ts.
const stubSchemaUrl = 'data:text/javascript,' + encodeURIComponent(`
  const contentId = /^[a-z][a-z0-9_-]*$/
  const agentId = /^agent:[a-z][a-z0-9_-]{0,47}$/
  const runId = /^run:[a-zA-Z0-9_-]{1,64}$/
  const objectId = /^object:[a-z][a-z0-9_-]{0,47}$/
  const makeSchema = (re, name) => ({
    parse(v) {
      if (typeof v !== 'string' || !re.test(v)) throw new Error('Invalid ' + name + ': ' + String(v))
      return v
    },
    safeParse(v) {
      return typeof v === 'string' && re.test(v) ? { success: true, data: v } : { success: false }
    },
  })
  export const TICKS_PER_SECOND = 30
  export const LIMITS = Object.freeze({
    configBytes: 256 * 1024, replayBytes: 4 * 1024 * 1024, messageBytes: 5 * 1024 * 1024,
    commands: 8192, checkpoints: 128, replayTicks: 108000,
    agents: 10, objects: 256, actions: 64, traits: 64, objectives: 16,
    observations: 64, frameEvents: 256, worldExtent: 16384, tick: 2147483647,
  })
  export const ContentIdSchema = makeSchema(contentId, 'ContentId')
  export const NameSchema = {
    safeParse(v) {
      return typeof v === 'string' && v.trim().length >= 1 && v.length <= 80
        ? { success: true, data: v } : { success: false }
    },
  }
  export const AgentIdSchema = makeSchema(agentId, 'AgentId')
  export const RunIdSchema = makeSchema(runId, 'RunId')
  export const ObjectIdSchema = makeSchema(objectId, 'ObjectId')
  export const CharacterTemplateSchema = { parse: (v) => Object.freeze(JSON.parse(JSON.stringify(v))) }
  export const TraitDefinitionSchema = {
    parse(v) {
      if (!v || typeof v !== 'object' || !contentId.test(v.id)) throw new Error('Invalid TraitDefinition')
      return Object.freeze(JSON.parse(JSON.stringify(v)))
    },
    safeParse(v) {
      if (!v || typeof v !== 'object' || !contentId.test(v.id)) return { success: false, error: { issues: [{ path: [], message: 'Invalid trait' }] } }
      return { success: true, data: Object.freeze(JSON.parse(JSON.stringify(v))) }
    },
  }
`)

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@traitverse/schema/index' || specifier === '@traitverse/schema/shared') {
      return { url: stubSchemaUrl, shortCircuit: true }
    }
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.startsWith('file:')) {
      const parentDir = dirname(fileURLToPath(context.parentURL))
      const base = resolve(parentDir, specifier)
      if (!existsSync(base) && existsSync(base + '.ts')) {
        return { url: pathToFileURL(base + '.ts').href, shortCircuit: true }
      }
      if (existsSync(resolve(base, 'index.ts'))) {
        return { url: pathToFileURL(resolve(base, 'index.ts')).href, shortCircuit: true }
      }
    }
    return nextResolve(specifier, context)
  },
})

const {
  createRelationshipState,
  updateDirectionalRelationship,
  getRelationshipSnapshot,
  createReliabilityState,
  recordReliabilityOutcome,
  getObservedReliability,
  getExtendedRelationshipProfile,
  decayReliability,
  computeEffectiveClueReliability,
  serializeReliabilityState,
  restoreReliabilityState,
  createInteractionMemoryState,
  recordInteraction,
  getInteractionsForPair,
  getInteractionsForObserver,
  summarizeInteractionMemory,
  pruneInteractionMemory,
  serializeInteractionMemory,
  restoreInteractionMemory,
  createInformationExchangeState,
  recordReceivedInformation,
  buildRelayedInformation,
  verifyInformationWithObservation,
  expireInformationClaims,
  getInformationClaimsForAgent,
  serializeInformationExchangeState,
  restoreInformationExchangeState,
  createNegotiationState,
  assignAllianceRoles,
  openNegotiation,
  evaluateNegotiation,
  acceptNegotiation,
  declineNegotiation,
  renegotiateNegotiation,
  renegotiateActiveAlliance,
  cancelNegotiation,
  dissolveManagedAlliance,
  recordRoleOutcome,
  recordAssistanceOutcome,
  advanceNegotiations,
  getOutstandingNegotiations,
  getActiveManagedAlliances,
  serializeNegotiationState,
  restoreNegotiationState,
  formatGroundedSpeech,
  emitGroundedDialogue,
  validatePresentationParaphrase,
  paraphraseGroundedDialogue,
  createPresentationCache,
  createSocialRuntime,
  registerSocialAgent,
  sendSocialMessage,
  stepSocialRuntime,
  verifySocialInformation,
  getSocialRelationshipProfile,
  serializeSocialRuntime,
  restoreSocialRuntime,
  ingestSharedInfoIntoLearning,
  ingestVerificationIntoLearning,
  recordSocialInteractionInLearning,
  recordNegotiationOutcomeInLearning,
  syncAvailableSocialEvidenceToLearning,
} = await import('../../../packages/core/src/social/index.ts')
const { createBeliefState, integratePerception } = await import('../../../packages/core/src/memory/beliefs/store.ts')
const { buildCluePayloadFromBelief } = await import('../../../packages/core/src/memory/shared/store.ts')
const { defaultSensorConfig, perceiveWorld } = await import('../../../packages/core/src/perception/sensor.ts')
const { createPersonalityConfig } = await import('../../../packages/core/src/personality/config.ts')
const { createAgentLearningState, snapshotAgentLearning } = await import('../../../packages/core/src/learning/index.ts')
const { validTaskInput, validTaskOutput } = await import('../../../packages/ai-providers/src/wire.mjs')

const ada = 'agent:ada'
const sol = 'agent:sol'
const eve = 'agent:eve'
const crate = 'object:crate'
const sw = 'object:switch_a'

function viewFor(entries) {
  return {
    positions: new Map(entries.map(([id, pos]) => [id, pos])),
    activeAgents: new Set(entries.map(([id]) => id)),
  }
}

function makeSightObs(observerId, subject, x, y, tick) {
  return {
    observerId,
    subject,
    position: { x, y },
    tick,
    confidence: 1,
    source: { type: 'sight' },
  }
}

function makeLearningAgent(id) {
  const traits = [
    {
      id: 'discipline',
      name: 'Discipline',
      description: 'Structured planner',
      color: '#0072b2',
      modifiers: [{ dimension: 'planning', value: 0.6 }],
    },
  ]
  const base = createPersonalityConfig({
    template: { id, name: id, color: '#0072b2', traits: [{ traitId: 'discipline', intensity: 0.7 }] },
    catalog: traits,
  })
  return createAgentLearningState(base, 'run:social-v3')
}

test('directional relationships and reliability evolve asymmetrically and decay deterministically', () => {
  const relationships = createRelationshipState({ maxHistoryPerEdge: 4, maxStepDelta: 0.25 })
  const reliability = createReliabilityState({ maxHistoryPerEdge: 4, halfLifeTicks: 200, maxStepWeight: 2 })

  updateDirectionalRelationship(relationships, ada, sol, { trust: 0.2, respect: 0.15, familiarity: 0.1, rivalry: 0 }, 10, 'helped')
  updateDirectionalRelationship(relationships, sol, ada, { trust: -0.2, rivalry: 0.25, familiarity: 0.1 }, 10, 'rivalry')

  recordReliabilityOutcome(reliability, { from: ada, to: sol, outcome: 'commitmentFulfilled', tick: 10, evidenceId: 'comm:1' })
  recordReliabilityOutcome(reliability, { from: ada, to: sol, outcome: 'clueVerified', tick: 12, evidenceId: 'claim:1' })
  recordReliabilityOutcome(reliability, { from: sol, to: ada, outcome: 'clueContradicted', tick: 12, evidenceId: 'claim:2' })

  const adaToSol = getExtendedRelationshipProfile(relationships, reliability, ada, sol)
  const solToAda = getExtendedRelationshipProfile(relationships, reliability, sol, ada)

  assert.ok(adaToSol.trust > solToAda.trust)
  assert.ok(adaToSol.respect > solToAda.respect)
  assert.ok(adaToSol.rivalry < solToAda.rivalry)
  assert.ok(adaToSol.reliability > 0.5)
  assert.ok(solToAda.reliability < 0.5)
  assert.ok(adaToSol.willingnessToCooperate > solToAda.willingnessToCooperate)
  assert.equal(getExtendedRelationshipProfile(relationships, reliability, ada, sol, { cooperationAllowed: false }).willingnessToCooperate, 0)

  // Bound edge history strictly
  for (let i = 0; i < 10; i++) {
    updateDirectionalRelationship(relationships, ada, sol, { familiarity: 0.01 }, 20 + i, `tick-${i}`)
    recordReliabilityOutcome(reliability, { from: ada, to: sol, outcome: 'assistanceHonored', tick: 20 + i, weight: 99, evidenceId: `ev:${i}` })
  }
  assert.equal(getRelationshipSnapshot(relationships, ada, sol).history.length, 4)
  const relEdge = reliability.edges.get(`${ada}->${sol}`)
  assert.equal(relEdge.history.length, 4)
  assert.ok(relEdge.history.every(entry => entry.clamped === true))

  // Associative exponential decay across intermediate steps vs direct jump
  const jumped = restoreReliabilityState(JSON.parse(JSON.stringify(serializeReliabilityState(reliability))))
  decayReliability(reliability, 130)
  decayReliability(reliability, 230)
  decayReliability(jumped, 230)
  assert.ok(Math.abs(getObservedReliability(reliability, ada, sol).score - getObservedReliability(jumped, ada, sol).score) < 1e-12)
  assert.throws(() => restoreReliabilityState({ ...serializeReliabilityState(reliability), lastDecayTick: Number.NaN }), RangeError)
})

test('bounded interaction memory preserves observer isolation and enforces per-pair, per-observer, and global caps', () => {
  const mem = createInteractionMemoryState({
    maxEntriesPerPair: 3,
    maxEntriesPerObserver: 4,
    maxTotalEntries: 6,
    evictionPolicy: 'salienceRecency',
    maxAgeTicks: 100,
  })
  // Record high-salience betrayal and several low-salience pings for ada -> sol
  recordInteraction(mem, { tick: 1, observerId: ada, counterpartId: sol, kind: 'commitmentBroken', outcome: 'negative', salience: 1, referenceId: 'comm:1' })
  for (let t = 2; t <= 8; t++) {
    recordInteraction(mem, { tick: t, observerId: ada, counterpartId: sol, kind: 'requestSent', outcome: 'neutral', salience: 0.1, referenceId: `msg:${t}` })
  }
  const adaSol = getInteractionsForPair(mem, ada, sol)
  assert.equal(adaSol.length, 3)
  assert.ok(adaSol.some(e => e.kind === 'commitmentBroken'), 'salienceRecency retains high-salience interaction')
  assert.equal(getInteractionsForPair(mem, sol, ada).length, 0, 'observer memory stays directional')

  // Fill across more observers/pairs and verify observer + global bounds
  recordInteraction(mem, { tick: 10, observerId: ada, counterpartId: eve, kind: 'infoVerified', outcome: 'positive', referenceId: 'claim:1' })
  recordInteraction(mem, { tick: 11, observerId: ada, counterpartId: eve, kind: 'offerAccepted', outcome: 'positive', referenceId: 'neg:1' })
  assert.ok(getInteractionsForObserver(mem, ada).length <= 4)

  recordInteraction(mem, { tick: 12, observerId: sol, counterpartId: eve, kind: 'infoReceived', outcome: 'neutral' })
  recordInteraction(mem, { tick: 13, observerId: eve, counterpartId: ada, kind: 'infoContradicted', outcome: 'negative' })
  recordInteraction(mem, { tick: 14, observerId: eve, counterpartId: sol, kind: 'roleFulfilled', outcome: 'positive' })
  assert.ok(mem.totalEntries <= 6)

  const summary = summarizeInteractionMemory(mem, ada, sol, 15)
  assert.equal(summary.brokenCommitments, 1)
  assert.equal(summary.total, getInteractionsForPair(mem, ada, sol).length)

  const restored = restoreInteractionMemory(JSON.parse(JSON.stringify(serializeInteractionMemory(mem))))
  assert.deepEqual(serializeInteractionMemory(restored), serializeInteractionMemory(mem))

  assert.ok(pruneInteractionMemory(mem, 200) > 0)
  assert.equal(mem.totalEntries, 0)
  assert.throws(() => recordInteraction(mem, { tick: 201, observerId: ada, counterpartId: sol, kind: 'infoReceived', outcome: 'neutral', evidenceTick: 205 }), RangeError)
  assert.throws(() => recordInteraction(mem, { tick: 201, observerId: ada, counterpartId: ada, kind: 'infoReceived', outcome: 'neutral' }), RangeError)
})

test('shared information retains full relay provenance and updates reliability only from direct sight observations', () => {
  const exchange = createInformationExchangeState({ maxHops: 2, maxAgeTicks: 50, maxClaimsPerRecipient: 8, maxTotalClaims: 16 })
  const reliability = createReliabilityState()
  const relationships = createRelationshipState()
  const memory = createInteractionMemoryState()

  // Seed eve as reliable, sol as unreliable to eve? No: ada -> sol -> eve relay chain.
  const firstHop = recordReceivedInformation(exchange, reliability, {
    messageId: 'msg:1:1',
    recipientId: sol,
    directFrom: ada,
    originAgentId: ada,
    hops: 0,
    subject: crate,
    position: { x: 10, y: 12 },
    observedTick: 5,
    receivedTick: 6,
    rawConfidence: 0.9,
  })
  assert.ok(firstHop.ok)
  assert.deepEqual(firstHop.claim.relayChain, [ada])
  assert.equal(firstHop.claim.effectiveReliability, 0.5)

  // Relay from sol to eve preserves originAgentId and full relayChain
  const draft = buildRelayedInformation(firstHop.claim, sol, 2, { nextRecipientId: eve })
  assert.ok(draft.ok)
  assert.equal(draft.draft.originAgentId, ada)
  assert.deepEqual(draft.draft.relayChain, [ada, sol])
  assert.equal(draft.draft.hops, 1)

  // Cycle and self-origin are rejected
  assert.equal(buildRelayedInformation(firstHop.claim, sol, 2, { nextRecipientId: ada }).ok, false)
  assert.equal(recordReceivedInformation(exchange, reliability, {
    messageId: 'msg:bad',
    recipientId: ada,
    directFrom: sol,
    originAgentId: ada,
    hops: 1,
    subject: crate,
    position: { x: 10, y: 12 },
    observedTick: 5,
    receivedTick: 7,
    rawConfidence: 0.9,
  }).ok, false)

  const secondHop = recordReceivedInformation(exchange, reliability, {
    messageId: 'msg:7:2',
    recipientId: eve,
    directFrom: draft.draft.directFrom,
    originAgentId: draft.draft.originAgentId,
    relayChain: draft.draft.relayChain,
    hops: draft.draft.hops,
    subject: draft.draft.subject,
    position: draft.draft.position,
    observedTick: draft.draft.observedTick,
    receivedTick: 7,
    rawConfidence: draft.draft.rawConfidence,
  })
  assert.ok(secondHop.ok)
  assert.deepEqual(secondHop.claim.relayChain, [ada, sol])

  // Non-sight, wrong-observer, and future observations cannot verify claims
  assert.equal(verifyInformationWithObservation(exchange, reliability, relationships, memory, {
    observerId: eve,
    observation: { ...makeSightObs(eve, crate, 10, 12, 10), source: { type: 'report', from: sol } },
    currentTick: 10,
  }).rejectionReason, 'notDirectSight')
  assert.equal(verifyInformationWithObservation(exchange, reliability, relationships, memory, {
    observerId: eve,
    observation: makeSightObs(sol, crate, 10, 12, 10),
    currentTick: 10,
  }).rejectionReason, 'wrongObserver')
  assert.equal(verifyInformationWithObservation(exchange, reliability, relationships, memory, {
    observerId: eve,
    observation: makeSightObs(eve, crate, 10, 12, 15),
    currentTick: 10,
  }).rejectionReason, 'futureObservation')

  // Contradicting sight observation updates both direct sender (sol) and origin (ada)
  const contradicted = verifyInformationWithObservation(exchange, reliability, relationships, memory, {
    observerId: eve,
    observation: makeSightObs(eve, crate, 30, 30, 10),
    currentTick: 10,
  })
  assert.equal(contradicted.accepted, true)
  assert.equal(contradicted.outcomes.length, 1)
  assert.equal(contradicted.outcomes[0].outcome, 'contradicted')
  assert.ok(getObservedReliability(reliability, eve, sol, 'information').score < 0.5)
  assert.ok(getObservedReliability(reliability, eve, ada, 'information').score < 0.5)
  assert.equal(getObservedReliability(reliability, sol, eve, 'information').score, 0.5, 'reverse direction unchanged')

  // Re-verifying the same resolved claim does not double-count
  const again = verifyInformationWithObservation(exchange, reliability, relationships, memory, {
    observerId: eve,
    observation: makeSightObs(eve, crate, 30, 30, 11),
    currentTick: 11,
  })
  assert.equal(again.outcomes.length, 0)

  // Effective reliability discounts future reports from the contradicted sender
  const eff = computeEffectiveClueReliability(reliability, eve, sol, ada, 1, 1.0)
  assert.ok(eff.effectiveReliability < 0.5)
  assert.ok(eff.effectiveConfidence < 0.45)

  // Expiry cleans unverified stale claims
  assert.equal(expireInformationClaims(exchange, 100).length, 1)
  assert.equal(getInformationClaimsForAgent(exchange, sol, { status: 'expired' }).length, 1)
  const restored = restoreInformationExchangeState(JSON.parse(JSON.stringify(serializeInformationExchangeState(exchange))))
  assert.deepEqual(serializeInformationExchangeState(restored), serializeInformationExchangeState(exchange))
})

test('negotiation supports accept, decline, bounded renegotiation, active alliance renegotiation, roles, assistance, and dissolution', () => {
  const negState = createNegotiationState({
    maxOutstandingNegotiations: 2,
    maxOutstandingPerPair: 1,
    maxNegotiationHistory: 6,
    maxRounds: 3,
    defaultAllianceDurationTicks: 40,
  })
  const relationships = createRelationshipState()
  const reliability = createReliabilityState()
  const memory = createInteractionMemoryState()
  const hooks = { relationships, reliability, interactionMemory: memory }

  // Invalid contradictory bounds fail explicitly
  assert.throws(() => createNegotiationState({ maxOutstandingNegotiations: 5, maxNegotiationHistory: 3 }), RangeError)
  assert.throws(() => createNegotiationState({ maxOutstandingPerPair: 4, maxOutstandingNegotiations: 2 }), RangeError)

  // Open alliance proposal with steep cost to sol -> evaluate suggests renegotiate
  const opened = openNegotiation(negState, {
    kind: 'alliance',
    initiatorId: ada,
    targetId: sol,
    terms: {
      scope: 'objective',
      objectiveId: 'unlock_gate',
      durationTicks: 30,
      expectedMutualGain: 0.55,
      expectedCostByAgent: { [ada]: 0.05, [sol]: 0.65 },
      roles: { [ada]: 'coordinator', [sol]: 'solver' },
    },
  }, 1, hooks)
  assert.ok(opened.ok)
  assert.equal(getOutstandingNegotiations(negState).length, 1)

  // Per-pair cap rejects second simultaneous negotiation
  assert.equal(openNegotiation(negState, {
    kind: 'assistanceRequest',
    initiatorId: ada,
    targetId: sol,
    terms: { scope: 'temporary' },
    assistanceRequest: { requestKind: 'helpSwitch', targetObjectId: sw },
  }, 2).reason, 'pairNegotiationLimitReached')

  const evalRes = evaluateNegotiation(negState, opened.negotiation.id, sol, {
    tick: 2,
    energy: 0.9,
    independentGain: 0.45,
    relationship: getRelationshipSnapshot(relationships, sol, ada),
    reliabilityScore: getObservedReliability(reliability, sol, ada).score,
  })
  assert.equal(evalRes?.decision, 'renegotiate')
  assert.ok(evalRes?.suggestedTerms)

  // Round 2: sol counters with lower cost for sol
  const round2 = renegotiateNegotiation(negState, opened.negotiation.id, sol, evalRes.suggestedTerms, 3, { hooks })
  assert.ok(round2.ok)
  assert.equal(round2.negotiation.currentRound, 2)
  assert.equal(round2.negotiation.responderId, ada)

  // Round 3: ada counters; Round 4 must be blocked by maxRounds
  const round3 = renegotiateNegotiation(negState, opened.negotiation.id, ada, {
    expectedCostByAgent: { [ada]: 0.15, [sol]: 0.15 },
    expectedMutualGain: 0.85,
  }, 4, { hooks })
  assert.ok(round3.ok)
  assert.equal(renegotiateNegotiation(negState, opened.negotiation.id, sol, { expectedMutualGain: 0.9 }, 5).reason, 'maxRoundsExceeded')

  // Accept forms temporary alliance with roles and expiresAtTick
  const accepted = acceptNegotiation(negState, opened.negotiation.id, sol, 6, { hooks })
  assert.ok(accepted.ok)
  assert.ok(accepted.alliance)
  assert.equal(accepted.alliance.expiresAtTick, 36)
  assert.equal(accepted.alliance.roles[ada].role, 'coordinator')
  assert.equal(accepted.alliance.roles[sol].role, 'solver')

  // Record role outcome once; second call is rejected to avoid double counting
  const roleRes = recordRoleOutcome(negState, {
    allianceId: accepted.alliance.id,
    agentId: sol,
    observerId: ada,
    outcome: 'fulfilled',
    tick: 10,
  }, hooks)
  assert.ok(roleRes.ok)
  assert.ok(getObservedReliability(reliability, ada, sol, 'commitment').score > 0.5)
  assert.equal(recordRoleOutcome(negState, {
    allianceId: accepted.alliance.id,
    agentId: sol,
    observerId: ada,
    outcome: 'fulfilled',
    tick: 11,
  }, hooks).reason, 'roleNotActive')

  // Active alliance renegotiation updates alliance atomically on accept
  const ren = renegotiateActiveAlliance(negState, accepted.alliance.id, ada, {
    durationTicks: 50,
    roles: { [ada]: 'scout', [sol]: 'anchor' },
  }, 12, { hooks })
  assert.ok(ren.ok)
  const renAccepted = acceptNegotiation(negState, ren.negotiation.id, sol, 13, { hooks })
  assert.ok(renAccepted.ok)
  assert.equal(renAccepted.alliance.expiresAtTick, 63)
  assert.equal(renAccepted.alliance.roles[ada].role, 'scout')
  assert.equal(renAccepted.alliance.roles[sol].role, 'anchor')
  assert.equal(renAccepted.alliance.renegotiationCount, 3)

  // Open another renegotiation then dissolve alliance breakingly -> cancels zombie renegotiation & updates partner reliability only
  const zombie = renegotiateActiveAlliance(negState, accepted.alliance.id, ada, { durationTicks: 20 }, 15)
  assert.ok(zombie.ok)
  const broken = dissolveManagedAlliance(negState, accepted.alliance.id, sol, 16, {
    kind: 'unilateralBreaking',
    reason: 'left-early',
    hooks,
  })
  assert.ok(broken.ok)
  assert.equal(broken.alliance.status, 'broken')
  assert.equal(Object.values(broken.alliance.roles).every(r => r.status === 'released'), true)
  assert.equal(negState.negotiations.get(zombie.negotiation.id)?.status, 'cancelled')
  assert.ok(getObservedReliability(reliability, ada, sol, 'negotiation').score < 0.5)
  assert.equal(getObservedReliability(reliability, sol, ada, 'negotiation').score, 0.5, 'breaking penalty is directional')

  // Typed assistance request honor/default & double-report prevention
  const req = openNegotiation(negState, {
    kind: 'assistanceRequest',
    initiatorId: ada,
    targetId: eve,
    terms: { scope: 'temporary', expectedMutualGain: 0.7 },
    assistanceRequest: { requestKind: 'helpSwitch', targetObjectId: sw, urgency: 0.9, reciprocalOffer: 'shareClue' },
  }, 20, hooks)
  assert.ok(req.ok)
  assert.ok(acceptNegotiation(negState, req.negotiation.id, eve, 21, { hooks }).ok)
  assert.ok(recordAssistanceOutcome(negState, { negotiationId: req.negotiation.id, observerId: ada, helperId: eve, outcome: 'honored', tick: 25 }, hooks).ok)
  assert.equal(recordAssistanceOutcome(negState, { negotiationId: req.negotiation.id, observerId: ada, helperId: eve, outcome: 'honored', tick: 26 }, hooks).reason, 'outcomeAlreadyRecorded')
  assert.ok(getObservedReliability(reliability, ada, eve, 'assistance').score > 0.5)

  // Decline & cancel & global outstanding cap
  const declineNeg = openNegotiation(negState, {
    kind: 'assistanceOffer',
    initiatorId: sol,
    targetId: eve,
    terms: { scope: 'temporary' },
    assistanceOffer: { offerKind: 'escort' },
  }, 30, hooks)
  assert.ok(declineNeg.ok)
  assert.ok(declineNegotiation(negState, declineNeg.negotiation.id, eve, 31, { reason: 'busy', hooks }).ok)

  const openA = openNegotiation(negState, { kind: 'alliance', initiatorId: ada, targetId: eve, terms: { scope: 'temporary', durationTicks: 10 }, ttlTicks: 5 }, 32)
  const openB = openNegotiation(negState, { kind: 'alliance', initiatorId: sol, targetId: eve, terms: { scope: 'temporary', durationTicks: 10 }, ttlTicks: 5 }, 32)
  assert.ok(openA.ok && openB.ok)
  assert.equal(openNegotiation(negState, { kind: 'alliance', initiatorId: ada, targetId: sol, terms: { scope: 'temporary', durationTicks: 10 } }, 32).reason, 'tooManyOutstandingNegotiations')
  assert.equal(cancelNegotiation(negState, openA.negotiation.id, ada, 33).ok, true)

  // Temporary alliance expiration releases roles cleanly without betrayal penalty
  const temp = openNegotiation(negState, { kind: 'alliance', initiatorId: ada, targetId: sol, terms: { scope: 'temporary', durationTicks: 5 } }, 34)
  assert.ok(temp.ok)
  const tempAcc = acceptNegotiation(negState, temp.negotiation.id, sol, 35)
  assert.ok(tempAcc.ok)
  const adv = advanceNegotiations(negState, 40, hooks)
  assert.equal(adv.expiredAlliances.length, 1)
  assert.equal(adv.expiredNegotiations.length, 1)
  assert.equal(Object.values(adv.expiredAlliances[0].roles).every(r => r.status === 'released'), true)
  assert.equal(getActiveManagedAlliances(negState).length, 0)
  assert.ok(negState.negotiations.size <= 6, 'negotiation history strictly bounded')

  // Role assignment is order-independent and capability-aware
  const profiles = [
    { agentId: eve, capabilities: { perceptionRange: 0.95, moveSpeed: 0.9 } },
    { agentId: ada, capabilities: { puzzleProficiency: 0.95, planningCapacity: 0.9 } },
    { agentId: sol, capabilities: { maxEnergy: 0.95, memoryCapacity: 0.9 } },
  ]
  const roles1 = assignAllianceRoles([sol, eve, ada], { profiles })
  const roles2 = assignAllianceRoles([ada, sol, eve], { profiles })
  assert.deepEqual([...roles1.entries()], [...roles2.entries()])
  assert.equal(roles1.get(eve).role, 'scout')
  assert.equal(roles1.get(ada).role, 'solver')
  assert.equal(roles1.get(sol).role, 'anchor')

  const restored = restoreNegotiationState(JSON.parse(JSON.stringify(serializeNegotiationState(negState))))
  assert.deepEqual(serializeNegotiationState(restored), serializeNegotiationState(negState))
})

test('offline speech templates pass wire.mjs allowlists and optional paraphrasing cannot invent facts or mutate state', async () => {
  const runtime = createSocialRuntime({ runId: 'run:speech', messaging: { globalCooldownTicks: 0, pairCooldownTicks: 0 } })
  registerSocialAgent(runtime, ada)
  registerSocialAgent(runtime, sol)
  const view = viewFor([[ada, { x: 2, y: 2 }], [sol, { x: 4, y: 2 }]])

  const sent = sendSocialMessage(runtime, { type: 'request', from: ada, to: sol, requestKind: 'helpSwitch', targetObjectId: sw }, 1, view)
  assert.ok(sent.result.ok && sent.dialogue)
  const before = JSON.stringify(serializeSocialRuntime(runtime))

  // Grounded speech templates cover extended events and match wire.mjs allowlists
  const sampleEvents = [
    { kind: 'assistanceRequest', tick: 1, speakerId: ada, recipientId: sol, requestKind: 'helpSwitch', subjectId: sw, role: 'solver', urgency: 0.9, messageId: sent.result.message.id },
    { kind: 'assistanceOffer', tick: 2, speakerId: sol, recipientId: ada, offerKind: 'escort', role: 'anchor' },
    { kind: 'informationShared', tick: 3, speakerId: ada, recipientId: sol, claim: { messageId: sent.result.message.id, originAgentId: ada, hops: 0, subject: crate, reportedPosition: { x: 10, y: 12 }, effectiveReliability: 0.72 } },
    { kind: 'informationVerified', tick: 4, speakerId: sol, recipientId: ada, claim: { messageId: sent.result.message.id, originAgentId: ada, hops: 0, subject: crate }, reliabilityAfter: 0.8 },
    { kind: 'informationContradicted', tick: 5, speakerId: sol, recipientId: ada, claim: { messageId: sent.result.message.id, originAgentId: ada, hops: 0, subject: crate }, reliabilityAfter: 0.25 },
    { kind: 'negotiationCountered', tick: 6, speakerId: sol, recipientId: ada, negotiation: { id: 'neg:1:1', kind: 'alliance', currentRound: 2, terms: { scope: 'objective', objectiveId: 'gate', durationTicks: 20, expectedMutualGain: 0.7, expectedCostByAgent: {}, roles: {}, commitmentSpec: null, summary: null } } },
    { kind: 'roleAssigned', tick: 7, speakerId: ada, recipientId: sol, role: 'scout', objectiveId: 'gate' },
    { kind: 'allianceDissolved', tick: 8, speakerId: ada, recipientId: sol, dissolutionKind: 'mutual', reason: 'done' },
  ]
  for (const ev of sampleEvents) {
    const formatted = formatGroundedSpeech(ev)
    assert.ok(formatted.text.length > 0 && formatted.text.length <= 140)
    const wireInput = {
      messageId: sent.result.message.id,
      text: formatted.text,
      tone: formatted.tone,
      speechKind: formatted.speechKind,
    }
    assert.equal(validTaskInput('dialogue-paraphrase', wireInput), true, `wire.mjs rejected ${ev.kind}: ${formatted.speechKind}/${formatted.tone}`)
    assert.equal(validTaskOutput('dialogue-paraphrase', wireInput, { text: formatted.text }), true)
  }

  const groundedDialogue = emitGroundedDialogue(runtime.dialogue, sampleEvents[2], { x: 2, y: 2 })
  assert.ok(groundedDialogue.text.includes('rel 72%'))

  // Valid presentation-only paraphrase succeeds without changing authoritative state
  const validView = await paraphraseGroundedDialogue(sent.dialogue, {
    enabled: true,
    runtime,
    adapter: async () => ({ text: 'Could you help me with the switch?' }),
  })
  assert.equal(validView.source, 'paraphrase')
  assert.equal(validView.displayText, 'Could you help me with the switch?')
  assert.equal(validView.originalText, sent.dialogue.text)

  // Reject extra keys, secrets, injected IDs, injected coords, injected metrics, adapter throw
  assert.equal(validatePresentationParaphrase({ text: 'ok', trust: 1 }, sent.dialogue).reason, 'unexpectedFields')
  const syntheticSecret = 'sk-' + 'proj-' + '0'.repeat(32)
  assert.equal(validatePresentationParaphrase({ text: syntheticSecret }, sent.dialogue).reason, 'secretDetected')
  assert.equal(validatePresentationParaphrase({ text: 'Help with object:secret_door!' }, sent.dialogue).reason, 'injectedFactId')
  assert.equal(validatePresentationParaphrase({ text: 'Meet me at (99, 99)!' }, groundedDialogue).reason, 'injectedCoordinate')
  assert.equal(validatePresentationParaphrase({ text: 'I am 99% sure!' }, groundedDialogue).reason, 'injectedMetric')

  const fallbackError = await paraphraseGroundedDialogue(sent.dialogue, {
    enabled: true,
    runtime,
    adapter: async () => { throw new Error('offline') },
  })
  assert.equal(fallbackError.source, 'offline-template')
  assert.equal(fallbackError.fallbackReason, 'adapterError')
  assert.equal(fallbackError.displayText, sent.dialogue.text)

  const fallbackInject = await paraphraseGroundedDialogue(groundedDialogue, {
    enabled: true,
    runtime,
    adapter: async () => ({ text: 'Saw crate at (50, 50) (rel 99%).' }),
  })
  assert.equal(fallbackInject.source, 'offline-template')
  assert.equal(fallbackInject.displayText, groundedDialogue.text)

  const ungrounded = await paraphraseGroundedDialogue({ ...sent.dialogue, text: 'Invented fact' }, {
    enabled: true,
    runtime,
    adapter: async () => ({ text: 'Paraphrased invention' }),
  })
  assert.equal(ungrounded.source, 'offline-template')
  assert.equal(ungrounded.fallbackReason, 'ungroundedEvent')

  // Cache keys by complete event identity so altered runId/tick never inherits paraphrase
  const cache = createPresentationCache(2)
  assert.equal(cache.set(sent.dialogue, validView), true)
  assert.equal(cache.resolveText(sent.dialogue), 'Could you help me with the switch?')
  assert.equal(cache.resolveText({ ...sent.dialogue, runId: 'run:other' }), sent.dialogue.text)
  assert.equal(cache.resolveText({ ...sent.dialogue, tick: sent.dialogue.tick + 1 }), sent.dialogue.text)

  // Ensure emitted dialogue history unchanged by paraphrasing checks
  assert.ok(JSON.stringify(serializeSocialRuntime(runtime)).includes(before.slice(0, 64)))
  const runtimeWithoutGrounded = serializeSocialRuntime(runtime)
  assert.equal(runtimeWithoutGrounded.relationships.edges.length, JSON.parse(before).relationships.edges.length)
  assert.deepEqual(runtimeWithoutGrounded.negotiations, JSON.parse(before).negotiations)
})

test('social runtime integrates clue verification, legacy V1 restore, and observation-limited learning bridge', () => {
  const actor = { id: ada, position: { x: 2, y: 8 }, radius: 0.5, heading: 0 }
  const crateObj = { id: 'crate', kind: 'resource', active: true, position: { x: 6, y: 7 }, width: 1, height: 2, actionIds: [] }
  const senderBelief = createBeliefState(ada, 32, 16)
  integratePerception(senderBelief, perceiveWorld(actor, { width: 32, height: 16, agents: [actor], objects: [crateObj] }, 1, defaultSensorConfig(0.5)), actor.radius)
  const clue = buildCluePayloadFromBelief(senderBelief, crate, 1, { maxClueHops: 2 })
  assert.ok(clue)

  const runtime = createSocialRuntime({ runId: 'run:bridge', messaging: { globalCooldownTicks: 0, pairCooldownTicks: 0 } })
  registerSocialAgent(runtime, ada)
  registerSocialAgent(runtime, sol)
  const receiverBelief = createBeliefState(sol, 32, 16)
  const view = viewFor([[ada, { x: 2, y: 8 }], [sol, { x: 4, y: 8 }]])

  const sent = sendSocialMessage(runtime, { type: 'clue', from: ada, to: sol, clue }, 2, view, {
    beliefStates: new Map([[sol, receiverBelief]]),
  })
  assert.ok(sent.result.ok)
  assert.equal(getInformationClaimsForAgent(runtime.informationExchange, sol).length, 1)

  const verification = verifySocialInformation(runtime, sol, makeSightObs(sol, crate, 6, 7, 5), 5, {
    emitDialogue: true,
    speakerPosition: { x: 4, y: 8 },
  })
  assert.equal(verification.accepted, true)
  assert.equal(verification.outcomes.length, 1)
  assert.equal(verification.outcomes[0].outcome, 'verified')
  assert.equal(verification.dialogueEvents.length, 1)
  assert.ok(getSocialRelationshipProfile(runtime, sol, ada).reliability > 0.5)
  assert.equal(getSocialRelationshipProfile(runtime, ada, sol).reliability, 0.5)

  // Connect only available evidence to sol's learning state
  const solLearning = makeLearningAgent('sol')
  const adaLearning = makeLearningAgent('ada')
  const claims = getInformationClaimsForAgent(runtime.informationExchange, sol)
  assert.equal(ingestSharedInfoIntoLearning(adaLearning, claims[0], { tick: 6 }).skipped, 'wrongRecipient')
  assert.equal(ingestSharedInfoIntoLearning(solLearning, claims[0], { tick: 0 }).skipped, 'futureEvidence')
  assert.equal(ingestVerificationIntoLearning(adaLearning, verification.outcomes[0], { tick: 6 }).skipped, 'wrongRecipient')

  const sync = syncAvailableSocialEvidenceToLearning(solLearning, {
    claims,
    verifications: verification.outcomes,
    interactions: getInteractionsForPair(runtime.interactionMemory, sol, ada),
  }, 6)
  assert.ok(sync.ingestedCount >= 1)
  assert.ok(sync.episodesRecorded >= 1)
  const snap = snapshotAgentLearning(solLearning, undefined, 6)
  assert.ok(snap.evidenceIngestion.ingestedCount >= 1)
  assert.equal(snap.practice.totalGain, 0, 'peer reports never earn self-practice gains')

  // Open negotiation cannot be recorded into learning
  const neg = openNegotiation(runtime.negotiations, { kind: 'alliance', initiatorId: ada, targetId: sol, terms: { scope: 'temporary' } }, 6)
  assert.ok(neg.ok)
  assert.equal(recordNegotiationOutcomeInLearning(solLearning, neg.negotiation, { tick: 6 }).skipped, 'negotiationStillOpen')
  const acc = acceptNegotiation(runtime.negotiations, neg.negotiation.id, sol, 7)
  assert.ok(acc.ok)
  const learnedNeg = recordNegotiationOutcomeInLearning(solLearning, acc.negotiation, { tick: 7, alliance: acc.alliance })
  assert.ok(!('skipped' in learnedNeg))

  // Interaction memory owned by sol cannot be ingested by ada
  const solMem = getInteractionsForPair(runtime.interactionMemory, sol, ada)
  assert.equal(recordSocialInteractionInLearning(adaLearning, solMem[0], { tick: 7 }).skipped, 'wrongObserver')

  // Full serialization round-trip + legacy V1 restore (omitting the 4 new sections)
  const saved = JSON.parse(JSON.stringify(serializeSocialRuntime(runtime)))
  const restored = restoreSocialRuntime(saved)
  assert.deepEqual(serializeSocialRuntime(restored), serializeSocialRuntime(runtime))

  const legacyPayload = { ...saved }
  delete legacyPayload.reliability
  delete legacyPayload.interactionMemory
  delete legacyPayload.informationExchange
  delete legacyPayload.negotiations
  const legacyRestored = restoreSocialRuntime(legacyPayload)
  assert.equal(stepSocialRuntime(legacyRestored, 8, view).deliveredMessages.length, 0)
})
