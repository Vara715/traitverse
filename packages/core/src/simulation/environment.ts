import type { AgentId, FeatureSnapshot, WorldObject } from '@traitverse/schema/index'
import type { EnvironmentScenario } from '@traitverse/schema/environment/index'
import { affinity, PlateAgreements } from '../environment/cooperation'
import type { Round } from '../environment/cooperation'
import { choose, decisionRecord, emptyIntent, invalidate } from '../environment/intent'
import type { Intent } from '../environment/intent'
import { createEnvironmentRuntime, executeEnvironmentAction, serializeEnvironmentState, stepEnvironmentTick } from '../environment/runtime'
import { perceiveEnvironment } from '../environment/perception'
import { evaluateEnvironmentCandidates } from '../environment/selection'
import { overlapsObject } from '../interactions/geometry'
import { hasItems } from '../inventory/inventory'
import { stepLearningDecay } from '../learning'
import { snapshotActionStats } from '../learning/action-stats'
import { integratePerception } from '../memory/beliefs/store'
import { projectObjectsToV1, isRecordSolid, toV1WorldObject } from '../objects/registry'
import { move } from '../physics/movement'
import { canonicalJson, fnv1a32 } from '../replay/checksum'
import { learnFromSocialPerception } from '../social/learning-bridge'
import { getRelationshipSnapshot } from '../social/relationships'
import { getObservedReliability } from '../social/reliability'
import { sendSocialMessage, serializeSocialRuntime, stepSocialRuntime } from '../social/runtime'
import type { MessageWorldView, SocialRuntimeState } from '../social/types'
import { evaluate } from '../world/rules'
import type { RunFeatures } from './features'
import type { Actor } from './model'
import { buildMessageWorldView, recordActionLearningEpisode, recordGoalLearningEpisode, recordSocialLearningEpisode } from './subsystems'

/** The Run owns the command journal and clock. The environment owns all physical mutations. */
export class EnvironmentDirector {
  readonly state
  readonly agreements = new PlateAgreements()
  readonly intents = new Map<AgentId, Intent>()
  private readonly features: RunFeatures
  private readonly actors: Actor[]

  constructor(scenario: EnvironmentScenario, actors: Actor[], features: RunFeatures) {
    this.state = createEnvironmentRuntime(scenario)
    this.features = features
    this.actors = actors
    for (const actor of actors) {
      const agent = this.state.agents.get(actor.id)!
      actor.streams = agent.streams
      actor.random = agent.streams.get('decision')
      this.intents.set(actor.id, emptyIntent())
    }
    this.sync()
  }

  private sync() {
    for (const actor of this.actors) {
      const agent = this.state.agents.get(actor.id)!
      actor.position = agent.position
      actor.velocity = agent.velocity
      actor.stats = agent.stats
    }
  }

  private observe(actor: Actor, social: SocialRuntimeState): Round {
    const { state, features } = this
    const { tick } = state
    const agent = state.agents.get(actor.id)!
    const sharing = features.options.experiments.socialKnowledge
    const frame = perceiveEnvironment(state, actor.id, {
      sensor: { range: actor.radius * 80 * (0.5 + actor.abilities.perceptionRange) * features.sightScale(actor, tick) },
      onSight: sight => {
        integratePerception(actor.memory, sight, actor.radius)
        if (sharing && features.learningEnabled) learnFromSocialPerception(social, actor.learning, sight, tick)
      },
    })
    const learnedValues = new Map<string, number>()
    if (features.learningEnabled) {
      for (const row of snapshotActionStats(actor.learning.actionStats, tick).aggregates) {
        learnedValues.set(row.actionId, row.estimatedValue * (1 - row.uncertainty))
      }
    }
    const cooperation = sharing ? Math.max(0, ...frame.nearbyPeers.map(p =>
      affinity(social, actor.id, p.agentId) * (agent.personality.motivation ?? 0.5) * 2)) : 0
    const selection = evaluateEnvironmentCandidates(frame, { actions: state.actions.ordered, items: state.items,
      cooldowns: agent.cooldowns, failures: agent.failures, inspectedObjectIds: agent.inspected,
      learnedValues, personality: agent.personality, cooperation: Math.min(1, cooperation) })
    return { actor, frame, selection }
  }

