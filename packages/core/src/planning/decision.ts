import { interactionKind } from '../actions/registry'
import type { RegisteredAction } from '../actions/registry'
import type { Predicate, WorldObject, DecisionRecord } from '@traitverse/schema/index'
import type { DecisionEvidence } from '../decision/evidence'
import { believedTruth } from '../decision/precondition'
import { clampUnit, isBlockingObject, objectCenter, overlapsObject } from '../interactions/geometry'
import { occupiesTeamSwitch, passageIsOpen, passageWindow, teamSwitchPrefix } from '../interactions/puzzle'
import type { ActorStats, Point } from '../interactions/types'
import { DECISION_INTERVAL } from '../decision/kernel'
import type { DecisionHook } from '../decision/kernel'
import { uniformCostSearch } from './search'
import type { SearchAction, SearchLimits, SearchResult } from './search'

export interface PlanningGoal {
  readonly id: string
  readonly completeWhen: Predicate
  readonly utility: number | ((evidence: Readonly<DecisionEvidence>) => number)
}

export interface PlannedStep {
  readonly actionId: string
  readonly targetId: string | null
}

interface State {
  objects: ReadonlyMap<string, WorldObject>
  position: Point
  stats: ActorStats
  tick: number
}

export interface PlanningDecision {
  goalId: string | null
  steps: PlannedStep[]
  selected: string | null
  status: SearchResult['status'] | 'noGoal'
  nodes: number
}

/** Plans from one agent's decision evidence. Only the first step can be dispatched.
 * On the next decision the planner must prove a new path from the latest evidence.
 */
