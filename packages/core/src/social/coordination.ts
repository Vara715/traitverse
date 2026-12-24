import type { AgentId } from '@traitverse/schema/index'
import { clamp } from '../physics/movement'
import type { Point } from '../physics/movement'
import { byLexicalId, clonePoint } from '../perception/authoritative'
import type {
  AllianceId,
  AllianceProposalRecord,
  AllianceRecord,
  AllianceScope,
  CommitmentId,
  CoordinationConfig,
  CoordinationState,
  MessageId,
  ProposalDecision,
  ProposalEvaluationContext,
  ProposalEvaluationResult,
  ProposalId,
  ReplanSignal,
  SerializedCommitment,
  SynchronizedPositionCommitment,
  SynchronizedPositionSpec,
} from './types'

const EPSILON = 1e-9

export function defaultCoordinationConfig(overrides?: Partial<CoordinationConfig>): CoordinationConfig {
  const config: CoordinationConfig = {
    cooperationAllowed: true,
    defaultProposalTtlTicks: 48,
    defaultCommitmentTtlTicks: 180,
    defaultToleranceRadius: 1.5,
    defaultRequiredHoldTicks: 1,
    minEnergyForCommitment: 0.15,
    acceptThreshold: 0.0,
    deferMargin: 0.08,
    deferMinRemainingTicks: 12,
    maxProposals: 64,
    maxAlliances: 32,
    maxCommitments: 64,
    maxReplanSignalsPerAgent: 16,
    ...overrides,
  }
  validateCoordinationConfig(config)
  return config
}

function assertPositiveInt(value: number, label: string): void {
  if (!Number.isInteger(value) || value <= 0) throw new RangeError(`${label} must be a positive integer`)
}

export function validateCoordinationConfig(config: CoordinationConfig): void {
  assertPositiveInt(config.defaultProposalTtlTicks, 'defaultProposalTtlTicks')
  assertPositiveInt(config.defaultCommitmentTtlTicks, 'defaultCommitmentTtlTicks')
  if (!Number.isFinite(config.defaultToleranceRadius) || config.defaultToleranceRadius <= 0) {
    throw new RangeError('defaultToleranceRadius must be finite and > 0')
  }
  assertPositiveInt(config.defaultRequiredHoldTicks, 'defaultRequiredHoldTicks')
  if (!Number.isFinite(config.minEnergyForCommitment) || config.minEnergyForCommitment < 0 || config.minEnergyForCommitment > 1) {
    throw new RangeError('minEnergyForCommitment must be within [0, 1]')
  }
  if (!Number.isFinite(config.acceptThreshold)) {
    throw new RangeError('acceptThreshold must be finite')
  }
  if (!Number.isFinite(config.deferMargin) || config.deferMargin < 0) {
    throw new RangeError('deferMargin must be finite and >= 0')
  }
  assertPositiveInt(config.deferMinRemainingTicks, 'deferMinRemainingTicks')
  assertPositiveInt(config.maxProposals, 'maxProposals')
  assertPositiveInt(config.maxAlliances, 'maxAlliances')
  assertPositiveInt(config.maxCommitments, 'maxCommitments')
  assertPositiveInt(config.maxReplanSignalsPerAgent, 'maxReplanSignalsPerAgent')
}

export function createCoordinationState(overrides?: Partial<CoordinationConfig>): CoordinationState {
  return {
    config: defaultCoordinationConfig(overrides),
    proposals: new Map(),
    alliances: new Map(),
    commitments: new Map(),
    replanSignalsByAgent: new Map(),
    nextProposalSeq: 1,
    nextAllianceSeq: 1,
    nextCommitmentSeq: 1,
    lastTick: 0,
  }
}

function cloneSyncSpec(spec: SynchronizedPositionSpec): SynchronizedPositionSpec {
  const targetPositions: Record<AgentId, Point> = {}
  for (const [id, pt] of Object.entries(spec.targetPositions)) {
    targetPositions[id as AgentId] = clonePoint(pt)
  }
  return {
    targetPositions,
    toleranceRadius: spec.toleranceRadius,
    windowStartTick: spec.windowStartTick,
    expiresAtTick: spec.expiresAtTick,
    requiredHoldTicks: spec.requiredHoldTicks,
    ...(spec.allowReenter !== undefined ? { allowReenter: spec.allowReenter } : {}),
    ...(spec.objectiveId !== undefined ? { objectiveId: spec.objectiveId } : {}),
    ...(spec.label !== undefined ? { label: spec.label } : {}),
  }
}

