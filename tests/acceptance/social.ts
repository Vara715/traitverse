import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createBeliefState, integratePerception } from '../../packages/core/src/memory/beliefs/store'
import { buildCluePayloadFromBelief } from '../../packages/core/src/memory/shared/store'
import { defaultSensorConfig, perceiveWorld } from '../../packages/core/src/perception/sensor'
import { RandomStream } from '../../packages/core/src/random/stream'
import {
  createSocialRuntime, drainSocialEvents, registerSocialAgent, restoreSocialRuntime, sendSocialMessage,
  serializeSocialRuntime, stepSocialRuntime,
} from '../../packages/core/src/social/runtime'
import type { BeliefState } from '../../packages/core/src/memory/beliefs/types'
import type { MessageWorldView } from '../../packages/core/src/social/types'
import type { AgentId } from '../../packages/schema/src/index'

const ada = 'agent:ada', sol = 'agent:sol'
const near: MessageWorldView = { activeAgents: new Set([ada, sol]),
  positions: new Map([[ada, { x: 2, y: 8 }], [sol, { x: 4, y: 8 }]]) }
const far: MessageWorldView = { ...near, positions: new Map([[ada, { x: 2, y: 8 }], [sol, { x: 30, y: 8 }]]) }

export function clueInTransit() {
  const actor = { id: ada, position: { x: 2, y: 8 }, radius: 0.5, heading: 0 } as const
  const crate = { id: 'crate', kind: 'resource' as const, active: true, position: { x: 6, y: 7 },
    width: 1, height: 2, actionIds: [] }
  const sender = createBeliefState(ada, 32, 16)
  integratePerception(sender, perceiveWorld(actor, { width: 32, height: 16, agents: [actor], objects: [crate] },
    1, defaultSensorConfig(0.5)), actor.radius)
  const clue = buildCluePayloadFromBelief(sender, 'object:crate', 1, { maxClueHops: 2 })
  assert.ok(clue)
  const runtime = createSocialRuntime({ messaging: { deliveryLatencyTicks: 2 } })
  const sent = sendSocialMessage(runtime, { type: 'clue', from: ada, to: sol, clue }, 1, near)
  assert.ok(sent.result.ok && !sent.result.deliveredImmediately)
  const saved = JSON.stringify(serializeSocialRuntime(runtime))
  for (const view of [near, far]) {
    const resumed = restoreSocialRuntime(JSON.parse(saved))
    const receiver = createBeliefState(sol, 32, 16)
    const options = { beliefStates: new Map<AgentId, BeliefState>([[sol, receiver]]) }
    assert.equal(stepSocialRuntime(resumed, 2, near, options).deliveredMessages.length, 0)
    assert.equal(receiver.objects.size, 0)
    const delivery = stepSocialRuntime(resumed, 3, view, options)
    const events = drainSocialEvents(resumed)
    if (view === near) {
      assert.equal(delivery.deliveredMessages[0]?.id, sent.result.message.id)
      assert.equal(delivery.integratedClues[0]?.integrated, true)
      assert.deepEqual(receiver.objects.get('object:crate')?.observation.source, { type: 'report', from: ada })
      assert.equal(events.filter(e => e.type === 'clueIntegrated' && e.applied).length, 1)
    } else {
      assert.equal(delivery.deliveredMessages.length, 0)
      assert.equal(receiver.objects.size, 0)
      assert.ok(events.some(e => e.type === 'messageRejected' && e.provenance.rejectionReason === 'recipientLostRange'))
    }
    assert.equal(stepSocialRuntime(resumed, 4, near, options).integratedClues.length, 0)
  }
}

function traffic(seed: number, resume: boolean) {
  const rng = new RandomStream(seed)
  const hash = createHash('sha256')
  let state = createSocialRuntime({ messaging: { globalCooldownTicks: 0, pairCooldownTicks: 0,
    deliveryLatencyTicks: 2, maxMessageHistory: 48, maxInboxPerAgent: 8 }, maxLifecycleEvents: 64,
    dialogue: { maxBufferSize: 16, maxHistorySize: 32 } })
  for (const id of resume ? [sol, ada] as const : [ada, sol] as const) registerSocialAgent(state, id)
  let delivered = 0, rejected = 0
  for (let tick = 1; tick <= 2048; tick++) {
    if (resume && tick === 1025) state = restoreSocialRuntime(JSON.parse(JSON.stringify(serializeSocialRuntime(state))))
    const view = rng.next() < 0.2 ? far : near
    stepSocialRuntime(state, tick, view)
    sendSocialMessage(state, { type: 'request', requestKind: 'shareClue', from: ada, to: sol, ttlTicks: 16 }, tick, view)
    const { messaging, dialogue } = state
    assert.ok(messaging.inTransit.length <= 2 && messaging.pendingTrackers.size <= 16)
    assert.ok(messaging.history.length <= 48 && messaging.rejectedHistory.length <= 48)
    assert.ok(messaging.messageIndex.size <= 48 && (messaging.inboxByAgent.get(sol)?.length ?? 0) <= 8)
    assert.ok(dialogue.outbox.length <= 16 && dialogue.history.length <= 32)
    assert.ok(state.eventOutbox.length < state.maxLifecycleEvents)
    for (const event of drainSocialEvents(state)) {
      if (event.type === 'messageDelivered') delivered++
      if (event.type === 'messageRejected') rejected++
      hash.update(JSON.stringify(event) + '\n')
    }
  }
  assert.ok(delivered > 0 && rejected > 0)
  assert.equal(state.messaging.history.length, 48)
  assert.equal(state.dialogue.outbox.length, 16)
  return { seed, delivered, rejected, digest: hash.digest('hex') }
}

export function socialTraffic() {
  const first = traffic(20261220, false)
  assert.deepEqual(traffic(first.seed, true), first)
  assert.notEqual(traffic(0, false).digest, first.digest)
  console.info('Social lifecycle', first)
}
