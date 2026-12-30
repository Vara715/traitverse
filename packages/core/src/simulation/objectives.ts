import type { Configuration, Predicate, RunId, WorldObject } from '@traitverse/schema/index'
import { LIMITS } from '@traitverse/schema/shared'
import { buildRankingOptions, createObjectiveState, deriveRankings, evaluateObjectivesTick, DEFAULT_END_CONDITIONS, DEFAULT_RECOVERY_POLICY } from '../objectives'
import { evaluateZoneInteractions } from '../interactions/evaluator'
import { validateObjectiveRuleset } from '../objectives/validation'
import type { ObjectiveRuntimeState, RankingReport, ObjectiveRuleset } from '../objectives'
import { crossed, distanceToRect } from '../physics/movement'
import type { Point } from '../physics/movement'
import { actorState, byId, objectState } from './model'
import type { Actor } from './model'

/** Course V1 declares a finish plus optional milestones. Older configurations
 * without an explicit finish keep their first-satisfied-objective semantics. */
export function scenarioRules({ scenario, runtime }: Configuration): ObjectiveRuleset {
  const rules = runtime?.ruleset
  if (rules) return {
    ...rules,
    teams: rules.teams.map(({ id, name, memberTemplateIds }) => ({
      id, name, memberIds: memberTemplateIds.map(template => `agent:${template}` as const),
    })),
  }
  const explicitFinish = scenario.objectives.some(o => o.id === 'finish')
  return { id: scenario.id, name: scenario.name, primaryMode: 'completionOrder', teams: [],
    endConditions: { ...DEFAULT_END_CONDITIONS, tickLimit: scenario.tickLimit ?? LIMITS.tick },
    recoveryPolicy: DEFAULT_RECOVERY_POLICY,
    objectives: scenario.objectives.map(o => {
      const terminal = !explicitFinish || o.id === 'finish'
      return { ...o, terminal, required: o.id === 'finish', mode: terminal ? 'completionOrder' : 'progress', points: 0,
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
  private shared: ObjectiveRuntimeState | undefined
  report: RankingReport | undefined
  private readonly config: Configuration
  constructor(config: Configuration, id: RunId, actors: readonly Actor[]) {
    this.config = config
    this.rules = scenarioRules(config)
    if (config.runtime?.ruleset) {
      const checked = validateObjectiveRuleset(this.rules, new Set(config.scenario.objects.map(o => o.id)), new Set(actors.map(a => a.id)))
      if (!checked.ok) throw new Error(checked.issues[0]?.message ?? 'Invalid runtime rules')
      const bounds = config.runtime.extensions?.longDuration
      this.shared = createObjectiveState(id, this.rules, actors.map(a => ({ agentId: a.id, teamId: null })), {
        maxRecordedEvents: bounds?.enabled ? bounds.maxRecordedEvents : 4096,
      })
      this.report = deriveRankings(
        this.shared.recordedEvents,
        [...this.shared.participants.values()].map(p => ({ agentId: p.agentId, teamId: p.teamId })),
        buildRankingOptions(this.rules, id),
      )
    }
    this.states = new Map(actors.map(actor => [actor.id,
      createObjectiveState(id, this.rules, [{ agentId: actor.id, teamId: null }])]))
  }

  isActive(actor: Actor) {
    return actor.result.status === 'active' && this.shared?.participants.get(actor.id)?.status !== 'eliminated'
  }

  /** Project runtime status, elimination tick and recovery count into action/execution checks.
   * Deliberately omits teamId here because V1 social coordination does not filter alliances by squad. */
  actorView(actor: Actor) {
    const base = actorState(actor)
    const participant = this.shared?.participants.get(actor.id)
    if (!participant) return base
    return {
      ...base,
      status: participant.status,
      eliminatedAtTick: participant.eliminatedAtTick,
      recoveryCount: participant.recoveryCount,
    }
  }

  get endReason() {
    return this.shared?.endReason
  }

  // Evaluate the whole roster together so team aggregation, recovery windows and
  // last-active termination see one authoritative world at the same tick.
  evaluateRoster(
    tick: number,
    actors: readonly Actor[],
    objects: Map<string, WorldObject>,
    stop = false,
    forceTickLimit = false,
    onObjectChanged?: () => void,
  ) {
    const state = this.shared
    if (!state) return []
    const views = () => actors.map(actor => {
      const p = state.participants.get(actor.id)!
      return { ...actorState(actor), teamId: p.teamId, status: p.status,
        eliminatedAtTick: p.eliminatedAtTick, recoveryCount: p.recoveryCount }
    })
    const world = () => ({ tick, actors: views(), objects: [...objects.values()].map(objectState) })
    const policy = this.rules.recoveryPolicy
    const zones = this.config.runtime?.extensions?.zoneRules.filter(z => z.kind !== 'recover' || policy.enabled)
    const changes = !stop && zones?.length ? evaluateZoneInteractions(zones.map(z => z.kind === 'recover' ? {
      ...z, maxRecoveries: Math.min(z.maxRecoveries, policy.maxRecoveriesPerParticipant),
      recoveryWindowTicks: policy.windowTicks === null
        ? z.recoveryWindowTicks
        : z.recoveryWindowTicks === null
          ? policy.windowTicks
          : Math.min(z.recoveryWindowTicks, policy.windowTicks),
      recoveryCooldownTicks: Math.max(z.recoveryCooldownTicks, policy.cooldownTicks),
    } : z), world()) : undefined
    if (changes) {
      for (const actor of actors) actor.stats = changes.actorStats.get(actor.id) ?? actor.stats
      for (const update of changes.objectUpdates) {
        const object = objects.get(update.contentId)
        if (object && object.active !== update.active) {
          objects.set(object.id, { ...object, active: update.active })
          onObjectChanged?.()
        }
      }
    }
    const rulesForTick = forceTickLimit && (this.rules.endConditions.tickLimit === null || this.rules.endConditions.tickLimit > tick)
      ? { ...this.rules, endConditions: { ...this.rules.endConditions, tickLimit: tick } }
      : this.rules
    const result = evaluateObjectivesTick(state, world(), rulesForTick, {
      manualStop: stop,
      zoneTransitions: changes?.events.filter(event => event.type === 'zoneElimination' || event.type === 'zoneRecovery'),
    })
    this.shared = result.state
    this.report = result.report
    for (const actor of actors) {
      const p = result.state.participants.get(actor.id)!
      if (p.status === 'finished') actor.result = { status: 'finished', finishTick: p.finishTick ?? tick }
      if (p.status === 'eliminated') {
        actor.velocity = { x: 0, y: 0 }
        actor.route = null
        actor.remaining = 0
      }
    }
    return result.schemaEvents.filter(event => event.type === 'goalCrossed')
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
