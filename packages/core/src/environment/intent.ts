import type { BarrierStrategy, EnvironmentAction } from '@traitverse/schema/environment/index'
import type { DecisionRecord, WorldObject } from '@traitverse/schema/index'
import { discoverFrontiers, getDecisionObservations } from '../memory/beliefs/store'
import { planRoute } from '../navigation/planner'
import { blocked, clamp } from '../physics/movement'
import type { Point } from '../physics/movement'
import { getInformationClaimsForAgent } from '../social/exchange'
import type { SocialRuntimeState } from '../social/types'
import { getRelationshipSnapshot } from '../social/relationships'
import { BUILTIN_SOCIAL_STRATEGIES, evaluateSocialStrategyDecision } from '../social/strategies'
import type { Assignment, Round } from './cooperation'
import { planEnvironmentDecision } from './planner'
import type { EnvironmentPerceptionFact, EnvironmentRuntimeState } from './types'

type Step = { actionId: string; target: string | null }
export interface Intent {
  plan: Step[]
  strategy: BarrierStrategy | null
  goal: string | null
  destination: Point | null
  waypoint: Point | null
  started: boolean
  stalled: number
  retry: number
  nodes: number
  replans: number
  invalidation: string | null
  horizon: number
  routeRetry: number
  yieldUntil: number
  yielded: string[]
}

export function emptyIntent(): Intent {
  return { plan: [], strategy: null, goal: null, destination: null, waypoint: null, started: false,
    stalled: 0, retry: 0, nodes: 0, replans: 0, invalidation: null, horizon: 0, routeRetry: 0, yieldUntil: 0, yielded: [] }
}

export function invalidate(intent: Intent, reason: string, tick: number) {
  intent.plan = []
  intent.destination = intent.waypoint = null
  intent.started = false
  intent.stalled = 0
  intent.routeRetry = 0
  intent.invalidation = reason
  intent.retry = tick
}

export function decisionRecord(round: Round, selected: string | null): DecisionRecord {
  const { actor, selection, frame } = round
  return { tick: frame.tick, agentId: actor.id, selected, observations: getDecisionObservations(actor.memory, frame.tick, 64),
    alternatives: selection.candidates.map(c => {
      if (!c.feasible) return { feasible: false, actionId: c.actionId,
        reason: c.reason === 'noTarget' || c.reason === 'cooldown' || c.reason === 'cost' ? c.reason : 'precondition' }
      const { recovery, waitPenalty, risk, ...rest } = c.factors
      return { feasible: true, actionId: c.actionId, utility: c.utility,
        factors: { ...rest, progress: rest.progress + recovery, cost: rest.cost + waitPenalty, uncertainty: risk, noise: 0 } }
    }) }
}

function visibleRect(state: EnvironmentRuntimeState, fact: EnvironmentPerceptionFact): WorldObject {
  const meta = state.objects.records.get(fact.objectId)!.object
  return { id: fact.objectId, position: fact.position, width: meta.width, height: meta.height,
    active: fact.active, kind: fact.solid ? 'wall' : meta.v1Kind, actionIds: [] }
}

function approach(state: EnvironmentRuntimeState, round: Round, fact: EnvironmentPerceptionFact): Point {
  const { position, radius } = round.actor
  const rect = visibleRect(state, fact)
  const center = { x: rect.position.x + rect.width / 2, y: rect.position.y + rect.height / 2 }
  if (!fact.solid) return center
  // Approach the middle of a reachable face, away from adjacent divider corners.
  if (position.x < rect.position.x || position.x > rect.position.x + rect.width) {
    return { x: position.x < rect.position.x ? rect.position.x - radius : rect.position.x + rect.width + radius,
      y: clamp(position.y, center.y - rect.height / 4, center.y + rect.height / 4) }
  }
  return { x: center.x, y: position.y < center.y ? rect.position.y - radius : rect.position.y + rect.height + radius }
}

function explore(state: EnvironmentRuntimeState, social: SocialRuntimeState, round: Round) {
  const { actor, frame } = round
  const report = getInformationClaimsForAgent(social.informationExchange, actor.id, { status: 'unverified' })
    .filter(r => r.scaledConfidence > 0 && !frame.facts.some(f => 'object:' + f.objectId === r.subject))
    .sort((a, b) => b.scaledConfidence - a.scaledConfidence)[0]
  if (report) return report.reportedPosition
  const frontier = discoverFrontiers(actor.memory, actor.position, { maxResults: 4, clearance: actor.radius,
    requireReachable: true }).find(f => f.distance > actor.radius * 2)
  if (frontier) return frontier.centroid
  const { width, height } = state.scenario
  return { x: actor.radius + actor.random.next() * (width - 2 * actor.radius),
    y: actor.radius + actor.random.next() * (height - 2 * actor.radius) }
}

