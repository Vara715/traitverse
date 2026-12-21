import type { ActionDefinition, AgentId, Configuration, DecisionRecord, Snapshot, WorldObject } from '@traitverse/schema/index'
import type { DecisionEvidence } from '../decision/evidence'
import { createBeliefState } from '../memory/beliefs'
import type { BeliefState } from '../memory/beliefs'
import type { PlannedRoute, StuckState } from '../navigation'
import { createStuckState } from '../navigation/stuck'
import { computeEffectiveDimensionsFromTraits } from '../personality/formula'
import type { DimensionVector } from '../personality/types'
import { distanceToRect, solid } from '../physics/movement'
import type { Body } from '../physics/movement'
import { RandomStream } from '../random/stream'
import type { Stats } from '../world/rules'
import type { ActorState, WorldObjectState } from '../interactions/types'

export const byId = (a: {id: string}, b: {id: string}) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0
export function copy<T>(data: T): T { return JSON.parse(JSON.stringify(data)) as T }

export interface Actor extends Body {
  id: AgentId
  stats: Stats
  dimensions: DimensionVector
  random: RandomStream
  memory: BeliefState
  remaining: number
  route: PlannedRoute | null
  stuck: StuckState
  lastFailure: { tick: number; actionId: string; reason: string } | null
  failedAction: string | null
  failures: Map<string, number>
  cooldown: Map<string, number>
  experience: Map<string, number>
  inspected: Map<string, boolean>
  visited: Set<string>
  lastAction: ActionDefinition | null
  lastDecision: DecisionRecord | null
  lastEvidence: DecisionEvidence | null
  result: Snapshot['agents'][number]['result']
}

export function actorState(a: Actor): ActorState {
  return { agentId: a.id, position: a.position, radius: a.radius, stats: a.stats, status: a.result.status,
    teamId: null, eliminatedAtTick: null, recoveryCount: 0 }
}
export function objectState(o: WorldObject): WorldObjectState {
  return { ...o, contentId: o.id, id: `object:${o.id}` }
}

export function spawn(config: Configuration): Actor[] {
  const { width, height, objects, starts } = config.scenario
  const radius = Math.min(2, width / 40, height / 40)
  if (!radius) throw new RangeError('Scenario is too small for a circle')
  const actors: Actor[] = []
  for (const character of [...config.characters].sort(byId)) {
    const { position } = starts.find(s => s.templateId === character.id)!
    if (position.x < radius || position.y < radius || position.x > width - radius || position.y > height - radius ||
      objects.some(o => solid(o) && distanceToRect(position, o) < radius) ||
      actors.some(a => Math.hypot(position.x - a.position.x, position.y - a.position.y) < 2 * radius)) {
      throw new RangeError('Insufficient start clearance for ' + character.id)
    }
    const id: AgentId = `agent:${character.id}`
    const dimensions = computeEffectiveDimensionsFromTraits({ assignments: character.traits, catalog: config.traits }).values
    actors.push({ id, position: { ...position }, radius, velocity: { x: 0, y: 0 },
      stats: { energy: 1, morale: 0.5, focus: 0.5, confidence: 0.5 }, dimensions,
      random: RandomStream.named(config.seed, id), memory: createBeliefState(id, width, height, { maxGridCells: 1024 }),
      remaining: 0, route: null, stuck: createStuckState(), failedAction: null, lastFailure: null, failures: new Map(),
      cooldown: new Map(), experience: new Map(), inspected: new Map(), visited: new Set(), lastAction: null, lastDecision: null, lastEvidence: null, result: { status: 'active' } })
  }
  return actors
}
