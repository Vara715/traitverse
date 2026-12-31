import type { AgentId, ObjectId, Observation } from '@traitverse/schema/index'
import { byLexicalId, clonePoint } from '../perception/authoritative'
import { clamp } from '../physics/movement'
import type { Point } from '../physics/movement'
import { recordInteraction } from './memory'
import type { InteractionMemoryState } from './memory'
import { applyRelationshipOutcome } from './relationships'
import { computeEffectiveClueReliability, recordReliabilityOutcome } from './reliability'
import type { ReliabilityState } from './reliability'
import type { MessageId, RelationshipState } from './types'

export type SharedInfoStatus = 'unverified' | 'verified' | 'contradicted' | 'expired'

export interface SharedInfoClaimRecord {
  readonly claimId: string
  readonly recipientId: AgentId
  readonly directFrom: AgentId
  readonly originAgentId: AgentId
  readonly relayChain: readonly AgentId[]
  readonly hops: number
  readonly messageId: MessageId
  readonly subject: ObjectId | AgentId
  readonly reportedPosition: Point
  readonly observedTick: number
  readonly receivedTick: number
  readonly rawConfidence: number
  readonly directReliabilityAtReceipt: number
  readonly originReliabilityAtReceipt: number
  readonly effectiveReliability: number
  readonly scaledConfidence: number
  status: SharedInfoStatus
  resolvedTick: number | null
  resolutionDistance: number | null
  resolutionObservationTick: number | null
}

export interface InformationExchangeConfig {
  readonly maxClaimsPerRecipient: number
  readonly maxTotalClaims: number
  readonly maxHops: number
  readonly maxAgeTicks: number
  readonly positionMatchTolerance: number
  readonly relayOriginWeight: number
}

export interface InformationExchangeState {
  readonly config: InformationExchangeConfig
  readonly claims: Map<string, SharedInfoClaimRecord>
  nextClaimSeq: number
  lastTick: number
}

export interface ReceiveInformationInput {
  readonly messageId: MessageId
  readonly recipientId: AgentId
  readonly directFrom: AgentId
  readonly originAgentId: AgentId
  readonly relayChain?: readonly AgentId[] | undefined
  readonly hops: number
  readonly subject: ObjectId | AgentId
  readonly position: Point
  readonly observedTick: number
  readonly receivedTick: number
  readonly rawConfidence: number
}

export type ReceiveInformationRejectionReason =
  | 'selfSender'
  | 'selfOrigin'
  | 'cycleInRelayChain'
  | 'invalidTick'
  | 'staleClaim'
  | 'maxHopsExceeded'
  | 'invalidPosition'
  | 'invalidConfidence'
  | 'invalidRelayChain'
  | 'duplicateMessage'
  | 'inactiveClaim'

export type ReceiveInformationResult =
  | { readonly ok: true; readonly claim: SharedInfoClaimRecord }
  | { readonly ok: false; readonly reason: ReceiveInformationRejectionReason }

export interface RelayedInformationDraft {
  readonly directFrom: AgentId
  readonly originAgentId: AgentId
  readonly relayChain: readonly AgentId[]
  readonly hops: number
  readonly subject: ObjectId | AgentId
  readonly position: Point
  readonly observedTick: number
  readonly rawConfidence: number
}

export interface InformationVerificationInput {
  readonly observerId: AgentId
  readonly observation: Observation & { readonly observerId?: AgentId | undefined }
  readonly currentTick: number
  readonly positionTolerance?: number | undefined
}

export interface InformationVerificationOutcome {
  readonly claim: SharedInfoClaimRecord
  readonly observationConfidence: number
  readonly outcome: 'verified' | 'contradicted'
  readonly distance: number
  readonly directReliabilityBefore: number
  readonly directReliabilityAfter: number
  readonly originReliabilityBefore: number | null
  readonly originReliabilityAfter: number | null
}

export interface VerifyInformationResult {
  readonly accepted: boolean
  readonly rejectionReason: 'notDirectSight' | 'wrongObserver' | 'futureObservation' | 'invalidObservation' | null
  readonly outcomes: readonly InformationVerificationOutcome[]
}

export interface SerializedInformationExchangeState {
  readonly config: InformationExchangeConfig
  readonly claims: SharedInfoClaimRecord[]
  readonly nextClaimSeq: number
  readonly lastTick: number
}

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

function isValidPoint(point: Point): boolean {
  return Number.isFinite(point.x) && Number.isFinite(point.y) && point.x >= 0 && point.y >= 0
}

