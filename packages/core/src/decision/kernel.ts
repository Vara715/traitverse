import { LIMITS } from '@traitverse/schema/shared'
import type { DecisionRecord, Observation, ResolvedV3Options, WorldObject } from '@traitverse/schema/index'
import { interactionKind } from '../actions/registry'
import type { RegisteredAction } from '../actions/registry'
import { evaluateSocialActionCandidates, SOCIAL_ACTION_IDS } from '../actions/social'
import type { SocialActionEntry, SocialActionKind } from '../actions/social'
import { occupiesTeamSwitch, teamSwitchPrefix } from '../interactions/puzzle'
import { getActionValueEstimate } from '../learning/action-stats'
import type { AgentLearningState } from '../learning/types'
import { believedTruth } from './precondition'
import { adjustOffer } from './intelligence'
import type { DecisionModifiers } from './intelligence'
import { scoreAction, selectAction } from './utility'
import type { RejectionReason, UtilityInputs } from './utility'
import type { DecisionEvidence } from './evidence'
import { buildActionContextKey, observedPeers, tuneActions } from './adaptation'
import { discoverFrontiers, getDecisionObservations } from '../memory/beliefs/store'
import { planRoute } from '../navigation/planner'
import type { NavigationMap, PlannedRoute } from '../navigation/types'
import { planDecision } from '../planning/decision'
import type { PlanningDecision, PlanningGoal } from '../planning/decision'
import { clamp, distanceToRect, solid } from '../physics/movement'
import type { Point } from '../physics/movement'
import { byId, copy } from '../simulation/model'
import type { Actor } from '../simulation/model'
import type { AllianceId, MessageWorldView, ProposalId, SocialRuntimeState, SynchronizedPositionSpec } from '../social/types'
import type { AgentId, ObjectId } from '@traitverse/schema/index'

export const DECISION_INTERVAL = 6
export type DecisionHook = (record: Readonly<DecisionRecord>, evidence: Readonly<DecisionEvidence>) => string | null

// A selector can run against a single agent's state without a Run or world object map.
type DecisionActor = Pick<Actor, 'id' | 'position' | 'radius' | 'memory' | 'stats' | 'dimensions' | 'random' |
  'route' | 'visited' | 'inspected' | 'remaining' | 'lastAction' | 'lastFailure' | 'failedAction' |
  'cooldown' | 'experience' | 'failures'>

export interface SocialIntentSpec {
  readonly socialKind: SocialActionKind
  readonly targetAgentId: AgentId | null
  readonly clueSubject?: ObjectId | null | undefined
  readonly proposalId?: ProposalId | null | undefined
  readonly allianceId?: AllianceId | null | undefined
  readonly commitmentId?: string | null | undefined
  readonly commitmentSpec?: SynchronizedPositionSpec | null | undefined
  readonly gateId?: string | null | undefined
  readonly reason?: string | undefined
}

export interface DecisionContext {
  readonly worldActions?: ResolvedV3Options['worldActions'] | undefined
  readonly modifiers?: DecisionModifiers | undefined
  readonly socialRuntime?: SocialRuntimeState | undefined
  readonly socialEntries?: ReadonlyMap<string, SocialActionEntry> | undefined
  readonly worldView?: MessageWorldView | undefined
  readonly planningGoals?: readonly PlanningGoal[] | undefined
  readonly learning?: AgentLearningState | undefined
  readonly contextualLearning?: boolean | undefined
  readonly adaptive?: boolean | undefined
  readonly abilities?: Actor['abilities'] | undefined
}

export interface Intention {
  entry: RegisteredAction
  target: WorldObject | null
  route: PlannedRoute | null
  continuing: boolean
  social?: SocialIntentSpec | undefined
}

