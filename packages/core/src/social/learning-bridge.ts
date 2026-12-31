import type { AgentId } from '@traitverse/schema/index'
import { ingestObservedEvidence, recordLearningEpisode } from '../learning/store'
import type { IngestObservedEvidenceOutcome } from '../learning/store'
import type { AgentLearningState, RecordLearningEpisodeResult } from '../learning/types'
import type { PerceptionFrame } from '../perception/types'
import { clamp } from '../physics/movement'
import { getInformationClaimsForAgent } from './exchange'
import type { InformationVerificationOutcome, SharedInfoClaimRecord } from './exchange'
import type { InteractionMemoryEntry } from './memory'
import type { ManagedAllianceRecord, NegotiationRecord } from './negotiation'
import { verifySocialInformation } from './runtime'
import type { SocialRuntimeState } from './types'

export interface SocialEvidenceSyncResult {
  readonly ingestedCount: number
  readonly deduplicatedCount: number
  readonly rejectedCount: number
  readonly episodesRecorded: number
  readonly skippedReasons: readonly string[]
}

/**
 * Feed a delivered shared information claim into an agent's learning state via
 * the established `ingestObservedEvidence` interface. Enforces strict observer
 * scoping, non-future ticks, reliability weighting, and hop attenuation.
 */
export function ingestSharedInfoIntoLearning(
  learningState: AgentLearningState,
  claim: SharedInfoClaimRecord,
  options: {
    readonly tick: number
    readonly recordEpisode?: boolean | undefined
    readonly actionId?: string | null | undefined
  },
): IngestObservedEvidenceOutcome | { readonly skipped: string } {
  if (claim.recipientId !== learningState.agentId) {
    return { skipped: 'wrongRecipient' }
  }
  if (claim.directFrom === learningState.agentId || claim.originAgentId === learningState.agentId) {
    return { skipped: 'selfReport' }
  }
  if (claim.observedTick > claim.receivedTick || claim.receivedTick > options.tick ||
      (claim.resolvedTick !== null && claim.resolvedTick > options.tick)) {
    return { skipped: 'futureEvidence' }
  }
  if (claim.status === 'expired') {
    return { skipped: 'expiredClaim' }
  }
  return ingestObservedEvidence(learningState, {
    tick: options.tick,
    observedTick: claim.observedTick,
    source: 'report',
    eventType: claim.status === 'contradicted' ? 'contradiction' : 'discovery',
    reporterId: claim.directFrom,
    subjectId: claim.subject,
    actionId: options.actionId ?? null,
    rawConfidence: clamp(claim.rawConfidence, 0, 1),
    trust: clamp(claim.effectiveReliability, 0, 1),
    hops: claim.hops,
    salience: claim.status === 'contradicted' ? 0.85 : 0.6,
    rewardHint: claim.status === 'contradicted' ? -0.25 : 0.15,
    tags: claim.status === 'contradicted' ? ['social', 'shared-info', 'contradiction'] : ['social', 'shared-info'],
    detail: `report:${claim.originAgentId}:${claim.claimId}`,
    recordEpisode: options.recordEpisode ?? false,
  })
}

/**
 * Connect an actual direct-sight verification outcome for a shared claim into
 * the observer's learning state through `ingestObservedEvidence` and
 * `recordLearningEpisode`. Only accepts claims owned by `learningState.agentId`.
 */