export function cloneProposal(p: AllianceProposalRecord): AllianceProposalRecord {
  return {
    ...p,
    commitmentSpec: p.commitmentSpec ? cloneSyncSpec(p.commitmentSpec) : null,
  }
}

export function cloneAlliance(a: AllianceRecord): AllianceRecord {
  return {
    ...a,
    memberIds: [...a.memberIds],
    departedMembers: a.departedMembers.map(d => ({ ...d })),
  }
}

export function cloneCommitment(c: SynchronizedPositionCommitment): SynchronizedPositionCommitment {
  const targetPositions: Record<AgentId, Point> = {}
  for (const [id, pt] of Object.entries(c.targetPositions)) {
    targetPositions[id as AgentId] = clonePoint(pt)
  }
  return {
    ...c,
    participantIds: [...c.participantIds],
    acceptedBy: new Set(c.acceptedBy),
    targetPositions,
  }
}

export function pushReplanSignal(state: CoordinationState, signal: ReplanSignal): void {
  let list = state.replanSignalsByAgent.get(signal.agentId)
  if (!list) {
    list = []
    state.replanSignalsByAgent.set(signal.agentId, list)
  }
  list.push({ ...signal })
  if (list.length > state.config.maxReplanSignalsPerAgent) {
    list.splice(0, list.length - state.config.maxReplanSignalsPerAgent)
  }
}

export function drainReplanSignals(state: CoordinationState, agentId: AgentId): ReplanSignal[] {
  const list = state.replanSignalsByAgent.get(agentId)
  if (!list) return []
  const drained = list.map(s => ({ ...s }))
  list.length = 0
  return drained
}

export function getReplanSignals(state: CoordinationState, agentId: AgentId): ReplanSignal[] {
  const list = state.replanSignalsByAgent.get(agentId)
  if (!list) return []
  return list.map(s => ({ ...s }))
}

function pruneResolvedProposals(state: CoordinationState): void {
  if (state.proposals.size <= state.config.maxProposals) return
  const sorted = [...state.proposals.values()].sort((a, b) => {
    const aActive = a.status === 'pending' ? 1 : 0
    const bActive = b.status === 'pending' ? 1 : 0
    return aActive - bActive || a.createdTick - b.createdTick || byLexicalId(a.id, b.id)
  })
  const removeCount = state.proposals.size - state.config.maxProposals
  for (let i = 0; i < removeCount; i++) {
    const p = sorted[i]
    if (p) state.proposals.delete(p.id)
  }
}

function pruneResolvedAlliances(state: CoordinationState): void {
  if (state.alliances.size <= state.config.maxAlliances) return
  const sorted = [...state.alliances.values()].sort((a, b) => {
    const aActive = a.status === 'active' ? 1 : 0
    const bActive = b.status === 'active' ? 1 : 0
    return aActive - bActive || a.createdTick - b.createdTick || byLexicalId(a.id, b.id)
  })
  const removeCount = state.alliances.size - state.config.maxAlliances
  for (let i = 0; i < removeCount; i++) {
    const a = sorted[i]
    if (a) state.alliances.delete(a.id)
  }
}

function pruneResolvedCommitments(state: CoordinationState): void {
  if (state.commitments.size <= state.config.maxCommitments) return
  const sorted = [...state.commitments.values()].sort((a, b) => {
    const aActive = a.status === 'pending' || a.status === 'active' || a.status === 'synchronized' ? 1 : 0
    const bActive = b.status === 'pending' || b.status === 'active' || b.status === 'synchronized' ? 1 : 0
    return aActive - bActive || a.createdTick - b.createdTick || byLexicalId(a.id, b.id)
  })
  const removeCount = state.commitments.size - state.config.maxCommitments
  for (let i = 0; i < removeCount; i++) {
    const c = sorted[i]
    if (c) state.commitments.delete(c.id)
  }
}

export function allocateProposalId(state: CoordinationState, tick: number): ProposalId {
  return `prop:${tick}:${state.nextProposalSeq++}`
}

