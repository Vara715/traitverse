import { z } from 'zod'
import {
  checkReplayCompatibility,
} from '@traitverse/core/replay/index'
import type { ReplayCompatibility } from '@traitverse/core/replay/index'
import {
  CONFIG_VERSION,
  CharacterTemplateSchema,
  LIMITS,
  REPLAY_VERSION,
  parseConfiguration,
  parseReplay,
} from '@traitverse/schema/index'
import type {
  CharacterTemplate,
  Configuration,
  Replay,
} from '@traitverse/schema/index'
import { SharingError, toSharingErrorInfo } from './errors'
import { assertBoundedJsonValue, isRecord, parseJsonText, utf8ByteLength } from './json'

export const SHARE_FORMAT = 'traitverse-share'
export const SHARE_VERSION = 1
export const SHARE_ENVELOPE_OVERHEAD_BYTES = 4 * 1024
export const MAX_CONFIGURATION_IMPORT_BYTES = LIMITS.configBytes + SHARE_ENVELOPE_OVERHEAD_BYTES
export const MAX_REPLAY_IMPORT_BYTES = LIMITS.replayBytes + SHARE_ENVELOPE_OVERHEAD_BYTES
export const MAX_TEMPLATE_IMPORT_BYTES = LIMITS.configBytes + SHARE_ENVELOPE_OVERHEAD_BYTES

export type ShareKind = 'configuration' | 'replay' | 'template'

export interface ShareEnvelope<T = unknown> {
  readonly format: typeof SHARE_FORMAT
  readonly shareVersion: typeof SHARE_VERSION
  readonly kind: ShareKind
  readonly exportedAt: string
  readonly data: T
}

export interface ImportedShare<T> {
  readonly data: T
  readonly exportedAt: string | null
  readonly byteLength: number
  readonly shareVersion: number
}

export interface InspectedReplayImport {
  readonly compatibility: ReplayCompatibility
  readonly replay: Replay | null
  readonly raw: unknown
  readonly exportedAt: string | null
  readonly byteLength: number
  readonly shareVersion: number
}

function formatZodError(error: z.ZodError, label: string): SharingError {
  const issue = error.issues[0]
  const path = issue?.path.length ? `${issue.path.join('.')}: ` : ''
  const message = issue?.message ?? 'Invalid data'
  const tooLarge = /exceeds .*bytes|Too many JSON|nesting is too deep|Array exceeds/i.test(message)
  return new SharingError(
    tooLarge ? 'too-large' : 'validation',
    `${label} is invalid. ${path}${message}`,
  )
}

function createEnvelope<T>(kind: ShareKind, data: T, exportedAt: string): ShareEnvelope<T> {
  return {
    format: SHARE_FORMAT,
    shareVersion: SHARE_VERSION,
    kind,
    exportedAt,
    data,
  }
}

function stringifyEnvelope<T>(envelope: ShareEnvelope<T>, limit: number, label: string): string {
  let text: string
  try {
    text = JSON.stringify(envelope)
  } catch (error) {
    throw new SharingError('validation', `${label} cannot be exported as JSON.`, { cause: error })
  }
  if (utf8ByteLength(text) > limit) {
    throw new SharingError(
      'too-large',
      `${label} is too large to export (${limit}-byte limit). Reduce its size first.`,
    )
  }
  return text
}

function unwrapEnvelope(value: unknown, kind: ShareKind, label: string): ImportedShare<unknown> {
  if (!isRecord(value)) {
    throw new SharingError('validation', `${label} must be a JSON object.`)
  }
  if (value.format !== SHARE_FORMAT) {
    if ('format' in value || 'shareVersion' in value || 'data' in value) {
      throw new SharingError('malformed', `${label} has an invalid share format.`)
    }
    return { data: value, exportedAt: null, byteLength: 0, shareVersion: SHARE_VERSION }
  }
  if (typeof value.shareVersion !== 'number' || !Number.isInteger(value.shareVersion)) {
    throw new SharingError('malformed', `${label} has no valid share version.`)
  }
  if (value.shareVersion !== SHARE_VERSION) {
    throw new SharingError(
      'incompatible',
      `${label} uses share version ${value.shareVersion}, but this build supports version ${SHARE_VERSION}. Update Traitverse before importing it.`,
      { recoverable: false },
    )
  }
  if (value.kind !== kind) {
    throw new SharingError(
      'incompatible',
      `Expected a ${kind} share, but received ${typeof value.kind === 'string' ? value.kind : 'an unknown kind'}.`,
    )
  }
  if (!('data' in value)) {
    throw new SharingError('malformed', `${label} is missing its data payload.`)
  }
  const allowed = ['format', 'kind', 'shareVersion', 'exportedAt', 'data']
  if (Object.keys(value).some(key => !allowed.includes(key))) {
    throw new SharingError('malformed', `${label} contains unexpected envelope fields.`)
  }
  if ('exportedAt' in value && !z.string().datetime({ offset: true }).safeParse(value.exportedAt).success) {
    throw new SharingError('malformed', `${label} has an invalid export timestamp.`)
  }
  const exportedAt = typeof value.exportedAt === 'string' ? value.exportedAt : null
  return { data: value.data, exportedAt, byteLength: 0, shareVersion: value.shareVersion }
}

