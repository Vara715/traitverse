import { z } from 'zod'
import {
  CONFIG_VERSION,
  LIMITS,
  parseConfiguration,
  type Configuration,
} from '@traitverse/schema/index'
import { MAX_BASE_URL_LENGTH, MAX_SCENARIO_FRAGMENT_LENGTH } from './limits'
import { SharingError } from './errors'
import { isRecord, parseJsonText } from './json'

export const SCENARIO_FRAGMENT_KEY = 'scenario'
export const SCENARIO_FRAGMENT_VERSION = 1
export const SCENARIO_FRAGMENT_PREFIX = `${SCENARIO_FRAGMENT_KEY}=v${SCENARIO_FRAGMENT_VERSION}.`
export { MAX_SCENARIO_FRAGMENT_LENGTH }
export const MAX_SHARE_FRAGMENT_LENGTH = MAX_SCENARIO_FRAGMENT_LENGTH
export const MAX_COMPRESSED_SCENARIO_BYTES = LIMITS.configBytes + 1024
export const MAX_DECODED_SCENARIO_BYTES = LIMITS.configBytes
const STREAM_WRITE_CHUNK_BYTES = 32 * 1024

const BASE64URL_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
const BASE64URL_LOOKUP = (() => {
  const table = new Int16Array(128)
  table.fill(-1)
  for (let i = 0; i < BASE64URL_ALPHABET.length; i += 1) {
    table[BASE64URL_ALPHABET.charCodeAt(i)] = i
  }
  return table
})()

export function bytesToBase64Url(bytes: Uint8Array): string {
  let output = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!
    const b = i + 1 < bytes.length ? bytes[i + 1]! : 0
    const c = i + 2 < bytes.length ? bytes[i + 2]! : 0
    output += BASE64URL_ALPHABET[a >> 2]
    output += BASE64URL_ALPHABET[((a & 0x03) << 4) | (b >> 4)]
    if (i + 1 < bytes.length) output += BASE64URL_ALPHABET[((b & 0x0f) << 2) | (c >> 6)]
    if (i + 2 < bytes.length) output += BASE64URL_ALPHABET[c & 0x3f]
  }
  return output
}

export function base64UrlToBytes(text: string, maxBytes?: number): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(text) || text.length % 4 === 1) {
    throw new SharingError('malformed', 'The shared scenario link contains invalid encoded data.')
  }
  const estimated = Math.floor((text.length * 3) / 4)
  if (maxBytes !== undefined && estimated > maxBytes) {
    throw new SharingError(
      'too-large',
      `The compressed scenario data exceeds the ${maxBytes}-byte limit.`,
    )
  }
  const values = (index: number): number => {
    const code = text.charCodeAt(index)
    const value = code < 128 ? BASE64URL_LOOKUP[code]! : -1
    if (value < 0) {
      throw new SharingError('malformed', 'The shared scenario link contains invalid encoded data.')
    }
    return value
  }
  const output = new Uint8Array(estimated)
  let offset = 0
  for (let i = 0; i < text.length; i += 4) {
    const a = values(i)
    const b = values(i + 1)
    const hasC = i + 2 < text.length
    const hasD = i + 3 < text.length
    const c = hasC ? values(i + 2) : 0
    const d = hasD ? values(i + 3) : 0
    if (!hasC && (b & 0x0f) !== 0) {
      throw new SharingError('malformed', 'The shared scenario link contains invalid encoded data.')
    }
    if (!hasD && (c & 0x03) !== 0) {
      throw new SharingError('malformed', 'The shared scenario link contains invalid encoded data.')
    }
    output[offset++] = (a << 2) | (b >> 4)
    if (hasC) output[offset++] = ((b & 0x0f) << 4) | (c >> 2)
    if (hasD) output[offset++] = ((c & 0x03) << 6) | d
  }
  if (offset !== output.length) return output.slice(0, offset)
  return output
}

type StreamConstructor = new (format: string) => {
  readonly writable: WritableStream<Uint8Array>
  readonly readable: ReadableStream<Uint8Array>
}

function streamConstructor(mode: 'compress' | 'decompress'): StreamConstructor {
  const constructor = mode === 'compress'
    ? (globalThis as { CompressionStream?: unknown }).CompressionStream
    : (globalThis as { DecompressionStream?: unknown }).DecompressionStream
  if (typeof constructor !== 'function') {
    throw new SharingError(
      'unsupported',
      'This browser cannot compress or decompress scenario links. Import the JSON configuration instead.',
    )
  }
  return constructor as StreamConstructor
}

