import { EffectSchema } from '@traitverse/schema/index'
import type { AgentId, Effect, Predicate, WorldObject } from '@traitverse/schema/index'
import type { Immutable } from '@traitverse/schema/boundary'
import type { UncertaintySettings } from '@traitverse/schema/uncertainty'
import { evaluateExecution } from '../actions/execute'
import { tuneActions } from '../decision/adaptation'
import { believedTruth } from '../decision/precondition'
import { isBlockingObject, overlapsObject } from '../interactions/geometry'
import { getEffectiveCapabilities } from '../learning/practice-and-drift'
import { defaultSensorConfig, headingFromVelocity, perceiveWorld } from '../perception/sensor'
import type { Point } from '../physics/movement'
import type { FeaturePorts } from '../simulation/features'
import { objectState } from '../simulation/model'
import type { Actor } from '../simulation/model'
import { runtimeReferences } from '../simulation/options'
import type { Run } from '../simulation/run'
import { references } from '../world/rules'
import { obstructsReservedExit, reserveExits, separate } from './closure'
import { classify } from './schedule'
import type { Candidate } from './schedule'

export const sampleUncertainty: FeaturePorts['uncertainty'] = ({ options }, { stream, draw }) => {
  const controls = options.uncertainty
  const strength = {
    perception: controls.perceptionNoise, choice: controls.choiceNoise,
    execution: controls.executionFailure, world: controls.environmentVariability,
  }[stream]
  if (!options.experiments.uncertainty || !strength) return null
  if (!(draw >= 0 && draw < 1)) throw new RangeError('Expected a unit random draw')
  return { type: 'uncertaintySampled', stream, value: draw }
}

function capabilities(run: Run, actor: Actor) {
  return run.config.runtime?.adaptive
    ? getEffectiveCapabilities(actor.personalityConfig.capabilities, actor.learning.practice).values
    : actor.abilities
}

function sight(run: Run, actor: Actor) {
  const { width, height } = run.config.scenario
  const sensor = defaultSensorConfig(actor.radius)
  const range = sensor.range * (0.5 + capabilities(run, actor).perceptionRange)
  const frame = perceiveWorld({ id: actor.id, position: actor.position, radius: actor.radius,
    heading: headingFromVelocity(actor.velocity) },
  { width, height, objects: [...run.objects.values()], agents: run.actors }, run.tick + 1, { ...sensor, range })
  return frame.objects.map(row => row.object)
}

function readsFocus(rule: Predicate | null): boolean {
  if (!rule) return false
  if (rule.op === 'compareStat') return rule.stat === 'focus'
  if (rule.op === 'not') return readsFocus(rule.child)
  return 'children' in rule && rule.children.some(readsFocus)
}

// Focus may affect ordinary action feasibility. Never drive an objective,
// elimination or zone directly, or undo an authored change to the same stat.
function canUseFocus(run: Run) {
  const { rules } = run.objectives
  const writesFocus = (e: Effect) => e.op === 'changeStat' && e.stat === 'focus'
  return !readsFocus(rules.recoveryPolicy.recoverWhen) &&
    !rules.objectives.some(o => readsFocus(o.completeWhen) || readsFocus(o.eliminationWhen) ||
      o.progressStages.some(s => readsFocus(s.when))) &&
    !run.config.runtime?.extensions?.zoneRules.some(z => readsFocus(z.when) || z.effects.some(writesFocus)) &&
    !run.config.actions.some(a => a.effects.some(writesFocus))
}

// Test the projected offer without applying an action, reserving a target or
// revealing an unknown predicate operand. Execution still checks the live world.
function canInteract(run: Run, actor: Actor, target: WorldObject, seen: readonly WorldObject[]) {
  if (!overlapsObject(actor.position, actor.radius, target) ||
      (actor.remaining > 1 && !actor.lastAction?.interruptible)) return false
  const tick = run.tick + 1
  const proposed = { ...target, active: true }
  const known = new Map(seen.map(o => [o.id, o]))
  known.set(target.id, proposed)
  const world = {
    tick, actors: run.actors.map(a => run.objectives.actorView(a)),
    objects: [...run.objects.values()].map(o => objectState(o.id === target.id ? proposed : o)),
  }
  const { registry } = tuneActions(run.registry, undefined, capabilities(run, actor), seen)
  return registry.some(entry => {
    const action = entry.definition
    if (!target.actionIds.includes(action.id) || run.socialEntries.has(action.id) ||
        (action.handler !== 'interact' && action.handler !== 'rest')) return false
    if (believedTruth(action.precondition, actor.stats, known,
      o => overlapsObject(actor.position, actor.radius, o)) !== true) return false
    const cooldown = Math.max(0, (actor.cooldown.get(action.id) ?? 0) - tick)
    return evaluateExecution(entry, run.objectives.actorView(actor), world, proposed,
      new Set<string>(), cooldown).status === 'applied'
  })
}

/** Authoritative adapter. Only the normal Run sensor sweep feeds belief stores. */
export class UncertaintyWorld {
  private readonly run: Run
  private readonly allowed = new Set<string>()
  private readonly focusAllowed: boolean
  private reservation: { barrier: WorldObject; exits: Point[] } | null = null

