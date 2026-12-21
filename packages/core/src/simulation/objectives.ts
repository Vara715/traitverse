import type { Configuration, Predicate, RunId, WorldObject } from '@traitverse/schema/index'
import { LIMITS } from '@traitverse/schema/shared'
import { createObjectiveState, evaluateObjectivesTick, DEFAULT_END_CONDITIONS, DEFAULT_RECOVERY_POLICY } from '../objectives'
import type { ObjectiveRuleset } from '../objectives'
import { crossed, distanceToRect } from '../physics/movement'
import type { Point } from '../physics/movement'
import { actorState, byId, objectState } from './model'
import type { Actor } from './model'

/** Course V1 declares a finish plus optional milestones. Older configurations
 * without an explicit finish keep their first-satisfied-objective semantics. */
export function scenarioRules({ scenario }: Configuration): ObjectiveRuleset {
  const explicitFinish = scenario.objectives.some(o => o.id === 'finish')
  return { id: scenario.id, name: scenario.name, primaryMode: 'completionOrder', teams: [],
    endConditions: { ...DEFAULT_END_CONDITIONS, tickLimit: scenario.tickLimit ?? LIMITS.tick },
    recoveryPolicy: DEFAULT_RECOVERY_POLICY,
    objectives: scenario.objectives.map(o => {
      const terminal = !explicitFinish || o.id === 'finish'
      return { ...o, terminal, required: terminal, mode: terminal ? 'completionOrder' : 'progress', points: 0,
        repeatable: false, maxCompletionsPerParticipant: 1, cooldownTicks: 0, progressStages: [],
        teamRule: null, lastActiveRule: null, eliminationWhen: null }
    }) }
}

function sweptPredicate(rule: Predicate, transient: ReadonlySet<string>): Predicate {
  if (rule.op === 'atObject' && transient.has(rule.objectId)) return { op: 'always' }
  if ('children' in rule) return { ...rule, children: rule.children.map(child => sweptPredicate(child, transient)) }
  if (rule.op === 'not') return { ...rule, child: sweptPredicate(rule.child, transient) }
  return rule
}

export class ScenarioObjectives {
  readonly rules
  readonly states
  constructor(config: Configuration, id: RunId, actors: readonly Actor[]) {
    this.rules = scenarioRules(config)
    this.states = new Map(actors.map(actor => [actor.id,
      createObjectiveState(id, this.rules, [{ agentId: actor.id, teamId: null }])]))
  }

  advance(tick: number, paths: ReadonlyMap<Actor, Point[]>, objects: readonly WorldObject[]) {
    const worldObjects = objects.map(objectState)
    const crossings = []
    for (const actor of [...paths.keys()].sort(byId)) {
      const path = paths.get(actor)!
      // The evaluator uses point-in-time contact. Preserve thin/corner crossings
      // from both segments of this actor's authoritative integration step.
      const transient = new Set(objects.filter(o => distanceToRect(actor.position, o) > actor.radius &&
        crossed(path, actor.radius, o)).map(o => o.id))
      const rules = transient.size ? { ...this.rules, objectives: this.rules.objectives.map(o => ({
        ...o, completeWhen: sweptPredicate(o.completeWhen, transient),
      })) } : this.rules
      const result = evaluateObjectivesTick(this.states.get(actor.id)!, { tick, actors: [actorState(actor)], objects: worldObjects }, rules)
      this.states.set(actor.id, result.state)
      const finish = result.schemaEvents.find(e => e.type === 'goalCrossed')
      if (finish?.type === 'goalCrossed') {
        actor.result = { status: 'finished', finishTick: tick }
        crossings.push(finish)
      }
    }
    return crossings
  }
}
