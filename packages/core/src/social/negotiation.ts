import type { AgentId, ObjectId } from '@traitverse/schema/index'
import { byLexicalId, clonePoint } from '../perception/authoritative'
import type { CapabilityValues } from '../personality/types'
import { clamp } from '../physics/movement'
import type { Point } from '../physics/movement'
import { recordInteraction } from './memory'
import type { InteractionMemoryState } from './memory'
import { isValidSyncSpec } from './messaging'
import { applyRelationshipOutcome, computeEffectiveCooperationPropensity, getRelationshipSnapshot } from './relationships'
import { getObservedReliability, recordReliabilityOutcome } from './reliability'
import type { ReliabilityState } from './reliability'
import type { TeamRoleId } from './strategies'
import type {
  AllianceId,
  AllianceScope,
  DirectionalRelationship,
  MessageId,
  OfferKind,
  RelationshipState,
  RequestKind,
  SynchronizedPositionSpec,
} from './types'

export const ALLIANCE_ROLE_ORDER: readonly TeamRoleId[] = Object.freeze([
  'coordinator',
  'anchor',
  'solver',
  'collector',
  'scout',
  'support',
])

export type NegotiationKind = 'assistanceRequest' | 'assistanceOffer' | 'alliance'
export type NegotiationStatus = 'open' | 'accepted' | 'declined' | 'expired' | 'cancelled' | 'dissolved'
export type NegotiationActionKind = 'propose' | 'counter' | 'accept' | 'decline' | 'cancel' | 'expire' | 'dissolve'
export type NegotiationDecision = 'accept' | 'renegotiate' | 'decline'
export type DissolutionKind = 'mutual' | 'unilateralClean' | 'unilateralBreaking' | 'expired'

export interface AssistanceRequestTerms {
  readonly requestKind: RequestKind
  readonly targetObjectId: ObjectId | null
  readonly targetPosition: Point | null
  readonly urgency: number
  readonly expectedGain: number
  readonly expectedCost: number
  readonly proposedRole: TeamRoleId | null
  readonly reciprocalOffer: OfferKind | null
  readonly expiresAtTick: number
}

export interface AssistanceOfferTerms {
  readonly offerKind: OfferKind
  readonly targetObjectId: ObjectId | null
  readonly targetPosition: Point | null
  readonly expectedGain: number
  readonly expectedCost: number
  readonly offeredRole: TeamRoleId | null
  readonly requestedInReturn: RequestKind | null
  readonly expiresAtTick: number
}

export interface ArrangementTerms {
  readonly scope: AllianceScope
  readonly objectiveId: string | null
  readonly durationTicks: number
  readonly expectedMutualGain: number
  readonly expectedCostByAgent: Readonly<Record<AgentId, number>>
  readonly roles: Readonly<Record<AgentId, TeamRoleId>>
  readonly commitmentSpec: SynchronizedPositionSpec | null
  readonly summary: string | null
}

export interface NegotiationRoundEntry {
  readonly round: number
  readonly actorId: AgentId
  readonly action: NegotiationActionKind
  readonly tick: number
  readonly terms: ArrangementTerms
  readonly reason: string | null
}

export interface NegotiationRecord {
  readonly id: string
  readonly sourceMessageId?: MessageId | undefined
  readonly kind: NegotiationKind
  readonly participants: readonly AgentId[]
  readonly initiatorId: AgentId
  responderId: AgentId
  readonly targetAllianceId: AllianceId | null
  currentRound: number
  readonly maxRounds: number
  status: NegotiationStatus
  terms: ArrangementTerms
  readonly assistanceRequest: AssistanceRequestTerms | null
  readonly assistanceOffer: AssistanceOfferTerms | null
  readonly createdTick: number
  updatedTick: number
  expiresAtTick: number
  resolvedTick: number | null
  resolutionReason: string | null
  assistanceOutcome?: 'honored' | 'defaulted' | null | undefined
  allianceId: AllianceId | null
  history: NegotiationRoundEntry[]
}

export interface ManagedAllianceRole {
  readonly agentId: AgentId
  role: TeamRoleId
  assignedTick: number
  reason: 'capability' | 'reliability' | 'preferred' | 'fallback'
  status: 'active' | 'fulfilled' | 'failed' | 'released'
}

export interface ManagedAllianceRecord {
  readonly id: AllianceId
  negotiationId: string | null
  scope: AllianceScope
  objectiveId: string | null
  readonly memberIds: AgentId[]
  readonly roles: Record<AgentId, ManagedAllianceRole>
  terms: ArrangementTerms
  readonly createdTick: number
  expiresAtTick: number
  renegotiationCount: number
  status: 'active' | 'dissolved' | 'expired' | 'broken'
  dissolvedTick: number | null
  dissolvedBy: AgentId | null
  dissolutionKind: DissolutionKind | null
  dissolutionReason: string | null
}

export interface NegotiationConfig {
  readonly cooperationAllowed: boolean
  readonly maxOutstandingNegotiations: number
  readonly maxOutstandingPerPair: number
  readonly maxNegotiationHistory: number
  readonly maxRounds: number
  readonly defaultNegotiationTtlTicks: number
  readonly maxNegotiationTtlTicks: number
  readonly defaultAllianceDurationTicks: number
  readonly maxAllianceDurationTicks: number
  readonly maxAlliances: number
  readonly acceptThreshold: number
  readonly renegotiateMargin: number
}

export interface NegotiationState {
  readonly config: NegotiationConfig
  readonly negotiations: Map<string, NegotiationRecord>
  readonly alliances: Map<AllianceId, ManagedAllianceRecord>
  nextNegotiationSeq: number
  nextAllianceSeq: number
  lastTick: number
}

export interface RoleCandidateProfile {
  readonly agentId: AgentId
  readonly capabilities?: Partial<CapabilityValues> | undefined
  readonly preferredRole?: TeamRoleId | undefined
  readonly reliabilityScore?: number | undefined
  readonly trustScore?: number | undefined
}

export interface RoleAssignmentResult {
  readonly agentId: AgentId
  readonly role: TeamRoleId
  readonly reason: ManagedAllianceRole['reason']
  readonly score: number
}

export interface OpenNegotiationInput {
  readonly sourceMessageId?: MessageId | undefined
  readonly kind: NegotiationKind
  readonly initiatorId: AgentId
  readonly targetId: AgentId
  readonly terms: Partial<ArrangementTerms> & { readonly scope?: AllianceScope | undefined }
  readonly assistanceRequest?: Partial<AssistanceRequestTerms> & { readonly requestKind: RequestKind } | undefined
  readonly assistanceOffer?: Partial<AssistanceOfferTerms> & { readonly offerKind: OfferKind } | undefined
  readonly targetAllianceId?: AllianceId | null | undefined
  readonly ttlTicks?: number | undefined
  readonly reason?: string | undefined
}

export interface NegotiationEvaluationContext {
  readonly tick: number
  readonly energy: number
  readonly independentGain: number
  readonly relationship: DirectionalRelationship
  readonly reliabilityScore: number
  readonly hasActiveAllianceConflict?: boolean | undefined
  readonly acceptThreshold?: number | undefined
  readonly renegotiateMargin?: number | undefined
}

export interface NegotiationEvaluationResult {
  readonly negotiationId: string
  readonly decision: NegotiationDecision
  readonly cooperationScore: number
  readonly independentScore: number
  readonly netScore: number
  readonly suggestedTerms: ArrangementTerms | null
  readonly reasons: readonly string[]
}

export interface NegotiationTransitionHooks {
  readonly relationships?: RelationshipState | undefined
  readonly reliability?: ReliabilityState | undefined
  readonly interactionMemory?: InteractionMemoryState | undefined
  readonly roleProfiles?: readonly RoleCandidateProfile[] | undefined
}

export interface AdvanceNegotiationsResult {
  readonly expiredNegotiations: readonly NegotiationRecord[]
  readonly expiredAlliances: readonly ManagedAllianceRecord[]
}

export interface SerializedNegotiationState {
  readonly config: NegotiationConfig
  readonly negotiations: NegotiationRecord[]
  readonly alliances: ManagedAllianceRecord[]
  readonly nextNegotiationSeq: number
  readonly nextAllianceSeq: number
  readonly lastTick: number
}

const MAX_SUMMARY_LENGTH = 160
const EPSILON = 1e-9

function assertPositiveInt(value: number, label: string): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive integer`)
  }
}

function assertNonNegativeInt(value: number, label: string): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative integer`)
  }
}

function isRoleId(value: string): value is TeamRoleId {
  return (ALLIANCE_ROLE_ORDER as readonly string[]).includes(value)
}