  constructor(run: Run, settings: Immutable<UncertaintySettings>) {
    this.run = run
    this.focusAllowed = settings.mode !== 'disabled' && canUseFocus(run)
    if (settings.mode === 'disabled') return
    const { config } = run
    const ids = new Set(config.scenario.objects.map(o => o.id))
    for (const row of settings.individualModifiers?.entries ?? []) {
      if (!run.actors.some(a => a.id === row.agentId)) throw new RangeError('Unknown modifier agent')
    }
    for (const id of settings.eligibleObjectIds ?? ids) {
      if (!ids.has(id)) throw new RangeError('Unknown uncertainty object')
      if (runtimeReferences(config, id) || config.scenario.objectives.some(o => references(o.completeWhen, id))) continue
      const target = run.objects.get(id)!
      // Exclude puzzle wiring, including gates controlled indirectly by switches.
      // A bound interaction may require or consume its own target.
      if (config.actions.some(a => {
        const bound = target.actionIds.includes(a.id) && (a.handler === 'interact' || a.handler === 'rest')
        return (!bound && references(a.precondition, id)) ||
          a.effects.some(e => e.op === 'setObjectActive' && e.objectId === id && (!bound || e.value))
      })) continue
      this.allowed.add(id)
    }
  }

  get objects() { return this.run.objects }

  protectExits() {
    const reserved = this.reservation
    if (!reserved) return
    if (this.objects.get(reserved.barrier.id) !== reserved.barrier) {
      this.reservation = null
      return
    }
    const radius = this.run.actors[0]!.radius
    this.run.pending = this.run.pending.filter(({ command, sequence }) => {
      if (command.type !== 'addObject' ||
          !reserved.exits.some(p => obstructsReservedExit(p, radius, reserved.barrier, command.object))) return true
      this.run.reject(sequence, 'Object obstructs a temporary barrier exit')
      return false
    })
  }

  candidates(round: number): Candidate[] {
    const run = this.run
    const actors = run.actors.filter(a => run.objectives.isActive(a))
    if (!actors.length || !this.allowed.size) return []
    const actor = actors[round % actors.length]!
    const seen = sight(run, actor)
    const observations = new Map([[actor, seen]])
    const candidates: Candidate[] = []
    for (const object of seen) {
      if (!this.allowed.has(object.id)) continue
      const kind = classify(object)
      if (!kind) continue
      if (isBlockingObject(object) && !reserveExits(run, object)) continue
      if (kind === 'minorSetback' && actors.some(a => a.remaining > 1 && a.lastActionTargetId === object.id)) continue
      if (kind === 'interactionOpportunity' && !canInteract(run, actor, object, seen)) continue
      const contact = (a: Actor) => overlapsObject(a.position, a.radius, object)
      const recipients: AgentId[] = []
      if ((kind === 'discovery' && object.active) || (kind === 'minorSetback' && run.actors.some(contact))) {
        if (!this.focusAllowed || !contact(actor)) continue
        for (const other of actors) {
          if (!contact(other) || (other.remaining > 1 && !other.lastAction?.interruptible)) continue
          if (!observations.has(other)) observations.set(other, sight(run, other))
          if (observations.get(other)!.some(o => o.id === object.id)) recipients.push(other.id)
        }
        if (!recipients.includes(actor.id)) continue
      }
      candidates.push({ object, kind, agentId: actor.id, recipients })
    }
    return candidates
  }

  draw(id: AgentId) {
    const actor = this.run.actors.find(a => a.id === id)!
    const draw = actor.streams.get('world').next()
    this.run.features!.invoke('uncertainty', sampleUncertainty, this.run.tick + 1, id, { stream: 'world', draw })
    return draw
  }

  changeFocus(ids: readonly AgentId[], input: Effect) {
    const effect = EffectSchema.parse(input)
    if (!this.focusAllowed || effect.op !== 'changeStat' || effect.stat !== 'focus' ||
        !ids.length || new Set(ids).size !== ids.length) throw new Error('Invalid focus change')
    const updates = ids.map(id => {
      const actor = this.run.actors.find(a => a.id === id)
      if (!actor) throw new Error('Unknown focus recipient')
      const focus = actor.stats.focus + effect.delta
      if (focus < 0 || focus > 1) throw new Error('Focus out of bounds')
      return { actor, focus }
    })
    for (const { actor, focus } of updates) actor.stats = { ...actor.stats, focus }
  }

  commit(input: Effect) {
    const effect = EffectSchema.parse(input)
    if (effect.op !== 'setObjectActive' || !this.allowed.has(effect.objectId)) throw new Error('Invalid world effect')
    const current = this.objects.get(effect.objectId)
    if (!current || current.active === effect.value) throw new Error('Stale world effect')
    const next = { ...current, active: effect.value }
    if (isBlockingObject(current)) {
      const exits = reserveExits(this.run, current)
      if (!exits) throw new Error('No safe barrier clearance')
      this.reservation = { barrier: next, exits }
    }
    const separations = isBlockingObject(next) ? separate(this.run, next, this.reservation!.exits) : []
    if (isBlockingObject(next)) this.reservation = null
    this.objects.set(next.id, next)
    this.run.mapRevision++
    return { object: next, separations }
  }
}