  private share(round: Round, social: SocialRuntimeState, world: MessageWorldView) {
    const { frame, actor } = round
    const { tick } = frame
    const peer = frame.nearbyPeers.find(p => affinity(social, actor.id, p.agentId) >= this.features.options.socialKnowledge.trust)
    if (!peer) return
    const fact = frame.facts.find(f => (f.clue || f.coop || f.pickup?.remainingQuantity || f.opportunity || f.barrier) &&
      !actor.visited.has(peer.agentId + ':' + f.objectId))
    if (!fact) return
    const subject = `object:${fact.objectId}` as const
    const recipient = this.actors.find(a => a.id === peer.agentId)!
    const sent = sendSocialMessage(social, { type: 'clue', from: actor.id, to: peer.agentId,
      clue: { subject, position: fact.position, confidence: fact.confidence, source: 'sight',
        observedTick: tick, originAgentId: actor.id, hops: 0 } }, tick, world,
    { beliefStates: new Map([[recipient.id, recipient.memory]]) })
    if (!sent.result.ok) return
    actor.visited.add(peer.agentId + ':' + fact.objectId)
    const report = social.sharedMemory.provenanceByAgent.get(peer.agentId)?.at(-1)
    if (report?.applied && report.deliveredTick === tick && report.subject === subject) {
      this.features.record(tick, peer.agentId, { type: 'knowledgeReceived',
        report: { subject, from: actor.id, receivedTick: tick, observedTick: tick, hops: 0, confidence: report.scaledConfidence } })
    }
  }

