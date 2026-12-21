import type { ActionDefinition, AgentId, Configuration, DecisionRecord, Observation, Snapshot, WorldObject } from '@traitverse/schema/index'
import { clamp, distanceToRect, solid } from '../physics/movement'
import type { Body, Point } from '../physics/movement'
import { RandomStream } from '../random/stream'
import type { Stats } from '../world/rules'

export const byId = (a: {id: string}, b: {id: string}) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0
export function copy<T>(data: T): T { return JSON.parse(JSON.stringify(data)) as T }
export interface Belief { observation: Observation; object?: WorldObject }
export interface Intention { action: ActionDefinition; target: WorldObject | null; waypoint: Point | null }
export interface Actor extends Body {
  id: AgentId
  stats: Stats
  planning: number
  random: RandomStream
  memory: Map<string, Belief>
  remaining: number
  waypoint: Point | null
  lastAction: ActionDefinition | null
  lastDecision: DecisionRecord | null
  result: Snapshot['agents'][number]['result']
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
    let sum = 0, weight = 0
    for (const t of character.traits) {
      const trait = config.traits.find(v => v.id === t.traitId)!
      sum += t.intensity * (trait.modifiers.find(m => m.dimension === 'planning')?.value ?? 0)
      weight += t.intensity
    }
    const id: AgentId = `agent:${character.id}`
    actors.push({ id, position: { ...position }, radius, velocity: { x: 0, y: 0 },
      stats: { energy: 1, morale: 0.5, focus: 0.5, confidence: 0.5 }, planning: clamp(sum / Math.max(1, weight), -1, 1),
      random: RandomStream.named(config.seed, id), memory: new Map(), remaining: 0, waypoint: null,
      lastAction: null, lastDecision: null, result: { status: 'active' } })
  }
  return actors
}
