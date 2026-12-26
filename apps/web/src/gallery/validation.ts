import { z } from 'zod'
import {
  TraitDefinitionSchema,
  parseConfiguration,
} from '@traitverse/schema/index'
import type { Configuration, TraitDefinition } from '@traitverse/schema/index'
import { assertBoundedJsonValue, isRecord, parseJsonText, utf8ByteLength } from '../sharing/json'
import { DEFAULT_GALLERY_LIMITS } from './config'
import { GalleryError } from './errors'
import {
  GALLERY_KINDS,
  GALLERY_LICENSES,
  MODERATION_ACTIONS,
  REPORT_REASONS,
} from './types'
import type {
  CreateReportRequest,
  GalleryKind,
  GalleryLicense,
  GalleryLimits,
  GalleryPayload,
  GalleryReportReason,
  ModerateItemRequest,
  ModerationAction,
  PublishItemRequest,
  ResolveReportRequest,
} from './types'

const TAG_RE = /^[a-z0-9][a-z0-9-]*$/
const ITEM_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{2,63}$/

function hasDisallowedControlOrBidi(text: string, allowNewline: boolean): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (allowNewline && (code === 0x09 || code === 0x0a || code === 0x0d)) continue
    if (code <= 0x1f || code === 0x7f) return true
    if (code === 0x200e || code === 0x200f) return true
    if ((code >= 0x202a && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069)) return true
  }
  return false
}

function formatZodIssue(error: z.ZodError, label: string): string {
  const issue = error.issues[0]
  const path = issue?.path.length ? `${issue.path.join('.')}: ` : ''
  return `${label} is invalid. ${path}${issue?.message ?? 'Invalid data'}`
}

function assertSafeText(
  value: unknown,
  label: string,
  options: { readonly min?: number; readonly max: number; readonly multiline?: boolean; readonly allowEmpty?: boolean },
): string {
  if (typeof value !== 'string') {
    throw new GalleryError('validation', `${label} must be text.`)
  }
  const normalized = value.trim()
  const min = options.allowEmpty ? 0 : (options.min ?? 1)
  if (normalized.length < min || normalized.length > options.max) {
    throw new GalleryError('validation', `${label} must be between ${min} and ${options.max} characters.`)
  }
  if (hasDisallowedControlOrBidi(normalized, options.multiline === true)) {
    throw new GalleryError('validation', `${label} contains disallowed control or formatting characters.`)
  }
  return normalized
}

export function assertGalleryItemId(id: string): string {
  if (!ITEM_ID_RE.test(id)) {
    throw new GalleryError('validation', 'Gallery item ID is invalid.')
  }
  return id
}

export function parseTagsInput(raw: string | readonly string[], limits: GalleryLimits = DEFAULT_GALLERY_LIMITS): readonly string[] {
  const list = typeof raw === 'string'
    ? raw.split(',').map((entry) => entry.trim()).filter(Boolean)
    : raw
  if (list.length > limits.maxTags) {
    throw new GalleryError('validation', `Use at most ${limits.maxTags} tags.`)
  }
  const seen = new Set<string>()
  const result: string[] = []
  for (const rawTag of list) {
    const tag = assertSafeText(rawTag, 'Tag', { max: limits.maxTagLength }).toLowerCase()
    if (!TAG_RE.test(tag)) {
      throw new GalleryError('validation', `Tag "${tag}" may only use lowercase letters, digits, and hyphens.`)
    }
    if (!seen.has(tag)) {
      seen.add(tag)
      result.push(tag)
    }
  }
  return result
}

export function validateGalleryPayload(
  kind: GalleryKind,
  payload: unknown,
  limits: GalleryLimits = DEFAULT_GALLERY_LIMITS,
): { readonly payload: GalleryPayload; readonly payloadBytes: number; readonly canonicalJson: string } {
  const maxBytes = kind === 'map' ? limits.maxMapPayloadBytes : limits.maxTraitPayloadBytes
  try {
    assertBoundedJsonValue(payload, maxBytes, kind === 'map' ? 'Map payload' : 'Trait payload')
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Payload exceeds limits.'
    const tooLarge = /exceeds|too large|too many|too deep/i.test(message)
    throw new GalleryError(tooLarge ? 'too-large' : 'validation', message, { cause: error })
  }

  let parsed: Configuration | TraitDefinition
  try {
    parsed = kind === 'map' ? parseConfiguration(payload) : TraitDefinitionSchema.parse(payload)
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new GalleryError('validation', formatZodIssue(error, kind === 'map' ? 'Map' : 'Trait'), { cause: error })
    }
    throw new GalleryError(
      'validation',
      error instanceof Error ? error.message : 'Payload validation failed.',
      { cause: error },
    )
  }

  const canonicalJson = JSON.stringify(parsed)
  const payloadBytes = utf8ByteLength(canonicalJson)
  if (payloadBytes > maxBytes) {
    throw new GalleryError('too-large', `${kind === 'map' ? 'Map' : 'Trait'} payload exceeds the ${maxBytes}-byte limit.`)
  }
  return { payload: parsed, payloadBytes, canonicalJson }
}

