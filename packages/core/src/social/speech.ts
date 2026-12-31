import type { AgentId, ObjectId } from '@traitverse/schema/index'
import type { Point } from '../physics/movement'
import { emitDialogueEvent, selectDialogueTone, validateDialogueEvent } from './dialogue'
import type { SharedInfoClaimRecord } from './exchange'
import type { DissolutionKind, ManagedAllianceRecord, NegotiationRecord } from './negotiation'
import type { TeamRoleId } from './strategies'
import type {
  CommitmentId,
  DialogueEvent,
  DialogueState,
  DialogueTone,
  MessageId,
  OfferKind,
  ProposalId,
  RequestKind,
  SocialRuntimeState,
  SpeechKind,
} from './types'

export type GroundedSpeechEvent =
  | {
      readonly kind: 'assistanceRequest'
      readonly tick: number
      readonly speakerId: AgentId
      readonly recipientId: AgentId
      readonly requestKind: RequestKind
      readonly messageId?: MessageId | null | undefined
      readonly subjectId?: ObjectId | AgentId | null | undefined
      readonly role?: TeamRoleId | null | undefined
      readonly urgency?: number | undefined
      readonly reason?: string | null | undefined
    }
  | {
      readonly kind: 'assistanceOffer'
      readonly tick: number
      readonly speakerId: AgentId
      readonly recipientId: AgentId
      readonly offerKind: OfferKind
      readonly messageId?: MessageId | null | undefined
      readonly subjectId?: ObjectId | AgentId | null | undefined
      readonly role?: TeamRoleId | null | undefined
      readonly reason?: string | null | undefined
    }
  | {
      readonly kind: 'informationShared'
      readonly tick: number
      readonly speakerId: AgentId
      readonly recipientId: AgentId
      readonly claim: Pick<SharedInfoClaimRecord, 'messageId' | 'originAgentId' | 'hops' | 'subject' | 'reportedPosition' | 'effectiveReliability'>
    }
  | {
      readonly kind: 'informationVerified'
      readonly tick: number
      readonly speakerId: AgentId
      readonly recipientId: AgentId
      readonly claim: Pick<SharedInfoClaimRecord, 'messageId' | 'originAgentId' | 'hops' | 'subject'>
      readonly reliabilityAfter: number
    }
  | {
      readonly kind: 'informationContradicted'
      readonly tick: number
      readonly speakerId: AgentId
      readonly recipientId: AgentId
      readonly claim: Pick<SharedInfoClaimRecord, 'messageId' | 'originAgentId' | 'hops' | 'subject'>
      readonly reliabilityAfter: number
    }
  | {
      readonly kind: 'negotiationProposed'
      readonly tick: number
      readonly speakerId: AgentId
      readonly recipientId: AgentId
      readonly negotiation: Pick<NegotiationRecord, 'id' | 'kind' | 'currentRound' | 'terms'>
      readonly messageId?: MessageId | null | undefined
    }
  | {
      readonly kind: 'negotiationCountered'
      readonly tick: number
      readonly speakerId: AgentId
      readonly recipientId: AgentId
      readonly negotiation: Pick<NegotiationRecord, 'id' | 'kind' | 'currentRound' | 'terms'>
      readonly messageId?: MessageId | null | undefined
      readonly reason?: string | null | undefined
    }
  | {
      readonly kind: 'negotiationAccepted'
      readonly tick: number
      readonly speakerId: AgentId
      readonly recipientId: AgentId
      readonly negotiation: Pick<NegotiationRecord, 'id' | 'kind' | 'currentRound' | 'terms'>
      readonly messageId?: MessageId | null | undefined
      readonly reason?: string | null | undefined
    }
  | {
      readonly kind: 'negotiationDeclined'
      readonly tick: number
      readonly speakerId: AgentId
      readonly recipientId: AgentId
      readonly negotiation: Pick<NegotiationRecord, 'id' | 'kind' | 'currentRound'>
      readonly messageId?: MessageId | null | undefined
      readonly reason?: string | null | undefined
    }
  | {
      readonly kind: 'negotiationExpired'
      readonly tick: number
      readonly speakerId: AgentId
      readonly recipientId: AgentId
      readonly negotiation: Pick<NegotiationRecord, 'id' | 'kind' | 'currentRound'>
      readonly messageId?: MessageId | null | undefined
    }
  | {
      readonly kind: 'allianceFormed'
      readonly tick: number
      readonly speakerId: AgentId
      readonly recipientId: AgentId
      readonly alliance: Pick<ManagedAllianceRecord, 'id' | 'scope' | 'objectiveId' | 'expiresAtTick' | 'roles'>
      readonly messageId?: MessageId | null | undefined
    }
  | {
      readonly kind: 'roleAssigned'
      readonly tick: number
      readonly speakerId: AgentId
      readonly recipientId: AgentId
      readonly role: TeamRoleId
      readonly objectiveId?: string | null | undefined
      readonly messageId?: MessageId | null | undefined
    }
  | {
      readonly kind: 'roleOutcome'
      readonly tick: number
      readonly speakerId: AgentId
      readonly recipientId: AgentId
      readonly role: TeamRoleId
      readonly outcome: 'fulfilled' | 'failed'
      readonly messageId?: MessageId | null | undefined
    }
  | {
      readonly kind: 'allianceDissolved'
      readonly tick: number
      readonly speakerId: AgentId
      readonly recipientId: AgentId | null
      readonly dissolutionKind: DissolutionKind
      readonly reason?: string | null | undefined
      readonly messageId?: MessageId | null | undefined
    }
  | {
      readonly kind: 'commitmentSynchronized'
      readonly tick: number
      readonly speakerId: AgentId
      readonly recipientId: AgentId | null
      readonly commitmentId: CommitmentId
      readonly label?: string | null | undefined
      readonly messageId?: MessageId | null | undefined
    }
  | {
      readonly kind: 'commitmentFulfilled'
      readonly tick: number
      readonly speakerId: AgentId
      readonly recipientId: AgentId | null
      readonly commitmentId: CommitmentId
      readonly label?: string | null | undefined
      readonly messageId?: MessageId | null | undefined
    }
  | {
      readonly kind: 'commitmentBroken'
      readonly tick: number
      readonly speakerId: AgentId
      readonly recipientId: AgentId | null
      readonly commitmentId: CommitmentId
      readonly reason?: string | null | undefined
      readonly messageId?: MessageId | null | undefined
    }

