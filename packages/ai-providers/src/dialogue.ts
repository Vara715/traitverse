import { AI_LIMITS, canonicalJson, deepFreeze, fingerprint, inspectJsonBoundary, isPlainRecord, issue } from './limits'
import type { ValidationResult } from './limits'
import { detectSecrets, redactSecrets } from './secrets'

export interface DialogueProvenanceRef {
  readonly messageId: string | null
  readonly proposalId: string | null
  readonly commitmentId: string | null
  readonly originAgentId: string | null
  readonly hops: number
  readonly subjectId: string | null
  readonly sourceActionId: string | null
  readonly reason: string | null
}

export interface AuthoritativeDialogueRef {
  readonly id: string
  readonly runId: string | null
  readonly tick: number
  readonly sequence: number
  readonly speakerId: string
  readonly recipientId: string | null
  readonly speechKind: string
  readonly tone: string
  readonly text: string
  readonly provenance: DialogueProvenanceRef
}

export interface DialogueParaphraseInput {
  readonly messageId: string
  readonly text: string
  readonly tone: string
  readonly speechKind: string
}

export interface DialoguePresentation {
  readonly eventId: string
  readonly runId: string | null
  readonly messageId: string
  readonly speakerId: string
  readonly speechKind: string
  readonly tone: string
  readonly originalText: string
  readonly text: string
  readonly originalFingerprint: string
}

const ALLOWED_PRESENTATION_KEYS: ReadonlySet<string> = new Set([
  'eventId', 'runId', 'messageId', 'speakerId', 'speechKind', 'tone', 'originalText', 'text', 'originalFingerprint',
])

export function isRealMessageDialogue(event: AuthoritativeDialogueRef): boolean {
  const id = event?.provenance?.messageId
  return typeof id === 'string' && /^msg:[a-zA-Z0-9_:-]{1,80}$/.test(id) &&
    typeof event.text === 'string' && event.text.trim() !== '' && event.text.length <= AI_LIMITS.maxTextChars
}

export function buildDialogueParaphraseInput(event: AuthoritativeDialogueRef): DialogueParaphraseInput | null {
  if (!isRealMessageDialogue(event)) return null
  return deepFreeze({
    messageId: event.provenance.messageId!,
    text: event.text,
    tone: event.tone,
    speechKind: event.speechKind,
  })
}

export function buildDialogueParaphrasePrompt(input: DialogueParaphraseInput): string {
  return [
    'Paraphrase the fictional dialogue text for display only.',
    'Preserve the meaning, speaker intent, tone, and fictional framing.',
    `Tone: ${redactSecrets(input.tone)}. Speech kind: ${redactSecrets(input.speechKind)}.`,
    'Return strict JSON with exactly one key: {"text":"..."} with no state fields.',
    `Text: ${JSON.stringify(redactSecrets(input.text))}`,
  ].join('\n')
}

export function createDialoguePresentation(
  event: AuthoritativeDialogueRef,
  paraphraseText: string,
  maxLength: number = AI_LIMITS.maxTextChars,
): ValidationResult<DialoguePresentation> {
  if (!isRealMessageDialogue(event)) {
    return { ok: false, issues: [issue(['provenance', 'messageId'], 'Dialogue must be tied to a real social message')] }
  }
  const limit = Number.isInteger(maxLength) && maxLength >= 1 && maxLength <= AI_LIMITS.maxTextChars
    ? maxLength
    : AI_LIMITS.maxTextChars
  if (typeof paraphraseText !== 'string' || paraphraseText.trim().length === 0 || paraphraseText.length > limit) {
    return { ok: false, issues: [issue(['text'], `Paraphrase must be a non-empty string within ${limit} characters`)] }
  }
  if (detectSecrets(paraphraseText).length > 0) {
    return { ok: false, issues: [issue(['text'], 'Paraphrase must not contain credential patterns')] }
  }
  return {
    ok: true,
    value: deepFreeze({
      eventId: event.id,
      runId: event.runId,
      messageId: event.provenance.messageId!,
      speakerId: event.speakerId,
      speechKind: event.speechKind,
      tone: event.tone,
      originalText: event.text,
      text: paraphraseText,
      originalFingerprint: fingerprint(event.text),
    }),
  }
}