function cloneClaim(claim: SharedInfoClaimRecord): SharedInfoClaimRecord {
  return {
    ...claim,
    relayChain: [...claim.relayChain],
    reportedPosition: clonePoint(claim.reportedPosition),
  }
}

export function defaultInformationExchangeConfig(
  overrides?: Partial<InformationExchangeConfig>,
): InformationExchangeConfig {
  const config: InformationExchangeConfig = {
    maxClaimsPerRecipient: 48,
    maxTotalClaims: 256,
    maxHops: 2,
    maxAgeTicks: 240,
    positionMatchTolerance: 2.5,
    relayOriginWeight: 0.5,
    ...overrides,
  }
  validateInformationExchangeConfig(config)
  return config
}

export function validateInformationExchangeConfig(config: InformationExchangeConfig): void {
  assertPositiveInt(config.maxClaimsPerRecipient, 'informationExchange.maxClaimsPerRecipient')
  assertPositiveInt(config.maxTotalClaims, 'informationExchange.maxTotalClaims')
  assertNonNegativeInt(config.maxHops, 'informationExchange.maxHops')
  assertPositiveInt(config.maxAgeTicks, 'informationExchange.maxAgeTicks')
  if (!Number.isFinite(config.positionMatchTolerance) || config.positionMatchTolerance <= 0) {
    throw new RangeError('informationExchange.positionMatchTolerance must be finite and > 0')
  }
  if (!Number.isFinite(config.relayOriginWeight) || config.relayOriginWeight < 0 || config.relayOriginWeight > 1) {
    throw new RangeError('informationExchange.relayOriginWeight must be within [0, 1]')
  }
}

export function createInformationExchangeState(
  overrides?: Partial<InformationExchangeConfig>,
): InformationExchangeState {
  return {
    config: defaultInformationExchangeConfig(overrides),
    claims: new Map(),
    nextClaimSeq: 1,
    lastTick: 0,
  }
}

function pruneClaimsForRecipient(state: InformationExchangeState, recipientId: AgentId): void {
  const matching = [...state.claims.values()].filter(c => c.recipientId === recipientId)
  if (matching.length <= state.config.maxClaimsPerRecipient) return
  matching.sort((a, b) => {
    const aOpen = a.status === 'unverified' ? 1 : 0
    const bOpen = b.status === 'unverified' ? 1 : 0
    return aOpen - bOpen || a.receivedTick - b.receivedTick || byLexicalId(a.claimId, b.claimId)
  })
  const removeCount = matching.length - state.config.maxClaimsPerRecipient
  for (let i = 0; i < removeCount; i += 1) {
    const claim = matching[i]
    if (claim) state.claims.delete(claim.claimId)
  }
}

function pruneTotalClaims(state: InformationExchangeState): void {
  if (state.claims.size <= state.config.maxTotalClaims) return
  const all = [...state.claims.values()].sort((a, b) => {
    const aOpen = a.status === 'unverified' ? 1 : 0
    const bOpen = b.status === 'unverified' ? 1 : 0
    return aOpen - bOpen || a.receivedTick - b.receivedTick || byLexicalId(a.claimId, b.claimId)
  })
  const removeCount = state.claims.size - state.config.maxTotalClaims
  for (let i = 0; i < removeCount; i += 1) {
    const claim = all[i]
    if (claim) state.claims.delete(claim.claimId)
  }
}

function buildValidatedRelayChain(
  input: ReceiveInformationInput,
): { ok: true; chain: readonly AgentId[] } | { ok: false; reason: ReceiveInformationRejectionReason } {
  const chain = input.relayChain ?? (input.originAgentId === input.directFrom
    ? [input.originAgentId]
    : [input.originAgentId, input.directFrom])
  if (chain.length !== input.hops + 1) {
    return { ok: false, reason: 'invalidRelayChain' }
  }
  if (chain[0] !== input.originAgentId || chain[chain.length - 1] !== input.directFrom) {
    return { ok: false, reason: 'invalidRelayChain' }
  }
  const seen = new Set<AgentId>()
  for (const agentId of chain) {
    if (agentId === input.recipientId || seen.has(agentId)) {
      return { ok: false, reason: 'cycleInRelayChain' }
    }
    seen.add(agentId)
  }
  return { ok: true, chain: [...chain] }
}

/**
 * Record received shared information while retaining its exact source,
 * bounded relay chain, and observed directional reliability at receipt.
 */