export interface FormattedGroundedSpeech {
  readonly speechKind: SpeechKind
  readonly tone: DialogueTone
  readonly text: string
  readonly messageId: MessageId | null
  readonly proposalId: ProposalId | null
  readonly commitmentId: CommitmentId | null
  readonly originAgentId: AgentId | null
  readonly hops: number
  readonly subjectId: ObjectId | AgentId | null
  readonly reason: string | null
}

export interface PresentationDialogueView {
  readonly eventId: string
  readonly runId: string | null
  readonly messageId: MessageId | null
  readonly speakerId: AgentId
  readonly recipientId: AgentId | null
  readonly speechKind: SpeechKind
  readonly tone: DialogueTone
  readonly originalText: string
  readonly displayText: string
  readonly source: 'offline-template' | 'paraphrase'
  readonly fallbackReason: string | null
}

export interface ParaphraseValidationResult {
  readonly ok: boolean
  readonly text: string | null
  readonly reason: string | null
}

export type OptionalParaphraseAdapter = (input: {
  readonly eventId: string
  readonly messageId: MessageId | null
  readonly speechKind: SpeechKind
  readonly tone: DialogueTone
  readonly text: string
}) => unknown | Promise<unknown>

export interface PresentationCache {
  readonly set: (event: DialogueEvent, view: PresentationDialogueView) => boolean
  readonly get: (event: DialogueEvent) => PresentationDialogueView | null
  readonly resolveText: (event: DialogueEvent) => string
  readonly clear: () => void
  readonly size: () => number
}

