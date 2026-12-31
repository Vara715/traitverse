import type { WorldObject } from '@traitverse/schema/content'
import { LIMITS, TICKS_PER_SECOND } from '@traitverse/schema/shared'
import { interactionKind } from '../actions/registry'
import type { RegisteredAction } from '../actions/registry'
import { evaluateExecution } from '../actions/execute'
import { move } from '../physics/movement'
import { steerAlongRoute } from '../navigation/steering'
import { updateStuckDetector } from '../navigation/stuck'
import type { Actor } from './model'
import type { ActorState } from '../interactions/types'
import { actorState, objectState } from './model'
import { DECISION_INTERVAL } from './decisions'
import type { Intention } from './decisions'

export interface ExecutionSummary {
  readonly changed: boolean
  readonly applied: boolean
  readonly failed: boolean
  readonly actionId: string | null
  readonly actionKind: RegisteredAction['kind'] | null
  readonly targetId: string | null
  readonly targetKind: string | null
  readonly reason: string | null
}

function failed(actor: Actor, id: string, tick: number) {
  const failures = Math.min(3, (actor.failures.get(id) ?? 0) + 1)
  actor.failures.set(id, failures)
  actor.experience.set(id, Math.max(-1, (actor.experience.get(id) ?? 0) - 0.25))
  actor.cooldown.set(id, tick + DECISION_INTERVAL * failures)
  actor.failedAction = id
  if (!actor.remaining) actor.route = null
}

export function execute(actor: Actor, intention: Intention | null, tick: number,
  objects: Map<string, WorldObject>, actors: readonly Actor[], reserved: Set<string>,
  onSummary?: (summary: ExecutionSummary) => void,
  toActorState: (actor: Actor) => ActorState = actorState,
  failsExecution?: () => boolean) {
  if (!intention) {
    if (!actor.remaining || actor.lastAction?.interruptible) {
      actor.route = null
      actor.remaining = 0
      actor.lastAction = null
      actor.lastActionTargetId = null
    }
    return false
  }
  if (intention.continuing) return false
  const { entry, target } = intention
  const action = entry.definition
  const locked = actor.lastAction?.interruptible ? 0 : actor.remaining
  const cooldown = Math.max(locked, (actor.cooldown.get(action.id) ?? 0) - tick)
  const draft = evaluateExecution(entry, toActorState(actor), { tick, actors: actors.map(toActorState),
    objects: [...objects.values()].map(objectState) }, target, reserved, cooldown)
  // Sample only a valid draft. Failed attempts consume no reservation, cost or effect.
  const outcome = draft.status === 'applied' && failsExecution?.()
    ? { status: 'rejected' as const, reason: 'uncertainty' } : draft
  if (outcome.status === 'rejected') {
    failed(actor, action.id, tick)
    actor.lastFailure = { tick, actionId: action.id, reason: outcome.reason, targetId: target?.id ?? null }
    onSummary?.({
      changed: false,
      applied: false,
      failed: true,
      actionId: action.id,
      actionKind: entry.kind,
      targetId: target?.id ?? null,
      targetKind: target?.kind ?? null,
      reason: outcome.reason,
    })
    return false
  }
  for (const key of outcome.keys) reserved.add(key)
  let changed = false
  for (const update of outcome.objectUpdates) {
    if (update.active === update.previousActive) continue
    const object = objects.get(update.contentId)!
    objects.set(object.id, { ...object, active: update.active })
    changed = true
  }
  if (actor.remaining && actor.lastAction) actor.cooldown.set(actor.lastAction.id, tick + actor.remaining)
  actor.stats = { ...outcome.nextStats }
  actor.lastAction = action
  actor.lastActionTargetId = target?.id ?? null
  actor.remaining = action.durationTicks
  actor.route = intention.route
  actor.cooldown.set(action.id, tick + action.durationTicks)
  if (action.handler !== 'move') {
    actor.failures.set(action.id, Math.max(0, (actor.failures.get(action.id) ?? 0) - 1))
    actor.experience.set(action.id, Math.min(1, (actor.experience.get(action.id) ?? 0) + 0.1))
  }
  if (target && interactionKind(entry, target) === 'inspect') {
    actor.inspected.delete(target.id)
    actor.inspected.set(target.id, target.active)
    if (actor.inspected.size > LIMITS.observations) actor.inspected.delete(actor.inspected.keys().next().value!)
  }
  if (entry.kind === 'replan') {
    // Give other feasible actions a round before retrying the failed action.
    if (actor.failedAction) actor.cooldown.set(actor.failedAction, Math.max(
      actor.cooldown.get(actor.failedAction) ?? 0, tick + 2 * DECISION_INTERVAL))
    actor.failedAction = null
  }
  onSummary?.({
    changed,
    applied: true,
    failed: false,
    actionId: action.id,
    actionKind: interactionKind(entry, target),
    targetId: target?.id ?? null,
    targetKind: target?.kind ?? null,
    reason: null,
  })
  return changed
}

export function steer(actor: Actor, tick: number, walls: readonly WorldObject[], actors: readonly Actor[],
  onStuck?: (actionId: string) => void) {
  const { width, height } = actor.memory
  let target = null
  if (actor.route) {
    const neighbors = actor.lastDecision?.observations.filter(o => o.subject.startsWith('agent:'))
      .map(o => ({ position: o.position, radius: actor.radius })) ?? []
    const step = steerAlongRoute(actor.position, actor.velocity, actor.radius, actor.route,
      { worldBounds: { width, height } }, neighbors)
    target = step.targetPoint
    actor.route = step.arrived ? null : step.route
  }
  const speedScale = 0.75 + 0.5 * actor.abilities.moveSpeed
  const path = move(actor, target, width, height, walls, actors, speedScale)
  const displacement = Math.hypot(actor.position.x - path[0]!.x, actor.position.y - path[0]!.y)
  const check = updateStuckDetector(actor.stuck, { tick, position: actor.position,
    expectedDistance: actor.radius * 12 * speedScale / TICKS_PER_SECOND, active: target !== null, intendedTarget: target }, { agentRadius: actor.radius })
  actor.stuck = check.state
  if (target && actor.lastAction) {
    const id = actor.lastAction.id
    if (check.shouldInvalidate) {
      actor.route = null
      actor.remaining = 0
      failed(actor, id, tick)
      actor.lastFailure = { tick, actionId: id, reason: 'stuck', targetId: actor.lastActionTargetId }
      onStuck?.(id)
    } else if (displacement > actor.radius * 0.1) {
      actor.failures.set(id, 0)
      actor.experience.set(id, Math.min(1, (actor.experience.get(id) ?? 0) + 0.01))
    }
  }
  return path
}
