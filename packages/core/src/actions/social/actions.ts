import type { ActionDefinition, AgentId, ObjectId, Observation } from '@traitverse/schema/index'
import { LIMITS } from '@traitverse/schema/shared'
import type { DecisionHook } from '../../decision/kernel'
import { SWITCH_MARGIN } from '../../decision/utility'
import { getDecisionObservations } from '../../memory/beliefs/store'
import type { BeliefState } from '../../memory/beliefs/types'
import { buildCluePayloadFromBelief, getBeliefInputsForAgent } from '../../memory/shared/store'
import { byLexicalId, clonePoint } from '../../perception/authoritative'
import { clamp } from '../../physics/movement'
import {
  acceptAllianceProposal,
  getExtendedRelationshipProfile,
  departAlliance,
  evaluateAllianceProposal,
  getActiveAlliancesForAgent,
  getActiveCommitmentsForAgent,
  getInbox,
  getMessageCooldownStatus,
  getRelationshipSnapshot,
  getReplanSignals,
  hasActiveCommitment,
  proposeAlliance,
  refuseAllianceProposal,
  sendSocialMessage,
} from '../../social'
import type {
  AllianceProposalRecord,
  CommitmentId,
  MessageId,
  MessageWorldView,
  SocialMessageType,
  SocialRuntimeState,
} from '../../social'
import { createActionRegistry } from '../registry'
import type { RegisteredAction } from '../registry'
import type {
  SocialActionCandidateEvaluation,
  SocialActionEntry,
  SocialActionExecutionPayload,
  SocialActionExecutionResult,
  SocialActionKind,
  SocialActionOptions,
  SocialActionSelectionSummary,
  SocialBeliefInputs,
  SocialCandidateContext,
  SocialDecisionHookOptions,
} from './types'

export const SOCIAL_ACTION_IDS: Readonly<Record<SocialActionKind, string>> = Object.freeze({
  request: 'social_request',
  offer: 'social_offer',
  shareClue: 'social_share_clue',
  acknowledge: 'social_acknowledge',
  proposeAlliance: 'social_propose_alliance',
  acceptProposal: 'social_accept_proposal',
  refuseProposal: 'social_refuse_proposal',
  departAlliance: 'social_depart_alliance',
  syncPosition: 'social_sync_position',
  syncHold: 'social_sync_hold',
})

export const SOCIAL_ACTION_KINDS: readonly SocialActionKind[] = Object.freeze([
  'request',
  'offer',
  'shareClue',
  'acknowledge',
  'proposeAlliance',
  'acceptProposal',
  'refuseProposal',
  'departAlliance',
  'syncPosition',
  'syncHold',
])

const SOCIAL_SPECS: Readonly<Record<SocialActionKind, {
  readonly name: string
  readonly handler: ActionDefinition['handler']
  readonly baseKind: RegisteredAction['kind']
  readonly durationTicks: number
  readonly energyCost: number
  readonly interruptible: boolean
  readonly requiresTargetAgent: boolean
  readonly requiresRange: boolean
  readonly requiresCooperationAllowed: boolean
  readonly defaultCooldownTicks: number
}>> = Object.freeze({
  request: {
    name: 'Request Help',
    handler: 'wait',
    baseKind: 'wait',
    durationTicks: 1,
    energyCost: 0.01,
    interruptible: true,
    requiresTargetAgent: true,
    requiresRange: true,
    requiresCooperationAllowed: false,
    defaultCooldownTicks: 6,
  },
  offer: {
    name: 'Offer Help',
    handler: 'wait',
    baseKind: 'wait',
    durationTicks: 1,
    energyCost: 0.01,
    interruptible: true,
    requiresTargetAgent: true,
    requiresRange: true,
    requiresCooperationAllowed: false,
    defaultCooldownTicks: 6,
  },
  shareClue: {
    name: 'Share Clue',
    handler: 'wait',
    baseKind: 'wait',
    durationTicks: 1,
    energyCost: 0.005,
    interruptible: true,
    requiresTargetAgent: true,
    requiresRange: true,
    requiresCooperationAllowed: false,
    defaultCooldownTicks: 6,
  },
  acknowledge: {
    name: 'Acknowledge Message',
    handler: 'wait',
    baseKind: 'wait',
    durationTicks: 1,
    energyCost: 0,
    interruptible: true,
    requiresTargetAgent: true,
    requiresRange: true,
    requiresCooperationAllowed: false,
    defaultCooldownTicks: 0,
  },
  proposeAlliance: {
    name: 'Propose Alliance',
    handler: 'wait',
    baseKind: 'wait',
    durationTicks: 2,
    energyCost: 0.02,
    interruptible: true,
    requiresTargetAgent: true,
    requiresRange: true,
    requiresCooperationAllowed: true,
    defaultCooldownTicks: 18,
  },
  acceptProposal: {
    name: 'Accept Proposal',
    handler: 'wait',
    baseKind: 'wait',
    durationTicks: 1,
    energyCost: 0.01,
    interruptible: true,
    requiresTargetAgent: true,
    requiresRange: true,
    requiresCooperationAllowed: true,
    defaultCooldownTicks: 0,
  },
  refuseProposal: {
    name: 'Refuse Proposal',
    handler: 'wait',
    baseKind: 'wait',
    durationTicks: 1,
    energyCost: 0,
    interruptible: true,
    requiresTargetAgent: true,
    requiresRange: false,
    requiresCooperationAllowed: false,
    defaultCooldownTicks: 0,
  },
  departAlliance: {
    name: 'Depart Alliance',
    handler: 'wait',
    baseKind: 'wait',
    durationTicks: 1,
    energyCost: 0,
    interruptible: true,
    requiresTargetAgent: false,
    requiresRange: false,
    requiresCooperationAllowed: false,
    defaultCooldownTicks: 0,
  },
  syncPosition: {
    name: 'Move to Sync Position',
    handler: 'move',
    baseKind: 'navigate',
    durationTicks: 6,
    energyCost: 0.02,
    interruptible: true,
    requiresTargetAgent: false,
    requiresRange: false,
    requiresCooperationAllowed: true,
    defaultCooldownTicks: 0,
  },
  syncHold: {
    name: 'Hold Sync Position',
    handler: 'wait',
    baseKind: 'wait',
    durationTicks: 1,
    energyCost: 0.005,
    interruptible: true,
    requiresTargetAgent: false,
    requiresRange: false,
    requiresCooperationAllowed: true,
    defaultCooldownTicks: 0,
  },
})