  private execute(round: Round, step: NonNullable<ReturnType<typeof choose>>, social: SocialRuntimeState) {
    const { state, features } = this
    const { tick } = state
    const { actor } = round
    const intent = this.intents.get(actor.id)!
    const action = state.actions.byId.get(step.actionId)!
    const entry = state.actions.v1Registry.find(e => e.definition.id === action.id)!
    const job = this.agreements.assignments.get(actor.id)
    const travel = action.v1Handler === 'move'
    const agent = state.agents.get(actor.id)!
    if (!travel || !intent.started) {
      const override = features.options.worldActions.find(row => row.actionId === action.id && row.targetObjectId === step.target)
      const result = executeEnvironmentAction(state, actor.id, action.id, {
        partnerId: action.kind === 'coopSwitch' && job ? job.partner : null,
        failsExecution: () => features.fails(actor, tick, action.id) ||
          (!!override && override.successProbability < 1 && actor.streams.get('world').next() >= override.successProbability),
      })
      if (override && result.status !== 'rejected' && result.reason !== 'holdingPlates') {
        agent.cooldowns.set(action.id, Math.max(agent.cooldowns.get(action.id) ?? 0, tick + override.cooldownTicks))
      }
      const success = result.status === 'success'
      const holding = result.reason === 'holdingPlates'
      actor.lastAction = entry.definition
      actor.lastActionTargetId = step.target
      if (step.target && !travel && !holding) features.record(tick, actor.id, {
        type: 'worldAction', actionId: action.id, target: `object:${step.target}`,
        outcome: success ? 'applied' : result.status === 'rejected' ? 'blocked' : 'failed',
      })
      if (action.kind === 'coopSwitch' && !holding || action.kind === 'requestAssistance' && !success) {
        this.agreements.resolve(state, social, actor.id, success)
      }
      if (!travel && !holding) {
        features.feedback(actor, recordActionLearningEpisode(actor, {
          tick, actionId: action.id, actionKind: entry.kind, targetId: step.target,
          targetKind: round.frame.facts.find(f => f.objectId === step.target)?.kind ?? null,
          outcome: success ? 'success' : result.status === 'partial' ? 'partial' : 'failure',
          eventSequence: state.eventSeq, detail: result.reason ?? action.name,
          isCooperative: action.kind === 'coopSwitch', adaptive: true, penalizeFailures: true,
        }))
      }
      if (!success) {
        if (!holding) {
          agent.cooldowns.set(action.id, Math.max(agent.cooldowns.get(action.id) ?? 0, tick + 12))
          invalidate(intent, 'failure', tick)
        }
        return
      }
      if (!travel) {
        actor.remaining = action.cost.durationTicks
        if (intent.plan[0]?.actionId === action.id) intent.plan.shift()
        return
      }
      intent.started = true
    }
    const walls = [...state.objects.records.values()].filter(isRecordSolid).map(toV1WorldObject)
    const path = move(agent, intent.waypoint ?? intent.destination, state.scenario.width, state.scenario.height,
      walls, [...state.agents.values()].filter(a => a.status === 'active'), 1 + actor.abilities.moveSpeed)
    const start = path[0]!
    const moved = Math.hypot(agent.position.x - start.x, agent.position.y - start.y) > 1e-6
    intent.stalled = moved ? 0 : intent.stalled + 1
    if (moved && step.target === null &&
        round.frame.facts.some(f => actor.memory.objects.get(`object:${f.objectId}`)?.firstSeenTick === tick)) {
      features.feedback(actor, recordActionLearningEpisode(actor, {
        tick, actionId: action.id, actionKind: 'explore', outcome: 'success', targetId: null, discovery: true,
        targetKind: null, detail: 'Survey discovered an object', eventSequence: null, adaptive: true,
      }))
    }
    if (intent.stalled === 6) features.feedback(actor, recordActionLearningEpisode(actor, {
      tick, actionId: action.id, actionKind: 'navigate', outcome: 'failure', targetId: step.target,
      targetKind: null, detail: 'Route blocked', eventSequence: null, penalizeFailures: true,
    }))
  }

