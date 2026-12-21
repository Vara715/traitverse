import { LIMITS } from '@traitverse/schema/shared'
import type { DecisionRecord, Observation, WorldObject } from '@traitverse/schema/index'
import { interactionKind } from '../actions/registry'
import type { RegisteredAction } from '../actions/registry'
import { believedTruth } from './precondition'
import { scoreAction, selectAction } from './utility'
import type { RejectionReason, UtilityInputs } from './utility'
import type { DecisionEvidence } from './evidence'
import { getDecisionObservations } from '../memory/beliefs/store'
import { planRoute } from '../navigation/planner'
import type { NavigationMap, PlannedRoute } from '../navigation/types'
import { clamp, distanceToRect, solid } from '../physics/movement'
import type { Point } from '../physics/movement'
import { byId, copy } from '../simulation/model'
import type { Actor } from '../simulation/model'

export const DECISION_INTERVAL = 6
export type DecisionHook = (record: Readonly<DecisionRecord>, evidence: Readonly<DecisionEvidence>) => string | null

// A selector can run against a single agent's state without a Run or world object map.
type DecisionActor = Pick<Actor, 'id' | 'position' | 'radius' | 'memory' | 'stats' | 'dimensions' | 'random' |
  'route' | 'visited' | 'inspected' | 'remaining' | 'lastAction' | 'lastFailure' | 'failedAction' |
  'cooldown' | 'experience' | 'failures'>

export interface Intention {
  entry: RegisteredAction
  target: WorldObject | null
  route: PlannedRoute | null
  continuing: boolean
}

function destination(a: DecisionActor, o: WorldObject, neighbors: readonly Observation[]): Point {
  const nearest = { x: clamp(a.position.x, o.position.x, o.position.x + o.width),
    y: clamp(a.position.y, o.position.y, o.position.y + o.height) }
  const clear = (p: Point) => neighbors.every(n => Math.hypot(n.position.x - p.x, n.position.y - p.y) > a.radius * 3)
  if (clear(nearest)) return nearest
  // A long finish line can serve several agents even if its nearest point is occupied.
  for (const offset of [4, -4, 8, -8]) {
    const dx = o.width >= o.height ? offset * a.radius : 0
    const dy = o.width < o.height ? offset * a.radius : 0
    const point = { x: clamp(nearest.x + dx, o.position.x, o.position.x + o.width),
      y: clamp(nearest.y + dy, o.position.y, o.position.y + o.height) }
    if (clear(point)) return point
  }
  return nearest
}

function travelPriority(o: WorldObject, a: DecisionActor) {
  if (solid(o) || a.visited.has(o.id)) return 0
  const nearby = distanceToRect(a.position, o) < a.radius * 15
  if (o.kind === 'switch' && !o.active) return nearby ? 6 : 2
  if (!o.active) return 0
  if (o.kind === 'goal') return 4
  if (o.kind === 'resource' || o.kind === 'puzzle') return nearby ? 5 : 3
  if (o.kind === 'rest' && a.stats.energy < 0.45) return nearby ? 6 : 3
  if (o.kind === 'checkpoint') return 2
  return 0
}

function routeTo(actor: DecisionActor, map: NavigationMap, point: Point, tick: number, target: WorldObject | null) {
  return planRoute(actor.position, point, map, { clearance: actor.radius,
    cellSize: actor.radius * 1.5, maxGridCells: 1024, maxIterations: 1026 },
  { createdTick: tick, targetObjectId: target ? `object:${target.id}` : null })
}

function explore(actor: DecisionActor, map: NavigationMap, tick: number): PlannedRoute | null {
  // Retain the destination between rounds. Sample a bounded number of alternatives
  // when it is reached or newly observed geometry makes it unreachable.
  if (actor.route?.status === 'active' && actor.route.targetObjectId === null) {
    const route = routeTo(actor, map, actor.route.goal, tick, null)
    if (route) return route
  }
  for (let i = 0; i < 4; i++) {
    const point = { x: actor.radius + actor.random.next() * (map.width - 2 * actor.radius),
      y: actor.radius + actor.random.next() * (map.height - 2 * actor.radius) }
    if (Math.hypot(point.x - actor.position.x, point.y - actor.position.y) <= actor.radius) continue
    const route = routeTo(actor, map, point, tick, null)
    if (route) return route
  }
  return null
}