function independentPlan(state: EnvironmentRuntimeState, round: Round, intent: Intent, walk: EnvironmentAction | undefined) {
  const { actor, frame, selection } = round
  const agent = state.agents.get(actor.id)!
  const feasible = selection.candidates.filter(c => c.feasible)
  const urgent = feasible.find(c => c.kind === 'rest' && frame.stats.energy < 0.32)
  const actions = state.actions.ordered.filter(a =>
    !(frame.tick < intent.yieldUntil && intent.yielded.includes(a.id)) && a.kind !== 'drop' && a.kind !== 'transfer' &&
    a.kind !== 'dismantleSite' && a.kind !== 'puzzleReset' &&
    (a.kind !== 'rest' || frame.stats.energy < 0.45) && a.strategy !== 'coop' && a.kind !== 'coopSwitch' &&
    a.kind !== 'requestAssistance' && (agent.cooldowns.get(a.id) ?? 0) <= frame.tick)
  // A trait can discount a route, but it cannot grant a tool or reveal a hidden target.
  const preferred = (agent.personality.ego ?? 0) > (agent.personality.discipline ?? 0) ? 'tool' : 'key'
  const result = planEnvironmentDecision(frame, {
    actions, objects: state.scenario.objects, items: state.items, goals: state.scenario.objectives,
    budget: state.planningBudget, preferredStrategy: preferred,
    pruneTransit: true, utilities: new Map(feasible.map(c => [c.actionId, c.utility])),
  })
  intent.nodes = result.nodes
  intent.replans++
  intent.horizon = frame.tick + state.planningBudget.maxHorizonTicks
  intent.goal = result.goalId
  intent.strategy = result.strategyTags.at(-1) ?? null
  intent.plan = result.steps.map(s => ({ actionId: s.actionId, target: s.targetObjectId }))
  if (urgent) intent.plan = [{ actionId: urgent.actionId, target: urgent.targetObjectId }]
  if (intent.plan.length) return
  // Bounded search exhausted. Try an actionable local resource, then seek new evidence.
  const local = feasible.filter(c => actions.some(a => a.id === c.actionId) &&
    (c.kind === 'pickup' || c.kind === 'claimOpportunity' || c.kind === 'exchange' ||
      (c.kind === 'inspect' && c.targetObjectId && !agent.inspected.has(c.targetObjectId))))
    .sort((a, b) => b.utility - a.utility)[0]
  const target = frame.facts.filter(f => f.pickup?.remainingQuantity || (f.clue && !f.clue.discovered) ||
    f.opportunity?.state === 'open' || f.opportunity?.state === 'upcoming' || (f.rest && frame.stats.energy < 0.4))
    .find(f => !f.inContact && f.availableActionIds.some(id => actions.some(a => a.id === id)))
  if (local) intent.plan.push({ actionId: local.actionId, target: local.targetObjectId })
  else if (walk) intent.plan.push({ actionId: walk.id, target: target?.objectId ?? null })
  intent.retry = frame.tick + 12
}