const SECRET_PATTERNS: readonly RegExp[] = [
  /-{5}BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-{5}/,
  /\bA[KS]IA[A-Z0-9]{16}\b/,
  /\bsk-(?:ant-|proj-|live_)?[\w-]{16,}/,
  /\b(?:gh[pousr]_|github_pat_)\w{16,}/,
  /\bAIza[\w-]{30,}/,
  /\bxox[baprs]-[\w-]{15,}/,
  /\bhttps?:\/\/[^\s/@]+@/i,
  /\bBearer\s+[\w.~+/=-]{12,}/i,
  /\b(?:api[-_]?key|(?:access|auth|refresh|session|id)[-_]?token|client[-_]?secret|secret[-_]?access[-_]?key|password|passwd|token|secret)["']?\s*[:=]\s*["']?[^\s"',}]{4,}/i,
]

const FACT_ID_PATTERN = /\b(?:msg|prop|comm|ally|neg|claim|object|agent):[a-zA-Z0-9_:-]+/g
const COORD_PATTERN = /\(\s*-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?\s*\)/g
const PERCENT_PATTERN = /\b\d{1,3}%/g
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function shortAgent(id: AgentId | null): string {
  if (!id) return 'all'
  return id.startsWith('agent:') ? id.slice('agent:'.length) : id
}

function shortSubject(id: ObjectId | AgentId | null): string | null {
  if (!id) return null
  if (id.startsWith('object:')) return id.slice('object:'.length)
  if (id.startsWith('agent:')) return id.slice('agent:'.length)
  return id
}

function formatPct(unit: number): string {
  const safe = Number.isFinite(unit) ? Math.max(0, Math.min(1, unit)) : 0
  return `${Math.round(safe * 100)}%`
}

function clampText(raw: string, maxLength: number): string {
  const normalized = raw.replace(/\s+/g, ' ').trim()
  if (normalized.length === 0) return '...'
  if (normalized.length <= maxLength) return normalized
  return `${normalized.slice(0, Math.max(1, maxLength - 3))}...`
}

function containsSecret(text: string): boolean {
  return SECRET_PATTERNS.some(pattern => pattern.test(text))
}

function extractNormalizedCoords(text: string): Set<string> {
  const coords = new Set<string>()
  const matches = text.match(COORD_PATTERN) ?? []
  for (const match of matches) {
    coords.add(match.replace(/\s+/g, ''))
  }
  return coords
}

function collectAllowedFactIds(event: DialogueEvent): Set<string> {
  const allowed = new Set<string>()
  for (const match of event.text.match(FACT_ID_PATTERN) ?? []) allowed.add(match)
  allowed.add(event.speakerId)
  if (event.recipientId) allowed.add(event.recipientId)
  if (event.provenance.messageId) allowed.add(event.provenance.messageId)
  if (event.provenance.proposalId) allowed.add(event.provenance.proposalId)
  if (event.provenance.commitmentId) allowed.add(event.provenance.commitmentId)
  if (event.provenance.originAgentId) allowed.add(event.provenance.originAgentId)
  if (event.provenance.subjectId) allowed.add(event.provenance.subjectId)
  return allowed
}

function eventIdentityKey(event: DialogueEvent): string {
  return JSON.stringify([
    event.runId,
    event.id,
    event.tick,
    event.sequence,
    event.speakerId,
    event.recipientId,
    event.position.x,
    event.position.y,
    event.displayDurationTicks,
    event.expiresAtTick,
    event.speechKind,
    event.tone,
    event.text,
    event.provenance.messageId,
    event.provenance.proposalId,
    event.provenance.commitmentId,
    event.provenance.originAgentId,
    event.provenance.hops,
    event.provenance.subjectId,
    event.provenance.sourceActionId,
    event.provenance.reason,
  ])
}

/**
 * Render deterministic offline dialogue strictly from a typed real social
 * event. Always outputs a wire-compatible `SpeechKind` and `DialogueTone`.
 */