function decodeBoundedInput(
  input: unknown,
  maxBytes: number,
  label: string,
): { readonly value: unknown; readonly byteLength: number } {
  if (typeof input === 'string') {
    const value = parseJsonText(input, maxBytes, label)
    assertBoundedJsonValue(value, maxBytes, label)
    return { value, byteLength: utf8ByteLength(input) }
  }
  if (input instanceof Uint8Array) {
    if (input.byteLength > maxBytes) {
      throw new SharingError('too-large', `${label} exceeds the ${maxBytes}-byte import limit.`)
    }
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(input)
      const value = parseJsonText(text, maxBytes, label)
      assertBoundedJsonValue(value, maxBytes, label)
      return { value, byteLength: input.byteLength }
    } catch (error) {
      if (error instanceof SharingError) throw error
      throw new SharingError('malformed', `${label} is not valid UTF-8 JSON.`, { cause: error })
    }
  }
  assertBoundedJsonValue(input, maxBytes, label)
  return { value: input, byteLength: utf8ByteLength(JSON.stringify(input)) }
}

function parseShareInput<T>(
  input: unknown,
  kind: ShareKind,
  maxBytes: number,
  label: string,
  validate: (value: unknown) => T,
): ImportedShare<T> {
  const { value, byteLength } = decodeBoundedInput(input, maxBytes, label)
  try {
    const unwrapped = unwrapEnvelope(value, kind, label)
    if (!isRecord(unwrapped.data)) throw new SharingError('validation', `${label} payload must be an object.`)
    assertBoundedJsonValue(unwrapped.data, maxBytes - SHARE_ENVELOPE_OVERHEAD_BYTES, label)
    const data = validate(unwrapped.data)
    return {
      data,
      exportedAt: unwrapped.exportedAt,
      byteLength,
      shareVersion: unwrapped.shareVersion,
    }
  } catch (error) {
    if (error instanceof SharingError) throw error
    if (error instanceof z.ZodError) throw formatZodError(error, label)
    const info = toSharingErrorInfo(error)
    throw new SharingError(info.code, info.message, { cause: error, recoverable: info.recoverable })
  }
}

export function exportConfiguration(config: Configuration | unknown, now = new Date()): string {
  let parsed: Configuration
  try {
    parsed = parseConfiguration(config)
  } catch (error) {
    if (error instanceof z.ZodError) throw formatZodError(error, 'Configuration')
    throw error
  }
  const envelope = createEnvelope('configuration', parsed, now.toISOString())
  return stringifyEnvelope(envelope, MAX_CONFIGURATION_IMPORT_BYTES, 'Configuration export')
}

export function exportConfigurationJson(config: Configuration | unknown): string {
  return exportConfiguration(config)
}

export function importConfigurationShare(input: unknown): ImportedShare<Configuration> {
  return parseShareInput(
    input,
    'configuration',
    MAX_CONFIGURATION_IMPORT_BYTES,
    'Configuration import',
    value => {
      if (isRecord(value) && typeof value.configVersion === 'number' && value.configVersion !== CONFIG_VERSION) {
        throw new SharingError(
          'incompatible',
          `Configuration uses version ${value.configVersion}, but this build supports version ${CONFIG_VERSION}.`,
          { recoverable: false },
        )
      }
      return parseConfiguration(value)
    },
  )
}

export function importConfiguration(input: unknown): Configuration {
  return importConfigurationShare(input).data
}

export function importConfigurationJson(input: unknown): Configuration {
  return importConfiguration(input)
}

export function decodeConfigurationShare(input: unknown): Configuration {
  return importConfiguration(input)
}