export function planDecision(registry: readonly RegisteredAction[], goals: readonly PlanningGoal[],
  record: Readonly<DecisionRecord>, evidence: Readonly<DecisionEvidence>, limits?: SearchLimits): PlanningDecision {
  const known = new Map(evidence.knownObjects.map(o => [o.id, o]))
  const initial = { objects: known, position: evidence.position, stats: evidence.stats, tick: evidence.tick }
  const touches = (state: State, object: WorldObject) => overlapsObject(state.position, evidence.radius, object)
  const holds = (state: State, predicate: Predicate) =>
    believedTruth(predicate, state.stats, state.objects, object => touches(state, object)) === true
  const ranked = goals.filter(goal => !holds(initial, goal.completeWhen))
    .map(goal => ({ goal, score: typeof goal.utility === 'number' ? goal.utility : goal.utility(evidence) }))
    .filter(g => Number.isFinite(g.score) && g.score > 0)
    .sort((a, b) => b.score - a.score || (a.goal.id < b.goal.id ? -1 : a.goal.id > b.goal.id ? 1 : 0))
  const goal = ranked[0]?.goal
  const entries = new Map(registry.map(entry => [entry.definition.id, entry]))
  const offers = new Map(evidence.options.map(o => [o.id, o]))
  const peers = record.observations.filter(o => o.subject.startsWith('agent:') && o.subject !== record.agentId &&
    o.tick === evidence.tick && o.source.type === 'sight').map(o => ({ position: o.position, radius: evidence.radius }))
  const safe = (entry: RegisteredAction, state: State) => {
    const { id } = entry.definition
    const window = passageWindow(id)
    if (window && !passageIsOpen(window, state.tick)) return false
    return !id.startsWith(teamSwitchPrefix) || occupiesTeamSwitch(id,
      { position: state.position, radius: evidence.radius }, peers, [...state.objects.values()])
  }
  const feasible = record.alternatives.filter(option => {
    const entry = entries.get(option.actionId)
    return entry && option.feasible && safe(entry, initial) &&
      (!offers.get(option.actionId)?.continuing || !entry.definition.interruptible || holds(initial, entry.definition.precondition))
  })
  const allowed = new Set(feasible.map(o => o.actionId))
  let fallback = record.selected
  if (!fallback || !allowed.has(fallback)) {
    let best = -Infinity
    fallback = null
    for (const option of feasible) {
      if (option.feasible && (option.utility > best || (option.utility === best && option.actionId < (fallback ?? '')))) {
        fallback = option.actionId
        best = option.utility
      }
    }
  }
  if (!goal) return { goalId: null, status: 'noGoal', steps: [], selected: fallback, nodes: 0 }

  const operators: SearchAction<State>[] = []
  const bindings = new Map<string, PlannedStep>()
  const periods = new Set<number>()
  const cooldowns = evidence.options.map(o => o.cooldownUntil).filter(tick => tick > evidence.tick)
  for (const entry of registry) {
    const action = entry.definition
    const offer = offers.get(action.id)
    const bound = evidence.knownObjects.filter(o => o.actionIds.includes(action.id))
    const moving = entry.kind === 'navigate'
    if (entry.kind === 'replan' || entry.kind === 'explore') continue
    const generalTravel = moving && (action.id === 'walk' || action.id === 'navigate' ||
      (!bound.length && action.precondition.op === 'always'))
    const targets: readonly (WorldObject | null)[] = generalTravel ? evidence.knownObjects :
      moving || action.handler === 'interact' || (action.handler === 'rest' && bound.length) ? bound : [null]
    const window = passageWindow(action.id)
    if (window && Number.isSafeInteger(window.periodTicks) && Number.isSafeInteger(window.openTicks) &&
        window.openTicks > 0 && window.openTicks < window.periodTicks && targets.length) {
      periods.add(window.periodTicks)
    }

    for (const binding of targets) {
      const targetId = binding?.id ?? null
      const id = JSON.stringify([action.id, targetId])
      bindings.set(id, { actionId: action.id, targetId })
      operators.push({ id, cost: action.durationTicks + action.energyCost, apply(state, firstStep) {
        if (firstStep && (!allowed.has(action.id) || !offer || offer.continuing || offer.targetId !== targetId)) return null
        if ((offer?.cooldownUntil ?? 0) > state.tick || !safe(entry, state) ||
            state.stats.energy < action.energyCost || !holds(state, action.precondition)) return null
        const target = targetId === null ? null : state.objects.get(targetId)!
        let position = state.position
        if (moving && target) {
          if (isBlockingObject(target) || touches(state, target)) return null
          position = firstStep && offer?.destination ? offer.destination : objectCenter(target)
        } else if (target && (!touches(state, target) || (!target.active && target.kind !== 'switch'))) return null
        const collect = interactionKind(entry, target) === 'collect'
        if (collect && (target?.kind !== 'resource' || !target.active)) return null

        let stats = { ...state.stats, energy: state.stats.energy - action.energyCost }
        const objects = new Map(state.objects)
        if (collect && target && !action.effects.length) objects.set(target.id, { ...target, active: false })
        for (const effect of action.effects) {
          if (effect.op === 'changeStat') {
            stats = { ...stats, [effect.stat]: clampUnit(stats[effect.stat] + effect.delta) }
          } else {
            const object = objects.get(effect.objectId)
            if (!object) return null
            objects.set(object.id, { ...object, active: effect.value })
          }
        }
        // Travel is a projected contact. Its actual route, arrival and duration
        // are rechecked by the kernel before any following interaction can start.
        const elapsed = DECISION_INTERVAL * Math.ceil(action.durationTicks / DECISION_INTERVAL)
        return { objects, position, stats, tick: state.tick + elapsed }
      } })
    }
  }
  // Every successor preserves the original Map's key set and insertion order.
  const key = (s: State) => JSON.stringify([s.position.x, s.position.y, s.stats.energy, s.stats.focus,
    s.stats.morale, s.stats.confidence, [...s.objects.values()].map(o => o.active),
    [...periods].map(period => s.tick % period), cooldowns.map(end => Math.max(0, end - s.tick))])
  const result = uniformCostSearch<State>(initial, state => holds(state, goal.completeWhen), key, operators, limits)
  const steps = result.status === 'found' ? result.steps.map(id => bindings.get(id)!) : []
  return { goalId: goal.id, status: result.status, steps, selected: steps[0]?.actionId ?? fallback, nodes: result.nodes }
}

/** Pass as the third argument to createSimulation, using its configuration's action registry. */
export function createPlanningHook(registry: readonly RegisteredAction[], goals: readonly PlanningGoal[],
  limits?: SearchLimits): DecisionHook {
  return (record, evidence) => planDecision(registry, goals, record, evidence, limits).selected
}