export function formatGroundedSpeech(
  event: GroundedSpeechEvent,
  maxLength = 140,
  cooperationPropensity?: number,
): FormattedGroundedSpeech {
  const target = shortAgent(event.recipientId)
  switch (event.kind) {
    case 'assistanceRequest': {
      const subject = shortSubject(event.subjectId ?? null)
      const rolePart = event.role ? ` as ${event.role}` : ''
      const text = subject
        ? `${target}, need ${event.requestKind} help with ${subject}${rolePart}.`
        : `${target}, requesting ${event.requestKind}${rolePart}.`
      const urgent = event.urgency !== undefined && event.urgency >= 0.8
      return {
        speechKind: 'request',
        tone: urgent ? 'urgent' : selectDialogueTone('request', cooperationPropensity),
        text: clampText(text, maxLength),
        messageId: event.messageId ?? null,
        proposalId: null,
        commitmentId: null,
        originAgentId: event.speakerId,
        hops: 0,
        subjectId: event.subjectId ?? null,
        reason: event.reason ?? null,
      }
    }
    case 'assistanceOffer': {
      const subject = shortSubject(event.subjectId ?? null)
      const rolePart = event.role ? ` as ${event.role}` : ''
      const text = subject
        ? `${target}, offering ${event.offerKind} on ${subject}${rolePart}.`
        : `${target}, offering ${event.offerKind}${rolePart}.`
      return {
        speechKind: 'offer',
        tone: 'cooperative',
        text: clampText(text, maxLength),
        messageId: event.messageId ?? null,
        proposalId: null,
        commitmentId: null,
        originAgentId: event.speakerId,
        hops: 0,
        subjectId: event.subjectId ?? null,
        reason: event.reason ?? null,
      }
    }
    case 'informationShared': {
      const subject = shortSubject(event.claim.subject) ?? 'subject'
      const pos = `(${Math.round(event.claim.reportedPosition.x)}, ${Math.round(event.claim.reportedPosition.y)})`
      const source = shortAgent(event.claim.originAgentId)
      const relPct = formatPct(event.claim.effectiveReliability)
      const text = event.claim.hops > 0
        ? `${target}, relayed ${subject} near ${pos} from ${source} (rel ${relPct}).`
        : `${target}, saw ${subject} near ${pos} (rel ${relPct}).`
      return {
        speechKind: 'clue',
        tone: 'neutral',
        text: clampText(text, maxLength),
        messageId: event.claim.messageId,
        proposalId: null,
        commitmentId: null,
        originAgentId: event.claim.originAgentId,
        hops: event.claim.hops,
        subjectId: event.claim.subject,
        reason: `rel:${relPct}`,
      }
    }
    case 'informationVerified': {
      const subject = shortSubject(event.claim.subject) ?? 'subject'
      const relPct = formatPct(event.reliabilityAfter)
      return {
        speechKind: 'clue',
        tone: 'cooperative',
        text: clampText(`${target}, confirmed ${subject} report (rel ${relPct}).`, maxLength),
        messageId: event.claim.messageId,
        proposalId: null,
        commitmentId: null,
        originAgentId: event.claim.originAgentId,
        hops: event.claim.hops,
        subjectId: event.claim.subject,
        reason: 'verified',
      }
    }
    case 'informationContradicted': {
      const subject = shortSubject(event.claim.subject) ?? 'subject'
      const relPct = formatPct(event.reliabilityAfter)
      return {
        speechKind: 'clue',
        tone: 'cautious',
        text: clampText(`${target}, ${subject} report conflicted with sight (rel ${relPct}).`, maxLength),
        messageId: event.claim.messageId,
        proposalId: null,
        commitmentId: null,
        originAgentId: event.claim.originAgentId,
        hops: event.claim.hops,
        subjectId: event.claim.subject,
        reason: 'contradicted',
      }
    }
    case 'negotiationProposed': {
      const label = event.negotiation.terms.objectiveId ?? event.negotiation.terms.scope
      return {
        speechKind: 'proposal',
        tone: selectDialogueTone('proposal', cooperationPropensity),
        text: clampText(`${target}, propose ${event.negotiation.kind} for ${label} (r${event.negotiation.currentRound}).`, maxLength),
        messageId: event.messageId ?? null,
        proposalId: null,
        commitmentId: null,
        originAgentId: event.speakerId,
        hops: 0,
        subjectId: null,
        reason: event.negotiation.id,
      }
    }
    case 'negotiationCountered': {
      const label = event.negotiation.terms.objectiveId ?? event.negotiation.terms.scope
      return {
        speechKind: 'proposal',
        tone: 'cautious',
        text: clampText(`${target}, counter-offer for ${label} (r${event.negotiation.currentRound}).`, maxLength),
        messageId: event.messageId ?? null,
        proposalId: null,
        commitmentId: null,
        originAgentId: event.speakerId,
        hops: 0,
        subjectId: null,
        reason: event.reason ?? `counter:${event.negotiation.id}`,
      }
    }
    case 'negotiationAccepted': {
      const label = event.negotiation.terms.objectiveId ?? event.negotiation.terms.scope
      return {
        speechKind: 'accept',
        tone: 'cooperative',
        text: clampText(`${target}, accepted ${label} terms (r${event.negotiation.currentRound}).`, maxLength),
        messageId: event.messageId ?? null,
        proposalId: null,
        commitmentId: null,
        originAgentId: event.speakerId,
        hops: 0,
        subjectId: null,
        reason: event.reason ?? event.negotiation.id,
      }
    }
    case 'negotiationDeclined': {
      const reasonPart = event.reason ? ` (${event.reason})` : ''
      return {
        speechKind: 'refuse',
        tone: selectDialogueTone('refuse', cooperationPropensity),
        text: clampText(`${target}, declined ${event.negotiation.kind}${reasonPart}.`, maxLength),
        messageId: event.messageId ?? null,
        proposalId: null,
        commitmentId: null,
        originAgentId: event.speakerId,
        hops: 0,
        subjectId: null,
        reason: event.reason ?? event.negotiation.id,
      }
    }
    case 'negotiationExpired':
      return {
        speechKind: 'expired',
        tone: 'urgent',
        text: clampText(`${target}, ${event.negotiation.kind} timed out. Replanning.`, maxLength),
        messageId: event.messageId ?? null,
        proposalId: null,
        commitmentId: null,
        originAgentId: event.speakerId,
        hops: 0,
        subjectId: null,
        reason: 'timeout',
      }
    case 'allianceFormed': {
      const role = event.alliance.roles[event.speakerId]?.role
      const rolePart = role ? ` as ${role}` : ''
      const label = event.alliance.objectiveId ?? event.alliance.scope
      return {
        speechKind: 'accept',
        tone: 'cooperative',
        text: clampText(`${target}, allied for ${label}${rolePart} until tick ${event.alliance.expiresAtTick}.`, maxLength),
        messageId: event.messageId ?? null,
        proposalId: null,
        commitmentId: null,
        originAgentId: event.speakerId,
        hops: 0,
        subjectId: null,
        reason: event.alliance.id,
      }
    }
    case 'roleAssigned': {
      const objPart = event.objectiveId ? ` for ${event.objectiveId}` : ''
      return {
        speechKind: 'acknowledge',
        tone: 'neutral',
        text: clampText(`${target}, assigned role ${event.role}${objPart}.`, maxLength),
        messageId: event.messageId ?? null,
        proposalId: null,
        commitmentId: null,
        originAgentId: event.speakerId,
        hops: 0,
        subjectId: null,
        reason: `role:${event.role}`,
      }
    }
    case 'roleOutcome':
      return {
        speechKind: event.outcome === 'fulfilled' ? 'syncComplete' : 'syncBroken',
        tone: event.outcome === 'fulfilled' ? 'cooperative' : 'urgent',
        text: clampText(`${target}, role ${event.role} ${event.outcome}.`, maxLength),
        messageId: event.messageId ?? null,
        proposalId: null,
        commitmentId: null,
        originAgentId: event.speakerId,
        hops: 0,
        subjectId: null,
        reason: `role:${event.role}:${event.outcome}`,
      }
    case 'allianceDissolved': {
      const breaking = event.dissolutionKind === 'unilateralBreaking'
      const expired = event.dissolutionKind === 'expired'
      const label = expired
        ? 'Temporary alliance expired; roles released.'
        : breaking
          ? `Alliance broken${event.reason ? ` (${event.reason})` : ''}. Replanning.`
          : `Alliance dissolved (${event.dissolutionKind}); roles released.`
      return {
        speechKind: expired ? 'expired' : breaking ? 'syncBroken' : 'depart',
        tone: expired || breaking ? 'urgent' : 'cautious',
        text: clampText(label, maxLength),
        messageId: event.messageId ?? null,
        proposalId: null,
        commitmentId: null,
        originAgentId: event.speakerId,
        hops: 0,
        subjectId: null,
        reason: event.reason ?? event.dissolutionKind,
      }
    }
    case 'commitmentSynchronized':
      return {
        speechKind: 'syncReady',
        tone: 'neutral',
        text: clampText(event.label ? `In position for ${event.label}.` : 'In synchronized position.', maxLength),
        messageId: event.messageId ?? null,
        proposalId: null,
        commitmentId: event.commitmentId,
        originAgentId: event.speakerId,
        hops: 0,
        subjectId: null,
        reason: null,
      }
    case 'commitmentFulfilled':
      return {
        speechKind: 'syncComplete',
        tone: 'cooperative',
        text: clampText(event.label ? `Sync complete: ${event.label}!` : 'Synchronization complete!', maxLength),
        messageId: event.messageId ?? null,
        proposalId: null,
        commitmentId: event.commitmentId,
        originAgentId: event.speakerId,
        hops: 0,
        subjectId: null,
        reason: 'fulfilled',
      }
    case 'commitmentBroken':
      return {
        speechKind: 'syncBroken',
        tone: 'urgent',
        text: clampText(event.reason ? `Sync broken (${event.reason}). Replanning.` : 'Sync broken. Replanning.', maxLength),
        messageId: event.messageId ?? null,
        proposalId: null,
        commitmentId: event.commitmentId,
        originAgentId: event.speakerId,
        hops: 0,
        subjectId: null,
        reason: event.reason ?? 'broken',
      }
  }
}

