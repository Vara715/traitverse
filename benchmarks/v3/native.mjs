// Dependency-free component workload. Deliberately excludes autonomous decisions and Zod.
import { move, solid } from '../../packages/core/src/physics/movement.ts'
import { RandomStream } from '../../packages/core/src/random/stream.ts'
import {
  createSocialRuntime, drainSocialEvents, registerSocialAgent, sendSocialMessage,
  serializeSocialRuntime, stepSocialRuntime,
} from '../../packages/core/src/social/runtime.ts'

export const soakTicks = 108_000

export function create(config) {
  const { width, height, starts, objects } = config.scenario
  const actors = starts.map(({ templateId, position }) => ({
    id: 'agent:' + templateId, position: { ...position }, velocity: { x: 0, y: 0 },
    radius: 1.8, energy: 1, result: { status: 'active' }, lastDecision: null,
  }))
  const streams = actors.map(a => RandomStream.named(config.seed, a.id))
  const targets = []
  const walls = objects.filter(solid)
  const world = {
    activeAgents: new Set(actors.map(a => a.id)),
    positions: new Map(actors.map(a => [a.id, a.position])),
  }
  const social = createSocialRuntime({
    messaging: { deliveryLatencyTicks: 2, maxMessageHistory: 48, maxInboxPerAgent: 8 },
    dialogue: { maxBufferSize: 16, maxHistorySize: 32 }, maxLifecycleEvents: 64,
  })
  for (const a of actors) registerSocialAgent(social, a.id)
  return {
    tick: 0,
    step() {
      const tick = ++this.tick
      for (const [i, a] of actors.entries()) {
        if (tick % 60 === 1) targets[i] = { x: streams[i].next() * width, y: streams[i].next() * height }
        move(a, targets[i], width, height, walls, actors)
      }
      stepSocialRuntime(social, tick, world)
      const i = tick % actors.length
      sendSocialMessage(social, { type: 'request', requestKind: 'shareClue',
        from: actors[i].id, to: actors[(i + 1) % actors.length].id, ttlTicks: 16 }, tick, world)
    },
    drain: () => drainSocialEvents(social),
    retention() {
      const { messaging, dialogue, relationships } = social
      return {
        messages: messaging.history.length,
        indexed: messaging.messageIndex.size,
        rejected: messaging.rejectedHistory.length,
        pending: messaging.pendingTrackers.size,
        inTransit: messaging.inTransit.length,
        largestInbox: Math.max(0, ...Array.from(messaging.inboxByAgent.values(), inbox => inbox.length)),
        dialogue: dialogue.history.length,
        edges: relationships.edges.size,
      }
    },
    snapshot() {
      return structuredClone({ tick: this.tick, agents: actors, objects, runId: 'run:v3', status: 'running' })
    },
    serialize() {
      return JSON.stringify({ frame: this.snapshot(), social: serializeSocialRuntime(social) })
    },
  }
}