/**
 * Build a V1-schema-compatible registered action entry for one social primitive.
 */
export function defineSocialAction(
  socialKind: SocialActionKind,
  options: SocialActionOptions = {},
): SocialActionEntry {
  const spec = SOCIAL_SPECS[socialKind]
  const definition: ActionDefinition = {
    id: options.id ?? SOCIAL_ACTION_IDS[socialKind],
    name: options.name ?? spec.name,
    handler: spec.handler,
    precondition: options.precondition ?? { op: 'always' },
    effects: options.effects ?? [],
    durationTicks: options.durationTicks ?? spec.durationTicks,
    energyCost: options.energyCost ?? spec.energyCost,
    interruptible: options.interruptible ?? spec.interruptible,
  }
  return {
    definition,
    kind: spec.baseKind,
    socialKind,
    requiresTargetAgent: spec.requiresTargetAgent,
    requiresRange: spec.requiresRange,
    requiresCooperationAllowed: spec.requiresCooperationAllowed,
    defaultCooldownTicks: options.defaultCooldownTicks ?? spec.defaultCooldownTicks,
  }
}

export function createSocialActionDefinitions(
  options?: {
    readonly kinds?: readonly SocialActionKind[] | undefined
    readonly overrides?: Readonly<Partial<Record<SocialActionKind, SocialActionOptions>>> | undefined
  },
): ActionDefinition[] {
  const kinds = options?.kinds ?? SOCIAL_ACTION_KINDS
  return kinds.map(kind => defineSocialAction(kind, options?.overrides?.[kind]).definition)
}

/**
 * Register social actions alongside any base scenario definitions using the
 * existing core `createActionRegistry`, preserving IDs, costs, and predicates.
 */
export function createSocialActionRegistry(
  baseDefinitions: readonly ActionDefinition[] = [],
  options?: {
    readonly kinds?: readonly SocialActionKind[] | undefined
    readonly overrides?: Readonly<Partial<Record<SocialActionKind, SocialActionOptions>>> | undefined
  },
): {
  readonly registry: readonly RegisteredAction[]
  readonly socialEntries: ReadonlyMap<string, SocialActionEntry>
} {
  const kinds = options?.kinds ?? SOCIAL_ACTION_KINDS
  const baseIds = new Set(baseDefinitions.map(d => d.id))
  const socialEntries = new Map<string, SocialActionEntry>()
  const additions: ActionDefinition[] = []
  const kindOverrides = new Map<string, RegisteredAction['kind']>()

  for (const kind of kinds) {
    const entry = defineSocialAction(kind, options?.overrides?.[kind])
    socialEntries.set(entry.definition.id, entry)
    kindOverrides.set(entry.definition.id, entry.kind)
    if (!baseIds.has(entry.definition.id)) {
      if (baseDefinitions.length + additions.length >= LIMITS.actions) {
        throw new RangeError('Too many action definitions when registering social actions')
      }
      additions.push(entry.definition)
    }
  }
  const registry = createActionRegistry([...baseDefinitions, ...additions], kindOverrides)
  return { registry, socialEntries }
}