export function ingestVerificationIntoLearning(
  learningState: AgentLearningState,
  verification: InformationVerificationOutcome,
  options: {
    readonly tick: number
    readonly recordEpisode?: boolean | undefined
  },
): {
  readonly evidence: IngestObservedEvidenceOutcome | null
  readonly episode: RecordLearningEpisodeResult | null
  readonly skipped: string | null
} {
  const { claim, outcome } = verification
  if (claim.recipientId !== learningState.agentId) {
    return { evidence: null, episode: null, skipped: 'wrongRecipient' }
  }
  if (claim.status !== 'verified' && claim.status !== 'contradicted') {
    return { evidence: null, episode: null, skipped: 'claimNotResolved' }
  }
  const obsTick = claim.resolutionObservationTick
  const confidence = verification.observationConfidence
  if (claim.status !== outcome || obsTick === null || claim.resolvedTick === null ||
      claim.resolutionDistance === null || claim.resolutionDistance !== verification.distance ||
      !Number.isFinite(confidence) || confidence <= 0 || confidence > 1 ||
      claim.directFrom === learningState.agentId || claim.originAgentId === learningState.agentId) {
    return { evidence: null, episode: null, skipped: 'invalidVerification' }
  }
  if (claim.observedTick > obsTick || obsTick > claim.resolvedTick || claim.receivedTick > claim.resolvedTick ||
      claim.resolvedTick > options.tick) {
    return { evidence: null, episode: null, skipped: 'futureEvidence' }
  }
  const evidence = ingestObservedEvidence(learningState, {
    tick: options.tick,
    observedTick: obsTick,
    source: 'sight',
    eventType: outcome === 'contradicted' ? 'contradiction' : 'observation',
    subjectId: claim.subject,
    rawConfidence: confidence,
    hops: 0,
    salience: outcome === 'contradicted' ? 0.9 : 0.7,
    tags: outcome === 'contradicted' ? ['contradiction', 'shared-info'] : ['shared-info', 'verified'],
    detail: `verified:${outcome}:${claim.claimId}`,
    recordEpisode: false,
  })
  let episode: RecordLearningEpisodeResult | null = null
  if (options.recordEpisode !== false && evidence.ingestion.accepted) {
    episode = recordLearningEpisode(learningState, {
      tick: options.tick,
      kind: 'social',
      contextKey: `social|info_${outcome}|${claim.directFrom}`,
      actionId: null,
      practiceCapability: null,
      subjectId: claim.subject,
      counterpartAgentId: claim.directFrom,
      outcome: outcome === 'verified' ? 'success' : 'failure',
      reward: outcome === 'verified' ? 0.35 : -0.45,
      salience: outcome === 'verified' ? 0.7 : 0.9,
      confidence,
      tags: outcome === 'verified' ? ['cooperative', 'shared-info'] : ['setback', 'shared-info'],
      source: 'social',
      allianceInteraction: outcome === 'verified' ? 'cooperation' : 'conflict',
      evidenceRef: {
        decisionTick: obsTick,
        detail: `claim:${claim.claimId}:${outcome}`,
      },
      detail: `Shared clue ${outcome} against direct sight`,
    })
  }
  return { evidence, episode, skipped: null }
}

function rewardForInteraction(entry: InteractionMemoryEntry): number {
  const relScale = entry.observedReliability !== null ? 0.5 + 0.5 * entry.observedReliability : 1
  if (entry.outcome === 'positive') {
    return clamp((0.2 + 0.35 * entry.salience) * relScale, 0, 1)
  }
  if (entry.outcome === 'negative') {
    return clamp(-(0.2 + 0.4 * entry.salience) * relScale, -1, 0)
  }
  return 0
}

function allianceKindForInteraction(entry: InteractionMemoryEntry): 'cooperation' | 'conflict' | 'neutral' {
  if (entry.outcome === 'positive') return 'cooperation'
  if (entry.outcome === 'negative') return 'conflict'
  return 'neutral'
}

/**
 * Connect one bounded interaction memory entry belonging strictly to
 * `learningState.agentId` into learning via `recordLearningEpisode`.
 */
