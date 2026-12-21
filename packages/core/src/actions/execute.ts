import type { WorldObject } from '@traitverse/schema/content'
import { evaluateActionInteraction } from '../interactions/evaluator'
import { isBlockingObject, overlapsObject } from '../interactions/geometry'
import type { ActorState, InteractionWorldState } from '../interactions/types'
import type { RegisteredAction } from './registry'

/** Check a proposal against the commit-time world. All returned updates are
 * drafts; the caller applies them together and reserves the returned keys. */
export function evaluateExecution(entry: RegisteredAction, actor: ActorState, world: InteractionWorldState,
  perceivedTarget: WorldObject | null, reserved: ReadonlySet<string>, remainingCooldownTicks = 0) {
  const action = entry.definition
  const target = perceivedTarget && world.objects.find(o => o.contentId === perceivedTarget.id)
  const interaction = action.handler === 'interact'
  const keys = new Set(action.effects.flatMap(effect => effect.op === 'setObjectActive' ? [effect.objectId] : []))
  if (interaction && target) keys.add(target.contentId)
  if (perceivedTarget && (!target || target.active !== perceivedTarget.active)) {
    return { status: 'rejected', reason: 'staleTarget' } as const
  }
  if (interaction && (!target || !overlapsObject(actor.position, actor.radius, target))) {
    return { status: 'rejected', reason: 'missingTarget' } as const
  }
  if (entry.kind === 'collect' && (target?.kind !== 'resource' || !target.active)) {
    return { status: 'rejected', reason: 'missingTarget' } as const
  }
  if ([...keys].some(key => reserved.has(key))) return { status: 'rejected', reason: 'reserved' } as const
  // The generic collect primitive consumes the bound pickup. Authored effects
  // (including multi-object pickups) run exactly as declared.
  const definition = entry.kind === 'collect' && target && !action.effects.length
    ? { ...action, effects: [{ op: 'setObjectActive' as const, objectId: target.contentId, value: false }] } : action
  const outcome = evaluateActionInteraction(definition, actor, world,
    { remainingCooldownTicks, targetObjectId: interaction || action.handler === 'rest' ? target?.contentId : null })
  if (outcome.status === 'rejected') return outcome
  for (const update of outcome.objectUpdates) {
    const object = world.objects.find(o => o.contentId === update.contentId)!
    if (isBlockingObject({ ...object, active: update.active }) &&
        world.actors.some(a => overlapsObject(a.position, a.radius, object))) {
      return { status: 'rejected', reason: 'occupied' } as const
    }
  }
  return { ...outcome, keys }
}