export function recordReceivedInformation(
  state: InformationExchangeState,
  reliabilityState: ReliabilityState,
  input: ReceiveInformationInput,
): ReceiveInformationResult {
  if (input.directFrom === input.recipientId) return { ok: false, reason: 'selfSender' }
  if (input.originAgentId === input.recipientId) return { ok: false, reason: 'selfOrigin' }
  if (
    !Number.isInteger(input.observedTick) ||
    !Number.isInteger(input.receivedTick) ||
    input.observedTick < 0 ||
    input.receivedTick < input.observedTick
  ) {
    return { ok: false, reason: 'invalidTick' }
  }
  if (input.receivedTick - input.observedTick > state.config.maxAgeTicks) {
    return { ok: false, reason: 'staleClaim' }
  }
  if (!Number.isInteger(input.hops) || input.hops < 0 || input.hops > state.config.maxHops) {
    return { ok: false, reason: 'maxHopsExceeded' }
  }
  if (!isValidPoint(input.position)) {
    return { ok: false, reason: 'invalidPosition' }
  }
  if (!Number.isFinite(input.rawConfidence) || input.rawConfidence <= 0 || input.rawConfidence > 1) {
    return { ok: false, reason: 'invalidConfidence' }
  }
  const chainResult = buildValidatedRelayChain(input)
  if (!chainResult.ok) return { ok: false, reason: chainResult.reason }
  if (findLatestClaimByMessageId(state, input.messageId)) return { ok: false, reason: 'duplicateMessage' }

  const reliability = computeEffectiveClueReliability(
    reliabilityState,
    input.recipientId,
    input.directFrom,
    input.originAgentId,
    input.hops,
    input.rawConfidence,
  )
  const claimId = `claim:${input.receivedTick}:${state.nextClaimSeq++}`
  const claim: SharedInfoClaimRecord = {
    claimId,
    recipientId: input.recipientId,
    directFrom: input.directFrom,
    originAgentId: input.originAgentId,
    relayChain: chainResult.chain,
    hops: input.hops,
    messageId: input.messageId,
    subject: input.subject,
    reportedPosition: clonePoint(input.position),
    observedTick: input.observedTick,
    receivedTick: input.receivedTick,
    rawConfidence: clamp(input.rawConfidence, 0, 1),
    directReliabilityAtReceipt: reliability.directReliability,
    originReliabilityAtReceipt: reliability.originReliability,
    effectiveReliability: reliability.effectiveReliability,
    scaledConfidence: reliability.effectiveConfidence,
    status: 'unverified',
    resolvedTick: null,
    resolutionDistance: null,
    resolutionObservationTick: null,
  }
  state.claims.set(claimId, claim)
  pruneClaimsForRecipient(state, input.recipientId)
  pruneTotalClaims(state)
  if (input.receivedTick > state.lastTick) state.lastTick = input.receivedTick
  return { ok: true, claim: cloneClaim(claim) }
}

/**
 * Prepare a relayed information payload from an already received claim,
 * preserving the original observer, observation tick, and bounded relay chain.
 */
export function buildRelayedInformation(
  claim: SharedInfoClaimRecord,
  forwarderId: AgentId,
  maxHops: number,
  options?: { readonly nextRecipientId?: AgentId | undefined },
): { ok: true; draft: RelayedInformationDraft } | { ok: false; reason: ReceiveInformationRejectionReason } {
  if (claim.recipientId !== forwarderId) return { ok: false, reason: 'invalidRelayChain' }
  if (claim.status === 'expired' || claim.status === 'contradicted') return { ok: false, reason: 'inactiveClaim' }
  const nextHops = claim.hops + 1
  if (!Number.isInteger(maxHops) || maxHops < 0 || nextHops > maxHops) {
    return { ok: false, reason: 'maxHopsExceeded' }
  }
  if (claim.relayChain.includes(forwarderId)) return { ok: false, reason: 'cycleInRelayChain' }
  if (options?.nextRecipientId) {
    if (options.nextRecipientId === forwarderId) return { ok: false, reason: 'selfSender' }
    if (options.nextRecipientId === claim.originAgentId) return { ok: false, reason: 'selfOrigin' }
    if (claim.relayChain.includes(options.nextRecipientId)) {
      return { ok: false, reason: 'cycleInRelayChain' }
    }
  }
  const relayChain = [...claim.relayChain, forwarderId]
  return {
    ok: true,
    draft: {
      directFrom: forwarderId,
      originAgentId: claim.originAgentId,
      relayChain,
      hops: nextHops,
      subject: claim.subject,
      position: clonePoint(claim.reportedPosition),
      observedTick: claim.observedTick,
      rawConfidence: clamp(claim.scaledConfidence, 0, 1),
    },
  }
}

