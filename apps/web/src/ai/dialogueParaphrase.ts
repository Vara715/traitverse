import type { DialogueEvent, SocialRuntimeState } from '@traitverse/core/social/types'
import { validateDialogueEvent } from '@traitverse/core/social/dialogue'
import {
  AI_LIMITS,
  assertPresentationOnly,
  buildDialogueParaphraseInput,
  buildDialogueParaphrasePrompt,
  buildGenerationPayload,
  canonicalJson,
  createConsentPromptData,
  createConsentReceipt,
  DESKTOP_SECRET_STORE_DESTINATION,
  validateBrowserAiConfig,
  createDialoguePresentation,
  createDialoguePresentationStore,
  isRealMessageDialogue,
  paraphraseDialogueText,
  type BrowserAiConfig,
  type ConsentGate,
  type ConsentReceipt,
  type DialogueParaphraseArtifact,
  type DialoguePresentation,
  type DialoguePresentationStore,
  type ProviderAdapter,
  type ValidationIssue,
} from '../../../../packages/ai-providers/src/index'

export const DEFAULT_BUBBLE_MAX_CHARS = 140

export type DialogueSource = Pick<SocialRuntimeState, 'runId' | 'messaging' | 'dialogue'>

export interface DialogueParaphraseRequestOptions {
  readonly source: DialogueSource
  readonly config?: BrowserAiConfig | undefined
  readonly adapter?: ProviderAdapter | null | undefined
  readonly consentGate?: ConsentGate | null | undefined
  readonly consentReceipt?: ConsentReceipt | null | undefined
  readonly secretRef?: string | null | undefined
  readonly signal?: AbortSignal | undefined
  readonly timeoutMs?: number | undefined
  readonly maxRetries?: number | undefined
  readonly maxLength?: number | undefined
  readonly now?: number | undefined
}

export type DialogueParaphraseOutcome =
  | {
      readonly ok: true
      readonly source: 'provider' | 'local-template'
      readonly presentation: DialoguePresentation
      readonly fallbackReason: string | null
      readonly attempts: number
      readonly confirm: (store: DialoguePresentationStore) => boolean
    }
  | {
      readonly ok: false
      readonly code: string
      readonly message: string
      readonly issues: readonly ValidationIssue[]
    }

/**
 * Only dialogue events tied to a real delivered/sent social message ID may be
 * paraphrased. Synthetic or state-less lines are rejected.
 */
export function canParaphraseDialogueEvent(event: DialogueEvent, source: DialogueSource): boolean {
  if (!isRealMessageDialogue(event) || event.runId !== source.runId ||
      source.dialogue.runId !== source.runId || source.messaging.runId !== source.runId ||
      !validateDialogueEvent(event, source.dialogue.config.maxTextLength).ok) return false
  const message = source.messaging.messageIndex.get(event.provenance.messageId!)
  if (!message || message.id !== event.provenance.messageId || message.from !== event.speakerId ||
      message.provenance.messageId !== message.id || message.provenance.runId !== source.runId ||
      message.to !== event.recipientId || message.sentTick > event.tick) return false
  const recorded = source.dialogue.history.find(entry => entry.id === event.id)
  return recorded !== undefined && canonicalJson(recorded) === canonicalJson(event)
}

export function prepareDialogueParaphrase(event: DialogueEvent, source: DialogueSource, settings: BrowserAiConfig) {
  const config = validateBrowserAiConfig(settings)
  if (!config.ok || !config.value.enabled || !canParaphraseDialogueEvent(event, source)) return null
  const input = buildDialogueParaphraseInput(event)
  const destination = config.value.useDesktopSecretStore ? DESKTOP_SECRET_STORE_DESTINATION : config.value.proxyUrl
  if (!input || !destination) return null
  const task = 'dialogue-paraphrase'
  const payload = buildGenerationPayload(task, config.value, buildDialogueParaphrasePrompt(input), input)
  const review = createConsentPromptData([task], destination, payload)
  if (!review || review.hasDetectedSecrets) return null
  const original = canonicalJson(event)
  const expiresAt = Date.parse(review.expiresAt)
  let used = false
  return {
    review: Object.freeze(review),
    approve() {
      const now = Date.now()
      if (used || now >= expiresAt || canonicalJson(event) !== original || !canParaphraseDialogueEvent(event, source)) return null
      used = true
      const receipt = createConsentReceipt({ tasks: [task], payload, destination, now, ttlMs: expiresAt - now })
      return receipt.ok ? receipt.value : null
    },
  }
}