export function createProposalRecord(
  state: CoordinationState,
  input: {
    readonly id?: ProposalId | undefined
    readonly messageId: MessageId | null
    readonly proposerId: AgentId
    readonly recipientId: AgentId
    readonly scope: AllianceScope
    readonly objectiveId?: string | null | undefined
    readonly commitmentSpec?: SynchronizedPositionSpec | null | undefined
    readonly expectedCooperationGain?: number | undefined
    readonly expectedCost?: number | undefined
    readonly terms?: string | null | undefined
    readonly createdTick: number
    readonly expiresAtTick: number
  },
): AllianceProposalRecord {
  const id = input.id ?? allocateProposalId(state, input.createdTick)
  const record: AllianceProposalRecord = {
    id,
    messageId: input.messageId,
    proposerId: input.proposerId,
    recipientId: input.recipientId,
    scope: input.scope,
    objectiveId: input.objectiveId ?? null,
    commitmentSpec: input.commitmentSpec ? cloneSyncSpec(input.commitmentSpec) : null,
    expectedCooperationGain: clamp(input.expectedCooperationGain ?? 0.5, 0, 1),
    expectedCost: clamp(input.expectedCost ?? 0.15, 0, 1),
    terms: input.terms ?? null,
    createdTick: input.createdTick,
    expiresAtTick: input.expiresAtTick,
    status: 'pending',
    decidedTick: null,
    decisionReason: null,
    allianceId: null,
    commitmentId: null,
  }
  state.proposals.set(id, record)
  pruneResolvedProposals(state)
  return cloneProposal(record)
}

/**
 * Pure, deterministic evaluation of an alliance proposal comparing
 * cooperation utility against independent play so both choices remain feasible.
 */
export function evaluateProposal(
  proposal: AllianceProposalRecord,
  context: ProposalEvaluationContext,
  config: CoordinationConfig,
): ProposalEvaluationResult {
  const reasons: string[] = []
  const minEnergy = context.minEnergyForCommitment ?? config.minEnergyForCommitment
  const acceptThreshold = context.acceptThreshold ?? config.acceptThreshold
  const deferMargin = context.deferMargin ?? config.deferMargin
  const deferMinRemaining = context.deferMinRemainingTicks ?? config.deferMinRemainingTicks
  const rel = context.relationship

  const factors = {
    propensity: 0.45 * (context.effectiveCooperationPropensity - 0.5),
    trust: 0.25 * (rel.trust - 0.5),
    familiarity: 0.08 * rel.familiarity,
    respect: 0.12 * (rel.respect - 0.5),
    rivalryPenalty: -0.25 * rel.rivalry,
    gain: 0.55 * proposal.expectedCooperationGain,
    costPenalty: -0.35 * proposal.expectedCost,
    distancePenalty:
      context.travelDistance !== undefined && context.worldDiagonal && context.worldDiagonal > 0
        ? -0.25 * clamp(context.travelDistance / context.worldDiagonal, 0, 1)
        : 0,
    energyPenalty: context.energy < minEnergy ? -1 : -0.1 * (1 - clamp(context.energy, 0, 1)),
    conflictPenalty: context.hasConflictingCommitment ? -0.6 : 0,
  }

  const independentScore = clamp(
    context.independentGain + (context.dimensions ? 0.15 * context.dimensions.competitiveness - 0.1 * context.dimensions.cooperation : 0),
    0,
    1.5,
  )
  const rawCoop =
    0.35 +
    factors.propensity +
    factors.trust +
    factors.familiarity +
    factors.respect +
    factors.rivalryPenalty +
    factors.gain +
    factors.costPenalty +
    factors.distancePenalty +
    factors.energyPenalty +
    factors.conflictPenalty
  const cooperationScore = clamp(rawCoop, -1, 1.5)
  const netScore = cooperationScore - independentScore

  let decision: ProposalDecision
  if (!context.cooperationAllowed) {
    reasons.push('cooperationDisabled')
    decision = 'refuse'
  } else if (proposal.status !== 'pending') {
    reasons.push('proposalNotPending')
    decision = 'refuse'
  } else if (context.tick >= proposal.expiresAtTick) {
    reasons.push('proposalExpired')
    decision = 'refuse'
  } else if (context.hasConflictingCommitment) {
    reasons.push('conflictingCommitment')
    decision = 'refuse'
  } else if (context.energy < minEnergy) {
    reasons.push('lowEnergy')
    decision = 'refuse'
  } else if (netScore >= acceptThreshold) {
    if (rel.trust >= 0.6) reasons.push('highTrust')
    if (context.effectiveCooperationPropensity >= 0.55) reasons.push('cooperativePropensity')
    if (proposal.expectedCooperationGain >= context.independentGain) reasons.push('mutualGain')
    if (!reasons.length) reasons.push('netPositiveUtility')
    decision = 'accept'
  } else if (
    netScore >= acceptThreshold - deferMargin &&
    proposal.expiresAtTick - context.tick > deferMinRemaining
  ) {
    reasons.push('uncertainMargin')
    decision = 'defer'
  } else {
    if (rel.rivalry >= 0.5) reasons.push('highRivalry')
    if (rel.trust <= 0.35) reasons.push('lowTrust')
    if (context.independentGain > proposal.expectedCooperationGain) reasons.push('betterIndependentOption')
    if (context.effectiveCooperationPropensity < 0.4) reasons.push('prefersIndependentPlay')
    if (!reasons.length) reasons.push('insufficientNetGain')
    decision = 'refuse'
  }

  return {
    proposalId: proposal.id,
    decision,
    cooperationScore,
    independentScore,
    netScore,
    factors,
    reasons,
  }
}