/**
 * Emit a deterministic offline dialogue event strictly grounded in an actual
 * social event record. Callers cannot override template text with invented facts.
 */
export function emitGroundedDialogue(
  state: DialogueState,
  event: GroundedSpeechEvent,
  position: Point,
  options?: { readonly cooperationPropensity?: number | undefined; readonly displayDurationTicks?: number | undefined },
): DialogueEvent {
  const formatted = formatGroundedSpeech(event, state.config.maxTextLength, options?.cooperationPropensity)
  return emitDialogueEvent(state, {
    tick: event.tick,
    speakerId: event.speakerId,
    recipientId: event.recipientId,
    position,
    speechKind: formatted.speechKind,
    tone: formatted.tone,
    text: formatted.text,
    displayDurationTicks: options?.displayDurationTicks,
    messageId: formatted.messageId,
    proposalId: formatted.proposalId,
    commitmentId: formatted.commitmentId,
    originAgentId: formatted.originAgentId,
    hops: formatted.hops,
    subjectId: formatted.subjectId,
    reason: formatted.reason,
  })
}

export function groundedParaphrases(event: DialogueEvent): readonly string[] {
  const choices = new Set([event.text])
  const greeting = `${shortAgent(event.recipientId)}, `
  const body = event.text.startsWith(greeting) ? event.text.slice(greeting.length) : event.text
  choices.add(body.charAt(0).toUpperCase() + body.slice(1))
  const subject = shortSubject(event.provenance.subjectId)
  if (event.speechKind === 'request' && subject && body === `need help with ${subject}.`) {
    const label = subject.replace(/_[a-z]$/, '').replaceAll('_', ' ')
    choices.add(`Could you help with the ${label}?`)
    choices.add(`Could you help me with the ${label}?`)
  } else if (event.speechKind === 'offer' && subject && body === `offering help on ${subject}.`) {
    choices.add(`I can help with ${subject}.`)
  } else if (event.speechKind === 'clue' && body.startsWith('saw ')) {
    choices.add(`I spotted ${body.slice(4)}`)
  } else if (event.speechKind === 'accept' && body === 'agreed—coordinating now.') {
    choices.add('Agreed. Let’s coordinate.')
  }
  return [...choices]
}