/**
 * Parse raw user-pasted JSON text into a validated map or trait payload.
 * Accepts either a raw Traitverse object or a `traitverse-share` envelope.
 */
export function parseGalleryPayloadJsonText(
  kind: GalleryKind,
  text: string,
  limits: GalleryLimits = DEFAULT_GALLERY_LIMITS,
): { readonly payload: GalleryPayload; readonly payloadBytes: number; readonly canonicalJson: string } {
  const maxBytes = (kind === 'map' ? limits.maxMapPayloadBytes : limits.maxTraitPayloadBytes) + 4 * 1024
  let parsed: unknown
  try {
    parsed = parseJsonText(text, maxBytes, kind === 'map' ? 'Map JSON' : 'Trait JSON')
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid JSON.'
    const tooLarge = /exceeds|too large/i.test(message)
    throw new GalleryError(tooLarge ? 'too-large' : 'validation', message, { cause: error })
  }
  let candidate: unknown = parsed
  if (isRecord(parsed) && parsed.format === 'traitverse-share') {
    const expectedShareKind = kind === 'map' ? 'configuration' : 'template'
    if (parsed.kind === 'configuration' && kind === 'map' && 'data' in parsed) {
      candidate = parsed.data
    } else if (parsed.kind !== expectedShareKind) {
      throw new GalleryError(
        'validation',
        `Expected a ${kind === 'map' ? 'configuration' : 'trait'} JSON payload, not "${String(parsed.kind)}".`,
      )
    } else if ('data' in parsed) {
      candidate = parsed.data
    }
  }
  return validateGalleryPayload(kind, candidate, limits)
}

export interface ValidatedPublishInput {
  readonly kind: GalleryKind
  readonly title: string
  readonly summary: string
  readonly tags: readonly string[]
  readonly attribution: {
    readonly authorName: string
    readonly license: GalleryLicense
    readonly note?: string | undefined
    readonly sourceItemId?: string | undefined
  }
  readonly payload: GalleryPayload
  readonly payloadBytes: number
  readonly canonicalJson: string
  readonly explicitConsent: true
}

export function validatePublishInput(
  request: PublishItemRequest,
  limits: GalleryLimits = DEFAULT_GALLERY_LIMITS,
): ValidatedPublishInput {
  if (request.explicitConsent !== true) {
    throw new GalleryError(
      'validation',
      'Confirm explicit sharing permission before publishing to the gallery.',
    )
  }
  if (!(GALLERY_KINDS as readonly string[]).includes(request.kind)) {
    throw new GalleryError('validation', 'Item kind must be "map" or "trait".')
  }
  const title = assertSafeText(request.title, 'Title', { max: limits.maxTitleLength })
  const summary = assertSafeText(request.summary, 'Summary', {
    max: limits.maxSummaryLength,
    multiline: true,
    allowEmpty: true,
  })
  const tags = parseTagsInput(request.tags, limits)
  const authorName = assertSafeText(request.attribution.authorName, 'Author name', {
    max: limits.maxAuthorNameLength,
  })
  if (!(GALLERY_LICENSES as readonly string[]).includes(request.attribution.license)) {
    throw new GalleryError('validation', `License must be one of: ${GALLERY_LICENSES.join(', ')}.`)
  }
  const note = request.attribution.note !== undefined && request.attribution.note.trim().length > 0
    ? assertSafeText(request.attribution.note, 'Attribution note', {
      max: limits.maxAttributionNoteLength,
      multiline: true,
    })
    : undefined
  const sourceItemId = request.attribution.sourceItemId !== undefined && request.attribution.sourceItemId.trim().length > 0
    ? assertGalleryItemId(request.attribution.sourceItemId.trim())
    : undefined

  const { payload, payloadBytes, canonicalJson } = validateGalleryPayload(request.kind, request.payload, limits)
  const envelopeCheck = JSON.stringify({
    kind: request.kind,
    title,
    summary,
    tags,
    attribution: {
      authorName,
      license: request.attribution.license,
      ...(note ? { note } : {}),
      ...(sourceItemId ? { sourceItemId } : {}),
    },
    payload,
    explicitConsent: true,
  })
  if (utf8ByteLength(envelopeCheck) > limits.maxPublishRequestBytes) {
    throw new GalleryError(
      'too-large',
      `Publish request exceeds the ${limits.maxPublishRequestBytes}-byte limit.`,
    )
  }

  return {
    kind: request.kind,
    title,
    summary,
    tags,
    attribution: {
      authorName,
      license: request.attribution.license,
      ...(note ? { note } : {}),
      ...(sourceItemId ? { sourceItemId } : {}),
    },
    payload,
    payloadBytes,
    canonicalJson,
    explicitConsent: true,
  }
}