export function getSocialDecisionObservations(
  beliefState: BeliefState,
  currentTick: number,
  maxCount?: number,
): Observation[] {
  return getDecisionObservations(beliefState, currentTick, maxCount)
}

/**
 * Assemble structured social belief inputs for an agent's decision step.
 * Exposes only observations, scoped shared memory, relationships, active
 * proposals/alliances/commitments, and replan signals belonging to `agentId`.
 */
export function buildSocialBeliefInputs(
  runtime: SocialRuntimeState,
  agentId: AgentId,
  beliefState: BeliefState,
  tick: number,
  maxObservations?: number,
): SocialBeliefInputs {
  if (beliefState.agentId !== agentId) throw new RangeError('Social beliefs must belong to the acting agent')
  const observations = getDecisionObservations(beliefState, tick, maxObservations)
  const sharedView = getBeliefInputsForAgent(runtime.sharedMemory, agentId, tick)
  const peerIds = new Set<AgentId>()
  for (const id of runtime.agents) if (id !== agentId) peerIds.add(id)
  for (const id of beliefState.agents.keys()) if (id !== agentId) peerIds.add(id)
  const relationships = [...peerIds]
    .sort(byLexicalId)
    .map(peerId => getRelationshipSnapshot(runtime.relationships, agentId, peerId))

  const isProposalDelivered = (proposal: AllianceProposalRecord): boolean => {
    if (!proposal.messageId) return true
    const message = runtime.messaging.messageIndex.get(proposal.messageId)
    if (!message) return true
    return message.provenance.status === 'delivered'
  }
  const incomingProposals = [...runtime.coordination.proposals.values()]
    .filter(
      p =>
        p.recipientId === agentId &&
        p.status === 'pending' &&
        tick < p.expiresAtTick &&
        isProposalDelivered(p),
    )
    .sort((a, b) => byLexicalId(a.id, b.id))
  const outgoingProposals = [...runtime.coordination.proposals.values()]
    .filter(p => p.proposerId === agentId && p.status === 'pending' && tick < p.expiresAtTick)
    .sort((a, b) => byLexicalId(a.id, b.id))

  return {
    agentId,
    tick,
    cooperationAllowed: runtime.coordination.config.cooperationAllowed,
    observations,
    clueProvenance: sharedView.recentClues,
    sharedBeliefs: sharedView.sharedBeliefs,
    activeNotes: sharedView.activeNotes,
    relationships,
    pendingIncomingMessages: getInbox(runtime.messaging, agentId, tick),
    incomingProposals,
    outgoingProposals,
    activeAlliances: getActiveAlliancesForAgent(runtime.coordination, agentId),
    activeCommitments: getActiveCommitmentsForAgent(runtime.coordination, agentId),
    replanSignals: getReplanSignals(runtime.coordination, agentId),
  }
}

function inMessageRange(worldView: MessageWorldView, from: AgentId, to: AgentId, maxRange: number): boolean {
  const a = worldView.positions.get(from)
  const b = worldView.positions.get(to)
  if (!a || !b) return false
  if (Math.hypot(b.x - a.x, b.y - a.y) > maxRange + 1e-9) return false
  return true
}

function effectiveRangeForType(runtime: SocialRuntimeState, type: SocialMessageType): number {
  return runtime.messaging.config.rangeByType[type] ?? runtime.messaging.config.maxRange
}

function messageRangeForSocialKind(runtime: SocialRuntimeState, kind: SocialActionKind): number {
  const type = messageTypeForSocialKind(kind)
  if (type) return effectiveRangeForType(runtime, type)
  if (kind === 'acceptProposal') return effectiveRangeForType(runtime, 'acknowledgment')
  return runtime.messaging.config.maxRange
}

function isSocialMessageId(value: string): value is MessageId {
  return value.startsWith('msg:')
}

function findShareableClueSubject(
  beliefState: BeliefState,
  tick: number,
  maxClueHops: number,
  preferred?: ObjectId | AgentId | null,
) {
  const candidates = preferred
    ? [preferred]
    : [
        ...[...beliefState.objects.keys()].sort(byLexicalId),
        ...[...beliefState.agents.keys()].sort(byLexicalId),
      ]
  for (const subject of candidates) {
    const clue = buildCluePayloadFromBelief(beliefState, subject, tick, {
      maxClueHops,
    })
    if (clue) return clue
  }
  return null
}

