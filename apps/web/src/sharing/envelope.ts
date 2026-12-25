import { z } from 'zod'
import {
  checkReplayCompatibility,
} from '@traitverse/core/replay/index'
import type { ReplayCompatibility } from '@traitverse/core/replay/index'
import {
  CONFIG_VERSION,
  CharacterTemplateSchema,
  LIMITS,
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
  const exportedAt = typeof value.exportedAt === 'string' ? value.exportedAt : null
  return { data: value.data, exportedAt, byteLength: 0, shareVersion: value.shareVersion }
}

function decodeBoundedInput(
  input: unknown,
  maxBytes: number,
  label: string,
): { readonly value: unknown; readonly byteLength: number } {
  if (typeof input === 'string') {
    const byteLength = utf8ByteLength(input)
    return { value: parseJsonText(input, maxBytes, label), byteLength }
  }
  if (input instanceof Uint8Array) {
    if (input.byteLength > maxBytes) {
      throw new SharingError('too-large', `${label} exceeds the ${maxBytes}-byte import limit.`)
    }
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(input)
      return { value: parseJsonText(text, maxBytes, label), byteLength: input.byteLength }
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
  assertBoundedJsonValue(unwrapped.data, LIMITS.replayBytes, 'Replay import')
  const compatibility = checkReplayCompatibility(unwrapped.data)
  if (compatibility.status === 'compatible') {
    try {
      const replay = parseReplay(unwrapped.data)
      return {
        compatibility,
        replay,
        raw: unwrapped.data,
        exportedAt: unwrapped.exportedAt,
        byteLength,
        shareVersion: unwrapped.shareVersion,
      }
    } catch (error) {
      if (error instanceof z.ZodError) throw formatZodError(error, 'Replay import')
      const info = toSharingErrorInfo(error)
      throw new SharingError(info.code, info.message, { cause: error, recoverable: info.recoverable })
    }
  }
  return {
    compatibility,
    replay: null,
    raw: unwrapped.data,
    exportedAt: unwrapped.exportedAt,
    byteLength,
    shareVersion: unwrapped.shareVersion,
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