export function validatePresentationParaphrase(
  candidate: unknown,
  event: DialogueEvent,
  maxLength = 140,
): ParaphraseValidationResult {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return { ok: false, text: null, reason: 'invalidPayload' }
  }
  const proto: unknown = Object.getPrototypeOf(candidate)
  if (proto !== Object.prototype && proto !== null) {
    return { ok: false, text: null, reason: 'nonPlainObject' }
  }
  const keys = Reflect.ownKeys(candidate)
  for (const key of keys) {
    if (typeof key === 'string' && FORBIDDEN_KEYS.has(key)) return { ok: false, text: null, reason: 'forbiddenKey' }
  }
  if (keys.length !== 1 || keys[0] !== 'text') {
    return { ok: false, text: null, reason: 'unexpectedFields' }
  }
  const raw: unknown = Object.getOwnPropertyDescriptor(candidate, 'text')?.value
  if (typeof raw !== 'string') return { ok: false, text: null, reason: 'nonStringText' }
  const text = raw.replace(/\s+/g, ' ').trim()
  if (text.length === 0 || text.length > maxLength) {
    return { ok: false, text: null, reason: 'invalidTextLength' }
  }
  if (containsSecret(text)) {
    return { ok: false, text: null, reason: 'secretDetected' }
  }
  const allowedIds = collectAllowedFactIds(event)
  for (const id of text.match(FACT_ID_PATTERN) ?? []) {
    if (!allowedIds.has(id)) {
      return { ok: false, text: null, reason: 'injectedFactId' }
    }
  }
  const allowedCoords = extractNormalizedCoords(event.text)
  for (const coord of extractNormalizedCoords(text)) {
    if (!allowedCoords.has(coord)) {
      return { ok: false, text: null, reason: 'injectedCoordinate' }
    }
  }
  const allowedPcts = new Set(event.text.match(PERCENT_PATTERN) ?? [])
  for (const pct of text.match(PERCENT_PATTERN) ?? []) {
    if (!allowedPcts.has(pct)) {
      return { ok: false, text: null, reason: 'injectedMetric' }
    }
  }
  if (!groundedParaphrases(event).includes(text)) return { ok: false, text: null, reason: 'ungroundedText' }
  return { ok: true, text, reason: null }
}