function messageTypeForSocialKind(kind: SocialActionKind): SocialMessageType | null {
  switch (kind) {
    case 'request': return 'request'
    case 'offer': return 'offer'
    case 'shareClue': return 'clue'
    case 'acknowledge': return 'acknowledgment'
    case 'proposeAlliance': return 'allianceProposal'
    default: return null
  }
}

function pickNearestPeer(agentId: AgentId, worldView: MessageWorldView): AgentId | null {
  const own = worldView.positions.get(agentId)
  if (!own) return null
  let best: { id: AgentId; dist: number } | null = null
  const peers = [...worldView.activeAgents].filter(id => id !== agentId).sort(byLexicalId)
  for (const id of peers) {
    const pos = worldView.positions.get(id)
    if (!pos) continue
    const dist = Math.hypot(pos.x - own.x, pos.y - own.y)
    if (!best || dist < best.dist - 1e-9) {
      best = { id, dist }
    }
  }
  return best?.id ?? null
}

/**
 * Evaluate registered social actions against an agent's belief inputs,
 * relationships, cooldowns, delivery range, and independent-play baseline so
 * both cooperation and independent play remain feasible when allowed.
 */
export function evaluateSocialActionCandidates(
  runtime: SocialRuntimeState,
  context: SocialCandidateContext,
  entries?: ReadonlyMap<string, SocialActionEntry>,
): SocialActionSelectionSummary {
  const socialEntries = entries ?? new Map(SOCIAL_ACTION_KINDS.map(k => {
    const e = defineSocialAction(k)
    return [e.definition.id, e] as const
  }))
  const inputs = buildSocialBeliefInputs(runtime, context.agentId, context.beliefState, context.tick)
  const independentPlayUtility = clamp(context.independentPlayUtility ?? 0.5, 0, 1)
  const draw = context.draw ?? 0.5
  const cooperationGain = clamp(context.expectedCooperationGain ?? 0.65, 0, 1)
  const expectedCost = clamp(context.expectedCost ?? 0.12, 0, 1)
  const candidates: SocialActionCandidateEvaluation[] = []
  const profileFor = (partner: AgentId) => getExtendedRelationshipProfile(
    runtime.relationships, runtime.reliability, context.agentId, partner,
    { dimensions: context.dimensions, cooperationAllowed: inputs.cooperationAllowed },
  )

  const sortedEntries = [...socialEntries.values()].sort((a, b) => byLexicalId(a.definition.id, b.definition.id))
  for (const entry of sortedEntries) {
    const actionId = entry.definition.id
    const kind = entry.socialKind
    let reason: 'precondition' | 'cost' | 'cooldown' | 'noTarget' | null = null
    let targetAgentId: AgentId | null = context.targetAgentId ?? pickNearestPeer(context.agentId, context.worldView)
    if (kind === 'acknowledge') {
      targetAgentId = inputs.pendingIncomingMessages[0]?.from ?? null
    } else if (kind === 'acceptProposal' || kind === 'refuseProposal') {
      targetAgentId = inputs.incomingProposals[0]?.proposerId ?? null
    }
    let targetPosition = null
    let proposalEvaluation = null
    let progress = 0
    let information = 0
    let confidence = 1
    let socialSignal = 0

    if (entry.requiresCooperationAllowed && !inputs.cooperationAllowed) {
      reason = 'precondition'
    } else if (context.energy < entry.definition.energyCost) {
      reason = 'cost'
    } else {
      const msgType = messageTypeForSocialKind(kind)
      if (msgType && targetAgentId) {
        const cd = getMessageCooldownStatus(runtime.messaging, context.agentId, targetAgentId, msgType, context.tick)
        if (cd.blocked) reason = 'cooldown'
      }
    }

    if (!reason) {
      switch (kind) {
        case 'acceptProposal':
        case 'refuseProposal': {
          const proposal = inputs.incomingProposals[0]
          if (!proposal) {
            reason = 'noTarget'
            break
          }
          targetAgentId = proposal.proposerId
          if (
            kind === 'acceptProposal' &&
            !inMessageRange(context.worldView, context.agentId, proposal.proposerId, messageRangeForSocialKind(runtime, kind))
          ) {
            reason = 'noTarget'
            break
          }
          const evalResult = evaluateAllianceProposal(runtime, proposal.id, context.agentId, {
            tick: context.tick,
            energy: context.energy,
            hasConflictingCommitment: hasActiveCommitment(runtime.coordination, context.agentId),
            independentGain: independentPlayUtility,
            worldDiagonal: context.worldDiagonal,
            dimensions: context.dimensions,
          })
          proposalEvaluation = evalResult
          if (!evalResult) {
            reason = 'noTarget'
            break
          }
          if (kind === 'acceptProposal') {
            progress = evalResult.decision === 'accept' ? clamp(evalResult.cooperationScore, 0, 1) : clamp(evalResult.cooperationScore * 0.45, 0, 1)
            socialSignal = evalResult.decision === 'accept' ? 0.35 : -0.25
          } else {
            progress = evalResult.decision === 'refuse' ? clamp(independentPlayUtility + 0.12, 0, 1) : 0.15
            socialSignal = evalResult.decision === 'refuse' ? 0.1 : -0.2
          }
          break
        }
        case 'departAlliance': {
          const alliance = inputs.activeAlliances[0]
          if (!alliance) {
            reason = 'noTarget'
            break
          }
          const partner = alliance.memberIds.find(m => m !== context.agentId) ?? null
          targetAgentId = partner
          const propensity = partner ? profileFor(partner).willingnessToCooperate : 0.5
          // Depart only becomes attractive when trust/propensity collapses or cooperation is disabled.
          progress = !inputs.cooperationAllowed || propensity < 0.3 ? 0.72 : 0.12
          socialSignal = propensity < 0.3 ? 0.1 : -0.25
          break
        }
        case 'syncPosition':
        case 'syncHold': {
          const commitment = inputs.activeCommitments.find(c => c.status === 'active' || c.status === 'synchronized')
          if (!commitment) {
            reason = 'noTarget'
            break
          }
          const assigned = commitment.targetPositions[context.agentId]
          const ownPos = context.worldView.positions.get(context.agentId)
          if (!assigned || !ownPos) {
            reason = 'noTarget'
            break
          }
          targetPosition = clonePoint(assigned)
          const dist = Math.hypot(ownPos.x - assigned.x, ownPos.y - assigned.y)
          const atTarget = dist <= commitment.toleranceRadius + 1e-9
          if (kind === 'syncPosition' && atTarget) {
            reason = 'precondition'
            break
          }
          if (kind === 'syncHold' && !atTarget) {
            reason = 'precondition'
            break
          }
          progress = kind === 'syncHold' ? 0.92 : 0.85
          socialSignal = 0.25
          break
        }
        case 'shareClue': {
          if (
            !targetAgentId ||
            !inMessageRange(context.worldView, context.agentId, targetAgentId, messageRangeForSocialKind(runtime, kind))
          ) {
            reason = 'noTarget'
            break
          }
          const hasSubject =
            context.clueSubject !== undefined &&
            context.clueSubject !== null
              ? context.beliefState.objects.has(context.clueSubject as ObjectId) ||
                context.beliefState.agents.has(context.clueSubject as AgentId)
              : context.beliefState.objects.size > 0 || context.beliefState.agents.size > 0
          if (!hasSubject) {
            reason = 'noTarget'
            break
          }
          const clue = findShareableClueSubject(
            context.beliefState,
            context.tick,
            runtime.messaging.config.maxClueHops,
            context.clueSubject,
          )
          if (!clue) {
            reason = 'precondition'
            break
          }
          const propensity = profileFor(targetAgentId).willingnessToCooperate
          confidence = clue.confidence
          progress = 0.35 + 0.3 * propensity
          information = 0.45
          socialSignal = 0.35 * (propensity - 0.4)
          break
        }
        case 'acknowledge': {
          const msg = inputs.pendingIncomingMessages[0]
          if (!msg) {
            reason = 'noTarget'
            break
          }
          targetAgentId = msg.from
          if (!inMessageRange(context.worldView, context.agentId, msg.from, messageRangeForSocialKind(runtime, kind))) {
            reason = 'noTarget'
            break
          }
          progress = 0.55
          socialSignal = 0.15
          break
        }
        case 'proposeAlliance': {
          if (
            !targetAgentId ||
            !inMessageRange(context.worldView, context.agentId, targetAgentId, messageRangeForSocialKind(runtime, kind))
          ) {
            reason = 'noTarget'
            break
          }
          if (inputs.activeAlliances.some(a => a.memberIds.includes(targetAgentId!))) {
            reason = 'precondition'
            break
          }
          if (inputs.outgoingProposals.some(p => p.recipientId === targetAgentId)) {
            reason = 'cooldown'
            break
          }
          const rel = profileFor(targetAgentId)
          const propensity = rel.willingnessToCooperate
          progress = clamp(0.45 * cooperationGain + 0.45 * propensity, 0, 1)
          socialSignal = clamp(0.6 * (propensity - 0.45) - 0.25 * rel.rivalry, -1, 1)
          break
        }
        case 'request':
        case 'offer': {
          if (
            !targetAgentId ||
            !inMessageRange(context.worldView, context.agentId, targetAgentId, messageRangeForSocialKind(runtime, kind))
          ) {
            reason = 'noTarget'
            break
          }
          const propensity = profileFor(targetAgentId).willingnessToCooperate
          progress = clamp(0.35 + 0.4 * propensity * cooperationGain, 0, 1)
          information = kind === 'request' ? 0.25 : 0.1
          socialSignal = clamp(0.45 * (propensity - 0.4), -1, 1)
          break
        }
      }
    }

    if (reason) {
      candidates.push({
        actionId,
        socialKind: kind,
        alternative: { feasible: false, actionId, reason },
        targetAgentId,
        proposalEvaluation,
        targetPosition,
        recommended: false,
      })
      continue
    }

    const personalityFactor = context.dimensions
      ? clamp(
          0.1 * (
            kind === 'refuseProposal' || kind === 'departAlliance'
              ? context.dimensions.competitiveness - context.dimensions.cooperation
              : context.dimensions.cooperation - 0.5 * context.dimensions.competitiveness
          ),
          -1,
          1,
        )
      : 0

    const factors = {
      progress: clamp(0.55 * progress, -1, 1),
      personality: personalityFactor,
      learned: 0,
      social: clamp(socialSignal, -1, 1),
      information: clamp(0.18 * information, -1, 1),
      cost: clamp(-0.12 * (0.8 * (entry.definition.energyCost + expectedCost * 0.25) + 0.2 * Math.min(1, entry.definition.durationTicks / 30)), -1, 1),
      uncertainty: clamp(-0.1 * (1 - confidence), -1, 1),
      repeatedFailure: clamp(-0.08 * Math.min(1, inputs.replanSignals.length / 3), -1, 1),
      noise: clamp(0.008 * (2 * draw - 1), -1, 1),
    }
    const utility = clamp(
      factors.progress +
        factors.personality +
        factors.learned +
        factors.social +
        factors.information +
        factors.cost +
        factors.uncertainty +
        factors.repeatedFailure +
        factors.noise,
      0,
      1,
    )
    candidates.push({
      actionId,
      socialKind: kind,
      alternative: { feasible: true, actionId, utility, factors },
      targetAgentId,
      proposalEvaluation,
      targetPosition,
      recommended: utility > independentPlayUtility,
    })
  }

  let bestSocialAction: SocialActionCandidateEvaluation | null = null
  for (const c of candidates) {
    if (!c.alternative.feasible) continue
    if (
      !bestSocialAction ||
      (bestSocialAction.alternative.feasible && c.alternative.utility > bestSocialAction.alternative.utility) ||
      (bestSocialAction.alternative.feasible &&
        c.alternative.utility === bestSocialAction.alternative.utility &&
        c.actionId < bestSocialAction.actionId)
    ) {
      bestSocialAction = c
    }
  }
  const bestUtility = bestSocialAction?.alternative.feasible ? bestSocialAction.alternative.utility : -1
  // Only refuse/depart are independent actions; cooperative actions must outscore independent play.
  const isIndependentSocial =
    bestSocialAction?.socialKind === 'refuseProposal' || bestSocialAction?.socialKind === 'departAlliance'
  const selectedMode =
    bestSocialAction && !isIndependentSocial && inputs.cooperationAllowed && bestUtility >= independentPlayUtility
      ? 'cooperation'
      : 'independent'

  return {
    bestSocialAction,
    independentPlayUtility,
    selectedMode,
    candidates,
  }
}