export function recordSocialInteractionInLearning(
  learningState: AgentLearningState,
  entry: InteractionMemoryEntry,
  options: { readonly tick: number },
): RecordLearningEpisodeResult | { readonly skipped: string } {
  if (entry.observerId !== learningState.agentId) {
    return { skipped: 'wrongObserver' }
  }
  if (entry.counterpartId === learningState.agentId) return { skipped: 'selfReport' }
  if (entry.tick > options.tick || (entry.evidenceTick !== null && entry.evidenceTick > entry.tick)) {
    return { skipped: 'futureEvidence' }
  }
  const reference = `${entry.id}:${entry.kind}`
  if (learningState.memory.entries.some(episode => episode.evidenceRef.detail === reference)) {
    return { skipped: 'duplicate' }
  }
  const outcome = entry.outcome === 'positive'
    ? 'success'
    : entry.outcome === 'negative'
      ? 'failure'
      : 'neutral'
  return recordLearningEpisode(learningState, {
    tick: options.tick,
    kind: 'social',
    contextKey: `social|${entry.kind}|${entry.counterpartId}`,
    actionId: null,
    practiceCapability: null,
    subjectId: entry.subjectId,
    counterpartAgentId: entry.counterpartId,
    outcome,
    reward: rewardForInteraction(entry),
    salience: entry.salience,
    confidence: entry.observedReliability ?? 0.65,
    tags: entry.outcome === 'positive'
      ? ['cooperative', 'social']
      : entry.outcome === 'negative'
        ? ['setback', 'social']
        : ['social'],
    source: 'social',
    allianceInteraction: allianceKindForInteraction(entry),
    evidenceRef: {
      decisionTick: entry.evidenceTick ?? entry.tick,
      detail: reference,
    },
    detail: entry.summary,
  })
}

/**
 * Connect a resolved negotiation or dissolved temporary alliance into a
 * participant's learning state. Open/unobserved negotiations are refused.
 */
export function recordNegotiationOutcomeInLearning(
  learningState: AgentLearningState,
  negotiation: NegotiationRecord,
  options: { readonly tick: number; readonly alliance?: ManagedAllianceRecord | undefined },
): RecordLearningEpisodeResult | { readonly skipped: string } {
  if (!negotiation.participants.includes(learningState.agentId)) {
    return { skipped: 'notParticipant' }
  }
  if (negotiation.status === 'open') {
    return { skipped: 'negotiationStillOpen' }
  }
  const resolvedTick = negotiation.updatedTick
  if (resolvedTick > options.tick || (negotiation.resolvedTick ?? Infinity) > options.tick) {
    return { skipped: 'futureEvidence' }
  }
  const alliance = options.alliance
  if (alliance && (alliance.id !== negotiation.allianceId || !alliance.memberIds.includes(learningState.agentId) ||
      alliance.createdTick > options.tick || (alliance.dissolvedTick !== null && alliance.dissolvedTick > options.tick))) {
    return { skipped: 'unavailableAlliance' }
  }
  const reference = `${negotiation.id}:${negotiation.status}`
  if (learningState.memory.entries.some(episode => episode.evidenceRef.detail === reference)) {
    return { skipped: 'duplicate' }
  }
  const counterpartId = negotiation.participants.find(id => id !== learningState.agentId) as AgentId | undefined
  if (!counterpartId) return { skipped: 'missingCounterpart' }

  const breaking = negotiation.status === 'dissolved' && alliance?.dissolutionKind === 'unilateralBreaking' && alliance.dissolvedBy === counterpartId
  const accepted = negotiation.status === 'accepted'
  const declined = negotiation.status === 'declined'
  const outcome = accepted ? 'success' : breaking || declined ? 'failure' : 'neutral'
  const reward = accepted ? 0.4 : breaking ? -0.55 : declined ? -0.15 : 0
  return recordLearningEpisode(learningState, {
    tick: options.tick,
    kind: 'social',
    contextKey: `social|${negotiation.kind}|${negotiation.status}`,
    actionId: null,
    practiceCapability: null,
    counterpartAgentId: counterpartId,
    outcome,
    reward,
    salience: breaking ? 0.9 : accepted ? 0.75 : 0.55,
    confidence: 1,
    tags: accepted ? ['cooperative', 'alliance'] : breaking ? ['setback', 'alliance'] : ['social'],
    source: 'social',
    allianceInteraction: accepted ? 'cooperation' : breaking ? 'conflict' : 'neutral',
    evidenceRef: {
      decisionTick: resolvedTick,
      detail: reference,
    },
    detail: `Negotiation ${negotiation.kind} ${negotiation.status}`,
  })
}