function cloneSyncSpec(spec: SynchronizedPositionSpec): SynchronizedPositionSpec {
  const targetPositions: Record<AgentId, Point> = {}
  for (const id of Object.keys(spec.targetPositions).sort(byLexicalId) as AgentId[]) {
    targetPositions[id] = clonePoint(spec.targetPositions[id]!)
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

function cloneTerms(terms: ArrangementTerms): ArrangementTerms {
  const expectedCostByAgent: Record<AgentId, number> = {}
  for (const id of Object.keys(terms.expectedCostByAgent).sort(byLexicalId) as AgentId[]) {
    expectedCostByAgent[id] = terms.expectedCostByAgent[id]!
  }
  const roles: Record<AgentId, TeamRoleId> = {}
  for (const id of Object.keys(terms.roles).sort(byLexicalId) as AgentId[]) {
    roles[id] = terms.roles[id]!
  }
  return {
    scope: terms.scope,
    objectiveId: terms.objectiveId,
    durationTicks: terms.durationTicks,
    expectedMutualGain: terms.expectedMutualGain,
    expectedCostByAgent,
    roles,
    commitmentSpec: terms.commitmentSpec ? cloneSyncSpec(terms.commitmentSpec) : null,
    summary: terms.summary,
  }
}

function cloneAssistanceRequest(req: AssistanceRequestTerms): AssistanceRequestTerms {
  return {
    ...req,
    targetPosition: req.targetPosition ? clonePoint(req.targetPosition) : null,
  }
}

function cloneAssistanceOffer(offer: AssistanceOfferTerms): AssistanceOfferTerms {
  return {
    ...offer,
    targetPosition: offer.targetPosition ? clonePoint(offer.targetPosition) : null,
  }
}

function cloneNegotiation(record: NegotiationRecord): NegotiationRecord {
  return {
    ...record,
    participants: [...record.participants],
    terms: cloneTerms(record.terms),
    assistanceRequest: record.assistanceRequest ? cloneAssistanceRequest(record.assistanceRequest) : null,
    assistanceOffer: record.assistanceOffer ? cloneAssistanceOffer(record.assistanceOffer) : null,
    history: record.history.map(entry => ({ ...entry, terms: cloneTerms(entry.terms) })),
  }
}

function cloneManagedAlliance(alliance: ManagedAllianceRecord): ManagedAllianceRecord {
  const roles: Record<AgentId, ManagedAllianceRole> = {}
  for (const id of Object.keys(alliance.roles).sort(byLexicalId) as AgentId[]) {
    roles[id] = { ...alliance.roles[id]! }
  }
  return {
    ...alliance,
    memberIds: [...alliance.memberIds],
    roles,
    terms: cloneTerms(alliance.terms),
  }
}

export function defaultNegotiationConfig(overrides?: Partial<NegotiationConfig>): NegotiationConfig {
  const maxNegotiationHistory = overrides?.maxNegotiationHistory ?? 64
  const maxOutstandingNegotiations = overrides?.maxOutstandingNegotiations ?? Math.min(32, maxNegotiationHistory)
  const maxOutstandingPerPair = overrides?.maxOutstandingPerPair ?? Math.min(2, maxOutstandingNegotiations)
  const config: NegotiationConfig = {
    cooperationAllowed: true,
    maxOutstandingNegotiations,
    maxOutstandingPerPair,
    maxNegotiationHistory,
    maxRounds: 4,
    defaultNegotiationTtlTicks: 48,
    maxNegotiationTtlTicks: 240,
    defaultAllianceDurationTicks: 180,
    maxAllianceDurationTicks: 1800,
    maxAlliances: 32,
    acceptThreshold: 0.0,
    renegotiateMargin: 0.18,
    ...overrides,
  }
  validateNegotiationConfig(config)
  return config
}

export function validateNegotiationConfig(config: NegotiationConfig): void {
  assertPositiveInt(config.maxOutstandingNegotiations, 'negotiations.maxOutstandingNegotiations')
  assertPositiveInt(config.maxOutstandingPerPair, 'negotiations.maxOutstandingPerPair')
  assertPositiveInt(config.maxNegotiationHistory, 'negotiations.maxNegotiationHistory')
  if (config.maxOutstandingNegotiations > config.maxNegotiationHistory) {
    throw new RangeError('negotiations.maxOutstandingNegotiations must not exceed maxNegotiationHistory')
  }
  if (config.maxOutstandingPerPair > config.maxOutstandingNegotiations) {
    throw new RangeError('negotiations.maxOutstandingPerPair must not exceed maxOutstandingNegotiations')
  }
  assertPositiveInt(config.maxRounds, 'negotiations.maxRounds')
  assertPositiveInt(config.defaultNegotiationTtlTicks, 'negotiations.defaultNegotiationTtlTicks')
  assertPositiveInt(config.maxNegotiationTtlTicks, 'negotiations.maxNegotiationTtlTicks')
  if (config.defaultNegotiationTtlTicks > config.maxNegotiationTtlTicks) {
    throw new RangeError('negotiations.defaultNegotiationTtlTicks must not exceed maxNegotiationTtlTicks')
  }
  assertPositiveInt(config.defaultAllianceDurationTicks, 'negotiations.defaultAllianceDurationTicks')
  assertPositiveInt(config.maxAllianceDurationTicks, 'negotiations.maxAllianceDurationTicks')
  if (config.defaultAllianceDurationTicks > config.maxAllianceDurationTicks) {
    throw new RangeError('negotiations.defaultAllianceDurationTicks must not exceed maxAllianceDurationTicks')
  }
  assertPositiveInt(config.maxAlliances, 'negotiations.maxAlliances')
  if (!Number.isFinite(config.acceptThreshold)) {
    throw new RangeError('negotiations.acceptThreshold must be finite')
  }
  if (!Number.isFinite(config.renegotiateMargin) || config.renegotiateMargin < 0) {
    throw new RangeError('negotiations.renegotiateMargin must be finite and >= 0')
  }
}

export function createNegotiationState(overrides?: Partial<NegotiationConfig>): NegotiationState {
  return {
    config: defaultNegotiationConfig(overrides),
    negotiations: new Map(),
    alliances: new Map(),
    nextNegotiationSeq: 1,
    nextAllianceSeq: 1,
    lastTick: 0,
  }
}

function pairMatches(participants: readonly AgentId[], a: AgentId, b: AgentId): boolean {
  return participants.includes(a) && participants.includes(b)
}

function countOpenNegotiations(state: NegotiationState): number {
  let count = 0
  for (const neg of state.negotiations.values()) {
    if (neg.status === 'open') count += 1
  }
  return count
}

function countOpenNegotiationsForPair(state: NegotiationState, a: AgentId, b: AgentId): number {
  let count = 0
  for (const neg of state.negotiations.values()) {
    if (neg.status === 'open' && pairMatches(neg.participants, a, b)) count += 1
  }
  return count
}

function pruneNegotiations(state: NegotiationState): void {
  if (state.negotiations.size <= state.config.maxNegotiationHistory) return
  const sorted = [...state.negotiations.values()].sort((a, b) => {
    const aOpen = a.status === 'open' ? 1 : 0
    const bOpen = b.status === 'open' ? 1 : 0
    return aOpen - bOpen || a.updatedTick - b.updatedTick || byLexicalId(a.id, b.id)
  })
  const removeCount = state.negotiations.size - state.config.maxNegotiationHistory
  for (let i = 0; i < removeCount; i += 1) {
    const item = sorted[i]
    if (item && item.status !== 'open') state.negotiations.delete(item.id)
  }
}

function pruneManagedAlliances(state: NegotiationState): void {
  if (state.alliances.size <= state.config.maxAlliances) return
  const sorted = [...state.alliances.values()].sort((a, b) => {
    const aActive = a.status === 'active' ? 1 : 0
    const bActive = b.status === 'active' ? 1 : 0
    return aActive - bActive || a.createdTick - b.createdTick || byLexicalId(a.id, b.id)
  })
  const removeCount = state.alliances.size - state.config.maxAlliances
  for (let i = 0; i < removeCount; i += 1) {
    const item = sorted[i]
    if (item) state.alliances.delete(item.id)
  }
}

function roleCapabilityScore(role: TeamRoleId, caps: Partial<CapabilityValues> | undefined): number {
  if (!caps) return 0
  switch (role) {
    case 'scout':
      return 0.6 * (caps.perceptionRange ?? 0.5) + 0.4 * (caps.moveSpeed ?? 0.5)
    case 'solver':
      return 0.6 * (caps.puzzleProficiency ?? 0.5) + 0.4 * (caps.planningCapacity ?? 0.5)
    case 'coordinator':
      return 0.55 * (caps.planningCapacity ?? 0.5) + 0.45 * (caps.interactionSkill ?? 0.5)
    case 'collector':
      return 0.55 * (caps.interactionSkill ?? 0.5) + 0.45 * (caps.maxEnergy ?? 0.5)
    case 'anchor':
      return 0.65 * (caps.maxEnergy ?? 0.5) + 0.35 * (caps.memoryCapacity ?? 0.5)
    case 'support':
      return 0.5 * (caps.learningCapacity ?? 0.5) + 0.5 * (caps.interactionSkill ?? 0.5)
  }
}

/**
 * Deterministically assign complementary roles to alliance members independent
 * of input ordering, preferring validated capabilities, reliability, and
 * explicit member preferences when supplied.
 */
export function assignAllianceRoles(
  memberIds: readonly AgentId[],
  options?: {
    readonly profiles?: readonly RoleCandidateProfile[] | undefined
    readonly explicitRoles?: Readonly<Record<AgentId, TeamRoleId>> | undefined
  },
): ReadonlyMap<AgentId, RoleAssignmentResult> {
  const uniqueMembers = [...new Set(memberIds)].sort(byLexicalId)
  const result = new Map<AgentId, RoleAssignmentResult>()
  if (uniqueMembers.length === 0) return result

  const hasProfiles = (options?.profiles?.length ?? 0) > 0
  const hasExplicit = options?.explicitRoles !== undefined && Object.keys(options.explicitRoles).length > 0
  if (!hasProfiles && !hasExplicit) {
    for (let i = 0; i < uniqueMembers.length; i += 1) {
      const agentId = uniqueMembers[i]!
      const role = ALLIANCE_ROLE_ORDER[i % ALLIANCE_ROLE_ORDER.length]!
      result.set(agentId, { agentId, role, reason: 'fallback', score: 0 })
    }
    return result
  }

  const profileById = new Map<AgentId, RoleCandidateProfile>()
  for (const profile of options?.profiles ?? []) {
    profileById.set(profile.agentId, profile)
  }

  const usedRoles = new Set<TeamRoleId>()
  // Honor valid explicit roles first in deterministic lexical member order.
  for (const agentId of uniqueMembers) {
    const requested = options?.explicitRoles?.[agentId]
    if (requested && isRoleId(requested) && !usedRoles.has(requested)) {
      usedRoles.add(requested)
      result.set(agentId, { agentId, role: requested, reason: 'preferred', score: 1 })
    }
  }

  // Assign remaining members greedily by highest deterministic fit score.
  const unassigned = uniqueMembers.filter(id => !result.has(id))
  for (const agentId of unassigned) {
    const profile = profileById.get(agentId)
    const reliability = profile?.reliabilityScore !== undefined ? clamp(profile.reliabilityScore, 0, 1) : 0.5
    const trust = profile?.trustScore !== undefined ? clamp(profile.trustScore, 0, 1) : 0.5
    let bestRole: TeamRoleId = ALLIANCE_ROLE_ORDER[0]!
    let bestScore = -Infinity
    let bestReason: ManagedAllianceRole['reason'] = 'fallback'

    const rolePool = ALLIANCE_ROLE_ORDER.filter(role => !usedRoles.has(role))
    const candidates = rolePool.length > 0 ? rolePool : ALLIANCE_ROLE_ORDER
    for (const role of candidates) {
      const capScore = roleCapabilityScore(role, profile?.capabilities)
      const prefBonus = profile?.preferredRole === role ? 0.25 : 0
      const relBonus = role === 'coordinator' || role === 'anchor'
        ? 0.2 * reliability + 0.1 * trust
        : 0.05 * reliability
      const score = capScore + prefBonus + relBonus
      if (score > bestScore + EPSILON) {
        bestScore = score
        bestRole = role
        if (prefBonus > 0) bestReason = 'preferred'
        else if (profile?.capabilities) bestReason = 'capability'
        else if (profile?.reliabilityScore !== undefined) bestReason = 'reliability'
        else bestReason = 'fallback'
      }
    }
    usedRoles.add(bestRole)
    result.set(agentId, { agentId, role: bestRole, reason: bestReason, score: bestScore })
  }

  return result
}

function normalizeTerms(
  participants: readonly AgentId[],
  raw: OpenNegotiationInput['terms'],
  tick: number,
  config: NegotiationConfig,
): { ok: true; terms: ArrangementTerms } | { ok: false; reason: string } {
  const durationRaw = raw.durationTicks ?? config.defaultAllianceDurationTicks
  if (!Number.isInteger(durationRaw) || durationRaw <= 0 || durationRaw > config.maxAllianceDurationTicks) {
    return { ok: false, reason: 'invalidDuration' }
  }
  const gain = raw.expectedMutualGain ?? 0.5
  if (!Number.isFinite(gain) || gain < 0 || gain > 1) {
    return { ok: false, reason: 'invalidGain' }
  }
  const expectedCostByAgent: Record<AgentId, number> = {}
  for (const agentId of participants) {
    const cost = raw.expectedCostByAgent?.[agentId] ?? 0.15
    if (!Number.isFinite(cost) || cost < 0 || cost > 1) {
      return { ok: false, reason: 'invalidCost' }
    }
    expectedCostByAgent[agentId] = cost
  }
  const roles: Record<AgentId, TeamRoleId> = {}
  if (raw.roles) {
    for (const [id, role] of Object.entries(raw.roles)) {
      if (!participants.includes(id as AgentId) || !isRoleId(role)) {
        return { ok: false, reason: 'invalidRole' }
      }
      roles[id as AgentId] = role
    }
  }
  if (raw.commitmentSpec && !isValidSyncSpec(raw.commitmentSpec, tick)) {
    return { ok: false, reason: 'invalidCommitmentSpec' }
  }
  return {
    ok: true,
    terms: {
      scope: raw.scope ?? 'temporary',
      objectiveId: raw.objectiveId ?? null,
      durationTicks: durationRaw,
      expectedMutualGain: gain,
      expectedCostByAgent,
      roles,
      commitmentSpec: raw.commitmentSpec ? cloneSyncSpec(raw.commitmentSpec) : null,
      summary: raw.summary ? raw.summary.replace(/\s+/g, ' ').trim().slice(0, MAX_SUMMARY_LENGTH) : null,
    },
  }
}

export function openNegotiation(
  state: NegotiationState,
  input: OpenNegotiationInput,
  tick: number,
  hooks?: NegotiationTransitionHooks,
): { readonly ok: true; readonly negotiation: NegotiationRecord } | { readonly ok: false; readonly reason: string } {
  assertNonNegativeInt(tick, 'negotiations.tick')
  if (input.initiatorId === input.targetId) return { ok: false, reason: 'selfTarget' }
  if (tick < state.lastTick) return { ok: false, reason: 'staleTick' }
  if (tick > state.lastTick) advanceNegotiations(state, tick, hooks)
  if (input.kind === 'alliance' && !state.config.cooperationAllowed) {
    return { ok: false, reason: 'cooperationDisabled' }
  }
  if (countOpenNegotiations(state) >= state.config.maxOutstandingNegotiations) {
    return { ok: false, reason: 'tooManyOutstandingNegotiations' }
  }
  if (countOpenNegotiationsForPair(state, input.initiatorId, input.targetId) >= state.config.maxOutstandingPerPair) {
    return { ok: false, reason: 'pairNegotiationLimitReached' }
  }
  if (input.targetAllianceId) {
    if (input.kind !== 'alliance') return { ok: false, reason: 'invalidAllianceTarget' }
    const existing = state.alliances.get(input.targetAllianceId)
    if (!existing || existing.status !== 'active') return { ok: false, reason: 'allianceNotActive' }
    if (!existing.memberIds.includes(input.initiatorId) || !existing.memberIds.includes(input.targetId)) {
      return { ok: false, reason: 'notMember' }
    }
    for (const pending of state.negotiations.values()) {
      if (pending.status === 'open' && pending.targetAllianceId === existing.id) {
        return { ok: false, reason: 'renegotiationPending' }
      }
    }
  }
  const participants = [input.initiatorId, input.targetId].sort(byLexicalId) as AgentId[]
  const assistance = input.kind === 'assistanceRequest' ? input.assistanceRequest
    : input.kind === 'assistanceOffer' ? input.assistanceOffer : undefined
  const helper = input.kind === 'assistanceOffer' ? input.initiatorId : input.targetId
  const target = assistance?.targetPosition
  if (target && (!Number.isFinite(target.x) || !Number.isFinite(target.y) || target.x < 0 || target.y < 0)) {
    return { ok: false, reason: 'invalidTargetPosition' }
  }
  const normalized = normalizeTerms(participants, {
    ...input.terms,
    expectedMutualGain: input.terms.expectedMutualGain ?? assistance?.expectedGain ?? 0.5,
    expectedCostByAgent: { [helper]: assistance?.expectedCost ?? 0.15, ...input.terms.expectedCostByAgent },
  }, tick, state.config)
  if (!normalized.ok) return normalized
  const rawTtl = input.ttlTicks ?? state.config.defaultNegotiationTtlTicks
  if (!Number.isInteger(rawTtl) || rawTtl <= 0) return { ok: false, reason: 'invalidTtl' }
  const ttlTicks = Math.min(rawTtl, state.config.maxNegotiationTtlTicks)
  const assistanceDeadline = assistance?.expiresAtTick
  if (assistanceDeadline !== undefined && (!Number.isSafeInteger(assistanceDeadline) || assistanceDeadline <= tick)) {
    return { ok: false, reason: 'invalidAssistanceDeadline' }
  }
  const expiresAtTick = Math.min(tick + ttlTicks, assistanceDeadline ?? Infinity, normalized.terms.commitmentSpec?.expiresAtTick ?? Infinity,
    input.targetAllianceId ? state.alliances.get(input.targetAllianceId)!.expiresAtTick : Infinity)

  let assistanceRequest: AssistanceRequestTerms | null = null
  if (input.kind === 'assistanceRequest') {
    if (!input.assistanceRequest) return { ok: false, reason: 'missingAssistanceRequest' }
    assistanceRequest = {
      requestKind: input.assistanceRequest.requestKind,
      targetObjectId: input.assistanceRequest.targetObjectId ?? null,
      targetPosition: input.assistanceRequest.targetPosition ? clonePoint(input.assistanceRequest.targetPosition) : null,
      urgency: clamp(input.assistanceRequest.urgency ?? 0.5, 0, 1),
      expectedGain: clamp(input.assistanceRequest.expectedGain ?? normalized.terms.expectedMutualGain, 0, 1),
      expectedCost: clamp(
        input.assistanceRequest.expectedCost ?? normalized.terms.expectedCostByAgent[input.targetId] ?? 0.15,
        0,
        1,
      ),
      proposedRole: input.assistanceRequest.proposedRole ?? null,
      reciprocalOffer: input.assistanceRequest.reciprocalOffer ?? null,
      expiresAtTick: input.assistanceRequest.expiresAtTick ?? expiresAtTick,
    }
  }

  let assistanceOffer: AssistanceOfferTerms | null = null
  if (input.kind === 'assistanceOffer') {
    if (!input.assistanceOffer) return { ok: false, reason: 'missingAssistanceOffer' }
    assistanceOffer = {
      offerKind: input.assistanceOffer.offerKind,
      targetObjectId: input.assistanceOffer.targetObjectId ?? null,
      targetPosition: input.assistanceOffer.targetPosition ? clonePoint(input.assistanceOffer.targetPosition) : null,
      expectedGain: clamp(input.assistanceOffer.expectedGain ?? normalized.terms.expectedMutualGain, 0, 1),
      expectedCost: clamp(
        input.assistanceOffer.expectedCost ?? normalized.terms.expectedCostByAgent[input.initiatorId] ?? 0.15,
        0,
        1,
      ),
      offeredRole: input.assistanceOffer.offeredRole ?? null,
      requestedInReturn: input.assistanceOffer.requestedInReturn ?? null,
      expiresAtTick: input.assistanceOffer.expiresAtTick ?? expiresAtTick,
    }
  }

  const id = `neg:${tick}:${state.nextNegotiationSeq++}`
  const record: NegotiationRecord = {
    id,
    ...(input.sourceMessageId ? { sourceMessageId: input.sourceMessageId } : {}),
    kind: input.kind,
    participants,
    initiatorId: input.initiatorId,
    responderId: input.targetId,
    targetAllianceId: input.targetAllianceId ?? null,
    currentRound: 1,
    maxRounds: state.config.maxRounds,
    status: 'open',
    terms: normalized.terms,
    assistanceRequest,
    assistanceOffer,
    createdTick: tick,
    updatedTick: tick,
    expiresAtTick,
    resolvedTick: null,
    resolutionReason: null,
    allianceId: null,
    history: [
      {
        round: 1,
        actorId: input.initiatorId,
        action: 'propose',
        tick,
        terms: cloneTerms(normalized.terms),
        reason: input.reason ?? null,
      },
    ],
  }
  state.negotiations.set(id, record)
  pruneNegotiations(state)
  if (tick > state.lastTick) state.lastTick = tick

  if (hooks?.interactionMemory && !input.sourceMessageId) {
    const kind = input.kind === 'assistanceRequest'
      ? 'requestSent'
      : input.kind === 'assistanceOffer'
        ? 'offerSent'
        : 'negotiationProposed'
    recordInteraction(hooks.interactionMemory, {
      tick,
      observerId: input.initiatorId,
      counterpartId: input.targetId,
      kind,
      outcome: 'neutral',
      subjectId: assistanceRequest?.targetObjectId ?? assistanceOffer?.targetObjectId ?? null,
      referenceId: id,
      observedReliability: hooks.reliability
        ? getObservedReliability(hooks.reliability, input.initiatorId, input.targetId).score
        : null,
      evidenceTick: tick,
      summary: `${input.kind}:proposed`,
    })
  }

  return { ok: true, negotiation: cloneNegotiation(record) }
}

/**
 * Pure deterministic evaluation of an open negotiation for `agentId`, choosing
 * among `accept`, `renegotiate` (with concrete improved terms when rounds remain),
 * and `decline`.
 */
export function evaluateNegotiation(
  state: NegotiationState,
  negotiationId: string,
  agentId: AgentId,
  context: NegotiationEvaluationContext,
): NegotiationEvaluationResult | null {
  const neg = state.negotiations.get(negotiationId)
  if (!neg || neg.responderId !== agentId || context.tick < neg.updatedTick ||
      context.relationship.from !== agentId || context.relationship.to !== neg.participants.find(id => id !== agentId)) return null
  const acceptThreshold = context.acceptThreshold ?? state.config.acceptThreshold
  const renegotiateMargin = context.renegotiateMargin ?? state.config.renegotiateMargin
  const ownCost = neg.terms.expectedCostByAgent[agentId] ?? 0.15
  const rel = context.relationship
  const willingness = computeEffectiveCooperationPropensity(rel, {
    cooperationAllowed: state.config.cooperationAllowed || neg.kind !== 'alliance',
    reliability: context.reliabilityScore,
  })
  const cooperationScore = clamp(
    0.35 +
      0.35 * (willingness - 0.5) +
      0.2 * (context.reliabilityScore - 0.5) +
      0.55 * neg.terms.expectedMutualGain -
      0.5 * ownCost -
      0.25 * rel.rivalry -
      (context.energy < 0.15 ? 0.5 : 0) -
      (context.hasActiveAllianceConflict && neg.targetAllianceId === null ? 0.5 : 0),
    -1,
    1.5,
  )
  const independentScore = clamp(context.independentGain, 0, 1.5)
  const netScore = cooperationScore - independentScore
  const reasons: string[] = []

  if (neg.kind === 'alliance' && !state.config.cooperationAllowed) {
    return {
      negotiationId: neg.id,
      decision: 'decline',
      cooperationScore,
      independentScore,
      netScore,
      suggestedTerms: null,
      reasons: ['cooperationDisabled'],
    }
  }
  if (neg.status !== 'open') {
    return {
      negotiationId: neg.id,
      decision: 'decline',
      cooperationScore,
      independentScore,
      netScore,
      suggestedTerms: null,
      reasons: ['negotiationNotOpen'],
    }
  }
  if (context.tick >= neg.expiresAtTick) {
    return {
      negotiationId: neg.id,
      decision: 'decline',
      cooperationScore,
      independentScore,
      netScore,
      suggestedTerms: null,
      reasons: ['negotiationExpired'],
    }
  }
  if (context.energy < 0.15) {
    return {
      negotiationId: neg.id,
      decision: 'decline',
      cooperationScore,
      independentScore,
      netScore,
      suggestedTerms: null,
      reasons: ['lowEnergy'],
    }
  }
  if (netScore >= acceptThreshold) {
    if (context.reliabilityScore >= 0.6) reasons.push('highReliability')
    if (rel.trust >= 0.6) reasons.push('highTrust')
    reasons.push('mutualBenefit')
    return {
      negotiationId: neg.id,
      decision: 'accept',
      cooperationScore,
      independentScore,
      netScore,
      suggestedTerms: null,
      reasons,
    }
  }
  if (
    neg.currentRound < neg.maxRounds &&
    netScore >= acceptThreshold - renegotiateMargin &&
    rel.rivalry < 0.75
  ) {
    const partnerId = neg.participants.find(id => id !== agentId) ?? agentId
    const adjustedCosts: Record<AgentId, number> = {}
    const reduction = Math.min(ownCost * 0.4, 0.2)
    adjustedCosts[agentId] = clamp(ownCost - reduction, 0, 1)
    adjustedCosts[partnerId] = clamp((neg.terms.expectedCostByAgent[partnerId] ?? 0.15) + reduction * 0.5, 0, 1)
    const suggestedDuration = Math.max(
      1,
      Math.round(neg.terms.durationTicks * (context.reliabilityScore < 0.5 ? 0.75 : 1)),
    )
    const suggestedTerms: ArrangementTerms = {
      ...cloneTerms(neg.terms),
      durationTicks: suggestedDuration,
      expectedCostByAgent: adjustedCosts,
      summary: `renegotiate:round-${neg.currentRound + 1}`,
    }
    reasons.push('counterOfferPossible')
    if (ownCost > 0.2) reasons.push('costTooHigh')
    return {
      negotiationId: neg.id,
      decision: 'renegotiate',
      cooperationScore,
      independentScore,
      netScore,
      suggestedTerms,
      reasons,
    }
  }
  if (rel.rivalry >= 0.5) reasons.push('highRivalry')
  if (context.reliabilityScore <= 0.35) reasons.push('lowReliability')
  if (neg.currentRound >= neg.maxRounds) reasons.push('maxRoundsReached')
  if (reasons.length === 0) reasons.push('insufficientNetGain')
  return {
    negotiationId: neg.id,
    decision: 'decline',
    cooperationScore,
    independentScore,
    netScore,
    suggestedTerms: null,
    reasons,
  }
}

function buildRoleRecords(
  memberIds: readonly AgentId[],
  explicitRoles: Readonly<Record<AgentId, TeamRoleId>>,
  tick: number,
  hooks?: NegotiationTransitionHooks,
): Record<AgentId, ManagedAllianceRole> {
  const profiles: RoleCandidateProfile[] = hooks?.roleProfiles
    ? [...hooks.roleProfiles]
    : memberIds.map(agentId => {
        const peer = memberIds.find(id => id !== agentId)
        return {
          agentId,
          ...(hooks?.reliability && peer
            ? { reliabilityScore: getObservedReliability(hooks.reliability, peer, agentId).score }
            : {}),
          ...(hooks?.relationships && peer
            ? { trustScore: getRelationshipSnapshot(hooks.relationships, peer, agentId).trust }
            : {}),
        }
      })
  const assignments = assignAllianceRoles(memberIds, {
    profiles,
    explicitRoles,
  })
  const roles: Record<AgentId, ManagedAllianceRole> = {}
  for (const agentId of memberIds) {
    const chosen = assignments.get(agentId)!
    roles[agentId] = {
      agentId,
      role: chosen.role,
      assignedTick: tick,
      reason: chosen.reason,
      status: 'active',
    }
  }
  return roles
}

export function acceptNegotiation(
  state: NegotiationState,
  negotiationId: string,
  responderId: AgentId,
  tick: number,
  options?: { readonly reason?: string | undefined; readonly hooks?: NegotiationTransitionHooks | undefined },
):
  | { readonly ok: true; readonly negotiation: NegotiationRecord; readonly alliance: ManagedAllianceRecord | null }
  | { readonly ok: false; readonly reason: string } {
  assertNonNegativeInt(tick, 'negotiations.tick')
  const neg = state.negotiations.get(negotiationId)
  if (!neg) return { ok: false, reason: 'unknownNegotiation' }
  if (neg.responderId !== responderId) return { ok: false, reason: 'notResponder' }
  if (neg.status !== 'open') return { ok: false, reason: 'negotiationNotOpen' }
  if (tick < state.lastTick || tick < neg.updatedTick) return { ok: false, reason: 'staleTick' }
  if (tick >= neg.expiresAtTick) {
    expireSingleNegotiation(state, neg, tick, options?.hooks)
    return { ok: false, reason: 'negotiationExpired' }
  }
  if (neg.kind === 'alliance' && !state.config.cooperationAllowed) {
    return { ok: false, reason: 'cooperationDisabled' }
  }
  if (neg.kind === 'alliance' && neg.targetAllianceId) {
    const precheck = state.alliances.get(neg.targetAllianceId)
    if (!precheck || precheck.status !== 'active' || tick >= precheck.expiresAtTick) {
      return { ok: false, reason: 'allianceNotActive' }
    }
  } else if (neg.kind === 'alliance' && state.alliances.size >= state.config.maxAlliances) {
    advanceNegotiations(state, tick, options?.hooks)
    if (getActiveManagedAlliances(state).length >= state.config.maxAlliances) {
      return { ok: false, reason: 'allianceLimitReached' }
    }
  }

  const proposerId = neg.participants.find(id => id !== responderId)!
  const reason = options?.reason ?? 'accepted'
  neg.status = 'accepted'
  neg.updatedTick = tick
  neg.resolvedTick = tick
  neg.resolutionReason = reason
  neg.history.push({
    round: neg.currentRound,
    actorId: responderId,
    action: 'accept',
    tick,
    terms: cloneTerms(neg.terms),
    reason,
  })

  let alliance: ManagedAllianceRecord | null = null
  const hooks = options?.hooks
  if (neg.kind === 'alliance') {
    if (neg.targetAllianceId) {
      const existing = state.alliances.get(neg.targetAllianceId)
      if (!existing || existing.status !== 'active') {
        return { ok: false, reason: 'allianceNotActive' }
      }
      // Update active temporary alliance atomically on accepted renegotiation.
      existing.terms = cloneTerms(neg.terms)
      existing.scope = neg.terms.scope
      existing.objectiveId = neg.terms.objectiveId
      existing.expiresAtTick = tick + neg.terms.durationTicks
      existing.renegotiationCount += 1
      existing.negotiationId = neg.id
      const nextRoles = buildRoleRecords(existing.memberIds, neg.terms.roles, tick, hooks)
      for (const memberId of existing.memberIds) {
        existing.roles[memberId] = nextRoles[memberId]!
      }
      neg.allianceId = existing.id
      alliance = cloneManagedAlliance(existing)
    } else {
      const allianceId: AllianceId = `ally:neg:${tick}:${state.nextAllianceSeq++}`
      const roles = buildRoleRecords(neg.participants, neg.terms.roles, tick, hooks)
      const created: ManagedAllianceRecord = {
        id: allianceId,
        negotiationId: neg.id,
        scope: neg.terms.scope,
        objectiveId: neg.terms.objectiveId,
        memberIds: [...neg.participants],
        roles,
        terms: cloneTerms(neg.terms),
        createdTick: tick,
        expiresAtTick: tick + neg.terms.durationTicks,
        renegotiationCount: neg.currentRound - 1,
        status: 'active',
        dissolvedTick: null,
        dissolvedBy: null,
        dissolutionKind: null,
        dissolutionReason: null,
      }
      state.alliances.set(allianceId, created)
      pruneManagedAlliances(state)
      neg.allianceId = allianceId
      alliance = cloneManagedAlliance(created)
    }
  }

  if (hooks?.relationships) {
    const relOutcome = neg.kind === 'assistanceRequest'
      ? 'requestAccepted'
      : neg.kind === 'assistanceOffer'
        ? 'offerAccepted'
        : 'allianceAccepted'
    applyRelationshipOutcome(hooks.relationships, proposerId, responderId, relOutcome, tick)
    applyRelationshipOutcome(hooks.relationships, responderId, proposerId, relOutcome, tick)
  }
  if (hooks?.interactionMemory) {
    const kind = neg.kind === 'assistanceRequest'
      ? 'requestAccepted'
      : neg.kind === 'assistanceOffer'
        ? 'offerAccepted'
        : 'allianceFormed'
    for (const [observerId, counterpartId] of [[proposerId, responderId], [responderId, proposerId]] as const) {
      recordInteraction(hooks.interactionMemory, {
        tick,
        observerId,
        counterpartId,
        kind,
        outcome: 'positive',
        referenceId: alliance?.id ?? neg.id,
        role: alliance?.roles[counterpartId]?.role ?? null,
        observedReliability: hooks.reliability
          ? getObservedReliability(hooks.reliability, observerId, counterpartId).score
          : null,
        evidenceTick: tick,
        summary: `${neg.kind}:accepted`,
      })
    }
  }
  if (tick > state.lastTick) state.lastTick = tick
  return { ok: true, negotiation: cloneNegotiation(neg), alliance }
}

export function declineNegotiation(
  state: NegotiationState,
  negotiationId: string,
  responderId: AgentId,
  tick: number,
  options?: { readonly reason?: string | undefined; readonly hooks?: NegotiationTransitionHooks | undefined },
): { readonly ok: true; readonly negotiation: NegotiationRecord } | { readonly ok: false; readonly reason: string } {
  assertNonNegativeInt(tick, 'negotiations.tick')
  const neg = state.negotiations.get(negotiationId)
  if (!neg) return { ok: false, reason: 'unknownNegotiation' }
  if (neg.responderId !== responderId) return { ok: false, reason: 'notResponder' }
  if (neg.status !== 'open') return { ok: false, reason: 'negotiationNotOpen' }
  if (tick < state.lastTick || tick < neg.updatedTick) return { ok: false, reason: 'staleTick' }
  if (tick >= neg.expiresAtTick) {
    expireSingleNegotiation(state, neg, tick, options?.hooks)
    return { ok: false, reason: 'negotiationExpired' }
  }
  const proposerId = neg.participants.find(id => id !== responderId)!
  const reason = options?.reason ?? 'declined'
  neg.status = 'declined'
  neg.updatedTick = tick
  neg.resolvedTick = tick
  neg.resolutionReason = reason
  neg.history.push({
    round: neg.currentRound,
    actorId: responderId,
    action: 'decline',
    tick,
    terms: cloneTerms(neg.terms),
    reason,
  })
  const hooks = options?.hooks
  if (hooks?.relationships) {
    const relOutcome = neg.kind === 'assistanceRequest'
      ? 'requestRefused'
      : neg.kind === 'assistanceOffer'
        ? 'offerRefused'
        : 'allianceRefused'
    applyRelationshipOutcome(hooks.relationships, proposerId, responderId, relOutcome, tick)
  }
  if (hooks?.reliability && neg.kind === 'assistanceRequest') {
    recordReliabilityOutcome(hooks.reliability, {
      from: proposerId,
      to: responderId,
      outcome: 'assistanceDeclined',
      tick,
      evidenceId: neg.id,
    })
  }
  if (hooks?.interactionMemory) {
    const kind = neg.kind === 'assistanceRequest'
      ? 'requestDeclined'
      : neg.kind === 'assistanceOffer'
        ? 'offerDeclined'
        : 'negotiationDeclined'
    recordInteraction(hooks.interactionMemory, {
      tick,
      observerId: proposerId,
      counterpartId: responderId,
      kind,
      outcome: 'negative',
      referenceId: neg.id,
      evidenceTick: tick,
      summary: `${neg.kind}:declined:${reason}`,
    })
    recordInteraction(hooks.interactionMemory, {
      tick,
      observerId: responderId,
      counterpartId: proposerId,
      kind,
      outcome: 'neutral',
      referenceId: neg.id,
      evidenceTick: tick,
      summary: `${neg.kind}:declined-by-self:${reason}`,
    })
  }
  if (tick > state.lastTick) state.lastTick = tick
  return { ok: true, negotiation: cloneNegotiation(neg) }
}

/**
 * Counter-offer / renegotiate an open negotiation, advancing rounds up to
 * `maxRounds` and flipping response turn to the counterpart.
 */
export function renegotiateNegotiation(
  state: NegotiationState,
  negotiationId: string,
  actorId: AgentId,
  counterTerms: Partial<ArrangementTerms>,
  tick: number,
  options?: {
    readonly ttlTicks?: number | undefined
    readonly reason?: string | undefined
    readonly hooks?: NegotiationTransitionHooks | undefined
  },
): { readonly ok: true; readonly negotiation: NegotiationRecord } | { readonly ok: false; readonly reason: string } {
  assertNonNegativeInt(tick, 'negotiations.tick')
  const neg = state.negotiations.get(negotiationId)
  if (!neg) return { ok: false, reason: 'unknownNegotiation' }
  if (neg.responderId !== actorId) return { ok: false, reason: 'notResponder' }
  if (neg.status !== 'open') return { ok: false, reason: 'negotiationNotOpen' }
  if (tick < state.lastTick || tick < neg.updatedTick) return { ok: false, reason: 'staleTick' }
  if (tick >= neg.expiresAtTick) {
    expireSingleNegotiation(state, neg, tick, options?.hooks)
    return { ok: false, reason: 'negotiationExpired' }
  }
  if (neg.currentRound >= neg.maxRounds) {
    return { ok: false, reason: 'maxRoundsExceeded' }
  }
  const mergedInput: OpenNegotiationInput['terms'] = {
    scope: counterTerms.scope ?? neg.terms.scope,
    objectiveId: counterTerms.objectiveId !== undefined ? counterTerms.objectiveId : neg.terms.objectiveId,
    durationTicks: counterTerms.durationTicks ?? neg.terms.durationTicks,
    expectedMutualGain: counterTerms.expectedMutualGain ?? neg.terms.expectedMutualGain,
    expectedCostByAgent: counterTerms.expectedCostByAgent ?? neg.terms.expectedCostByAgent,
    roles: counterTerms.roles ?? neg.terms.roles,
    commitmentSpec: counterTerms.commitmentSpec !== undefined ? counterTerms.commitmentSpec : neg.terms.commitmentSpec,
    summary: counterTerms.summary !== undefined ? counterTerms.summary : neg.terms.summary,
  }
  const normalized = normalizeTerms(neg.participants, mergedInput, tick, state.config)
  if (!normalized.ok) return normalized
  const rawTtl = options?.ttlTicks ?? state.config.defaultNegotiationTtlTicks
  if (!Number.isInteger(rawTtl) || rawTtl <= 0) return { ok: false, reason: 'invalidTtl' }
  const ttlTicks = Math.min(rawTtl, state.config.maxNegotiationTtlTicks)
  const other = neg.participants.find(id => id !== actorId)!

  neg.currentRound += 1
  neg.responderId = other
  neg.terms = normalized.terms
  neg.updatedTick = tick
  neg.expiresAtTick = Math.min(tick + ttlTicks, neg.assistanceRequest?.expiresAtTick ?? Infinity,
    neg.assistanceOffer?.expiresAtTick ?? Infinity,
    normalized.terms.commitmentSpec?.expiresAtTick ?? Infinity,
    neg.targetAllianceId ? state.alliances.get(neg.targetAllianceId)!.expiresAtTick : Infinity)
  neg.history.push({
    round: neg.currentRound,
    actorId,
    action: 'counter',
    tick,
    terms: cloneTerms(normalized.terms),
    reason: options?.reason ?? 'counterOffer',
  })

  if (options?.hooks?.interactionMemory) {
    recordInteraction(options.hooks.interactionMemory, {
      tick,
      observerId: other,
      counterpartId: actorId,
      kind: 'negotiationCountered',
      outcome: 'neutral',
      referenceId: neg.id,
      evidenceTick: tick,
      summary: `${neg.kind}:counter-round-${neg.currentRound}`,
    })
  }
  if (tick > state.lastTick) state.lastTick = tick
  return { ok: true, negotiation: cloneNegotiation(neg) }
}

/**
 * Open a bounded renegotiation against an existing active alliance. The active
 * alliance remains untouched unless the counterpart accepts.
 */
export function renegotiateActiveAlliance(
  state: NegotiationState,
  allianceId: AllianceId,
  initiatorId: AgentId,
  proposedTerms: Partial<ArrangementTerms>,
  tick: number,
  options?: { readonly ttlTicks?: number | undefined; readonly reason?: string | undefined; readonly hooks?: NegotiationTransitionHooks | undefined },
): { readonly ok: true; readonly negotiation: NegotiationRecord } | { readonly ok: false; readonly reason: string } {
  const alliance = state.alliances.get(allianceId)
  if (!alliance) return { ok: false, reason: 'unknownAlliance' }
  if (alliance.status !== 'active') return { ok: false, reason: 'allianceNotActive' }
  if (!alliance.memberIds.includes(initiatorId)) return { ok: false, reason: 'notMember' }
  const targetId = alliance.memberIds.find(id => id !== initiatorId)
  if (!targetId) return { ok: false, reason: 'missingPartner' }
  return openNegotiation(
    state,
    {
      kind: 'alliance',
      initiatorId,
      targetId,
      targetAllianceId: allianceId,
      terms: {
        scope: proposedTerms.scope ?? alliance.terms.scope,
        objectiveId: proposedTerms.objectiveId !== undefined ? proposedTerms.objectiveId : alliance.terms.objectiveId,
        durationTicks: proposedTerms.durationTicks ?? alliance.terms.durationTicks,
        expectedMutualGain: proposedTerms.expectedMutualGain ?? alliance.terms.expectedMutualGain,
        expectedCostByAgent: proposedTerms.expectedCostByAgent ?? alliance.terms.expectedCostByAgent,
        roles: proposedTerms.roles ?? alliance.terms.roles,
        commitmentSpec: proposedTerms.commitmentSpec !== undefined ? proposedTerms.commitmentSpec : alliance.terms.commitmentSpec,
        summary: proposedTerms.summary !== undefined ? proposedTerms.summary : 'renegotiate-active-alliance',
      },
      ttlTicks: options?.ttlTicks,
      reason: options?.reason ?? 'renegotiate',
    },
    tick,
    options?.hooks,
  )
}

/**
 * Dissolve a managed alliance (mutually, cleanly unilaterally, or breaking),
 * releasing all active roles and updating directional metrics strictly from
 * each remaining member's perspective.
 */
export function dissolveManagedAlliance(
  state: NegotiationState,
  allianceId: AllianceId,
  actorId: AgentId,
  tick: number,
  options?: {
    readonly kind?: Exclude<DissolutionKind, 'expired'> | undefined
    readonly reason?: string | undefined
    readonly hooks?: NegotiationTransitionHooks | undefined
  },
): { readonly ok: true; readonly alliance: ManagedAllianceRecord } | { readonly ok: false; readonly reason: string } {
  assertNonNegativeInt(tick, 'negotiations.tick')
  const alliance = state.alliances.get(allianceId)
  if (!alliance) return { ok: false, reason: 'unknownAlliance' }
  if (alliance.status !== 'active') return { ok: false, reason: 'allianceNotActive' }
  if (!alliance.memberIds.includes(actorId)) return { ok: false, reason: 'notMember' }
  if (tick < state.lastTick || tick < alliance.createdTick) return { ok: false, reason: 'staleTick' }
  if (tick >= alliance.expiresAtTick) {
    advanceNegotiations(state, tick, options?.hooks)
    return { ok: false, reason: 'allianceNotActive' }
  }

  const kind: Exclude<DissolutionKind, 'expired'> = options?.kind ?? 'mutual'
  const reason = options?.reason ?? kind
  alliance.status = kind === 'unilateralBreaking' ? 'broken' : 'dissolved'
  alliance.dissolvedTick = tick
  alliance.dissolvedBy = actorId
  alliance.dissolutionKind = kind
  alliance.dissolutionReason = reason
  for (const role of Object.values(alliance.roles)) {
    if (role.status === 'active') role.status = 'released'
  }
  if (alliance.negotiationId) {
    const neg = state.negotiations.get(alliance.negotiationId)
    if (neg && neg.status === 'accepted') {
      neg.status = 'dissolved'
      neg.updatedTick = tick
      neg.history.push({
        round: neg.currentRound,
        actorId,
        action: 'dissolve',
        tick,
        terms: cloneTerms(neg.terms),
        reason,
      })
    }
  }
  // Cancel any open renegotiations targeting this now-inactive alliance.
  for (const neg of state.negotiations.values()) {
    if (neg.status === 'open' && neg.targetAllianceId === allianceId) {
      neg.status = 'cancelled'
      neg.updatedTick = tick
      neg.resolvedTick = tick
      neg.resolutionReason = 'allianceDissolved'
      neg.history.push({
        round: neg.currentRound,
        actorId,
        action: 'cancel',
        tick,
        terms: cloneTerms(neg.terms),
        reason: 'allianceDissolved',
      })
    }
  }
  const hooks = options?.hooks
  for (const partnerId of alliance.memberIds) {
    if (partnerId === actorId) continue
    if (kind === 'unilateralBreaking') {
      if (hooks?.relationships) {
        applyRelationshipOutcome(hooks.relationships, partnerId, actorId, 'allianceDepartedBreaking', tick)
      }
      if (hooks?.reliability) {
        recordReliabilityOutcome(hooks.reliability, {
          from: partnerId,
          to: actorId,
          outcome: 'negotiationReneged',
          tick,
          evidenceId: alliance.id,
        })
      }
    } else if (kind === 'unilateralClean' && hooks?.relationships) {
      applyRelationshipOutcome(hooks.relationships, partnerId, actorId, 'allianceDepartedClean', tick)
    } else if (kind === 'mutual' && hooks?.reliability) {
      recordReliabilityOutcome(hooks.reliability, {
        from: partnerId,
        to: actorId,
        outcome: 'negotiationHonored',
        tick,
        weight: 0.5,
        evidenceId: alliance.id,
      })
    }
    if (hooks?.interactionMemory) {
      recordInteraction(hooks.interactionMemory, {
        tick,
        observerId: partnerId,
        counterpartId: actorId,
        kind: kind === 'unilateralBreaking' ? 'commitmentBroken' : 'allianceDissolved',
        outcome: kind === 'unilateralBreaking' ? 'negative' : 'neutral',
        referenceId: alliance.id,
        role: alliance.roles[actorId]?.role ?? null,
        evidenceTick: tick,
        summary: `alliance:${kind}:${reason}`,
      })
    }
  }
  if (tick > state.lastTick) state.lastTick = tick
  return { ok: true, alliance: cloneManagedAlliance(alliance) }
}

export function cancelNegotiation(
  state: NegotiationState,
  negotiationId: string,
  actorId: AgentId,
  tick: number,
  options?: { readonly reason?: string | undefined },
): { readonly ok: true; readonly negotiation: NegotiationRecord } | { readonly ok: false; readonly reason: string } {
  assertNonNegativeInt(tick, 'negotiations.tick')
  const neg = state.negotiations.get(negotiationId)
  if (!neg) return { ok: false, reason: 'unknownNegotiation' }
  if (neg.status !== 'open') return { ok: false, reason: 'negotiationNotOpen' }
  if (!neg.participants.includes(actorId)) return { ok: false, reason: 'notParticipant' }
  if (neg.responderId === actorId) return { ok: false, reason: 'notProposer' }
  if (tick < state.lastTick || tick < neg.updatedTick) return { ok: false, reason: 'staleTick' }
  if (tick >= neg.expiresAtTick) {
    expireSingleNegotiation(state, neg, tick)
    return { ok: false, reason: 'negotiationExpired' }
  }
  const reason = options?.reason ?? 'cancelled'
  neg.status = 'cancelled'
  neg.updatedTick = tick
  neg.resolvedTick = tick
  neg.resolutionReason = reason
  neg.history.push({
    round: neg.currentRound,
    actorId,
    action: 'cancel',
    tick,
    terms: cloneTerms(neg.terms),
    reason,
  })
  if (tick > state.lastTick) state.lastTick = tick
  return { ok: true, negotiation: cloneNegotiation(neg) }
}

export function recordRoleOutcome(
  state: NegotiationState,
  input: {
    readonly allianceId: AllianceId
    readonly agentId: AgentId
    readonly observerId: AgentId
    readonly outcome: 'fulfilled' | 'failed'
    readonly tick: number
    readonly reason?: string | undefined
  },
  hooks: NegotiationTransitionHooks,
): { readonly ok: true; readonly role: ManagedAllianceRole } | { readonly ok: false; readonly reason: string } {
  assertNonNegativeInt(input.tick, 'negotiations.tick')
  if (input.observerId === input.agentId) return { ok: false, reason: 'selfObservation' }
  const alliance = state.alliances.get(input.allianceId)
  if (!alliance) return { ok: false, reason: 'unknownAlliance' }
  if (!alliance.memberIds.includes(input.observerId) || !alliance.memberIds.includes(input.agentId)) {
    return { ok: false, reason: 'notMember' }
  }
  const roleRecord = alliance.roles[input.agentId]
  if (!roleRecord) return { ok: false, reason: 'unknownRole' }
  if (roleRecord.status !== 'active') return { ok: false, reason: 'roleNotActive' }
  if (input.tick < state.lastTick || input.tick < roleRecord.assignedTick) return { ok: false, reason: 'staleTick' }
  if (alliance.status !== 'active' || input.tick >= alliance.expiresAtTick) {
    advanceNegotiations(state, input.tick, hooks)
    return { ok: false, reason: 'roleNotActive' }
  }
  state.lastTick = input.tick
  roleRecord.status = input.outcome
  const relOutcome = input.outcome === 'fulfilled' ? 'roleFulfilled' : 'roleFailed'
  let observedReliability: number | null = null
  if (hooks.reliability) {
    const updated = recordReliabilityOutcome(hooks.reliability, {
      from: input.observerId,
      to: input.agentId,
      outcome: relOutcome,
      tick: input.tick,
      evidenceId: `${alliance.id}:${roleRecord.role}`,
    })
    observedReliability = updated.domainScoreAfter
  }
  if (hooks.relationships) {
    applyRelationshipOutcome(
      hooks.relationships,
      input.observerId,
      input.agentId,
      input.outcome === 'fulfilled' ? 'commitmentFulfilled' : 'commitmentBroken',
      input.tick,
      0.7,
    )
  }
  if (hooks.interactionMemory) {
    recordInteraction(hooks.interactionMemory, {
      tick: input.tick,
      observerId: input.observerId,
      counterpartId: input.agentId,
      kind: relOutcome,
      outcome: input.outcome === 'fulfilled' ? 'positive' : 'negative',
      referenceId: alliance.id,
      role: roleRecord.role,
      observedReliability,
      evidenceTick: input.tick,
      summary: `role:${roleRecord.role}:${input.outcome}${input.reason ? `:${input.reason}` : ''}`,
    })
  }
  return { ok: true, role: { ...roleRecord } }
}

export function recordAssistanceOutcome(
  state: NegotiationState,
  input: {
    readonly negotiationId: string
    readonly observerId: AgentId
    readonly helperId: AgentId
    readonly outcome: 'honored' | 'defaulted'
    readonly tick: number
    readonly reason?: string | undefined
  },
  hooks: NegotiationTransitionHooks,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  assertNonNegativeInt(input.tick, 'negotiations.tick')
  if (input.observerId === input.helperId) return { ok: false, reason: 'selfObservation' }
  const neg = state.negotiations.get(input.negotiationId)
  if (!neg) return { ok: false, reason: 'unknownNegotiation' }
  if (neg.kind !== 'assistanceRequest' && neg.kind !== 'assistanceOffer') {
    return { ok: false, reason: 'notAssistanceNegotiation' }
  }
  if (neg.status !== 'accepted') return { ok: false, reason: 'negotiationNotAccepted' }
  if (!pairMatches(neg.participants, input.observerId, input.helperId)) {
    return { ok: false, reason: 'notParticipant' }
  }
  const initiatorIsHelper = neg.kind === 'assistanceOffer'
  if ((input.helperId === neg.initiatorId) !== initiatorIsHelper) return { ok: false, reason: 'notHelper' }
  if (input.tick < state.lastTick || input.tick < neg.updatedTick) return { ok: false, reason: 'staleTick' }
  if (neg.assistanceOutcome === 'honored' || neg.assistanceOutcome === 'defaulted') {
    return { ok: false, reason: 'outcomeAlreadyRecorded' }
  }
  state.lastTick = input.tick
  neg.assistanceOutcome = input.outcome
  const relOutcome = input.outcome === 'honored' ? 'assistanceHonored' : 'assistanceDefaulted'
  let observedReliability: number | null = null
  if (hooks.reliability) {
    const updated = recordReliabilityOutcome(hooks.reliability, {
      from: input.observerId,
      to: input.helperId,
      outcome: relOutcome,
      tick: input.tick,
      evidenceId: neg.id,
    })
    observedReliability = updated.domainScoreAfter
  }
  if (hooks.relationships) {
    applyRelationshipOutcome(
      hooks.relationships,
      input.observerId,
      input.helperId,
      input.outcome === 'honored' ? 'cooperationSuccess' : 'commitmentBroken',
      input.tick,
      0.6,
    )
  }
  if (hooks.interactionMemory) {
    const isReq = neg.kind === 'assistanceRequest'
    recordInteraction(hooks.interactionMemory, {
      tick: input.tick,
      observerId: input.observerId,
      counterpartId: input.helperId,
      kind: isReq
        ? (input.outcome === 'honored' ? 'requestFulfilled' : 'commitmentBroken')
        : (input.outcome === 'honored' ? 'offerFulfilled' : 'commitmentBroken'),
      outcome: input.outcome === 'honored' ? 'positive' : 'negative',
      referenceId: neg.id,
      observedReliability,
      evidenceTick: input.tick,
      summary: `${neg.kind}:${input.outcome}${input.reason ? `:${input.reason}` : ''}`,
    })
  }
  return { ok: true }
}

function expireSingleNegotiation(
  state: NegotiationState,
  neg: NegotiationRecord,
  tick: number,
  hooks?: NegotiationTransitionHooks,
): void {
  state.lastTick = Math.max(state.lastTick, tick)
  neg.status = 'expired'
  neg.updatedTick = tick
  neg.resolvedTick = tick
  neg.resolutionReason = 'timeout'
  neg.history.push({
    round: neg.currentRound,
    actorId: neg.responderId,
    action: 'expire',
    tick,
    terms: cloneTerms(neg.terms),
    reason: 'timeout',
  })
  if (hooks?.interactionMemory) {
    const initiator = neg.participants.find(id => id !== neg.responderId) ?? neg.initiatorId
    recordInteraction(hooks.interactionMemory, {
      tick,
      observerId: initiator,
      counterpartId: neg.responderId,
      kind: neg.kind === 'assistanceRequest'
        ? 'requestExpired'
        : neg.kind === 'assistanceOffer'
          ? 'offerExpired'
          : 'negotiationExpired',
      outcome: 'neutral',
      referenceId: neg.id,
      evidenceTick: tick,
      summary: `${neg.kind}:expired`,
    })
  }
}

export function advanceNegotiations(
  state: NegotiationState,
  tick: number,
  hooks?: NegotiationTransitionHooks,
): AdvanceNegotiationsResult {
  assertNonNegativeInt(tick, 'negotiations.tick')
  if (state.negotiations.size === 0 && state.alliances.size === 0) {
    if (tick > state.lastTick) state.lastTick = tick
    return { expiredNegotiations: [], expiredAlliances: [] }
  }
  const expiredNegotiations: NegotiationRecord[] = []
  for (const neg of state.negotiations.values()) {
    if (neg.status === 'open' && tick >= neg.expiresAtTick) {
      expireSingleNegotiation(state, neg, tick, hooks)
      expiredNegotiations.push(cloneNegotiation(neg))
    }
  }
  const expiredAlliances: ManagedAllianceRecord[] = []
  for (const alliance of state.alliances.values()) {
    if (alliance.status === 'active' && tick >= alliance.expiresAtTick) {
      alliance.status = 'expired'
      alliance.dissolvedTick = tick
      alliance.dissolvedBy = null
      alliance.dissolutionKind = 'expired'
      alliance.dissolutionReason = 'durationElapsed'
      for (const role of Object.values(alliance.roles)) {
        if (role.status === 'active') role.status = 'released'
      }
      if (alliance.negotiationId) {
        const neg = state.negotiations.get(alliance.negotiationId)
        if (neg && neg.status === 'accepted') {
          neg.status = 'dissolved'
          neg.updatedTick = tick
        }
      }
      if (hooks?.interactionMemory) {
        for (const a of alliance.memberIds) {
          for (const b of alliance.memberIds) {
            if (a === b) continue
            recordInteraction(hooks.interactionMemory, {
              tick,
              observerId: a,
              counterpartId: b,
              kind: 'allianceDissolved',
              outcome: 'neutral',
              referenceId: alliance.id,
              role: alliance.roles[b]?.role ?? null,
              evidenceTick: tick,
              summary: 'alliance:expired',
            })
          }
        }
      }
      expiredAlliances.push(cloneManagedAlliance(alliance))
    }
  }
  if (tick > state.lastTick) state.lastTick = tick
  return { expiredNegotiations, expiredAlliances }
}

export function getOutstandingNegotiations(
  state: NegotiationState,
  agentId?: AgentId,
): NegotiationRecord[] {
  return [...state.negotiations.values()]
    .filter(neg => neg.status === 'open' && (agentId === undefined || neg.participants.includes(agentId)))
    .sort((a, b) => a.createdTick - b.createdTick || byLexicalId(a.id, b.id))
    .map(cloneNegotiation)
}

export function getActiveManagedAlliances(
  state: NegotiationState,
  agentId?: AgentId,
): ManagedAllianceRecord[] {
  return [...state.alliances.values()]
    .filter(a => a.status === 'active' && (agentId === undefined || a.memberIds.includes(agentId)))
    .sort((a, b) => byLexicalId(a.id, b.id))
    .map(cloneManagedAlliance)
}

export function serializeNegotiationState(state: NegotiationState): SerializedNegotiationState {
  const negotiations = [...state.negotiations.values()]
    .sort((a, b) => a.createdTick - b.createdTick || byLexicalId(a.id, b.id))
    .map(cloneNegotiation)
  const alliances = [...state.alliances.values()]
    .sort((a, b) => a.createdTick - b.createdTick || byLexicalId(a.id, b.id))
    .map(cloneManagedAlliance)
  return {
    config: { ...state.config },
    negotiations,
    alliances,
    nextNegotiationSeq: state.nextNegotiationSeq,
    nextAllianceSeq: state.nextAllianceSeq,
    lastTick: state.lastTick,
  }
}

export function restoreNegotiationState(data: SerializedNegotiationState): NegotiationState {
  const config = defaultNegotiationConfig(data.config)
  const state: NegotiationState = {
    config,
    negotiations: new Map(),
    alliances: new Map(),
    nextNegotiationSeq: Math.max(1, Math.floor(data.nextNegotiationSeq)),
    nextAllianceSeq: Math.max(1, Math.floor(data.nextAllianceSeq)),
    lastTick: Math.max(0, Math.floor(data.lastTick)),
  }
  for (const neg of data.negotiations) {
    if (neg.currentRound > config.maxRounds || neg.maxRounds > config.maxRounds || neg.history.length > config.maxRounds + 2) {
      throw new RangeError('Negotiation exceeds round or history limit')
    }
    if (neg.status === 'open' && (countOpenNegotiations(state) >= config.maxOutstandingNegotiations ||
        countOpenNegotiationsForPair(state, neg.participants[0]!, neg.participants[1]!) >= config.maxOutstandingPerPair)) {
      throw new RangeError('Too many outstanding negotiations')
    }
    state.negotiations.set(neg.id, cloneNegotiation(neg))
  }
  for (const alliance of data.alliances) {
    state.alliances.set(alliance.id, cloneManagedAlliance(alliance))
  }
  if (getActiveManagedAlliances(state).length > config.maxAlliances) throw new RangeError('Too many active alliances')
  pruneNegotiations(state)
  pruneManagedAlliances(state)
  return state
}