export function getActiveAllianceBetween(
  state: CoordinationState,
  a: AgentId,
  b: AgentId,
): AllianceRecord | null {
  for (const alliance of state.alliances.values()) {
    if (alliance.status === 'active' && alliance.memberIds.includes(a) && alliance.memberIds.includes(b)) {
      return alliance
    }
  }
  return null
}

export function getActiveAlliancesForAgent(state: CoordinationState, agentId: AgentId): AllianceRecord[] {
  return [...state.alliances.values()]
    .filter(a => a.status === 'active' && a.memberIds.includes(agentId))
    .sort((a, b) => byLexicalId(a.id, b.id))
    .map(cloneAlliance)
}

export function getActiveCommitmentsForAgent(
  state: CoordinationState,
  agentId: AgentId,
): SynchronizedPositionCommitment[] {
  return [...state.commitments.values()]
    .filter(c =>
      (c.status === 'pending' || c.status === 'active' || c.status === 'synchronized') &&
      c.participantIds.includes(agentId))
    .sort((a, b) => byLexicalId(a.id, b.id))
    .map(cloneCommitment)
}

export function hasActiveCommitment(state: CoordinationState, agentId: AgentId): boolean {
  for (const c of state.commitments.values()) {
    if (
      (c.status === 'pending' || c.status === 'active' || c.status === 'synchronized') &&
      c.participantIds.includes(agentId)
    ) {
      return true
    }
  }
  return false
}

export function createSyncCommitmentRecord(
  state: CoordinationState,
  spec: SynchronizedPositionSpec,
  tick: number,
  options?: {
    readonly allianceId?: AllianceId | null | undefined
    readonly proposalId?: ProposalId | null | undefined
    readonly acceptedBy?: readonly AgentId[] | undefined
  },
): SynchronizedPositionCommitment {
  const participantIds = Object.keys(spec.targetPositions).sort(byLexicalId) as AgentId[]
  const targetPositions: Record<AgentId, Point> = {}
  for (const id of participantIds) {
    targetPositions[id] = clonePoint(spec.targetPositions[id]!)
  }
  const acceptedBy = new Set<AgentId>(options?.acceptedBy ?? [])
  const allAccepted = participantIds.length >= 2 && participantIds.every(id => acceptedBy.has(id))
  const id: CommitmentId = `comm:${tick}:${state.nextCommitmentSeq++}`
  const commitment: SynchronizedPositionCommitment = {
    id,
    allianceId: options?.allianceId ?? null,
    proposalId: options?.proposalId ?? null,
    participantIds,
    acceptedBy,
    targetPositions,
    toleranceRadius: spec.toleranceRadius,
    windowStartTick: spec.windowStartTick,
    expiresAtTick: spec.expiresAtTick,
    requiredHoldTicks: spec.requiredHoldTicks,
    allowReenter: spec.allowReenter ?? true,
    objectiveId: spec.objectiveId ?? null,
    label: spec.label ?? null,
    createdTick: tick,
    status: allAccepted ? 'active' : 'pending',
    holdProgressTicks: 0,
    firstSynchronizedTick: null,
    resolvedTick: null,
    brokenBy: null,
    resolutionReason: null,
  }
  state.commitments.set(id, commitment)
  pruneResolvedCommitments(state)
  if (tick > state.lastTick) state.lastTick = tick
  return cloneCommitment(commitment)
}