/**
 * Synchronize only available, observer-scoped social evidence into an agent's
 * learning state through the established learning interfaces.
 */
export function syncAvailableSocialEvidenceToLearning(
  learningState: AgentLearningState,
  context: {
    readonly claims?: readonly SharedInfoClaimRecord[] | undefined
    readonly verifications?: readonly InformationVerificationOutcome[] | undefined
    readonly interactions?: readonly InteractionMemoryEntry[] | undefined
  },
  tick: number,
): SocialEvidenceSyncResult {
  let ingestedCount = 0
  let deduplicatedCount = 0
  let rejectedCount = 0
  let episodesRecorded = 0
  const skippedReasons: string[] = []

  for (const claim of context.claims ?? []) {
    const res = ingestSharedInfoIntoLearning(learningState, claim, { tick, recordEpisode: false })
    if ('skipped' in res) {
      rejectedCount += 1
      skippedReasons.push(res.skipped)
    } else if (res.ingestion.accepted) {
      ingestedCount += 1
    } else if (res.ingestion.deduplicated) {
      deduplicatedCount += 1
    } else {
      rejectedCount += 1
    }
  }

  for (const verification of context.verifications ?? []) {
    const res = ingestVerificationIntoLearning(learningState, verification, { tick, recordEpisode: true })
    if (res.skipped) {
      rejectedCount += 1
      skippedReasons.push(res.skipped)
    } else {
      if (res.evidence?.ingestion.accepted) ingestedCount += 1
      else if (res.evidence?.ingestion.deduplicated) deduplicatedCount += 1
      else rejectedCount += 1
      if (res.episode) episodesRecorded += 1
    }
  }

  for (const entry of context.interactions ?? []) {
    const res = recordSocialInteractionInLearning(learningState, entry, { tick })
    if ('skipped' in res && res.skipped === 'duplicate') {
      deduplicatedCount += 1
    } else if ('skipped' in res) {
      rejectedCount += 1
      skippedReasons.push(res.skipped)
    } else {
      episodesRecorded += 1
    }
  }

  return {
    ingestedCount,
    deduplicatedCount,
    rejectedCount,
    episodesRecorded,
    skippedReasons,
  }
}

export function learnFromSocialPerception(
  runtime: SocialRuntimeState,
  learningState: AgentLearningState,
  frame: PerceptionFrame,
  currentTick: number,
): SocialEvidenceSyncResult {
  if (runtime.runId !== null && runtime.runId !== learningState.runId) throw new RangeError('Mismatched social run')
  if (frame.observerId !== learningState.agentId) throw new RangeError('Mismatched sensor observer')
  if (!Number.isInteger(currentTick) || !Number.isInteger(frame.tick) || frame.tick < 0 || frame.tick > currentTick) {
    throw new RangeError('Invalid social perception tick')
  }
  const claims = getInformationClaimsForAgent(runtime.informationExchange, frame.observerId, { status: 'unverified' })
    .filter(claim => claim.receivedTick <= currentTick && currentTick - claim.observedTick <= runtime.informationExchange.config.maxAgeTicks)
  const subjects = new Set(claims.map(claim => claim.subject))
  const verifications: InformationVerificationOutcome[] = []
  for (const observation of frame.observations) {
    if (observation.tick !== frame.tick || observation.source.type !== 'sight' || !subjects.has(observation.subject)) continue
    const result = verifySocialInformation(runtime, frame.observerId, { observerId: frame.observerId, ...observation }, currentTick)
    verifications.push(...result.outcomes)
  }
  return syncAvailableSocialEvidenceToLearning(learningState, { claims, verifications }, currentTick)
}
