import type { AgentId, ObjectId, RunId } from '@traitverse/schema/index'
import { clonePoint } from '../perception/authoritative'
import type { Point } from '../physics/movement'
import type {
  CommitmentId,
  DialogueConfig,
  DialogueEvent,
  DialogueEventId,
  DialogueProvenance,
  DialogueState,
  DialogueTone,
  MessageId,
  ProposalId,
  SpeechKind,
} from './types'

export function defaultDialogueConfig(overrides?: Partial<DialogueConfig>): DialogueConfig {
  const config: DialogueConfig = {
    defaultDisplayDurationTicks: 48,
    maxBufferSize: 128,
    maxHistorySize: 256,
    maxTextLength: 140,
    ...overrides,
  }
  if (!Number.isInteger(config.defaultDisplayDurationTicks) || config.defaultDisplayDurationTicks <= 0) {
    throw new RangeError('defaultDisplayDurationTicks must be a positive integer')
  }
  if (!Number.isInteger(config.maxBufferSize) || config.maxBufferSize <= 0) {
    throw new RangeError('maxBufferSize must be a positive integer')
  }
  if (!Number.isInteger(config.maxHistorySize) || config.maxHistorySize <= 0) {
    throw new RangeError('maxHistorySize must be a positive integer')
  }
  if (!Number.isInteger(config.maxTextLength) || config.maxTextLength < 16) {
    throw new RangeError('maxTextLength must be an integer >= 16')
  }
  return config
}

export function createDialogueState(
  runId: RunId | null = null,
  overrides?: Partial<DialogueConfig>,
): DialogueState {
  return {
    config: defaultDialogueConfig(overrides),
    runId,
    outbox: [],
    history: [],
    nextSequence: 1,
  }
}

function shortAgentLabel(id: AgentId): string {
  return id.startsWith('agent:') ? id.slice('agent:'.length) : id
}

function shortSubjectLabel(id: ObjectId | AgentId): string {
  if (id.startsWith('object:')) return id.slice('object:'.length)
  if (id.startsWith('agent:')) return id.slice('agent:'.length)
  return id
}

function clampText(raw: string, maxLength: number): string {
  const trimmed = raw.replace(/\s+/g, ' ').trim()
  if (trimmed.length === 0) return '...'
  if (trimmed.length <= maxLength) return trimmed
  return `${trimmed.slice(0, maxLength - 3)}...`
}

export function formatDialogueText(
  speechKind: SpeechKind,
  recipientId: AgentId | null,
  detail: {
    readonly subjectId?: ObjectId | AgentId | null | undefined
    readonly label?: string | null | undefined
    readonly reason?: string | null | undefined
    readonly position?: Point | null | undefined
    readonly originAgentId?: AgentId | null | undefined
  },
  maxLength = 140,
): string {
  const target = recipientId ? shortAgentLabel(recipientId) : 'all'
  const subject = detail.subjectId ? shortSubjectLabel(detail.subjectId) : null
  const label = detail.label?.trim() || null
  let text: string
  switch (speechKind) {
    case 'request':
      text = subject ? `${target}, need help with ${subject}.` : `${target}, requesting ${label ?? 'assistance'}.`
      break
    case 'offer':
      text = subject ? `${target}, offering help on ${subject}.` : `${target}, offering ${label ?? 'assistance'}.`
      break
    case 'clue':
      if (subject && detail.position) {
        const source = detail.originAgentId ? `${shortAgentLabel(detail.originAgentId)} reported` : 'saw'
        text = `${target}, ${source} ${subject} near (${Math.round(detail.position.x)}, ${Math.round(detail.position.y)}).`
      } else if (subject) {
        text = `${target}, clue about ${subject}.`
      } else {
        text = `${target}, sharing a clue.`
      }
      break
    case 'acknowledge':
      text = detail.reason ? `${target}, noted (${detail.reason}).` : `${target}, message received.`
      break
    case 'proposal':
      text = label ? `${target}, team up for ${label}?` : `${target}, propose alliance?`
      break
    case 'accept':
      text = `${target}, agreed—coordinating now.`
      break
    case 'refuse':
      text = detail.reason ? `${target}, declined (${detail.reason}).` : `${target}, going solo.`
      break
    case 'depart':
      text = detail.reason ? `Leaving alliance (${detail.reason}).` : 'Leaving the alliance.'
      break
    case 'syncReady':
      text = label ? `In position for ${label}.` : 'In synchronized position.'
      break
    case 'syncComplete':
      text = label ? `Sync complete: ${label}!` : 'Synchronization complete!'
      break
    case 'syncBroken':
      text = detail.reason ? `Sync broken (${detail.reason}). Replanning.` : 'Sync broken. Replanning.'
      break
    case 'expired':
      text = detail.reason ? `Timed out (${detail.reason}). Replanning.` : 'Coordination timed out. Replanning.'
      break
  }
  return clampText(text, maxLength)
}