export function acceptProposalRecord(
  state: CoordinationState,
  proposalId: ProposalId,
  responderId: AgentId,
  tick: number,
  reason = 'accepted',
):
  | { ok: true; proposal: AllianceProposalRecord; alliance: AllianceRecord; commitment: SynchronizedPositionCommitment | null; reusedAlliance: boolean }
  | { ok: false; reason: string } {
  const proposal = state.proposals.get(proposalId)
  if (!proposal) return { ok: false, reason: 'unknownProposal' }
  if (proposal.recipientId !== responderId) return { ok: false, reason: 'notRecipient' }
  if (proposal.status !== 'pending') return { ok: false, reason: 'proposalNotPending' }
  if (tick >= proposal.expiresAtTick) {
    proposal.status = 'expired'
    proposal.decidedTick = tick
    proposal.decisionReason = 'expired'
    pushReplanSignal(state, {
      agentId: proposal.proposerId,
      tick,
      cause: 'proposalExpired',
      referenceId: proposal.id,
      partnerId: proposal.recipientId,
      reason: 'expired',
    })
    return { ok: false, reason: 'proposalExpired' }
  }
  if (!state.config.cooperationAllowed) return { ok: false, reason: 'cooperationDisabled' }

  let alliance = getActiveAllianceBetween(state, proposal.proposerId, proposal.recipientId)
  let reusedAlliance = true
  if (!alliance) {
    reusedAlliance = false
    const allianceId: AllianceId = `ally:${tick}:${state.nextAllianceSeq++}`
    const memberIds = [proposal.proposerId, proposal.recipientId].sort(byLexicalId) as AgentId[]
    alliance = {
      id: allianceId,
      scopeId: allianceId,
      scope: proposal.scope,
      objectiveId: proposal.objectiveId,
      memberIds,
      createdTick: tick,
      formedFromProposalId: proposal.id,
      status: 'active',
      departedMembers: [],
      endedTick: null,
    }
    state.alliances.set(allianceId, alliance)
    pruneResolvedAlliances(state)
  }

  let commitment: SynchronizedPositionCommitment | null = null
  if (proposal.commitmentSpec) {
    const spec = proposal.commitmentSpec
    const effectiveExpiresAt = Math.max(tick + 1, spec.expiresAtTick)
    const effectiveSpec: SynchronizedPositionSpec = {
      ...spec,
      expiresAtTick: effectiveExpiresAt,
      windowStartTick: Math.min(spec.windowStartTick, effectiveExpiresAt),
    }
    commitment = createSyncCommitmentRecord(state, effectiveSpec, tick, {
      allianceId: alliance.id,
      proposalId: proposal.id,
      acceptedBy: [proposal.proposerId, proposal.recipientId],
    })
  }

  proposal.status = 'accepted'
  proposal.decidedTick = tick
  proposal.decisionReason = reason
  proposal.allianceId = alliance.id
  proposal.commitmentId = commitment?.id ?? null
  if (tick > state.lastTick) state.lastTick = tick

  return {
    ok: true,
    proposal: cloneProposal(proposal),
    alliance: cloneAlliance(alliance),
    commitment,
    reusedAlliance,
  }
}

export function refuseProposalRecord(
  state: CoordinationState,
  proposalId: ProposalId,
  responderId: AgentId,
  tick: number,
  reason = 'refused',
):
  | { ok: true; proposal: AllianceProposalRecord }
  | { ok: false; reason: string } {
  const proposal = state.proposals.get(proposalId)
  if (!proposal) return { ok: false, reason: 'unknownProposal' }
  if (proposal.recipientId !== responderId) return { ok: false, reason: 'notRecipient' }
  if (proposal.status !== 'pending') return { ok: false, reason: 'proposalNotPending' }
  if (tick >= proposal.expiresAtTick) {
    proposal.status = 'expired'
    proposal.decidedTick = tick
    proposal.decisionReason = 'expired'
    pushReplanSignal(state, {
      agentId: proposal.proposerId,
      tick,
      cause: 'proposalExpired',
      referenceId: proposal.id,
      partnerId: proposal.recipientId,
      reason: 'expired',
    })
    if (tick > state.lastTick) state.lastTick = tick
    return { ok: false, reason: 'proposalExpired' }
  }
  proposal.status = 'refused'
  proposal.decidedTick = tick
  proposal.decisionReason = reason
  pushReplanSignal(state, {
    agentId: proposal.proposerId,
    tick,
    cause: 'proposalRefused',
    referenceId: proposal.id,
    partnerId: responderId,
    reason,
  })
  if (tick > state.lastTick) state.lastTick = tick
  return { ok: true, proposal: cloneProposal(proposal) }
}

