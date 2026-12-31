import type { AgentId } from '@traitverse/schema/index'
import type { Actor } from '../simulation/model'
import { acceptNegotiation, cancelNegotiation, declineNegotiation, dissolveManagedAlliance,
  evaluateNegotiation, openNegotiation, recordRoleOutcome, renegotiateNegotiation } from '../social/negotiation'
import { getRelationshipSnapshot } from '../social/relationships'
import { getObservedReliability } from '../social/reliability'
import type { SocialRuntimeState } from '../social/types'
import type { EnvironmentPerceptionFrame, EnvironmentRuntimeState, EnvironmentSelectionResult } from './types'

export interface Round {
  actor: Actor
  frame: EnvironmentPerceptionFrame
  selection: EnvironmentSelectionResult
}

export interface Assignment {
  partner: AgentId
  role: 'coordinator' | 'anchor'
  plate: string
  controller: string
  action: string
  negotiation: string
  deadline: number
  phase: 'proposed' | 'accepted' | 'fulfilled' | 'fallback'
}

export function affinity(social: SocialRuntimeState, from: AgentId, to: AgentId) {
  const edge = getRelationshipSnapshot(social.relationships, from, to)
  return (edge.trust + getObservedReliability(social.reliability, from, to).score) / 2
}

function independentGain(round: Round) {
  return Math.max(0, ...round.selection.candidates.map(c =>
    c.feasible && c.category !== 'assistance' ? c.utility : 0))
}

/** Each pair owns one live agreement. Only a held, accepted assignment permits activation. */
export class PlateAgreements {
  readonly assignments = new Map<AgentId, Assignment>()

  propose(state: EnvironmentRuntimeState, social: SocialRuntimeState, round: Round, rounds: Map<AgentId, Round>) {
    const { actor, frame, selection } = round
    const id = actor.id
    const previous = this.assignments.get(id)
    if (previous && (previous.phase !== 'fallback' || previous.deadline > state.tick)) return null
    const request = selection.candidates.filter(c => c.feasible).filter(c => c.kind === 'requestAssistance' &&
      frame.facts.some(f => f.objectId === c.targetObjectId && f.coop && !f.coop.active))
      .sort((a, b) => b.utility - a.utility)[0]
    if (!request || !request.targetObjectId || request.utility < independentGain(round)) return null
    const controller = request.targetObjectId
    const fact = frame.facts.find(f => f.objectId === controller)
    const mechanic = state.objects.records.get(controller)?.object.mechanic
    if (!fact?.coop || !fact.active || fact.coop.active || mechanic?.kind !== 'coopSwitch' ||
        mechanic.requiredAgents !== 2 || frame.stats.energy < 0.15) return null
    const activate = state.actions.ordered.find(a => a.kind === 'coopSwitch' && a.targetObjectId === controller)
    if (!activate) return null
    const plates = mechanic.plateIds.filter(pid => frame.facts.some(f => f.objectId === pid && f.active))
    if (plates.length < 2) return null
    const self = state.agents.get(id)!
    const peer = frame.nearbyPeers.filter(p => {
      const other = this.assignments.get(p.agentId)
      return (!other || (other.phase === 'fallback' && other.deadline <= state.tick)) &&
        p.distance <= Math.min(mechanic.assistRequestRange, state.actions.byId.get(request.actionId)!.prerequisites.maxPartnerDistance ?? Infinity) &&
        (mechanic.teamMode === 'anyTeam' || (self.teamId !== null && p.teamId === self.teamId)) &&
        rounds.has(p.agentId)
    }).sort((a, b) => affinity(social, id, b.agentId) - affinity(social, id, a.agentId) ||
      a.distance - b.distance || (a.agentId < b.agentId ? -1 : 1))[0]
    if (!peer) return null
    const partner = peer.agentId
    const fit = (a: Actor) => a.abilities.interactionSkill + a.abilities.planningCapacity + a.dimensions.planning
    const qualified = [id, partner].filter(member => {
      const view = rounds.get(member)!.frame
      const pre = activate.prerequisites
      return view.stats.confidence >= pre.minConfidence && view.stats.energy >= activate.cost.energy &&
        view.stats.morale >= activate.cost.morale && view.stats.focus >= activate.cost.focus &&
        [...pre.requiredItems, ...activate.cost.consumeItems].every(item =>
          view.ownItems.some(row => row.itemId === item.itemId && row.quantity >= item.quantity)) &&
        [...pre.requiredTools, ...activate.cost.tools].every(tool =>
          (view.ownToolDurability[tool.toolKind] ?? 0) >= tool.minDurability) &&
        pre.requiredClues.every(clue => view.ownClues.includes(clue))
    }).sort((a, b) => fit(rounds.get(b)!.actor) - fit(rounds.get(a)!.actor) || (a < b ? -1 : 1))
    const coordinator = qualified[0]
    if (!coordinator) return null
    const anchor = coordinator === id ? partner : id
    const deadline = state.tick + Math.min(60, state.planningBudget.maxHorizonTicks)
    const terms = openNegotiation(social.negotiations, {
      kind: 'alliance', initiatorId: id, targetId: partner, ttlTicks: Math.min(12, deadline - state.tick),
      terms: { scope: 'objective', objectiveId: controller, durationTicks: deadline - state.tick,
        expectedMutualGain: 0.95, roles: { [coordinator]: 'coordinator', [anchor]: 'anchor' } },
    }, state.tick, social)
    if (!terms.ok) return null
    const common = { controller, action: activate.id, negotiation: terms.negotiation.id, deadline, phase: 'proposed' as const }
    this.assignments.set(coordinator, { ...common, partner: anchor, role: 'coordinator', plate: plates[0]! })
    this.assignments.set(anchor, { ...common, partner: coordinator, role: 'anchor', plate: plates[1]! })
    return request.actionId
  }