async function runByteStream(
  input: Uint8Array,
  mode: 'compress' | 'decompress',
  maxOutput: number,
): Promise<Uint8Array> {
  const Constructor = streamConstructor(mode)
  let stream: InstanceType<StreamConstructor>
  try {
    stream = new Constructor('deflate-raw')
  } catch (error) {
    throw new SharingError(
      'unsupported',
      'This browser does not support raw deflate scenario links. Import the JSON configuration instead.',
      { cause: error },
    )
  }
  const writer = stream.writable.getWriter()
  const reader = stream.readable.getReader()
  let overflowed = false

  const readPromise = (async (): Promise<Uint8Array> => {
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      for (;;) {
        const chunk = await reader.read()
        if (chunk.done) break
        if (!chunk.value || chunk.value.byteLength === 0) continue
        total += chunk.value.byteLength
        if (total > maxOutput) {
          overflowed = true
          await reader.cancel().catch(() => undefined)
          if (mode === 'decompress') {
            throw new SharingError(
              'too-large',
              `The scenario link expands beyond the ${MAX_DECODED_SCENARIO_BYTES}-byte scenario limit and was not opened.`,
            )
          }
          throw new SharingError(
            'too-large',
            `Compressed scenario data exceeds the ${maxOutput}-byte limit.`,
          )
        }
        chunks.push(chunk.value)
      }
    } finally {
      reader.releaseLock()
    }
    const output = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      output.set(chunk, offset)
      offset += chunk.byteLength
    }
    return output
  })()

  const writePromise = (async (): Promise<void> => {
    try {
      for (let offset = 0; offset < input.byteLength; offset += STREAM_WRITE_CHUNK_BYTES) {
        if (overflowed) break
        const slice = input.subarray(offset, Math.min(offset + STREAM_WRITE_CHUNK_BYTES, input.byteLength))
        await writer.write(slice)
      }
      if (!overflowed) {
        await writer.close()
      } else {
        await writer.abort().catch(() => undefined)
      }
    } catch (error) {
      if (overflowed) return
      try {
        await writer.abort(error)
      } catch {
        // The stream is already closed or errored.
      }
      throw error
    } finally {
      writer.releaseLock()
    }
  })()

  const [readResult, writeResult] = await Promise.allSettled([readPromise, writePromise])
  if (readResult.status === 'fulfilled') {
    if (writeResult.status === 'rejected') {
      const reason = writeResult.reason
      if (reason instanceof SharingError) throw reason
      throw new SharingError(
        'malformed',
        mode === 'compress'
          ? 'Could not compress the scenario for sharing.'
          : 'The scenario link could not be decompressed.',
        { cause: reason },
      )
    }
    return readResult.value
  }
  const error = readResult.reason
  if (error instanceof SharingError) throw error
  if (writeResult.status === 'rejected' && writeResult.reason instanceof SharingError) {
    throw writeResult.reason
  }
  throw new SharingError(
    'malformed',
    mode === 'compress'
      ? 'Could not compress the scenario for sharing.'
      : 'The scenario link is truncated, corrupted, or was not created by Traitverse.',
    { cause: error },
  )
}

export async function encodeScenarioFragment(
  config: Configuration | unknown,
): Promise<string> {
  let parsed: Configuration
  try {
    parsed = parseConfiguration(config)
  } catch (error) {
    if (error instanceof z.ZodError) {
      const issue = error.issues[0]
      throw new SharingError(
        'validation',
        `Scenario cannot be shared: ${issue ? `${issue.path.join('.') || 'configuration'}: ${issue.message}` : 'invalid configuration'}`,
        { cause: error },
      )
    }
    throw error
  }
  let json: string
  try {
    json = JSON.stringify(parsed)
  } catch (error) {
    throw new SharingError('validation', 'Scenario cannot be serialized for sharing.', { cause: error })
  }
  const encoded = new TextEncoder().encode(json)
  if (encoded.byteLength > LIMITS.configBytes) {
    throw new SharingError(
      'too-large',
      `Scenario data exceeds the ${LIMITS.configBytes}-byte sharing limit. Remove some scenario content and try again.`,
    )
  }
  const compressed = await runByteStream(encoded, 'compress', MAX_COMPRESSED_SCENARIO_BYTES)
  const payload = bytesToBase64Url(compressed)
  const fragment = `${SCENARIO_FRAGMENT_PREFIX}${payload}`
  if (fragment.length > MAX_SCENARIO_FRAGMENT_LENGTH) {
    throw new SharingError(
      'too-large',
      `The compressed scenario link would be ${fragment.length} characters, above the ${MAX_SCENARIO_FRAGMENT_LENGTH}-character URL limit. Export the configuration as JSON instead.`,
    )
  }
  return fragment
}