/**
 * Request a presentation-only paraphrase for a real `DialogueEvent`.
 * Authoritative fields (`id`, `runId`, `tick`, `sequence`, `provenance`,
 * simulation state) are never sent, never accepted in output, and never mutated.
 */
export async function requestDialogueParaphrase(
  event: DialogueEvent,
  options: DialogueParaphraseRequestOptions,
): Promise<DialogueParaphraseOutcome> {
  const input = buildDialogueParaphraseInput(event)
  if (input === null || !canParaphraseDialogueEvent(event, options.source)) {
    return {
      ok: false,
      code: 'not-real-message',
      message: 'Dialogue paraphrasing is restricted to events tied to a real social message.',
      issues: [{ path: ['provenance', 'messageId'], message: 'Missing real messageId' }],
    }
  }

  const original = canonicalJson(event)
  const prompt = buildDialogueParaphrasePrompt(input)
  const result = await paraphraseDialogueText({
    input,
    prompt,
    ...(options.config !== undefined ? { config: options.config } : {}),
    ...(options.adapter !== undefined ? { adapter: options.adapter } : {}),
    ...(options.consentGate !== undefined ? { consentGate: options.consentGate } : {}),
    ...(options.consentReceipt !== undefined ? { consentReceipt: options.consentReceipt } : {}),
    ...(options.secretRef !== undefined ? { secretRef: options.secretRef } : {}),
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    maxRetries: options.maxRetries ?? 0,
    ...(options.now !== undefined ? { now: options.now } : {}),
  })

  if (!result.ok) {
    return {
      ok: false,
      code: result.code,
      message: result.message,
      issues: result.issues,
    }
  }

  if (canonicalJson(event) !== original || !canParaphraseDialogueEvent(event, options.source)) {
    return { ok: false, code: 'stale-message', message: 'The reviewed message is no longer available.', issues: [] }
  }
  const artifact = result.artifact as DialogueParaphraseArtifact
  const rawMaxLength = options.maxLength ?? AI_LIMITS.maxTextChars
  const maxLength = Number.isInteger(rawMaxLength) && rawMaxLength >= 1
    ? Math.min(AI_LIMITS.maxTextChars, rawMaxLength)
    : AI_LIMITS.maxTextChars

  // Local fallback may retain the original authoritative text verbatim; clamp only if exceeding caller display limit.
  const candidateText =
    artifact.text.length > maxLength && result.source === 'local-template'
      ? event.text.slice(0, maxLength)
      : artifact.text

  const created = createDialoguePresentation(event, candidateText, maxLength)
  if (!created.ok) {
    return {
      ok: false,
      code: 'invalid-presentation',
      message: created.issues[0]?.message ?? 'Paraphrase failed presentation-only checks',
      issues: created.issues,
    }
  }

  const verified = assertPresentationOnly(created.value, event)
  if (!verified.ok) {
    return {
      ok: false,
      code: 'invalid-presentation',
      message: verified.issues[0]?.message ?? 'Paraphrase attempted to include authoritative fields',
      issues: verified.issues,
    }
  }

  let confirmed = false
  return {
    ok: true,
    source: result.source,
    presentation: created.value,
    fallbackReason: result.fallbackReason,
    attempts: result.attempts,
    confirm(store) {
      if (confirmed || options.signal?.aborted || result.source !== 'provider' ||
        canonicalJson(event) !== original || !canParaphraseDialogueEvent(event, options.source)) return false
      confirmed = store.set(event, created.value)
      return confirmed
    },
  }
}

export function resolveDialogueDisplayText(
  event: DialogueEvent,
  store: DialoguePresentationStore | null | undefined,
): string {
  if (!store) return event.text
  return store.resolveText(event)
}

export function createWebDialoguePresentationStore(maxEntries = 512): DialoguePresentationStore {
  return createDialoguePresentationStore(maxEntries)
}