export function departAllianceRecord(
  state: CoordinationState,
  allianceId: AllianceId,
  agentId: AgentId,
  tick: number,
  reason = 'departed',
):
  | {
      ok: true
      alliance: AllianceRecord
      remainingMembers: AgentId[]
      brokenCommitments: SynchronizedPositionCommitment[]
    }
  | { ok: false; reason: string } {
  const alliance = state.alliances.get(allianceId)
  if (!alliance) return { ok: false, reason: 'unknownAlliance' }
  if (alliance.status !== 'active') return { ok: false, reason: 'allianceNotActive' }
  if (!alliance.memberIds.includes(agentId)) return { ok: false, reason: 'notMember' }

  alliance.memberIds = alliance.memberIds.filter(m => m !== agentId)
  alliance.departedMembers.push({ agentId, tick, reason })
  const remainingMembers = [...alliance.memberIds]

  if (alliance.memberIds.length < 2) {
    alliance.status = 'departed'
    alliance.endedTick = tick
  }

  // Mark linked accepted proposal departed if the alliance collapsed.
  if (alliance.status === 'departed') {
    const proposal = state.proposals.get(alliance.formedFromProposalId)
    if (proposal && proposal.status === 'accepted') {
      proposal.status = 'departed'
      proposal.decidedTick = tick
      proposal.decisionReason = reason
    }
  }

  const brokenCommitments: SynchronizedPositionCommitment[] = []
  for (const commitment of state.commitments.values()) {
    if (
      commitment.allianceId === allianceId &&
      commitment.participantIds.includes(agentId) &&
      (commitment.status === 'pending' || commitment.status === 'active' || commitment.status === 'synchronized')
    ) {
      commitment.status = 'broken'
      commitment.resolvedTick = tick
      commitment.brokenBy = agentId
      commitment.resolutionReason = `allianceDeparted:${reason}`
      brokenCommitments.push(cloneCommitment(commitment))
      for (const participant of commitment.participantIds) {
        if (participant === agentId) continue
        pushReplanSignal(state, {
          agentId: participant,
          tick,
          cause: 'commitmentBroken',
          referenceId: commitment.id,
          partnerId: agentId,
          reason: commitment.resolutionReason,
        })
      }
    }
  }

  for (const member of remainingMembers) {
    pushReplanSignal(state, {
      agentId: member,
      tick,
      cause: 'allianceDeparted',
      referenceId: allianceId,
      partnerId: agentId,
      reason,
    })
  }

  if (tick > state.lastTick) state.lastTick = tick
  return {
    ok: true,
    alliance: cloneAlliance(alliance),
    remainingMembers,
    brokenCommitments,
  }
}

export function confirmSyncCommitment(
  state: CoordinationState,
  commitmentId: CommitmentId,
  agentId: AgentId,
  tick: number,
): SynchronizedPositionCommitment | null {
  const c = state.commitments.get(commitmentId)
  if (!c || !c.participantIds.includes(agentId)) return null
  if (c.status !== 'pending') return cloneCommitment(c)
  if (tick >= c.expiresAtTick) {
    c.status = 'expired'
    c.resolvedTick = tick
    c.resolutionReason = 'expired'
    for (const participant of c.participantIds) {
      pushReplanSignal(state, {
        agentId: participant,
        tick,
        cause: 'commitmentExpired',
        referenceId: c.id,
        partnerId: c.participantIds.find(id => id !== participant) ?? null,
        reason: 'expired',
      })
    }
    return cloneCommitment(c)
  }
  c.acceptedBy.add(agentId)
  if (c.participantIds.every(id => c.acceptedBy.has(id))) {
    c.status = 'active'
  }
  return cloneCommitment(c)
}

export function cancelSyncCommitment(
  state: CoordinationState,
  commitmentId: CommitmentId,
  agentId: AgentId,
  tick: number,
  reason = 'cancelled',
): SynchronizedPositionCommitment | null {
  const c = state.commitments.get(commitmentId)
  if (!c || !c.participantIds.includes(agentId)) return null
  if (c.status !== 'pending' && c.status !== 'active' && c.status !== 'synchronized') {
    return cloneCommitment(c)
  }
  c.status = 'broken'
  c.resolvedTick = tick
  c.brokenBy = agentId
  c.resolutionReason = reason
  for (const p of c.participantIds) {
    if (p === agentId) continue
    pushReplanSignal(state, {
      agentId: p,
      tick,
      cause: 'commitmentBroken',
      referenceId: c.id,
      partnerId: agentId,
      reason,
    })
  }
  return cloneCommitment(c)
}