/**
 * Execute one registered social action against the runtime while enforcing all
 * delivery, range, cooldown, provenance, and timeout guarantees.
 */
export function executeSocialAction(
  runtime: SocialRuntimeState,
  payload: SocialActionExecutionPayload,
  tick: number,
  worldView: MessageWorldView,
): SocialActionExecutionResult {
  const actionId = SOCIAL_ACTION_IDS[payload.socialKind]
  const reject = (reason: string): SocialActionExecutionResult => ({
    status: 'rejected',
    actionId,
    socialKind: payload.socialKind,
    reason,
    message: null,
    proposal: null,
    alliance: null,
    commitment: null,
    targetPosition: null,
    dialogue: null,
    replanRequired: false,
  })

  switch (payload.socialKind) {
    case 'request': {
      const sent = sendSocialMessage(
        runtime,
        {
          type: 'request',
          from: payload.actorId,
          to: payload.targetAgentId,
          requestKind: payload.requestKind,
          targetObjectId: payload.targetObjectId,
          targetPosition: payload.targetPosition,
          commitmentSpec: payload.commitmentSpec,
          note: payload.note,
          ttlTicks: payload.ttlTicks,
          sourceActionId: actionId,
        },
        tick,
        worldView,
      )
      if (!sent.result.ok) return reject(sent.result.reason)
      return {
        status: 'applied',
        actionId,
        socialKind: payload.socialKind,
        reason: null,
        message: sent.result.message,
        proposal: null,
        alliance: null,
        commitment: null,
        targetPosition: null,
        dialogue: sent.dialogue,
        replanRequired: false,
      }
    }
    case 'offer': {
      const sent = sendSocialMessage(
        runtime,
        {
          type: 'offer',
          from: payload.actorId,
          to: payload.targetAgentId,
          offerKind: payload.offerKind,
          targetObjectId: payload.targetObjectId,
          targetPosition: payload.targetPosition,
          commitmentSpec: payload.commitmentSpec,
          note: payload.note,
          ttlTicks: payload.ttlTicks,
          sourceActionId: actionId,
        },
        tick,
        worldView,
      )
      if (!sent.result.ok) return reject(sent.result.reason)
      return {
        status: 'applied',
        actionId,
        socialKind: payload.socialKind,
        reason: null,
        message: sent.result.message,
        proposal: null,
        alliance: null,
        commitment: null,
        targetPosition: null,
        dialogue: sent.dialogue,
        replanRequired: false,
      }
    }
    case 'shareClue': {
      if (payload.senderBeliefs.agentId !== payload.actorId) return reject('noBeliefForClue')
      const observed = buildCluePayloadFromBelief(payload.senderBeliefs, payload.subject, tick, {
        maxClueHops: runtime.messaging.config.maxClueHops,
      })
      if (!observed) return reject('noBeliefForClue')
      const prior = observed.source === 'report'
        ? payload.priorProvenance ?? runtime.sharedMemory.provenanceByAgent.get(payload.actorId)?.slice().reverse().find(entry =>
            entry.applied && entry.subject === observed.subject && entry.directFrom === observed.originAgentId &&
            entry.observedTick === observed.observedTick && entry.deliveredTick <= tick)
        : undefined
      const clue = prior ? { ...observed, originAgentId: prior.originAgentId, hops: prior.hops + 1 } : observed
      const beliefStates = payload.recipientBeliefs
        ? new Map<AgentId, BeliefState>([[payload.targetAgentId, payload.recipientBeliefs]])
        : undefined
      const sent = sendSocialMessage(
        runtime,
        {
          type: 'clue',
          from: payload.actorId,
          to: payload.targetAgentId,
          clue,
          forwardedFromMessageId: payload.forwardedFromMessageId ?? (prior && isSocialMessageId(prior.messageId) ? prior.messageId : null),
          ttlTicks: payload.ttlTicks,
          sourceActionId: actionId,
        },
        tick,
        worldView,
        {
          beliefStates,
          sensorConfig: payload.sensorConfig,
        },
      )
      if (!sent.result.ok) return reject(sent.result.reason)
      return {
        status: 'applied',
        actionId,
        socialKind: payload.socialKind,
        reason: null,
        message: sent.result.message,
        proposal: null,
        alliance: null,
        commitment: null,
        targetPosition: null,
        dialogue: sent.dialogue,
        replanRequired: false,
      }
    }
    case 'acknowledge': {
      const sent = sendSocialMessage(
        runtime,
        {
          type: 'acknowledgment',
          from: payload.actorId,
          to: payload.targetAgentId,
          inReplyTo: payload.inReplyTo,
          status: payload.status,
          reason: payload.reason,
          proposalId: payload.proposalId,
          commitmentId: payload.commitmentId as CommitmentId | null | undefined,
          sourceActionId: actionId,
        },
        tick,
        worldView,
      )
      if (!sent.result.ok) return reject(sent.result.reason)
      return {
        status: 'applied',
        actionId,
        socialKind: payload.socialKind,
        reason: null,
        message: sent.result.message,
        proposal: null,
        alliance: null,
        commitment: null,
        targetPosition: null,
        dialogue: sent.dialogue,
        replanRequired: false,
      }
    }
    case 'proposeAlliance': {
      const proposed = proposeAlliance(
        runtime,
        {
          proposerId: payload.actorId,
          recipientId: payload.targetAgentId,
          scope: payload.scope,
          objectiveId: payload.objectiveId,
          commitmentSpec: payload.commitmentSpec,
          expectedCooperationGain: payload.expectedCooperationGain,
          expectedCost: payload.expectedCost,
          terms: payload.terms,
          ttlTicks: payload.ttlTicks,
          sourceActionId: actionId,
        },
        tick,
        worldView,
      )
      if (!proposed.ok) return reject(proposed.reason)
      return {
        status: 'applied',
        actionId,
        socialKind: payload.socialKind,
        reason: null,
        message: proposed.message,
        proposal: proposed.proposal,
        alliance: null,
        commitment: null,
        targetPosition: null,
        dialogue: proposed.dialogue,
        replanRequired: false,
      }
    }
    case 'acceptProposal': {
      const accepted = acceptAllianceProposal(runtime, payload.proposalId, payload.actorId, tick, worldView, {
        reason: payload.reason,
        sourceActionId: actionId,
      })
      if (!accepted.ok) return reject(accepted.reason)
      return {
        status: 'applied',
        actionId,
        socialKind: payload.socialKind,
        reason: null,
        message: accepted.message,
        proposal: accepted.proposal,
        alliance: accepted.alliance,
        commitment: accepted.commitment,
        targetPosition: accepted.commitment?.targetPositions[payload.actorId]
          ? clonePoint(accepted.commitment.targetPositions[payload.actorId]!)
          : null,
        dialogue: accepted.dialogue,
        replanRequired: false,
      }
    }
    case 'refuseProposal': {
      const refused = refuseAllianceProposal(runtime, payload.proposalId, payload.actorId, tick, worldView, {
        reason: payload.reason,
        sourceActionId: actionId,
      })
      if (!refused.ok) return reject(refused.reason)
      return {
        status: 'applied',
        actionId,
        socialKind: payload.socialKind,
        reason: null,
        message: refused.message,
        proposal: refused.proposal,
        alliance: null,
        commitment: null,
        targetPosition: null,
        dialogue: refused.dialogue,
        replanRequired: true,
      }
    }
    case 'departAlliance': {
      const departed = departAlliance(runtime, payload.allianceId, payload.actorId, tick, worldView, {
        reason: payload.reason,
        sourceActionId: actionId,
      })
      if (!departed.ok) return reject(departed.reason)
      return {
        status: 'applied',
        actionId,
        socialKind: payload.socialKind,
        reason: null,
        message: departed.message,
        proposal: null,
        alliance: departed.alliance,
        commitment: departed.brokenCommitments[0] ?? null,
        targetPosition: null,
        dialogue: departed.dialogue,
        replanRequired: true,
      }
    }
    case 'syncPosition':
    case 'syncHold': {
      const active = getActiveCommitmentsForAgent(runtime.coordination, payload.actorId)
      const commitment = payload.commitmentId
        ? active.find(c => c.id === payload.commitmentId)
        : active.find(c => c.status === 'active' || c.status === 'synchronized')
      if (!commitment) return reject('noActiveCommitment')
      const assigned = commitment.targetPositions[payload.actorId]
      const ownPos = worldView.positions.get(payload.actorId)
      if (!assigned || !ownPos) return reject('missingTargetPosition')
      const dist = Math.hypot(ownPos.x - assigned.x, ownPos.y - assigned.y)
      if (payload.socialKind === 'syncHold' && dist > commitment.toleranceRadius + 1e-9) {
        return reject('notAtSyncPosition')
      }
      return {
        status: 'applied',
        actionId,
        socialKind: payload.socialKind,
        reason: null,
        message: null,
        proposal: null,
        alliance: null,
        commitment,
        targetPosition: clonePoint(assigned),
        dialogue: null,
        replanRequired: false,
      }
    }
  }
}

