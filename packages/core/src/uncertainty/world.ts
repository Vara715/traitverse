import { EffectSchema } from '@traitverse/schema/index'
import type { AgentId, Effect, WorldObject } from '@traitverse/schema/index'
import type { Immutable } from '@traitverse/schema/boundary'
import type { UncertaintySettings } from '@traitverse/schema/uncertainty'
import { evaluateExecution } from '../actions/execute'
import { tuneActions } from '../decision/adaptation'
import { believedTruth } from '../decision/precondition'
import { isBlockingObject, overlapsObject } from '../interactions/geometry'
import { getEffectiveCapabilities } from '../learning/practice-and-drift'
import { defaultSensorConfig, headingFromVelocity, perceiveWorld } from '../perception/sensor'
import type { FeaturePorts } from '../simulation/features'
import { objectState } from '../simulation/model'
import type { Actor } from '../simulation/model'
import { runtimeReferences } from '../simulation/options'
import type { Run } from '../simulation/run'
import { references } from '../world/rules'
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

  constructor(run: Run, settings: Immutable<UncertaintySettings>) {
    this.run = run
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

  occupied(object: WorldObject) {
    return this.run.actors.some(a => overlapsObject(a.position, a.radius, object))
  }

  candidates(round: number): Candidate[] {
    const run = this.run
    const actors = run.actors.filter(a => run.objectives.isActive(a))
    if (!actors.length || !this.allowed.size) return []
    const actor = actors[round % actors.length]!
    const { width, height } = run.config.scenario
    const sensor = defaultSensorConfig(actor.radius)
    const range = sensor.range * (0.5 + capabilities(run, actor).perceptionRange)
    const frame = perceiveWorld({ id: actor.id, position: actor.position, radius: actor.radius,
      heading: headingFromVelocity(actor.velocity) },
    { width, height, objects: [...run.objects.values()], agents: run.actors }, run.tick + 1, { ...sensor, range })
    const seen = frame.objects.map(row => row.object)
    const candidates: Candidate[] = []
    for (const object of seen) {
      if (!this.allowed.has(object.id)) continue
      const kind = classify(object)
      if (!kind) continue
      if (kind === 'minorSetback' && (this.occupied(object) ||
          actors.some(a => a.remaining > 1 && a.lastActionTargetId === object.id))) continue
      if (kind === 'interactionOpportunity' && !canInteract(run, actor, object, seen)) continue
      candidates.push({ object, kind, agentId: actor.id })
    }
    return candidates
  }

  draw(id: AgentId) {
    const actor = this.run.actors.find(a => a.id === id)!
    const draw = actor.streams.get('world').next()
    this.run.features!.invoke('uncertainty', sampleUncertainty, this.run.tick + 1, id, { stream: 'world', draw })
    return draw
  }

  commit(input: Effect): WorldObject {
    const effect = EffectSchema.parse(input)
    if (effect.op !== 'setObjectActive' || !this.allowed.has(effect.objectId)) throw new Error('Invalid world effect')
    const current = this.objects.get(effect.objectId)
    if (!current || current.active === effect.value) throw new Error('Stale world effect')
    const next = { ...current, active: effect.value }
    if (isBlockingObject(next) && this.occupied(next)) throw new Error('Occupied world effect')
    this.objects.set(next.id, next)
    this.run.mapRevision++
    return next
  }
}