export function selectDialogueTone(
  speechKind: SpeechKind,
  cooperationPropensity?: number,
): DialogueTone {
  switch (speechKind) {
    case 'accept':
    case 'offer':
    case 'syncComplete':
      return 'cooperative'
    case 'syncBroken':
    case 'expired':
      return 'urgent'
    case 'refuse':
    case 'depart':
      return cooperationPropensity !== undefined && cooperationPropensity < 0.35 ? 'firm' : 'cautious'
    case 'proposal':
    case 'request':
      return cooperationPropensity !== undefined && cooperationPropensity >= 0.55 ? 'cooperative' : 'neutral'
    case 'clue':
    case 'syncReady':
    case 'acknowledge':
      return 'neutral'
  }
}

export interface EmitDialogueInput {
  readonly tick: number
  readonly speakerId: AgentId
  readonly recipientId?: AgentId | null | undefined
  readonly position: Point
  readonly speechKind: SpeechKind
  readonly tone?: DialogueTone | undefined
  readonly text?: string | undefined
  readonly displayDurationTicks?: number | undefined
  readonly messageId?: MessageId | null | undefined
  readonly proposalId?: ProposalId | null | undefined
  readonly commitmentId?: CommitmentId | null | undefined
  readonly originAgentId?: AgentId | null | undefined
  readonly hops?: number | undefined
  readonly subjectId?: ObjectId | AgentId | null | undefined
  readonly sourceActionId?: string | null | undefined
  readonly reason?: string | null | undefined
  readonly label?: string | null | undefined
  readonly subjectPosition?: Point | null | undefined
  readonly cooperationPropensity?: number | undefined
}

export function emitDialogueEvent(state: DialogueState, input: EmitDialogueInput): DialogueEvent {
  if (!Number.isInteger(input.tick) || input.tick < 0) {
    throw new RangeError('Dialogue event tick must be a non-negative integer')
  }
  const sequence = state.nextSequence++
  const id: DialogueEventId = `dlg:${input.tick}:${sequence}`
  const recipientId = input.recipientId ?? null
  const displayDurationTicks =
    input.displayDurationTicks !== undefined && Number.isInteger(input.displayDurationTicks) && input.displayDurationTicks > 0
      ? input.displayDurationTicks
      : state.config.defaultDisplayDurationTicks
  const text = clampText(
    input.text ?? formatDialogueText(
      input.speechKind,
      recipientId,
      {
        subjectId: input.subjectId,
        label: input.label,
        reason: input.reason,
        position: input.subjectPosition,
        originAgentId: input.hops ? input.originAgentId : null,
      },
      state.config.maxTextLength,
    ),
    state.config.maxTextLength,
  )
  const provenance: DialogueProvenance = {
    messageId: input.messageId ?? null,
    proposalId: input.proposalId ?? null,
    commitmentId: input.commitmentId ?? null,
    originAgentId: input.originAgentId ?? null,
    hops: Math.max(0, Math.floor(input.hops ?? 0)),
    subjectId: input.subjectId ?? null,
    sourceActionId: input.sourceActionId ?? null,
    reason: input.reason ?? null,
  }
  const event: DialogueEvent = {
    type: 'dialogue',
    id,
    runId: state.runId,
    tick: input.tick,
    sequence,
    speakerId: input.speakerId,
    recipientId,
    position: clonePoint(input.position),
    speechKind: input.speechKind,
    tone: input.tone ?? selectDialogueTone(input.speechKind, input.cooperationPropensity),
    text,
    displayDurationTicks,
    expiresAtTick: input.tick + displayDurationTicks,
    provenance,
  }
  state.outbox.push(event)
  if (state.outbox.length > state.config.maxBufferSize) {
    state.outbox.splice(0, state.outbox.length - state.config.maxBufferSize)
  }
  state.history.push(event)
  if (state.history.length > state.config.maxHistorySize) {
    state.history.splice(0, state.history.length - state.config.maxHistorySize)
  }
  return cloneDialogueEvent(event)
}

