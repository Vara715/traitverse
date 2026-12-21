import { LIMITS } from '@traitverse/schema/index'
import type { Configuration, DecisionRecord, ObjectId, WorldObject } from '@traitverse/schema/index'
import { blocked, clamp, distanceToRect, solid } from '../physics/movement'
import type { Point } from '../physics/movement'
import { waypoint } from '../world/route'
import { evaluate } from '../world/rules'
import { byId, copy } from './model'
import type { Actor, Belief, Intention } from './model'

export const DECISION_INTERVAL = 6
/** Pure, synchronous selector. Supply the same selector when restoring a run. */
export type DecisionHook = (record: Readonly<DecisionRecord>) => string | null

function nearest(p: Point, o: WorldObject): Point {
  return { x: clamp(p.x, o.position.x, o.position.x + o.width), y: clamp(p.y, o.position.y, o.position.y + o.height) }
}

export function perceive(actor: Actor, actors: readonly Actor[], objects: readonly WorldObject[], walls: readonly WorldObject[],
  tick: number): Map<string, Belief> {
  const observations: Belief[] = []
  const visible = (p: Point, self?: WorldObject) => Math.hypot(p.x - actor.position.x, p.y - actor.position.y) <= actor.radius * 80 &&
    !walls.some(w => w !== self && blocked(actor.position, p, w))
  for (const object of objects) {
    const p = nearest(actor.position, object)
    if (!visible(p, object)) continue
    const subject: ObjectId = `object:${object.id}`
    observations.push({ object, observation: { subject, tick, position: p, confidence: 1, source: { type: 'sight' } } })
  }
  for (const other of actors) {
    if (other !== actor && visible(other.position)) observations.push({ observation: { subject: other.id, tick,
      position: { ...other.position }, confidence: 1, source: { type: 'sight' } } })
  }
  // New sight supersedes old beliefs. Bound both the memory and inspector data.
  const memory = new Map(actor.memory)
  for (const entry of observations) memory.set(entry.observation.subject, entry)
  return new Map([...memory].filter(([, v]) => tick - v.observation.tick <= 5 * 30)
    .sort((a, b) => b[1].observation.tick - a[1].observation.tick ||
      byId({ id: a[0] }, { id: b[0] })).slice(0, LIMITS.observations))
}

export function decide(actor: Actor, config: Configuration, tick: number, beliefs: Map<string, Belief>, hook?: DecisionHook) {
  const observations = [...beliefs.values()].map(b => b.observation)
  const objects = new Map<string, WorldObject>()
  for (const belief of beliefs.values()) if (belief.object) objects.set(belief.object.id, belief.object)
  const known = [...objects.values()].sort((a, b) => distanceToRect(actor.position, a) - distanceToRect(actor.position, b) || byId(a, b))
  const touches = (o: WorldObject) => distanceToRect(actor.position, o) <= actor.radius
  const alternatives: DecisionRecord['alternatives'] = []
  const intentions = new Map<string, Intention>()
  let selected: string | null = null
  let best = -Infinity
  for (const action of [...config.actions].sort(byId)) {
    const ofKind = known.filter(o => o.active && o.actionIds.includes(action.id))
    const target = action.handler === 'interact' ? ofKind.find(touches) ?? null :
      action.handler === 'move' ? known.find(o => o.active && o.kind === 'goal') ?? ofKind[0] ?? null : null
    const reject = (reason: 'cost' | 'precondition' | 'cooldown' | 'noTarget') =>
      alternatives.push({ feasible: false, actionId: action.id, reason })
    if (actor.remaining > 0 && (!actor.lastAction?.interruptible || actor.lastAction.id === action.id)) reject('cooldown')
    else if (!evaluate(action.precondition, actor.stats, objects, touches)) reject('precondition')
    else if (actor.stats.energy < action.energyCost) reject('cost')
    else if (action.handler === 'interact' && !target) reject('noTarget')
    else {
      const moving = action.handler === 'move'
      const factors = { progress: moving && target ? 0.85 : action.handler === 'interact' ? 0.95 :
        action.handler === 'rest' ? 1 - actor.stats.energy : 0,
        personality: moving ? actor.planning * 0.08 : 0, learned: 0, social: 0,
        information: moving && !target ? 0.4 : 0, cost: -action.energyCost * 0.5,
        uncertainty: 0, repeatedFailure: 0, noise: (actor.random.next() - 0.5) * 0.02 }
      const utility = Object.values(factors).reduce((sum, x) => sum + x, 0)
      alternatives.push({ feasible: true, actionId: action.id, factors, utility })
      intentions.set(action.id, { action, target, waypoint: null })
      if (utility > best) { selected = action.id; best = utility }
    }
  }
  const record: DecisionRecord = { tick, agentId: actor.id, observations, alternatives, selected }
  if (hook) {
    selected = hook(copy(record))
    if (selected !== null && !intentions.has(selected)) throw new RangeError('Decision hook selected an infeasible action')
    record.selected = selected
  }
  const intention = selected === null ? null : intentions.get(selected)!
  if (intention?.action.handler === 'move') {
    const { width, height } = config.scenario
    let destination: Point
    if (intention.target) destination = nearest(actor.position, intention.target)
    else if (actor.waypoint && Math.hypot(actor.position.x - actor.waypoint.x, actor.position.y - actor.waypoint.y) > actor.radius) {
      destination = actor.waypoint
    } else {
      destination = { x: actor.radius + actor.random.next() * (width - 2 * actor.radius),
        y: actor.radius + actor.random.next() * (height - 2 * actor.radius) }
    }
    intention.waypoint = waypoint(actor.position, destination, actor.radius, width, height, known.filter(solid).sort(byId))
  }
  return { record, intention }
}

// Resolve all contenders after scoring the common pre-interaction world. An
// interaction reserves its subject and every object written by its effects.
export function resolve(actor: Actor, intention: Intention | null, objects: Map<string, WorldObject>,
  actors: readonly Actor[], reserved: Set<string>): boolean {
  if (!intention) {
    if (actor.remaining === 0) actor.waypoint = null
    return false
  }
  const { action, target } = intention
  const keys = new Set<string>()
  if (action.handler === 'interact' && target) {
    const live = objects.get(target.id)
    if (!live?.active || distanceToRect(actor.position, live) > actor.radius) return false
    keys.add(target.id)
  }
  if (target && !objects.get(target.id)?.active) return false
  if (actor.stats.energy < action.energyCost ||
    !evaluate(action.precondition, actor.stats, objects, o => distanceToRect(actor.position, o) <= actor.radius)) return false
  for (const effect of action.effects) {
    if (effect.op !== 'setObjectActive') continue
    const object = objects.get(effect.objectId)
    if (!object || (effect.value && solid({ ...object, active: true }) &&
      actors.some(a => distanceToRect(a.position, object) < a.radius))) return false
    keys.add(effect.objectId)
  }
  if ([...keys].some(key => reserved.has(key))) return false
  for (const key of keys) reserved.add(key)
  actor.waypoint = intention.waypoint
  actor.lastAction = action
  actor.remaining = action.durationTicks
  actor.stats.energy -= action.energyCost
  let changed = false
  for (const effect of action.effects) {
    if (effect.op === 'changeStat') actor.stats[effect.stat] = clamp(actor.stats[effect.stat] + effect.delta, 0, 1)
    else {
      const old = objects.get(effect.objectId)!
      if (old.active !== effect.value) {
        objects.set(old.id, { ...old, active: effect.value })
        changed = true
      }
    }
  }
  return changed
}