export function validateReportInput(
  request: CreateReportRequest,
  limits: GalleryLimits = DEFAULT_GALLERY_LIMITS,
): { readonly reason: GalleryReportReason; readonly details: string } {
  if (!(REPORT_REASONS as readonly string[]).includes(request.reason)) {
    throw new GalleryError('validation', `Report reason must be one of: ${REPORT_REASONS.join(', ')}.`)
  }
  const details = request.details === undefined
    ? ''
    : assertSafeText(request.details, 'Report details', {
      max: limits.maxReportDetailsLength,
      multiline: true,
      allowEmpty: true,
    })
  return { reason: request.reason, details }
}

export function validateModerationInput(
  request: ModerateItemRequest,
  limits: GalleryLimits = DEFAULT_GALLERY_LIMITS,
): { readonly action: ModerationAction; readonly note: string } {
  if (!(MODERATION_ACTIONS as readonly string[]).includes(request.action)) {
    throw new GalleryError('validation', `Moderation action must be one of: ${MODERATION_ACTIONS.join(', ')}.`)
  }
  const note = request.note === undefined
    ? ''
    : assertSafeText(request.note, 'Moderation note', {
      max: limits.maxModerationNoteLength,
      multiline: true,
      allowEmpty: true,
    })
  return { action: request.action, note }
}

export function validateResolveReportInput(
  request: ResolveReportRequest,
  limits: GalleryLimits = DEFAULT_GALLERY_LIMITS,
): {
  readonly resolution: 'dismissed' | 'actioned'
  readonly itemAction?: ModerationAction | undefined
  readonly note: string
} {
  if (request.resolution !== 'dismissed' && request.resolution !== 'actioned') {
    throw new GalleryError('validation', 'Resolution must be "dismissed" or "actioned".')
  }
  if (request.itemAction !== undefined && !(MODERATION_ACTIONS as readonly string[]).includes(request.itemAction)) {
    throw new GalleryError('validation', 'Invalid item moderation action.')
  }
  const note = request.note === undefined
    ? ''
    : assertSafeText(request.note, 'Resolution note', {
      max: limits.maxModerationNoteLength,
      multiline: true,
      allowEmpty: true,
    })
  return {
    resolution: request.resolution,
    ...(request.itemAction !== undefined ? { itemAction: request.itemAction } : {}),
    note,
  }
}

/**
 * Compute SHA-256 hex digest using Web Crypto when available, with a deterministic
 * pure-JS fallback hash (labeled consistently as 64 hex chars) for restricted environments.
 */
export async function computeContentHash(canonicalJson: string): Promise<string> {
  if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.subtle) {
    const encoded = new TextEncoder().encode(canonicalJson)
    const digest = await globalThis.crypto.subtle.digest('SHA-256', encoded)
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
  }
  // Fallback non-cryptographic fingerprint formatted as 64 hex chars when SubtleCrypto is absent.
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  let h3 = 0x85ebca6b
  let h4 = 0xc2b2ae35
  for (let i = 0; i < canonicalJson.length; i++) {
    const ch = canonicalJson.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 0x01000193)
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b)
    h3 = Math.imul(h3 ^ (ch * 31), 0xc2b2ae35)
    h4 = Math.imul(h4 ^ (ch + 17), 0x27d4eb2f)
  }
  const part = (n: number) => (n >>> 0).toString(16).padStart(8, '0')
  return `${part(h1)}${part(h2)}${part(h3)}${part(h4)}${part(h1 ^ h3)}${part(h2 ^ h4)}${part(h1 + h2)}${part(h3 + h4)}`
}