function makeOfflinePresentation(event: DialogueEvent, fallbackReason: string | null): PresentationDialogueView {
  return Object.freeze({
    eventId: event.id,
    runId: event.runId,
    messageId: event.provenance.messageId,
    speakerId: event.speakerId,
    recipientId: event.recipientId,
    speechKind: event.speechKind,
    tone: event.tone,
    originalText: event.text,
    displayText: event.text,
    source: 'offline-template' as const,
    fallbackReason,
  })
}

function isGroundedInRuntime(event: DialogueEvent, runtime: SocialRuntimeState): boolean {
  if (event.runId !== runtime.runId || !validateDialogueEvent(event, runtime.dialogue.config.maxTextLength).ok) {
    return false
  }
  const recorded = runtime.dialogue.history.find(entry => entry.id === event.id)
  if (!recorded || eventIdentityKey(recorded) !== eventIdentityKey(event)) return false
  const messageId = event.provenance.messageId
  if (messageId) {
    const msg = runtime.messaging.messageIndex.get(messageId)
    if (!msg || msg.id !== messageId || msg.sentTick > event.tick) return false
    if (event.speechKind === 'clue') {
      if (msg.type !== 'clue' || msg.clue.subject !== event.provenance.subjectId ||
          msg.clue.originAgentId !== event.provenance.originAgentId || msg.clue.hops !== event.provenance.hops) return false
      if (event.provenance.reason === 'verified' || event.provenance.reason === 'contradicted') {
        return msg.to === event.speakerId && msg.from === event.recipientId &&
          [...runtime.informationExchange.claims.values()].some(claim => claim.messageId === messageId &&
            claim.status === event.provenance.reason && claim.resolvedTick === event.tick)
      }
    }
    if (msg.from !== event.speakerId || msg.to !== event.recipientId) return false
  }
  return true
}