export interface AdvanceCoordinationResult {
  readonly expiredProposals: AllianceProposalRecord[]
  readonly synchronizedCommitments: SynchronizedPositionCommitment[]
  readonly fulfilledCommitments: SynchronizedPositionCommitment[]
  readonly brokenCommitments: SynchronizedPositionCommitment[]
  readonly expiredCommitments: SynchronizedPositionCommitment[]
}

/**
 * Advance proposals and synchronized-position commitments for `tick`:
 * expire unanswered proposals, update synchronization hold progress,
 * fulfill completed commitments, and break/expire failed ones so agents replan.
 */
export function advanceCoordination(
  state: CoordinationState,
  tick: number,
  positions: ReadonlyMap<AgentId, Point>,
  activeAgents: ReadonlySet<AgentId>,
): AdvanceCoordinationResult {
  const expiredProposals: AllianceProposalRecord[] = []
  const synchronizedCommitments: SynchronizedPositionCommitment[] = []
  const fulfilledCommitments: SynchronizedPositionCommitment[] = []
  const brokenCommitments: SynchronizedPositionCommitment[] = []
  const expiredCommitments: SynchronizedPositionCommitment[] = []

  for (const proposal of state.proposals.values()) {
    if (proposal.status !== 'pending') continue
    const inactive = !activeAgents.has(proposal.proposerId) || !activeAgents.has(proposal.recipientId)
    if (tick >= proposal.expiresAtTick || inactive) {
      proposal.status = 'expired'
      proposal.decidedTick = tick
      proposal.decisionReason = inactive ? 'participantInactive' : 'timeout'
      expiredProposals.push(cloneProposal(proposal))
      pushReplanSignal(state, {
        agentId: proposal.proposerId,
        tick,
        cause: 'proposalExpired',
        referenceId: proposal.id,
        partnerId: proposal.recipientId,
        reason: proposal.decisionReason,
      })
      if (activeAgents.has(proposal.recipientId)) {
        pushReplanSignal(state, {
          agentId: proposal.recipientId,
          tick,
          cause: 'proposalExpired',
          referenceId: proposal.id,
          partnerId: proposal.proposerId,
          reason: proposal.decisionReason,
        })
      }
    }
  }

  for (const c of state.commitments.values()) {
    if (c.status !== 'pending' && c.status !== 'active' && c.status !== 'synchronized') continue

    const inactiveParticipant = c.participantIds.find(id => !activeAgents.has(id) || !positions.has(id))
    if (inactiveParticipant) {
      c.status = 'broken'
      c.resolvedTick = tick
      c.brokenBy = inactiveParticipant
      c.resolutionReason = 'participantInactive'
      brokenCommitments.push(cloneCommitment(c))
      for (const p of c.participantIds) {
        if (p === inactiveParticipant) continue
        pushReplanSignal(state, {
          agentId: p,
          tick,
          cause: 'commitmentBroken',
          referenceId: c.id,
          partnerId: inactiveParticipant,
          reason: c.resolutionReason,
        })
      }
      continue
    }

    if (tick >= c.expiresAtTick) {
      c.status = 'expired'
      c.resolvedTick = tick
      c.resolutionReason = 'timeout'
      expiredCommitments.push(cloneCommitment(c))
      for (const p of c.participantIds) {
        const other = c.participantIds.find(id => id !== p) ?? null
        pushReplanSignal(state, {
          agentId: p,
          tick,
          cause: 'commitmentExpired',
          referenceId: c.id,
          partnerId: other,
          reason: 'timeout',
        })
      }
      continue
    }

    if (c.status === 'pending' || tick < c.windowStartTick) continue

    let driftedParticipant: AgentId | null = null
    for (const p of c.participantIds) {
      const pos = positions.get(p)!
      const target = c.targetPositions[p]!
      const dist = Math.hypot(pos.x - target.x, pos.y - target.y)
      if (dist > c.toleranceRadius + EPSILON) {
        driftedParticipant = p
        break
      }
    }

    if (driftedParticipant === null) {
      const wasSynchronized = c.status === 'synchronized'
      c.status = 'synchronized'
      if (c.firstSynchronizedTick === null) c.firstSynchronizedTick = tick
      c.holdProgressTicks += 1
      if (!wasSynchronized) {
        synchronizedCommitments.push(cloneCommitment(c))
      }
      if (c.holdProgressTicks >= c.requiredHoldTicks) {
        c.status = 'fulfilled'
        c.resolvedTick = tick
        c.resolutionReason = 'fulfilled'
        fulfilledCommitments.push(cloneCommitment(c))
      }
    } else if (c.status === 'synchronized') {
      if (c.allowReenter) {
        c.status = 'active'
        c.holdProgressTicks = 0
      } else {
        c.status = 'broken'
        c.resolvedTick = tick
        c.brokenBy = driftedParticipant
        c.resolutionReason = 'syncDrift'
        brokenCommitments.push(cloneCommitment(c))
        for (const p of c.participantIds) {
          pushReplanSignal(state, {
            agentId: p,
            tick,
            cause: 'commitmentBroken',
            referenceId: c.id,
            partnerId: driftedParticipant,
            reason: 'syncDrift',
          })
        }
      }
    }
  }

  if (tick > state.lastTick) state.lastTick = tick
  return {
    expiredProposals,
    synchronizedCommitments,
    fulfilledCommitments,
    brokenCommitments,
    expiredCommitments,
  }
}