  advance(state: EnvironmentRuntimeState, social: SocialRuntimeState, rounds: Map<AgentId, Round>) {
    for (const [id, job] of this.assignments) {
      if (job.role !== 'coordinator' || job.phase === 'fulfilled' || job.phase === 'fallback') continue
      const neg = social.negotiations.negotiations.get(job.negotiation)
      const partner = this.assignments.get(job.partner)!
      const a = rounds.get(id), b = rounds.get(job.partner)
      const live = (round: Round, task: Assignment) => round.frame.stats.energy >= 0.15 &&
        round.frame.facts.some(f => f.objectId === task.plate && f.active) &&
        round.frame.facts.some(f => f.objectId === task.controller && f.active && f.coop && !f.coop.active)
      if (!neg || !a || !b || !live(a, job) || !live(b, partner) || state.tick >= job.deadline ||
          !a.frame.nearbyPeers.some(p => p.agentId === job.partner) || !b.frame.nearbyPeers.some(p => p.agentId === id)) {
        this.resolve(state, social, id, false)
        continue
      }
      if (neg.status === 'open') {
        const responder = neg.responderId
        const other = responder === id ? job.partner : id
        const round = rounds.get(responder)!
        const evaluation = evaluateNegotiation(social.negotiations, neg.id, responder, {
          tick: state.tick, energy: round.frame.stats.energy,
          independentGain: independentGain(round) + 0.45 * (1 - (state.agents.get(responder)!.personality.motivation ?? 0.5)),
          relationship: getRelationshipSnapshot(social.relationships, responder, other),
          reliabilityScore: getObservedReliability(social.reliability, responder, other).score,
        })
        if (evaluation?.decision === 'renegotiate' && evaluation.suggestedTerms &&
            renegotiateNegotiation(social.negotiations, neg.id, responder, evaluation.suggestedTerms,
              state.tick, { hooks: social, ttlTicks: Math.min(6, job.deadline - state.tick) }).ok) continue
        if (evaluation?.decision === 'accept') {
          acceptNegotiation(social.negotiations, neg.id, responder, state.tick, { hooks: social })
        } else declineNegotiation(social.negotiations, neg.id, responder, state.tick, { hooks: social })
      }
      const alliance = neg.allianceId && social.negotiations.alliances.get(neg.allianceId)
      if (!alliance || alliance.status !== 'active' || alliance.objectiveId !== job.controller ||
          alliance.roles[id]?.role !== job.role || alliance.roles[job.partner]?.role !== partner.role ||
          alliance.roles[id]?.status !== 'active' || alliance.roles[job.partner]?.status !== 'active') {
        this.resolve(state, social, id, false)
      } else job.phase = partner.phase = 'accepted'
    }
  }

  resolve(state: EnvironmentRuntimeState, social: SocialRuntimeState, id: AgentId, success: boolean) {
    const job = this.assignments.get(id)!
    const neg = social.negotiations.negotiations.get(job.negotiation)
    const tick = state.tick
    if (neg?.status === 'open') {
      cancelNegotiation(social.negotiations, neg.id, neg.responderId === id ? job.partner : id, tick)
    }
    for (const agentId of [id, job.partner]) {
      const task = this.assignments.get(agentId)!
      task.phase = success ? 'fulfilled' : 'fallback'
      task.deadline = tick + 90
      if (neg?.allianceId) recordRoleOutcome(social.negotiations, {
        allianceId: neg.allianceId, agentId, observerId: task.partner, tick,
        outcome: success ? 'fulfilled' : 'failed',
      }, social)
    }
    if (neg?.allianceId) dissolveManagedAlliance(social.negotiations, neg.allianceId, id, tick,
      { kind: 'mutual', reason: success ? 'activated' : 'replan', hooks: social })
    if (!success) state.assistanceRequests = state.assistanceRequests.map(r =>
      r.objectId === job.controller && r.requesterId === neg?.initiatorId && r.status === 'open'
        ? { ...r, status: 'expired' } : r)
  }
}