export function assertPresentationOnly(presentation: unknown, event: AuthoritativeDialogueRef): ValidationResult<true> {
  if (!isRealMessageDialogue(event)) {
    return { ok: false, issues: [issue(['provenance', 'messageId'], 'Dialogue must be tied to a real social message')] }
  }
  if (inspectJsonBoundary(presentation, 4096).length || !isPlainRecord(presentation)) return { ok: false, issues: [issue(['presentation'], 'Expected a plain presentation object')] }
  for (const key of Object.keys(presentation)) {
    if (!ALLOWED_PRESENTATION_KEYS.has(key)) {
      return { ok: false, issues: [issue(['presentation', key], `Presentation must not contain authoritative or unexpected field '${key}'`)] }
    }
  }
  const view = presentation as Partial<DialoguePresentation>
  if (view.eventId !== event.id || view.runId !== event.runId ||
    view.messageId !== event.provenance.messageId || view.speakerId !== event.speakerId ||
    view.speechKind !== event.speechKind || view.tone !== event.tone ||
    view.originalText !== event.text || view.originalFingerprint !== fingerprint(event.text)) {
    return { ok: false, issues: [issue(['presentation'], 'Presentation identity does not match the real dialogue event')] }
  }
  if (typeof view.text !== 'string' || view.text.trim().length === 0 || view.text.length > AI_LIMITS.maxTextChars) {
    return { ok: false, issues: [issue(['presentation', 'text'], 'Presentation text must be non-empty and within the display limit')] }
  }
  if (detectSecrets(view.text).length > 0) {
    return { ok: false, issues: [issue(['presentation', 'text'], 'Presentation text must not contain credential patterns')] }
  }
  return { ok: true, value: true }
}

export function createDialoguePresentationStore(maxEntries = 512) {
  const limit = Number.isInteger(maxEntries) && maxEntries >= 1 ? maxEntries : 512
  const entries = new Map<string, DialoguePresentation>()
  // Restored runs can reuse IDs. Include the complete original event so a
  // different recipient, tick or provenance never inherits another line.
  const keyFor = (event: AuthoritativeDialogueRef): string | null =>
    !isRealMessageDialogue(event) || inspectJsonBoundary(event, 8192).length ? null : canonicalJson(event)
  return {
    set(event: AuthoritativeDialogueRef, presentation: DialoguePresentation): boolean {
      const key = keyFor(event)
      if (key === null) return false
      const verified = assertPresentationOnly(presentation, event)
      if (!verified.ok) return false
      if (entries.has(key)) entries.delete(key)
      entries.set(key, deepFreeze({
        eventId: presentation.eventId,
        runId: presentation.runId,
        messageId: presentation.messageId,
        speakerId: presentation.speakerId,
        speechKind: presentation.speechKind,
        tone: presentation.tone,
        originalText: presentation.originalText,
        text: presentation.text,
        originalFingerprint: presentation.originalFingerprint,
      }))
      while (entries.size > limit) {
        const oldest = entries.keys().next()
        if (oldest.done) break
        entries.delete(oldest.value)
      }
      return true
    },
    get(event: AuthoritativeDialogueRef): DialoguePresentation | null {
      const key = keyFor(event)
      const view = key === null ? undefined : entries.get(key)
      return view && assertPresentationOnly(view, event).ok ? view : null
    },
    resolveText(event: AuthoritativeDialogueRef): string {
      return this.get(event)?.text ?? event.text
    },
    clear(): void {
      entries.clear()
    },
    size(): number {
      return entries.size
    },
  }
}
export type DialoguePresentationStore = ReturnType<typeof createDialoguePresentationStore>