function destination(a: DecisionActor, o: WorldObject, neighbors: readonly Observation[]): Point {
  const nearest = { x: clamp(a.position.x, o.position.x, o.position.x + o.width),
    y: clamp(a.position.y, o.position.y, o.position.y + o.height) }
  const clear = (p: Point) => neighbors.every(n => Math.hypot(n.position.x - p.x, n.position.y - p.y) > a.radius * 3)
  if (clear(nearest)) return nearest
  // A long finish line can serve several agents even if its nearest point is occupied.
  for (const offset of [4, -4, 8, -8, 12, -12, 16, -16]) {
    const dx = o.width >= o.height ? offset * a.radius : 0
    const dy = o.width < o.height ? offset * a.radius : 0
    const point = { x: clamp(nearest.x + dx, o.position.x, o.position.x + o.width),
      y: clamp(nearest.y + dy, o.position.y, o.position.y + o.height) }
    if (clear(point)) return point
  }
  if (o.kind === 'goal' && o.height > o.width && o.height > a.radius * 8) {
    const margin = a.radius * 2
    const samples = 6
    const step = (o.height - 2 * margin) / Math.max(1, samples - 1)
    const preferredIdx = [...o.id].reduce((acc, ch) => acc + ch.charCodeAt(0), 0) +
      [...a.id].reduce((acc, ch) => acc + ch.charCodeAt(0), 0)
    for (let k = 0; k < samples; k++) {
      const idx = (preferredIdx + k) % samples
      const point = { x: nearest.x, y: clamp(o.position.y + margin + idx * step, o.position.y, o.position.y + o.height) }
      if (clear(point)) return point
    }
  }
  return nearest
}

function travelPriority(o: WorldObject, a: DecisionActor, registry?: readonly RegisteredAction[], known?: ReadonlyMap<string, WorldObject>) {
  if (solid(o) || a.visited.has(o.id)) return 0
  const nearby = distanceToRect(a.position, o) < a.radius * 15
  if (registry && known && o.actionIds.length > 0 && (o.kind === 'switch' || o.kind === 'puzzle' || o.kind === 'resource')) {
    const bound = registry.filter(entry => entry.definition.handler === 'interact' && o.actionIds.includes(entry.definition.id))
    if (bound.length > 0) {
      const anyPotentiallyOpen = bound.some(entry => {
        // Ignore only the positional requirement when checking if an object interaction is still useful.
        const truth = believedTruth(entry.definition.precondition, a.stats, known, target => target.id === o.id)
        return truth !== false
      })
      if (!anyPotentiallyOpen) return 0
    }
  }
  if (o.kind === 'switch' && !o.active) {
    // Prefer flanking puzzles/resources when a cooperative plate's team-switch action is costly/discouraged.
    const isTeamPlate = o.actionIds.some(id => id.startsWith(teamSwitchPrefix))
    if (isTeamPlate && registry) {
      const sw = registry.find(entry => o.actionIds.includes(entry.definition.id))
      if (sw && sw.definition.energyCost >= 0.08) return 0
    }
    return nearby ? 6 : 2
  }
  if (!o.active) return 0
  if (o.kind === 'goal') return 4
  if (o.kind === 'resource' || o.kind === 'puzzle') return nearby ? 5 : 3
  if (o.kind === 'rest' && a.stats.energy < 0.45) return nearby ? 6 : 3
  if (o.kind === 'checkpoint') return 2
  return 0
}

function findClosedTeamSwitchGate(
  registry: readonly RegisteredAction[],
  known: ReadonlyMap<string, WorldObject>,
): { readonly gateId: string; readonly actionId: string; readonly plates: readonly [WorldObject, WorldObject] } | null {
  const objects = [...known.values()]
  for (const entry of registry) {
    if (!entry.definition.id.startsWith(teamSwitchPrefix)) continue
    const gateEffect = entry.definition.effects.find(e => e.op === 'setObjectActive' && e.value === false)
    if (!gateEffect || gateEffect.op !== 'setObjectActive') continue
    const gate = known.get(gateEffect.objectId)
    if (!gate || !gate.active) continue
    const plates = objects.filter(o => o.kind === 'switch' && o.actionIds.includes(entry.definition.id))
      .sort(byId)
    if (plates.length === 2) {
      return { gateId: gate.id, actionId: entry.definition.id, plates: [plates[0]!, plates[1]!] }
    }
  }
  return null
}

function objectCenter(o: WorldObject): Point {
  return { x: o.position.x + o.width * 0.5, y: o.position.y + o.height * 0.5 }
}