export function cloneDialogueEvent(event: DialogueEvent): DialogueEvent {
  return {
    ...event,
    position: clonePoint(event.position),
    provenance: { ...event.provenance },
  }
}

export function drainDialogueEvents(state: DialogueState): DialogueEvent[] {
  const drained = state.outbox.map(cloneDialogueEvent)
  state.outbox.length = 0
  return drained
}

/**
 * Return speech bubbles currently active at `tick` (inclusive start, exclusive expiry).
 */
export function getActiveDialogueBubbles(state: DialogueState, tick: number): DialogueEvent[] {
  return state.history
    .filter(e => tick >= e.tick && tick < e.expiresAtTick)
    .map(cloneDialogueEvent)
}

export function validateDialogueEvent(event: DialogueEvent, maxTextLength = 140): { ok: true } | { ok: false; reason: string } {
  if (event.type !== 'dialogue') return { ok: false, reason: 'Invalid event type' }
  if (!Number.isInteger(event.tick) || event.tick < 0) return { ok: false, reason: 'Invalid tick' }
  if (!Number.isInteger(event.sequence) || event.sequence <= 0) return { ok: false, reason: 'Invalid sequence' }
  if (!Number.isInteger(event.displayDurationTicks) || event.displayDurationTicks <= 0) {
    return { ok: false, reason: 'Invalid displayDurationTicks' }
  }
  if (event.expiresAtTick !== event.tick + event.displayDurationTicks) {
    return { ok: false, reason: 'expiresAtTick mismatch' }
  }
  if (!Number.isFinite(event.position.x) || !Number.isFinite(event.position.y)) {
    return { ok: false, reason: 'Invalid speaker position' }
  }
  if (event.text.trim().length === 0 || event.text.length > maxTextLength) {
    return { ok: false, reason: 'Invalid dialogue text length' }
  }
  return { ok: true }
}

export function serializeDialogueState(state: DialogueState): {
  readonly config: DialogueConfig
  readonly runId: RunId | null
  readonly outbox: DialogueEvent[]
  readonly history: DialogueEvent[]
  readonly nextSequence: number
} {
  return {
    config: { ...state.config },
    runId: state.runId,
    outbox: state.outbox.map(cloneDialogueEvent),
    history: state.history.map(cloneDialogueEvent),
    nextSequence: state.nextSequence,
  }
}

export function restoreDialogueState(data: {
  readonly config: DialogueConfig
  readonly runId: RunId | null
  readonly outbox: readonly DialogueEvent[]
  readonly history: readonly DialogueEvent[]
  readonly nextSequence: number
}): DialogueState {
  return {
    config: defaultDialogueConfig(data.config),
    runId: data.runId,
    outbox: data.outbox.map(cloneDialogueEvent),
    history: data.history.map(cloneDialogueEvent),
    nextSequence: data.nextSequence,
  }
}