  advance(social: SocialRuntimeState, objects: Map<string, WorldObject>) {
    const { state, features, actors, agreements } = this
    stepEnvironmentTick(state)
    const { tick } = state
    this.sync()
    const world = buildMessageWorldView(actors, projectObjectsToV1(state.objects), true)
    stepSocialRuntime(social, tick, world)
    features.decay(tick, state.scenario.tickLimit)
    const rounds = new Map<AgentId, Round>()
    for (const actor of actors) {
      if (actor.result.status !== 'active') continue
      actor.remaining = Math.max(0, actor.remaining - 1)
      features.emergence(actor, stepLearningDecay(actor.learning, tick))
      rounds.set(actor.id, this.observe(actor, social))
    }
    const requests = new Map<AgentId, string>()
    const prev = new Map([...agreements.assignments].map(([id, job]) => [id, job.phase]))
    if (features.options.experiments.socialKnowledge) {
      agreements.advance(state, social, rounds)
      for (const round of rounds.values()) {
        if (round.actor.remaining) continue
        const request = agreements.propose(state, social, round, rounds)
        if (request) requests.set(round.actor.id, request)
      }
    }
    const actions = new Map<Round, NonNullable<ReturnType<typeof choose>>>()
    for (const [id, round] of rounds) {
      const { actor } = round
      const job = agreements.assignments.get(id)
      const intent = this.intents.get(id)!
      if (job?.phase === 'fallback' && prev.get(id) !== 'fallback') invalidate(intent, 'cooperation', tick)
      if (actor.remaining && !(job?.phase === 'fallback' && prev.get(id) !== 'fallback')) continue
      const step = choose(state, social, round, intent, job, requests.get(id))
      const record = decisionRecord(round, step?.actionId ?? null)
      actor.lastDecision = record
      actor.lastPlanning = { goalId: intent.goal, nodes: intent.nodes, selected: record.selected,
        status: intent.plan.length ? 'found' : 'noGoal',
        steps: intent.plan.map(s => ({ actionId: s.actionId, targetId: s.target })) }
      if (step) actions.set(round, step)
    }
    // Everyone decides from the same pre-action frame. Rotate contested execution.
    const order = [...rounds.values()]
    const offset = (tick - 1) % Math.max(1, order.length)
    for (const round of order.slice(offset).concat(order.slice(0, offset))) {
      const step = actions.get(round)
      if (step) this.execute(round, step, social)
      else round.actor.velocity.x = round.actor.velocity.y = 0
      if (features.options.experiments.socialKnowledge && tick % 12 === 1) this.share(round, social, world)
    }
    this.sync()
    const projected = projectObjectsToV1(state.objects)
    const changed = projected.length !== objects.size || projected.some(o => {
      const previous = objects.get(o.id)
      return previous?.active !== o.active || previous.position.x !== o.position.x || previous.position.y !== o.position.y
    })
    objects.clear()
    for (const o of projected) objects.set(o.id, o)
    const crossings = []
    for (const [id, { actor }] of rounds) {
      const agent = state.agents.get(id)!
      const job = agreements.assignments.get(id)
      if (job && job.phase !== prev.get(id) && (job.phase === 'fulfilled' || job.phase === 'fallback')) {
        const success = job.phase === 'fulfilled'
        if (!success && this.intents.get(id)!.invalidation !== 'cooperation') {
          invalidate(this.intents.get(id)!, 'cooperation', tick)
        }
        features.feedback(actor, recordSocialLearningEpisode(actor, { tick, actionId: job.action, counterpartId: job.partner,
          outcome: success ? 'success' : 'failure', cooperative: true, tags: ['cooperative', success ? 'alliance' : 'setback'],
          eventSequence: state.eventSeq, detail: job.role + ' ' + job.phase }))
      }
      const goal = state.scenario.objectives.find(g => hasItems(agent.inventory, g.requiredItems, tick) &&
        g.requiredClues.every(c => agent.clues.has(c)) &&
        evaluate(g.completeWhen, agent.stats, objects, o => overlapsObject(agent.position, agent.radius, o)))
      if (!goal) continue
      agent.status = 'finished'
      actor.result = { status: 'finished', finishTick: tick }
      this.intents.get(id)!.plan = []
      crossings.push({ agentId: id, objectiveId: goal.id })
      features.feedback(actor, recordGoalLearningEpisode(actor, { tick, objectiveId: goal.id, isFinish: true,
        eventSequence: state.eventSeq }))
    }
    return { changed, crossings }
  }

  snapshot(social: SocialRuntimeState): NonNullable<FeatureSnapshot['environment']> {
    const checksum = fnv1a32(canonicalJson([serializeEnvironmentState(this.state), serializeSocialRuntime(social),
      [...this.intents], [...this.agreements.assignments]]))
    return { checksum, agents: this.actors.map(actor => {
      const agentId = actor.id
      const agent = this.state.agents.get(agentId)!
      const { plan, strategy, nodes, replans, invalidation } = this.intents.get(agentId)!
      const job = this.agreements.assignments.get(agentId)
      return { agentId, plan, strategy, nodes, replans, invalidation,
        role: job?.role ?? null, partner: job?.partner ?? null, phase: job?.phase ?? null,
        inventory: agent.inventory.entries.map(({ itemId, quantity }) => ({ itemId, quantity })),
        clues: [...agent.clues].sort(),
        relationships: this.actors.filter(a => a.id !== agentId).map(({ id: peer }) => ({ peer,
          trust: getRelationshipSnapshot(social.relationships, agentId, peer).trust,
          reliability: getObservedReliability(social.reliability, agentId, peer).score })),
      }
    }) }
  }
}