/**
 * Verify or contradict unverified shared information claims strictly against a
 * direct `'sight'` observation available to `observerId`. Updates directional
 * reliability, relationship metrics, and bounded interaction memory.
 */
export function verifyInformationWithObservation(
  exchangeState: InformationExchangeState,
  reliabilityState: ReliabilityState,
  relationships: RelationshipState,
  interactionMemory: InteractionMemoryState,
  input: InformationVerificationInput,
): VerifyInformationResult {
  const { observation, observerId, currentTick } = input
  if (observation.source.type !== 'sight') {
    return { accepted: false, rejectionReason: 'notDirectSight', outcomes: [] }
  }
  if (observation.observerId !== observerId) {
    return { accepted: false, rejectionReason: 'wrongObserver', outcomes: [] }
  }
  if (!Number.isInteger(currentTick) || currentTick < 0 || observation.tick > currentTick || observation.tick < 0) {
    return { accepted: false, rejectionReason: 'futureObservation', outcomes: [] }
  }
  const tolerance = input.positionTolerance ?? exchangeState.config.positionMatchTolerance
  if (!Number.isInteger(observation.tick) || !isValidPoint(observation.position) ||
      !Number.isFinite(observation.confidence) || observation.confidence <= 0 || observation.confidence > 1 ||
      !Number.isFinite(tolerance) || tolerance < 0) {
    return { accepted: false, rejectionReason: 'invalidObservation', outcomes: [] }
  }
  const outcomes: InformationVerificationOutcome[] = []

  const candidates = [...exchangeState.claims.values()]
    .filter(claim =>
      claim.recipientId === observerId &&
      claim.status === 'unverified' &&
      claim.subject === observation.subject &&
      claim.receivedTick <= currentTick &&
      claim.observedTick <= observation.tick &&
      currentTick - claim.observedTick <= exchangeState.config.maxAgeTicks,
    )
    .sort((a, b) => a.receivedTick - b.receivedTick || byLexicalId(a.claimId, b.claimId))

  for (const claim of candidates) {
    const distance = Math.hypot(
      observation.position.x - claim.reportedPosition.x,
      observation.position.y - claim.reportedPosition.y,
    )
    const outcome: 'verified' | 'contradicted' = distance <= tolerance + EPSILON ? 'verified' : 'contradicted'
    claim.status = outcome
    claim.resolvedTick = currentTick
    claim.resolutionDistance = distance
    claim.resolutionObservationTick = observation.tick

    const relOutcome = outcome === 'verified' ? 'clueVerified' : 'clueContradicted'
    const directUpdate = recordReliabilityOutcome(reliabilityState, {
      from: observerId,
      to: claim.directFrom,
      outcome: relOutcome,
      tick: currentTick,
      weight: observation.confidence,
      evidenceId: claim.claimId,
    })
    applyRelationshipOutcome(relationships, observerId, claim.directFrom, relOutcome, currentTick, observation.confidence)

    let originReliabilityBefore: number | null = null
    let originReliabilityAfter: number | null = null
    if (
      claim.originAgentId !== claim.directFrom &&
      claim.originAgentId !== observerId &&
      exchangeState.config.relayOriginWeight > 0
    ) {
      const originUpdate = recordReliabilityOutcome(reliabilityState, {
        from: observerId,
        to: claim.originAgentId,
        outcome: relOutcome,
        tick: currentTick,
        weight: exchangeState.config.relayOriginWeight * observation.confidence,
        evidenceId: claim.claimId,
      })
      originReliabilityBefore = originUpdate.domainScoreBefore
      originReliabilityAfter = originUpdate.domainScoreAfter
      applyRelationshipOutcome(
        relationships,
        observerId,
        claim.originAgentId,
        relOutcome,
        currentTick,
        exchangeState.config.relayOriginWeight * observation.confidence,
      )
      recordInteraction(interactionMemory, {
        tick: currentTick,
        observerId,
        counterpartId: claim.originAgentId,
        kind: outcome === 'verified' ? 'infoVerified' : 'infoContradicted',
        outcome: outcome === 'verified' ? 'positive' : 'negative',
        subjectId: claim.subject,
        referenceId: claim.claimId,
        observedReliability: originUpdate.domainScoreAfter,
        evidenceTick: observation.tick,
        summary: `origin-claim-${outcome}:${claim.subject}`,
      })
    }

    recordInteraction(interactionMemory, {
      tick: currentTick,
      observerId,
      counterpartId: claim.directFrom,
      kind: outcome === 'verified' ? 'infoVerified' : 'infoContradicted',
      outcome: outcome === 'verified' ? 'positive' : 'negative',
      subjectId: claim.subject,
      referenceId: claim.claimId,
      observedReliability: directUpdate.domainScoreAfter,
      evidenceTick: observation.tick,
      summary: `claim-${outcome}:${claim.subject}`,
    })

    outcomes.push({
      claim: cloneClaim(claim),
      observationConfidence: observation.confidence,
      outcome,
      distance,
      directReliabilityBefore: directUpdate.domainScoreBefore,
      directReliabilityAfter: directUpdate.domainScoreAfter,
      originReliabilityBefore,
      originReliabilityAfter,
    })
  }

  if (currentTick > exchangeState.lastTick) exchangeState.lastTick = currentTick
  return { accepted: true, rejectionReason: null, outcomes }
}