function pickClueToShare(
  actor: DecisionActor,
  known: readonly WorldObject[],
  peerId: AgentId,
  socialRuntime: SocialRuntimeState,
  adaptive = false,
): ObjectId | null {
  const alreadySent = new Set<string>()
  for (const msg of socialRuntime.messaging.history) {
    if (msg.type === 'clue' && msg.from === actor.id && msg.to === peerId) {
      alreadySent.add(msg.clue.subject)
    }
  }
  // In adaptive runs, an agent only knows which clues it sent itself.
  const peerProvenance = adaptive ? undefined : socialRuntime.sharedMemory.provenanceByAgent.get(peerId)
  if (peerProvenance) {
    for (const entry of peerProvenance) {
      if (entry.directFrom === actor.id || entry.originAgentId === actor.id || entry.applied) {
        alreadySent.add(entry.subject)
      }
    }
  }
  const rankKind = (o: WorldObject): number => {
    if (o.id.includes('clue') || o.id.includes('key') || o.id.includes('lock')) return 5
    if (o.kind === 'gate' || o.kind === 'switch') return 4
    if (o.kind === 'puzzle') return 3
    return 0
  }
  const candidates = known
    .filter(o => o.kind !== 'wall' && rankKind(o) > 0 && !alreadySent.has(`object:${o.id}`))
    .sort((a, b) => rankKind(b) - rankKind(a) || byId(a, b))
  return candidates[0] ? (`object:${candidates[0].id}` as ObjectId) : null
}

function routeTo(actor: DecisionActor, map: NavigationMap, point: Point, tick: number, target: WorldObject | null) {
  return planRoute(actor.position, point, map, { clearance: actor.radius,
    cellSize: actor.radius * 1.5, maxGridCells: 1024, maxIterations: 1026 },
  { createdTick: tick, targetObjectId: target ? `object:${target.id}` : null })
}

function explore(actor: DecisionActor, map: NavigationMap, tick: number, seekFrontiers: boolean): PlannedRoute | null {
  // Retain the destination between rounds. Sample a bounded number of alternatives
  // when it is reached or newly observed geometry makes it unreachable.
  if (actor.route?.status === 'active' && actor.route.targetObjectId === null) {
    const route = routeTo(actor, map, actor.route.goal, tick, null)
    if (route) return route
  }
  if (seekFrontiers) {
    const frontiers = discoverFrontiers(actor.memory, actor.position, {
      clearance: actor.radius, maxResults: 3, requireReachable: true,
    })
    for (const frontier of frontiers) {
      if (frontier.distance <= actor.radius * 2) continue
      const route = routeTo(actor, map, frontier.centroid, tick, null)
      if (route) return route
    }
  }
  for (let i = 0; i < 4; i++) {
    const point = { x: actor.radius + actor.random.next() * (map.width - 2 * actor.radius),
      y: actor.radius + actor.random.next() * (map.height - 2 * actor.radius) }
    if (Math.hypot(point.x - actor.position.x, point.y - actor.position.y) <= actor.radius) continue
    const route = routeTo(actor, map, point, tick, null)
    if (route) return route
  }
  return null
}