export function serializeCoordinationState(state: CoordinationState) {
  const proposals = [...state.proposals.values()]
    .sort((a, b) => byLexicalId(a.id, b.id))
    .map(cloneProposal)
  const alliances = [...state.alliances.values()]
    .sort((a, b) => byLexicalId(a.id, b.id))
    .map(cloneAlliance)
  const commitments: SerializedCommitment[] = [...state.commitments.values()]
    .sort((a, b) => byLexicalId(a.id, b.id))
    .map(c => {
      const targetPositions: Record<AgentId, Point> = {}
      for (const id of c.participantIds) {
        targetPositions[id] = clonePoint(c.targetPositions[id]!)
      }
      return {
        id: c.id,
        allianceId: c.allianceId,
        proposalId: c.proposalId,
        participantIds: [...c.participantIds],
        acceptedBy: [...c.acceptedBy].sort(byLexicalId),
        targetPositions,
        toleranceRadius: c.toleranceRadius,
        windowStartTick: c.windowStartTick,
        expiresAtTick: c.expiresAtTick,
        requiredHoldTicks: c.requiredHoldTicks,
        allowReenter: c.allowReenter,
        objectiveId: c.objectiveId,
        label: c.label,
        createdTick: c.createdTick,
        status: c.status,
        holdProgressTicks: c.holdProgressTicks,
        firstSynchronizedTick: c.firstSynchronizedTick,
        resolvedTick: c.resolvedTick,
        brokenBy: c.brokenBy,
        resolutionReason: c.resolutionReason,
      }
    })
  const replanSignalsByAgent = [...state.replanSignalsByAgent.entries()]
    .sort((a, b) => byLexicalId(a[0], b[0]))
    .map(([agentId, signals]) => ({ agentId, signals: signals.map(s => ({ ...s })) }))
  return {
    config: { ...state.config },
    proposals,
    alliances,
    commitments,
    replanSignalsByAgent,
    nextProposalSeq: state.nextProposalSeq,
    nextAllianceSeq: state.nextAllianceSeq,
    nextCommitmentSeq: state.nextCommitmentSeq,
    lastTick: state.lastTick,
  }
}

export function restoreCoordinationState(data: ReturnType<typeof serializeCoordinationState>): CoordinationState {
  const proposals = new Map<ProposalId, AllianceProposalRecord>()
  for (const p of data.proposals) proposals.set(p.id, cloneProposal(p))
  const alliances = new Map<AllianceId, AllianceRecord>()
  for (const a of data.alliances) alliances.set(a.id, cloneAlliance(a))
  const commitments = new Map<CommitmentId, SynchronizedPositionCommitment>()
  for (const c of data.commitments) {
    const targetPositions: Record<AgentId, Point> = {}
    for (const [id, pt] of Object.entries(c.targetPositions)) {
      targetPositions[id as AgentId] = clonePoint(pt)
    }
    commitments.set(c.id, {
      ...c,
      participantIds: [...c.participantIds],
      acceptedBy: new Set(c.acceptedBy),
      targetPositions,
    })
  }
  const replanSignalsByAgent = new Map<AgentId, ReplanSignal[]>()
  for (const item of data.replanSignalsByAgent) {
    replanSignalsByAgent.set(item.agentId, item.signals.map(s => ({ ...s })))
  }
  return {
    config: defaultCoordinationConfig(data.config),
    proposals,
    alliances,
    commitments,
    replanSignalsByAgent,
    nextProposalSeq: data.nextProposalSeq,
    nextAllianceSeq: data.nextAllianceSeq,
    nextCommitmentSeq: data.nextCommitmentSeq,
    lastTick: data.lastTick,
  }
}