export function exportReplay(replay: Replay | unknown, now = new Date()): string {
  let parsed: Replay
  try {
    parsed = parseReplay(replay)
  } catch (error) {
    if (error instanceof z.ZodError) throw formatZodError(error, 'Replay')
    throw error
  }
  const envelope = createEnvelope('replay', parsed, now.toISOString())
  return stringifyEnvelope(envelope, MAX_REPLAY_IMPORT_BYTES, 'Replay export')
}

export function exportReplayJson(replay: Replay | unknown): string {
  return exportReplay(replay)
}

/**
 * Export a raw replay record (including snapshot-only records from older engines)
 * inside a bounded share envelope without requiring current engine compatibility.
 */
export function exportRawReplayEnvelope(rawReplay: unknown, now = new Date()): string {
  assertBoundedJsonValue(rawReplay, LIMITS.replayBytes, 'Replay export')
  if (!isRecord(rawReplay) || rawReplay.kind !== 'replay') {
    throw new SharingError('validation', 'Replay export must be a replay record.')
  }
  const envelope = createEnvelope('replay', rawReplay, now.toISOString())
  return stringifyEnvelope(envelope, MAX_REPLAY_IMPORT_BYTES, 'Replay export')
}

/**
 * Inspect a bounded replay import and classify engine/config compatibility so
 * callers can offer snapshot-only fallback playback for incompatible engines.
 */
export function inspectReplayImport(input: unknown): InspectedReplayImport {
  const { value, byteLength } = decodeBoundedInput(input, MAX_REPLAY_IMPORT_BYTES, 'Replay import')
  const unwrapped = unwrapEnvelope(value, 'replay', 'Replay import')
  return {
    ...validateReplayPayload(unwrapped.data),
    raw: unwrapped.data,
    exportedAt: unwrapped.exportedAt,
    byteLength,
    shareVersion: unwrapped.shareVersion,
  }
}

/** Compatibility checks alone do not validate the recording or its commands. */
export function validateReplayPayload(input: unknown): Pick<InspectedReplayImport, 'compatibility' | 'replay'> {
  assertBoundedJsonValue(input, LIMITS.replayBytes, 'Replay')
  if (!isRecord(input) || input.kind !== 'replay' || !Number.isSafeInteger(input.replayVersion)) {
    throw new SharingError('validation', 'Expected a versioned Traitverse replay object.')
  }
  const compatibility = checkReplayCompatibility(input)
  if (compatibility.replayVersion === REPLAY_VERSION &&
      (!compatibility.engineVersion || compatibility.configVersion === null || !compatibility.runId ||
       compatibility.throughTick === null || !Array.isArray(input.commands) || !Array.isArray(input.checkpoints))) {
    throw new SharingError('validation', 'The replay is missing required recording data.')
  }
  if (compatibility.status !== 'compatible') return { compatibility, replay: null }
  try {
    return { compatibility, replay: parseReplay(input) }
  } catch (error) {
    if (error instanceof z.ZodError) throw formatZodError(error, 'Replay')
    throw new SharingError('validation', 'Replay failed validation.', { cause: error })
  }
}

export function importReplayShare(input: unknown): ImportedShare<Replay> {
  return parseShareInput(
    input,
    'replay',
    MAX_REPLAY_IMPORT_BYTES,
    'Replay import',
    value => {
      const compatibility = checkReplayCompatibility(value)
      if (isRecord(value) && value.kind === 'replay' && compatibility.status !== 'compatible') {
        throw new SharingError('incompatible', compatibility.reason, { recoverable: false })
      }
      return parseReplay(value)
    },
  )
}

export function importReplay(input: unknown): Replay {
  return importReplayShare(input).data
}

export function importReplayJson(input: unknown): Replay {
  return importReplay(input)
}

export function exportTemplate(template: CharacterTemplate | unknown, now = new Date()): string {
  let parsed: CharacterTemplate
  try {
    parsed = CharacterTemplateSchema.parse(template)
  } catch (error) {
    if (error instanceof z.ZodError) throw formatZodError(error, 'Template')
    throw error
  }
  const envelope = createEnvelope('template', parsed, now.toISOString())
  return stringifyEnvelope(envelope, MAX_TEMPLATE_IMPORT_BYTES, 'Template export')
}

export function exportTemplateJson(template: CharacterTemplate | unknown): string {
  return exportTemplate(template)
}

export function importTemplateShare(input: unknown): ImportedShare<CharacterTemplate> {
  return parseShareInput(
    input,
    'template',
    MAX_TEMPLATE_IMPORT_BYTES,
    'Template import',
    value => CharacterTemplateSchema.parse(value),
  )
}

export function importTemplate(input: unknown): CharacterTemplate {
  return importTemplateShare(input).data
}

export { parseJsonText }