export function decide(
  actor: DecisionActor,
  baseRegistry: readonly RegisteredAction[],
  tick: number,
  hook?: DecisionHook,
  context?: DecisionContext,
) {
  const observations = getDecisionObservations(actor.memory, tick, LIMITS.observations)
  const known = new Map<string, WorldObject>()
  const confidence = new Map<string, number>()
  const neighbors: Observation[] = []
  for (const obs of observations) {
    if (obs.subject.startsWith('agent:')) { neighbors.push(obs); continue }
    const belief = actor.memory.objects.get(obs.subject as `object:${string}`)
    if (belief && obs.confidence >= actor.memory.config.objectConfidenceThreshold) {
      known.set(belief.object.id, belief.object)
      confidence.set(belief.object.id, obs.confidence)
    }
  }
  const touches = (o: WorldObject) => distanceToRect(actor.position, o) <= actor.radius
  const objects = [...known.values()].sort((a, b) =>
    distanceToRect(actor.position, a) - distanceToRect(actor.position, b) || byId(a, b))
  for (const id of actor.visited) if (!actor.memory.objects.has(`object:${id}`)) actor.visited.delete(id)
  for (const o of objects) if ((o.kind === 'checkpoint' || o.kind === 'gate') && touches(o)) actor.visited.add(o.id)
  const explorationGain = objects.some(o => o.kind === 'goal' && o.active) ? 0.25 : 0.8
  const map: NavigationMap = { width: actor.memory.width, height: actor.memory.height,
    geometryRevision: actor.memory.geometryRevision, obstacles: objects.filter(solid) }
  const alternatives: DecisionRecord['alternatives'] = []
  const intentions = new Map<string, Intention>()
  const evidence: DecisionEvidence = { tick, agentId: actor.id, position: { ...actor.position }, radius: actor.radius,
    stats: { ...actor.stats }, incumbent: actor.lastAction?.id ?? null, remainingTicks: actor.remaining,
    proposed: null, lastFailure: actor.lastFailure, knownObjects: objects, options: [] }
  const socialRuntime = context?.socialRuntime
  const adaptive = context?.adaptive === true
  const contextualLearning = adaptive || context?.contextualLearning === true
  const restricted = adaptive || Boolean(context?.modifiers)
  const { registry, socialEntries } = tuneActions(baseRegistry, context?.socialEntries, context?.abilities, objects)
  const worldView = restricted && context?.worldView
    ? observedPeers(actor.id, context.worldView, neighbors, tick)
    : context?.worldView
  const useExtendedSubsystems = Boolean((socialEntries && socialEntries.size > 0 && socialRuntime && worldView) || context?.planningGoals?.length)
  const closedTeamGate = useExtendedSubsystems ? findClosedTeamSwitchGate(registry, known) : null
  const activeGateCommit = socialRuntime && closedTeamGate
    ? [...socialRuntime.coordination.commitments.values()].find(
        c => (c.status === 'active' || c.status === 'synchronized') &&
          (!restricted || c.participantIds.includes(actor.id)) &&
          (c.objectiveId === closedTeamGate.gateId || c.objectiveId === null),
      ) ?? null
    : null
  const sightPeers = neighbors
    .filter(n => n.source.type === 'sight' && n.subject !== actor.id && (!restricted || n.tick === tick))
    .map(n => ({ position: n.position, radius: actor.radius }))

  // Evaluate social candidates once when social actions are registered in this configuration.
  const socialCandidateMap = new Map<string, ReturnType<typeof evaluateSocialActionCandidates>['candidates'][number]>()
  if (socialRuntime && socialEntries && socialEntries.size > 0 && worldView) {
    const proposeDef = socialEntries.get(SOCIAL_ACTION_IDS.proposeAlliance)?.definition
    const acceptDef = socialEntries.get(SOCIAL_ACTION_IDS.acceptProposal)?.definition
    const combinedCost = clamp(
      (proposeDef?.energyCost ?? 0.02) + (acceptDef?.energyCost ?? 0.01) +
      Math.min(0.45, ((proposeDef?.durationTicks ?? 1) + (acceptDef?.durationTicks ?? 1)) / 90),
      0,
      1,
    )
    const coopGain = closedTeamGate ? 0.9 : 0.45
    const peerForClue = [...worldView.activeAgents]
      .filter(id => id !== actor.id)
      .sort((a, b) => {
        const pa = worldView.positions.get(a)
        const pb = worldView.positions.get(b)
        const da = pa ? Math.hypot(pa.x - actor.position.x, pa.y - actor.position.y) : Infinity
        const db = pb ? Math.hypot(pb.x - actor.position.x, pb.y - actor.position.y) : Infinity
        return da - db || (a < b ? -1 : a > b ? 1 : 0)
      })[0] ?? null
    const clueSubject = peerForClue ? pickClueToShare(actor, objects, peerForClue, socialRuntime, restricted) : null
    const socialSummary = evaluateSocialActionCandidates(
      socialRuntime,
      {
        agentId: actor.id,
        tick,
        beliefState: actor.memory,
        worldView,
        energy: actor.stats.energy,
        dimensions: actor.dimensions,
        targetAgentId: peerForClue,
        clueSubject,
        independentPlayUtility: 0.52,
        expectedCooperationGain: coopGain,
        expectedCost: combinedCost,
        worldDiagonal: Math.hypot(actor.memory.width, actor.memory.height),
        draw: 0.5,
      },
      socialEntries,
    )
    for (const candidate of socialSummary.candidates) {
      socialCandidateMap.set(candidate.actionId, candidate)
    }
  }

  for (const entry of registry) {
    const action = entry.definition
    const socialEntry = socialEntries?.get(action.id)
    if (socialEntry && socialRuntime && worldView) {
      const candidate = socialCandidateMap.get(action.id)
      const details: DecisionEvidence['options'][number] = {
        id: action.id,
        targetId: null,
        destination: null,
        cooldownUntil: actor.cooldown.get(action.id) ?? 0,
        continuing: false,
        inputs: null,
      }
      evidence.options.push(details)
      if (!candidate || !candidate.alternative.feasible) {
        alternatives.push(candidate?.alternative ?? { feasible: false, actionId: action.id, reason: 'precondition' })
        continue
      }
      let route: PlannedRoute | null = null
      let socialSpec: SocialIntentSpec = {
        socialKind: socialEntry.socialKind,
        targetAgentId: candidate.targetAgentId,
      }
      let adjustedAlt = candidate.alternative
      let blockedReason: RejectionReason | null = null

      if ((actor.remaining > 0 && !actor.lastAction?.interruptible) || (actor.cooldown.get(action.id) ?? 0) > tick) {
        blockedReason = 'cooldown'
      } else if (context?.modifiers && believedTruth(action.precondition, actor.stats, known, touches) !== true) {
        blockedReason = 'precondition'
      } else if (socialEntry.socialKind === 'proposeAlliance') {
        if (!closedTeamGate || activeGateCommit || !candidate.targetAgentId) {
          blockedReason = 'noTarget'
        } else {
          const peerPos = worldView.positions.get(candidate.targetAgentId)
          if (!peerPos) {
            blockedReason = 'noTarget'
          } else {
            const [p0, p1] = closedTeamGate.plates
            const c0 = objectCenter(p0)
            const c1 = objectCenter(p1)
            const selfDist0 = Math.hypot(actor.position.x - c0.x, actor.position.y - c0.y)
            const selfDist1 = Math.hypot(actor.position.x - c1.x, actor.position.y - c1.y)
            const selfTarget = selfDist0 <= selfDist1 ? c0 : c1
            const peerTarget = selfDist0 <= selfDist1 ? c1 : c0
            const commitmentSpec: SynchronizedPositionSpec = {
              targetPositions: {
                [actor.id]: selfTarget,
                [candidate.targetAgentId]: peerTarget,
              },
              toleranceRadius: Math.max(2.0, actor.radius * 1.4),
              windowStartTick: tick,
              expiresAtTick: tick + 360,
              requiredHoldTicks: 1,
              objectiveId: closedTeamGate.gateId,
              label: closedTeamGate.gateId,
            }
            socialSpec = {
              socialKind: 'proposeAlliance',
              targetAgentId: candidate.targetAgentId,
              commitmentSpec,
              gateId: closedTeamGate.gateId,
            }
            // High social cost (like in the solo-incentive ruleset) genuinely lowers utility below solo walking.
            const costPenalty = action.energyCost * 2.2 + Math.min(0.45, action.durationTicks / 45)
            if (costPenalty >= 0.4) {
              blockedReason = 'cost'
            } else {
              adjustedAlt = {
                ...adjustedAlt,
                utility: clamp(Math.max(adjustedAlt.utility, 0.78 - costPenalty * 0.4), 0, 1),
              }
            }
          }
        }
      } else if (socialEntry.socialKind === 'acceptProposal' || socialEntry.socialKind === 'refuseProposal') {
        const proposal = restricted
          ? candidate.proposalEvaluation && socialRuntime.coordination.proposals.get(candidate.proposalEvaluation.proposalId)
          : [...socialRuntime.coordination.proposals.values()]
              .find(p => p.recipientId === actor.id && p.status === 'pending' && tick < p.expiresAtTick)
        if (!proposal) {
          blockedReason = 'noTarget'
        } else {
          socialSpec = {
            socialKind: socialEntry.socialKind,
            targetAgentId: proposal.proposerId,
            proposalId: proposal.id,
            gateId: proposal.objectiveId,
            reason: candidate.proposalEvaluation?.reasons[0],
          }
          if (socialEntry.socialKind === 'acceptProposal' && candidate.proposalEvaluation?.decision === 'accept') {
            adjustedAlt = { ...adjustedAlt, utility: clamp(Math.max(adjustedAlt.utility, 0.88), 0, 1) }
          } else if (socialEntry.socialKind === 'refuseProposal' && candidate.proposalEvaluation?.decision === 'refuse') {
            adjustedAlt = { ...adjustedAlt, utility: clamp(Math.max(adjustedAlt.utility, 0.72), 0, 1) }
          }
        }
      } else if (socialEntry.socialKind === 'syncPosition') {
        if (!candidate.targetPosition || !closedTeamGate) {
          blockedReason = 'precondition'
        } else {
          route = routeTo(actor, map, candidate.targetPosition, tick, null)
          if (!route) blockedReason = 'noTarget'
          else {
            details.destination = route.goal
            adjustedAlt = { ...adjustedAlt, utility: clamp(Math.max(adjustedAlt.utility, 0.86), 0, 1) }
          }
        }
      } else if (socialEntry.socialKind === 'syncHold') {
        if (!closedTeamGate) {
          blockedReason = 'precondition'
        } else {
          adjustedAlt = { ...adjustedAlt, utility: clamp(Math.max(adjustedAlt.utility, 0.84), 0, 1) }
        }
      } else if (socialEntry.socialKind === 'shareClue') {
        const clueSubject = candidate.targetAgentId
          ? pickClueToShare(actor, objects, candidate.targetAgentId, socialRuntime, restricted)
          : null
        const costPenalty = action.energyCost * 2 + Math.min(0.4, action.durationTicks / 45)
        if (!clueSubject || !candidate.targetAgentId) {
          blockedReason = 'noTarget'
        } else if (costPenalty >= 0.4) {
          blockedReason = 'cost'
        } else {
          socialSpec = {
            socialKind: 'shareClue',
            targetAgentId: candidate.targetAgentId,
            clueSubject,
          }
          if (costPenalty < 0.25) {
            adjustedAlt = { ...adjustedAlt, utility: clamp(Math.max(adjustedAlt.utility, 0.74 - costPenalty * 0.5), 0, 1) }
          }
        }
      } else if (socialEntry.socialKind === 'departAlliance') {
        const alliance = [...socialRuntime.coordination.alliances.values()]
          .find(a => a.status === 'active' && a.memberIds.includes(actor.id))
        if (!alliance || closedTeamGate) {
          blockedReason = 'precondition'
        } else {
          socialSpec = { socialKind: 'departAlliance', targetAgentId: candidate.targetAgentId, allianceId: alliance.id }
        }
      } else if (socialEntry.socialKind === 'acknowledge' || socialEntry.socialKind === 'request' || socialEntry.socialKind === 'offer') {
        const costPenalty = action.energyCost * 2 + Math.min(0.4, action.durationTicks / 45)
        if (costPenalty >= 0.4) {
          blockedReason = 'cost'
        } else if (socialEntry.socialKind === 'acknowledge') {
          const incoming = socialRuntime.messaging.inboxByAgent.get(actor.id) ?? []
          if (!incoming.length) blockedReason = 'noTarget'
          else adjustedAlt = { ...adjustedAlt, utility: clamp(Math.min(adjustedAlt.utility, 0.35), 0, 1) }
        }
      }

      if (blockedReason) {
        alternatives.push({ feasible: false, actionId: action.id, reason: blockedReason })
        continue
      }
      if (contextualLearning) {
        // Preserve the social candidate's declared factors, including affinity
        // and trust. Record urgency for ready coordination as a contribution
        // instead of overriding the final score with a hidden priority floor.
        const original = candidate.alternative
        const urgency = adjustedAlt.utility - original.utility
        const readiness = clamp(0.65 + 0.25 * actor.stats.energy + 0.1 * actor.dimensions.cooperation, 0, 1)
        const key = buildActionContextKey(action.id, actor.stats.energy, 'agent')
        const history = context?.learning && getActionValueEstimate(context.learning.actionStats, action.id, key, tick)
        const factors = {
          ...original.factors,
          social: clamp(original.factors.social + urgency * readiness, -1, 1),
          learned: history ? 0.07 * history.value * history.confidence : 0,
          repeatedFailure: clamp(original.factors.repeatedFailure - 0.06 * (actor.failures.get(action.id) ?? 0), -1, 0),
        }
        adjustedAlt = { ...original, factors, utility: clamp(Object.values(factors).reduce((sum, value) => sum + value, 0), 0, 1) }
      }
      const competitive = socialEntry.socialKind === 'refuseProposal' || socialEntry.socialKind === 'departAlliance'
      alternatives.push(adjustOffer(adjustedAlt, context?.modifiers, {
        kind: entry.kind, dimensions: actor.dimensions, confidence: 1, congestion: 0,
        failures: actor.failures.get(action.id) ?? 0, progress: 0, information: 0,
      }, 'agent', false, competitive ? 'compete' : 'cooperate'))
      intentions.set(action.id, { entry, target: null, route, continuing: false, social: socialSpec })
      continue
    }

    const continuing = actor.remaining > 0 && actor.lastAction?.id === action.id
    const bound = objects.filter(o => o.actionIds.includes(action.id))
    let target: WorldObject | null = null
    let route: PlannedRoute | null = null
    let reason: RejectionReason | null = null
    if (continuing) route = actor.route
    else if ((actor.remaining > 0 && !actor.lastAction?.interruptible) || (actor.cooldown.get(action.id) ?? 0) > tick) reason = 'cooldown'
    else if (believedTruth(action.precondition, actor.stats, known, touches) !== true) reason = 'precondition'
    else if (actor.stats.energy < action.energyCost) reason = 'cost'
    else if (entry.kind === 'replan' && !actor.failedAction) reason = 'precondition'
    else if (action.id.startsWith(teamSwitchPrefix) && !occupiesTeamSwitch(action.id, actor, sightPeers, objects)) reason = 'precondition'
    else if (entry.kind === 'explore') {
      route = explore(actor, map, tick, adaptive && explorationGain > 0.5)
      if (!route) reason = 'noTarget'
    } else if (entry.kind === 'navigate') {
      const generalTravel = action.id === 'walk' || action.id === 'navigate' ||
        (!bound.length && action.precondition.op === 'always')
      const candidates = generalTravel ? objects : bound
      const priority = (o: WorldObject) => {
        const base = generalTravel ? travelPriority(o, actor, useExtendedSubsystems || adaptive ? registry : undefined, known)
          : Number(!solid(o) && (o.active || o.kind === 'gate') && !actor.visited.has(o.id))
        if (!adaptive || !base) return base
        // Defer the failed destination, not the whole class of actions. Expiry
        // permits a retry after temporary crowding or another agent's edit.
        const failure = actor.lastFailure
        if (failure?.targetId === o.id && tick - failure.tick < DECISION_INTERVAL * 6) return 0
        if (generalTravel && o.kind === 'rest' && actor.stats.energy < 0.25) return 7
        return base
      }
      const ranked = candidates.map(object => ({ object, score: priority(object) }))
        .filter(item => item.score > 0 && !touches(item.object))
        .sort((a, b) => b.score - a.score)
      const navMap: NavigationMap =
        (useExtendedSubsystems || adaptive) && actor.lastFailure?.reason === 'stuck' && sightPeers.length > 0 &&
        (!adaptive || tick - actor.lastFailure.tick <= DECISION_INTERVAL * 8)
          ? {
              ...map,
              obstacles: [
                ...map.obstacles,
                // Keep temporary peer boxes compact because planRoute already inflates obstacles by actor.radius.
                ...sightPeers.map((peer, idx) => {
                  const half = Math.max(0.25, peer.radius * 0.45)
                  return {
                    id: `peer_obs_${idx}`,
                    kind: 'wall' as const,
                    position: {
                      x: Math.max(0, peer.position.x - half),
                      y: Math.max(0, peer.position.y - half),
                    },
                    width: Math.min(map.width, half * 2),
                    height: Math.min(map.height, half * 2),
                    active: true,
                    actionIds: [],
                  }
                }),
              ],
            }
          : map
      for (const { object: o } of ranked.slice(0, 8)) {
        const dest = useExtendedSubsystems && (o.kind === 'resource' || o.kind === 'puzzle')
          ? objectCenter(o)
          : destination(actor, o, neighbors)
        route = routeTo(actor, navMap, dest, tick, o)
        if (!route && navMap !== map) route = routeTo(actor, map, dest, tick, o)
        if (route) { target = o; break }
      }
      if (!route) reason = 'noTarget'
    } else if (action.handler === 'interact') {
      target = bound.find(o => touches(o) && (o.active || o.kind === 'switch') &&
        (entry.kind !== 'collect' || o.kind === 'resource')) ?? null
      if (!target) reason = 'noTarget'
    } else if (action.handler === 'rest') {
      target = bound.find(o => o.active && touches(o)) ?? null
      if (bound.length && !target) reason = 'noTarget'
    }

    const details: DecisionEvidence['options'][number] = { id: action.id, targetId: target?.id ?? null,
      destination: route?.goal ?? null, cooldownUntil: actor.cooldown.get(action.id) ?? 0, continuing, inputs: null }
    evidence.options.push(details)
    if (reason) { alternatives.push({ feasible: false, actionId: action.id, reason }); continue }
    const kind = interactionKind(entry, target)
    const newInspection = kind === 'inspect' && target && actor.inspected.get(target.id) !== target.active
    const usefulEffect = !adaptive ? action.effects.length > 0 : action.effects.some(effect => {
      if (effect.op === 'setObjectActive') return known.get(effect.objectId)?.active !== effect.value
      return effect.delta > 0 ? actor.stats[effect.stat] < 1 : effect.delta < 0 && actor.stats[effect.stat] > 0
    })
    const progress = { explore: 0.15, navigate: target?.kind === 'goal' ? 0.85 : 0.70,
      inspect: usefulEffect || newInspection ? 0.95 : 0, collect: 0.96, rest: 1 - actor.stats.energy, wait: 0.04, replan: 1 }[kind]
    const subject = target
    const crowded = subject && neighbors.some(n => distanceToRect(n.position, subject) < actor.radius * 3)
    let experienceValue = actor.experience.get(action.id) ?? 0
    if ((useExtendedSubsystems || contextualLearning) && context?.learning) {
      const key = contextualLearning ? buildActionContextKey(action.id, actor.stats.energy, target?.kind) : undefined
      const learned = getActionValueEstimate(context.learning.actionStats, action.id, key, contextualLearning ? tick : undefined)
      if (learned.count > 0) {
        const weight = contextualLearning ? (learned.source === 'context' ? 0.75 : 0.35) * learned.confidence : 0.5
        experienceValue = clamp((1 - weight) * experienceValue + weight * learned.value, -1, 1)
      }
    }
    const worldAction = context?.worldActions?.find(row => row.actionId === action.id && row.targetObjectId === target?.id)
    const inputs: UtilityInputs = { kind, dimensions: actor.dimensions, progress,
      information: kind === 'explore' ? explorationGain : newInspection ? 0.35 : 0,
      confidence: target ? confidence.get(target.id)! * (worldAction?.successProbability ?? 1) : 1, congestion: crowded ? 1 : 0,
      experience: experienceValue, failures: actor.failures.get(action.id) ?? 0,
      energyCost: continuing ? 0 : action.energyCost, durationTicks: continuing ? actor.remaining : action.durationTicks,
      draw: actor.random.next() }
    details.inputs = inputs
    alternatives.push(adjustOffer(scoreAction(action.id, inputs), context?.modifiers, inputs, target?.kind ?? null, continuing))
    intentions.set(action.id, { entry, target, route, continuing })
  }
  let selected = selectAction(alternatives, actor.lastAction?.id ?? null)
  const record: DecisionRecord = { agentId: actor.id, tick, observations, alternatives, selected }
  evidence.proposed = selected

  let planning: PlanningDecision | null = null
  if (context?.planningGoals && context.planningGoals.length > 0) {
    const capacity = context.abilities?.planningCapacity ?? 0.5
    planning = planDecision(registry, context.planningGoals, record, evidence, {
      maxNodes: Math.round(128 + capacity * 256), maxDepth: Math.round(6 + capacity * 4),
    })
    // Allow proven multi-step plans to guide navigation/puzzle actions without preempting
    // active social sync/proposal commitments, ready team switches, or ready local interactions.
    const currentIntention = selected ? intentions.get(selected) : undefined
    const currentSocial = currentIntention?.social
    const isUrgentSocial = currentSocial !== undefined && (
      currentSocial.socialKind === 'syncPosition' ||
      currentSocial.socialKind === 'syncHold' ||
      currentSocial.socialKind === 'acceptProposal' ||
      currentSocial.socialKind === 'proposeAlliance' ||
      currentSocial.socialKind === 'shareClue'
    )
    const isReadyTeamSwitch = selected?.startsWith(teamSwitchPrefix) === true
    const isReadyLocalInteraction = currentIntention !== undefined &&
      !currentIntention.social &&
      (currentIntention.entry.definition.handler === 'interact' || currentIntention.entry.definition.handler === 'rest')
    const plannerOverridesWithAction = planning.selected !== null &&
      intentions.get(planning.selected)?.entry.definition.handler === 'interact'
    if (
      planning.status === 'found' &&
      planning.selected !== null &&
      intentions.has(planning.selected) &&
      !isUrgentSocial &&
      !isReadyTeamSwitch &&
      (!isReadyLocalInteraction || plannerOverridesWithAction)
    ) {
      selected = planning.selected
      record.selected = selected
    }
  }

  if (hook) {
    const override = hook(copy(record), copy(evidence))
    if (override !== null && !intentions.has(override)) throw new RangeError('Decision hook selected an infeasible action')
    record.selected = override
  }
  return { record, evidence, intention: record.selected === null ? null : intentions.get(record.selected)!, planning }
}