/**
 * Create a V1-compatible `DecisionHook` that scores registered social actions
 * against the core kernel's feasible alternatives without ever selecting an
 * infeasible action.
 */
export function createSocialDecisionHook(options: SocialDecisionHookOptions): DecisionHook {
  const margin = options.switchMargin ?? SWITCH_MARGIN
  return (record, evidence) => {
    const beliefs = options.beliefStates.get(record.agentId)
    if (!beliefs) return record.selected
    const feasibleMap = new Map<string, number>()
    for (const alt of record.alternatives) {
      if (alt.feasible) feasibleMap.set(alt.actionId, alt.utility)
    }
    const baseUtility = record.selected !== null ? (feasibleMap.get(record.selected) ?? 0) : 0
    const worldView = options.getWorldView(record.tick)
    const summary = evaluateSocialActionCandidates(
      options.runtime,
      {
        agentId: record.agentId,
        tick: record.tick,
        beliefState: beliefs,
        worldView,
        energy: evidence.stats.energy,
        dimensions: options.getDimensions?.(record.agentId),
        independentPlayUtility: baseUtility,
      },
      options.socialEntries,
    )
    const best = summary.bestSocialAction
    if (!best || !best.alternative.feasible) return record.selected
    const isIndependentSocial = best.socialKind === 'refuseProposal' || best.socialKind === 'departAlliance'
    if (!isIndependentSocial && summary.selectedMode !== 'cooperation') return record.selected
    if (!feasibleMap.has(best.actionId)) return record.selected
    if (best.alternative.utility > baseUtility + margin) {
      return best.actionId
    }
    return record.selected
  }
}