/**
 * Resolve optional presentation-only paraphrasing for a real `DialogueEvent`.
 * Always falls back deterministically to the offline template text on disabled,
 * ungrounded, malformed, failing, or fact-injecting paraphraser responses.
 * Never mutates the event or any simulation/social runtime state.
 */
export async function paraphraseGroundedDialogue(
  event: DialogueEvent,
  options?: {
    readonly enabled?: boolean | undefined
    readonly adapter?: OptionalParaphraseAdapter | null | undefined
    readonly runtime?: SocialRuntimeState | undefined
    readonly maxLength?: number | undefined
  },
): Promise<PresentationDialogueView> {
  const maxLength = options?.maxLength ?? options?.runtime?.dialogue.config.maxTextLength ?? 140
  if (!validateDialogueEvent(event, maxLength).ok) {
    return makeOfflinePresentation(event, 'invalidEvent')
  }
  if (options?.enabled !== true || !options?.adapter) {
    return makeOfflinePresentation(event, options?.enabled ? 'noAdapter' : 'disabled')
  }
  if (!options.runtime || !isGroundedInRuntime(event, options.runtime)) {
    return makeOfflinePresentation(event, 'ungroundedEvent')
  }
  if (containsSecret(event.text)) return makeOfflinePresentation(event, 'secretDetected')
  const snapshotKey = eventIdentityKey(event)
  let validated: ParaphraseValidationResult
  try {
    const raw = await options.adapter({
      eventId: event.id,
      messageId: event.provenance.messageId,
      speechKind: event.speechKind,
      tone: event.tone,
      text: event.text,
    })
    validated = validatePresentationParaphrase(raw, event, maxLength)
  } catch {
    return makeOfflinePresentation(event, 'adapterError')
  }
  if (eventIdentityKey(event) !== snapshotKey) {
    return makeOfflinePresentation(event, 'eventChanged')
  }
  if (options.runtime && !isGroundedInRuntime(event, options.runtime)) {
    return makeOfflinePresentation(event, 'staleEvent')
  }
  if (!validated.ok || validated.text === null) {
    return makeOfflinePresentation(event, validated.reason ?? 'invalidParaphrase')
  }
  return Object.freeze({
    eventId: event.id,
    runId: event.runId,
    messageId: event.provenance.messageId,
    speakerId: event.speakerId,
    recipientId: event.recipientId,
    speechKind: event.speechKind,
    tone: event.tone,
    originalText: event.text,
    displayText: validated.text,
    source: 'paraphrase',
    fallbackReason: null,
  })
}

export function createPresentationCache(maxEntries = 256): PresentationCache {
  const limit = Number.isInteger(maxEntries) && maxEntries > 0 ? maxEntries : 256
  const entries = new Map<string, PresentationDialogueView>()
  return {
    set(event: DialogueEvent, view: PresentationDialogueView): boolean {
      if (
        view.eventId !== event.id ||
        view.runId !== event.runId ||
        view.messageId !== event.provenance.messageId ||
        view.speakerId !== event.speakerId ||
        view.recipientId !== event.recipientId ||
        view.speechKind !== event.speechKind ||
        view.tone !== event.tone ||
        view.originalText !== event.text
      ) {
        return false
      }
      if (view.source === 'paraphrase') {
        const checked = validatePresentationParaphrase({ text: view.displayText }, event, Math.max(140, event.text.length))
        if (!checked.ok) return false
      } else if (view.displayText !== event.text) {
        return false
      }
      const key = eventIdentityKey(event)
      if (entries.has(key)) entries.delete(key)
      entries.set(key, Object.freeze({ ...view }))
      while (entries.size > limit) {
        const oldest = entries.keys().next()
        if (oldest.done) break
        entries.delete(oldest.value)
      }
      return true
    },
    get(event: DialogueEvent): PresentationDialogueView | null {
      return entries.get(eventIdentityKey(event)) ?? null
    },
    resolveText(event: DialogueEvent): string {
      return entries.get(eventIdentityKey(event))?.displayText ?? event.text
    },
    clear(): void {
      entries.clear()
    },
    size(): number {
      return entries.size
    },
  }
}