export function expireInformationClaims(
  state: InformationExchangeState,
  currentTick: number,
): SharedInfoClaimRecord[] {
  assertNonNegativeInt(currentTick, 'informationExchange.currentTick')
  if (state.claims.size === 0) {
    if (currentTick > state.lastTick) state.lastTick = currentTick
    return []
  }
  const expired: SharedInfoClaimRecord[] = []
  for (const claim of state.claims.values()) {
    if (claim.status === 'unverified' && currentTick - claim.observedTick > state.config.maxAgeTicks) {
      claim.status = 'expired'
      claim.resolvedTick = currentTick
      expired.push(cloneClaim(claim))
    }
  }
  if (currentTick > state.lastTick) state.lastTick = currentTick
  return expired
}

export function getInformationClaimsForAgent(
  state: InformationExchangeState,
  recipientId: AgentId,
  options?: {
    readonly status?: SharedInfoStatus | undefined
    readonly subject?: ObjectId | AgentId | undefined
  },
): SharedInfoClaimRecord[] {
  return [...state.claims.values()]
    .filter(claim =>
      claim.recipientId === recipientId &&
      (options?.status === undefined || claim.status === options.status) &&
      (options?.subject === undefined || claim.subject === options.subject),
    )
    .sort((a, b) => b.receivedTick - a.receivedTick || byLexicalId(b.claimId, a.claimId))
    .map(cloneClaim)
}

export function findLatestClaimByMessageId(
  state: InformationExchangeState,
  messageId: MessageId,
): SharedInfoClaimRecord | null {
  let latest: SharedInfoClaimRecord | null = null
  for (const claim of state.claims.values()) {
    if (claim.messageId === messageId) {
      if (!latest || claim.receivedTick > latest.receivedTick || byLexicalId(claim.claimId, latest.claimId) > 0) {
        latest = claim
      }
    }
  }
  return latest ? cloneClaim(latest) : null
}

export function serializeInformationExchangeState(
  state: InformationExchangeState,
): SerializedInformationExchangeState {
  const claims = [...state.claims.values()]
    .sort((a, b) => a.receivedTick - b.receivedTick || byLexicalId(a.claimId, b.claimId))
    .map(cloneClaim)
  return {
    config: { ...state.config },
    claims,
    nextClaimSeq: state.nextClaimSeq,
    lastTick: state.lastTick,
  }
}

export function restoreInformationExchangeState(
  data: SerializedInformationExchangeState,
): InformationExchangeState {
  const config = defaultInformationExchangeConfig(data.config)
  const state: InformationExchangeState = {
    config,
    claims: new Map(),
    nextClaimSeq: Math.max(1, Math.floor(data.nextClaimSeq)),
    lastTick: Math.max(0, Math.floor(data.lastTick)),
  }
  const recipients = new Set<AgentId>()
  for (const raw of data.claims) {
    const cloned = cloneClaim(raw)
    state.claims.set(cloned.claimId, cloned)
    recipients.add(cloned.recipientId)
  }
  for (const recipientId of [...recipients].sort(byLexicalId)) {
    pruneClaimsForRecipient(state, recipientId)
  }
  pruneTotalClaims(state)
  return state
}