export async function createScenarioShareUrl(
  config: Configuration | unknown,
  baseUrl?: string | URL,
): Promise<string> {
  const fragment = await encodeScenarioFragment(config)
  let base: string | null = null
  if (baseUrl !== undefined) base = typeof baseUrl === 'string' ? baseUrl : baseUrl.toString()
  else if (typeof location !== 'undefined' && typeof location.href === 'string' && location.href) base = location.href
  if (!base) return `#${fragment}`
  let url: URL
  try {
    url = new URL(base)
  } catch (error) {
    throw new SharingError('validation', 'A valid base URL is required to create a share link.', { cause: error })
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new SharingError('validation', 'Use an HTTP or HTTPS share address without credentials.')
  }
  url.hash = ''
  if (url.href.length > MAX_BASE_URL_LENGTH) throw new SharingError('too-large', 'The base share address is too long.')
  url.hash = fragment
  return url.toString()
}

function extractScenarioPayload(input: string): string {
  let fragment = input
  const hashIndex = input.indexOf('#')
  if (hashIndex > MAX_BASE_URL_LENGTH) throw new SharingError('too-large', 'The base share address is too long.')
  if (hashIndex >= 0) fragment = input.slice(hashIndex + 1)
  if (fragment.length > MAX_SCENARIO_FRAGMENT_LENGTH) {
    throw new SharingError(
      'too-large',
      `The scenario link is ${fragment.length} characters, above the ${MAX_SCENARIO_FRAGMENT_LENGTH}-character limit.`,
    )
  }
  const parts = fragment.split('&')
  if (parts.filter(part => part.startsWith('scenario=')).length > 1) {
    throw new SharingError('malformed', 'The link contains multiple shared scenarios.')
  }
  for (const part of parts) {
    const equals = part.indexOf('=')
    if (equals < 0) continue
    const key = part.slice(0, equals)
    if (key !== SCENARIO_FRAGMENT_KEY) continue
    try {
      return decodeURIComponent(part.slice(equals + 1))
    } catch (error) {
      throw new SharingError('malformed', 'The scenario link contains invalid URL encoding.', { cause: error })
    }
  }
  throw new SharingError(
    'malformed',
    'No shared scenario was found in this link. Ask for a complete Traitverse share link.',
  )
}

export async function parseScenarioFragment(input: string): Promise<Configuration> {
  if (typeof input !== 'string' || input.length === 0) {
    throw new SharingError('malformed', 'A scenario share link is required.')
  }
  const payloadWithVersion = extractScenarioPayload(input)
  const versionMatch = /^v(\d+)\.(.*)$/.exec(payloadWithVersion)
  if (!versionMatch) {
    throw new SharingError(
      'malformed',
      'The scenario share link is missing its format version and cannot be opened.',
    )
  }
  const version = Number(versionMatch[1])
  if (version !== SCENARIO_FRAGMENT_VERSION) {
    throw new SharingError(
      'incompatible',
      `This scenario link uses share version ${version}, but this build supports version ${SCENARIO_FRAGMENT_VERSION}. Update Traitverse to open it.`,
      { recoverable: false },
    )
  }
  if (versionMatch[1] !== String(SCENARIO_FRAGMENT_VERSION)) {
    throw new SharingError(
      'malformed',
      'The scenario share link uses a non-canonical format version.',
    )
  }
  const payload = versionMatch[2] ?? ''
  if (!payload) {
    throw new SharingError('malformed', 'The scenario share link has no scenario data.')
  }
  const compressed = base64UrlToBytes(payload, MAX_COMPRESSED_SCENARIO_BYTES)
  const decompressed = await runByteStream(compressed, 'decompress', MAX_DECODED_SCENARIO_BYTES)
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(decompressed)
  } catch (error) {
    throw new SharingError('malformed', 'The scenario link does not contain valid UTF-8 JSON.', { cause: error })
  }
  const value = parseJsonText(text, MAX_DECODED_SCENARIO_BYTES, 'Scenario link')
  if (!isRecord(value)) throw new SharingError('validation', 'The shared scenario must be a JSON object.')
  if (typeof value.configVersion === 'number' && value.configVersion !== CONFIG_VERSION) {
    throw new SharingError(
      'incompatible',
      `This scenario link uses configuration version ${value.configVersion}, but this build supports version ${CONFIG_VERSION}.`,
      { recoverable: false },
    )
  }
  try {
    return parseConfiguration(value)
  } catch (error) {
    if (error instanceof z.ZodError) {
      const issue = error.issues[0]
      throw new SharingError(
        'validation',
        `The shared scenario is invalid: ${issue ? `${issue.path.join('.') || 'configuration'}: ${issue.message}` : 'validation failed'}`,
        { cause: error },
      )
    }
    throw error
  }
}

export async function decodeScenarioFragment(input: string): Promise<Configuration> {
  return parseScenarioFragment(input)
}

export async function importScenarioShare(input: string): Promise<Configuration> {
  return parseScenarioFragment(input)
}

export async function importScenarioFragment(input: string): Promise<Configuration> {
  return parseScenarioFragment(input)
}

export async function importScenarioFromUrl(input: string): Promise<Configuration> {
  return parseScenarioFragment(input)
}