export function decide(actor: DecisionActor, registry: readonly RegisteredAction[], tick: number, hook?: DecisionHook) {
  const observations = getDecisionObservations(actor.memory, tick, LIMITS.observations)
  const known = new Map<string, WorldObject>()
  const confidence = new Map<string, number>()
  const neighbors: Observation[] = []
  for (const obs of observations) {
    if (obs.subject.startsWith('agent:')) { neighbors.push(obs); continue }
    const belief = actor.memory.objects.get(obs.subject as `object:${string}`)
    if (belief && obs.confidence >= actor.memory.config.objectConfidenceThreshold) {
      known.set(belief.object.id, belief.object)
      confidence.set(belief.object.id, obs.confidence)
    }
  }
  const touches = (o: WorldObject) => distanceToRect(actor.position, o) <= actor.radius
  const objects = [...known.values()].sort((a, b) =>
    distanceToRect(actor.position, a) - distanceToRect(actor.position, b) || byId(a, b))
  for (const id of actor.visited) if (!actor.memory.objects.has(`object:${id}`)) actor.visited.delete(id)
  for (const o of objects) if ((o.kind === 'checkpoint' || o.kind === 'gate') && touches(o)) actor.visited.add(o.id)
  const explorationGain = objects.some(o => o.kind === 'goal' && o.active) ? 0.25 : 0.8
  const map: NavigationMap = { width: actor.memory.width, height: actor.memory.height,
    geometryRevision: actor.memory.geometryRevision, obstacles: objects.filter(solid) }
  const alternatives: DecisionRecord['alternatives'] = []
  const intentions = new Map<string, Intention>()
  const evidence: DecisionEvidence = { tick, agentId: actor.id, position: { ...actor.position }, radius: actor.radius,
    stats: { ...actor.stats }, incumbent: actor.lastAction?.id ?? null, remainingTicks: actor.remaining,
    proposed: null, lastFailure: actor.lastFailure, knownObjects: objects, options: [] }
  for (const entry of registry) {
    const action = entry.definition
    const continuing = actor.remaining > 0 && actor.lastAction?.id === action.id
    const bound = objects.filter(o => o.actionIds.includes(action.id))
    let target: WorldObject | null = null
    let route: PlannedRoute | null = null
    let reason: RejectionReason | null = null
    if (continuing) route = actor.route
    else if ((actor.remaining > 0 && !actor.lastAction?.interruptible) || (actor.cooldown.get(action.id) ?? 0) > tick) reason = 'cooldown'
    else if (believedTruth(action.precondition, actor.stats, known, touches) !== true) reason = 'precondition'
    else if (actor.stats.energy < action.energyCost) reason = 'cost'
    else if (entry.kind === 'replan' && !actor.failedAction) reason = 'precondition'
    else if (entry.kind === 'explore') {
      route = explore(actor, map, tick)
      if (!route) reason = 'noTarget'
    } else if (entry.kind === 'navigate') {
      const generalTravel = action.id === 'walk' || action.id === 'navigate' ||
        (!bound.length && action.precondition.op === 'always')
      const candidates = generalTravel ? objects : bound
      const priority = (o: WorldObject) => generalTravel ? travelPriority(o, actor) :
        Number(!solid(o) && (o.active || o.kind === 'gate') && !actor.visited.has(o.id))
      const ranked = candidates.filter(o => priority(o) > 0 && !touches(o))
        .sort((a, b) => priority(b) - priority(a))
      for (const o of ranked.slice(0, 8)) {
        route = routeTo(actor, map, destination(actor, o, neighbors), tick, o)
        if (route) { target = o; break }
      }
      if (!route) reason = 'noTarget'
    } else if (action.handler === 'interact') {
      target = bound.find(o => touches(o) && (o.active || o.kind === 'switch') &&
        (entry.kind !== 'collect' || o.kind === 'resource')) ?? null
      if (!target) reason = 'noTarget'
    } else if (action.handler === 'rest') {
      target = bound.find(o => o.active && touches(o)) ?? null
      if (bound.length && !target) reason = 'noTarget'
    }

    const details: DecisionEvidence['options'][number] = { id: action.id, targetId: target?.id ?? null,
      destination: route?.goal ?? null, cooldownUntil: actor.cooldown.get(action.id) ?? 0, continuing, inputs: null }
    evidence.options.push(details)
    if (reason) { alternatives.push({ feasible: false, actionId: action.id, reason }); continue }
    const kind = interactionKind(entry, target)
    const newInspection = kind === 'inspect' && target && actor.inspected.get(target.id) !== target.active
    const progress = { explore: 0.15, navigate: target?.kind === 'goal' ? 0.85 : 0.70,
      inspect: action.effects.length || newInspection ? 0.95 : 0, collect: 0.96, rest: 1 - actor.stats.energy, wait: 0.04, replan: 1 }[kind]
    const subject = target
    const crowded = subject && neighbors.some(n => distanceToRect(n.position, subject) < actor.radius * 3)
    const inputs: UtilityInputs = { kind, dimensions: actor.dimensions, progress,
      information: kind === 'explore' ? explorationGain : newInspection ? 0.35 : 0,
      confidence: target ? confidence.get(target.id)! : 1, congestion: crowded ? 1 : 0,
      experience: actor.experience.get(action.id) ?? 0, failures: actor.failures.get(action.id) ?? 0,
      energyCost: continuing ? 0 : action.energyCost, durationTicks: continuing ? actor.remaining : action.durationTicks,
      draw: actor.random.next() }
    details.inputs = inputs
    alternatives.push(scoreAction(action.id, inputs))
    intentions.set(action.id, { entry, target, route, continuing })
  }
  const selected = selectAction(alternatives, actor.lastAction?.id ?? null)
  const record: DecisionRecord = { agentId: actor.id, tick, observations, alternatives, selected }
  evidence.proposed = selected
  if (hook) {
    const override = hook(copy(record), copy(evidence))
    if (override !== null && !intentions.has(override)) throw new RangeError('Decision hook selected an infeasible action')
    record.selected = override
  }
  return { record, evidence, intention: record.selected === null ? null : intentions.get(record.selected)! }
}