export function choose(state: EnvironmentRuntimeState, social: SocialRuntimeState, round: Round, intent: Intent,
  job: Assignment | undefined, request: string | undefined): Step | null {
  const { frame, actor, selection } = round
  const tick = frame.tick
  const facts = new Map(frame.facts.map(f => [f.objectId, f]))
  const available = (id: string) => selection.candidates.some(c => c.feasible && c.actionId === id)
  const walk = state.actions.ordered.find(a => a.kind === 'navigate' && !a.targetObjectId && available(a.id))
  const wait = state.actions.ordered.find(a => a.kind === 'wait' && available(a.id))
  const hold = wait ? { actionId: wait.id, target: null } : null
  if (job && (job.phase === 'proposed' || job.phase === 'accepted')) {
    intent.strategy = 'coop'
    if (job.phase === 'proposed') return request ? { actionId: request, target: job.controller } : null
    if (facts.get(job.plate)?.inContact) {
      intent.plan = []
      intent.destination = intent.waypoint = null
      const coop = facts.get(job.controller)?.coop
      if (job.role === 'coordinator' && coop?.satisfied && coop.holders.includes(job.partner) &&
          coop.occupiedPlates[coop.holders.indexOf(actor.id)] === job.plate && available(job.action)) {
        return { actionId: job.action, target: job.controller }
      }
      return null
    }
    if (!walk) return null
    intent.plan = [{ actionId: walk.id, target: job.plate }]
  } else {
    for (const step of intent.plan) {
      const action = state.actions.byId.get(step.actionId)!
      const target = step.target && facts.get(step.target)
      if ((action.expiry.expiresAtTick !== null && tick >= action.expiry.expiresAtTick) ||
          (target && target.opportunity && tick >= target.opportunity.endsAtTick)) {
        invalidate(intent, 'expired', tick)
        // Retain the cause through this frame before considering a new destination.
        return null
      }
      if (target && (target.pickup?.remainingQuantity === 0 || target.opportunity?.state === 'exhausted' ||
          target.opportunity?.state === 'expired' || target.construction?.completed || target.puzzle?.solved)) {
        // When a visible ally has collected part of a multi-item plan, leave
        // its remaining inputs available. Never inspect the ally's inventory.
        const team = state.agents.get(actor.id)!.teamId
        const peer = frame.nearbyPeers.find(p => p.teamId && p.teamId === team &&
          Math.hypot(p.position.x - target.position.x, p.position.y - target.position.y) <= actor.radius * 6)
        if (social.negotiations.config.cooperationAllowed && target.pickup && peer) {
          const relationship = getRelationshipSnapshot(social.relationships, actor.id, peer.agentId)
          const decision = evaluateSocialStrategyDecision({
            profile: BUILTIN_SOCIAL_STRATEGIES.balanced, relationship, sameTeam: true,
            cooperationAllowed: true, expectedGain: 0.8, independentGain: 0, energy: frame.stats.energy,
            activeAllianceCount: 0, messagesSentInWindow: 0,
          })
          if (decision.shouldYieldResource && decision.shouldAcceptAlliance) {
            intent.yieldUntil = tick + 60
            intent.yielded = intent.plan.filter(s => state.actions.byId.get(s.actionId)?.kind === 'pickup' &&
              s.target !== target.objectId).map(s => s.actionId)
          }
        }
        invalidate(intent, 'depleted', tick)
        break
      }
    }
    if (intent.plan.length && tick >= intent.horizon) invalidate(intent, 'horizon', tick)
    if (intent.stalled >= 6) invalidate(intent, 'blocked', tick)
    if (intent.plan.length === 0 && tick >= intent.retry) independentPlan(state, round, intent, walk)
  }
  // Travel may already have consumed the simulated wait. Recheck the actual window.
  function skipElapsedWait() {
    const index = intent.plan.findIndex(s => state.actions.byId.get(s.actionId)?.kind !== 'wait')
    if (index > 0 && available(intent.plan[index]!.actionId)) intent.plan.splice(0, index)
  }
  skipElapsedWait()
  const next = intent.plan[0]
  if (!next) return hold
  if (!available(next.actionId)) {
    invalidate(intent, 'prerequisite', tick)
    intent.retry = tick + 2
    return hold
  }
  if (state.actions.byId.get(next.actionId)?.v1Handler !== 'move') return next
  const target = next.target ? facts.get(next.target) : undefined
  if (target?.inContact) {
    intent.plan.shift()
    skipElapsedWait()
    intent.started = false
    intent.destination = intent.waypoint = null
    const action = intent.plan[0]
    if (action && available(action.actionId) && state.actions.byId.get(action.actionId)?.v1Handler !== 'move') return action
    if (!action) intent.retry = tick + 1
    if (action && !available(action.actionId)) invalidate(intent, 'prerequisite', tick)
    return null
  }
  if (target) intent.destination = approach(state, round, target)
  if (!next.target) intent.destination ??= explore(state, social, round)
  const dest = intent.destination
  if (!dest) {
    invalidate(intent, 'lost', tick)
    return null
  }
  const distance = (point: Point) => Math.hypot(point.x - actor.position.x, point.y - actor.position.y)
  if ((!target && distance(dest) < actor.radius) || (!next.target && tick >= intent.retry)) {
    invalidate(intent, 'surveyed', tick)
    return null
  }
  const obstacles = frame.facts.filter(f => f.solid && f.objectId !== next.target).map(f => visibleRect(state, f))
  const blockedPath = (point: Point) => obstacles.find(o => blocked(actor.position, point, o, actor.radius - 1e-7))
  if (intent.waypoint && distance(intent.waypoint) < actor.radius * 0.5) intent.waypoint = null
  const obstruction = blockedPath(intent.waypoint ?? dest)
  if (obstruction) {
    if (facts.get(obstruction.id)?.obstacle) intent.invalidation = 'moving'
    if (tick < intent.routeRetry) return null
    const route = planRoute(actor.position, dest, {
      width: state.scenario.width, height: state.scenario.height, geometryRevision: tick, obstacles,
    }, { clearance: actor.radius, maxIterations: state.planningBudget.maxNodes, maxGridCells: 1024 })
    intent.waypoint = route?.waypoints[0] ?? null
    intent.routeRetry = tick + 3
    if (!intent.waypoint) {
      intent.stalled++
      return null
    }
  }
  return next
}
