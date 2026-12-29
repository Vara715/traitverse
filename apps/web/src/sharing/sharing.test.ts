import { describe, expect, it } from 'vitest'
import { recordReplay } from '@traitverse/core/replay/index'
import { ENGINE_VERSION, LIMITS, REPLAY_VERSION } from '@traitverse/schema/index'
import { OBSTACLE_COURSE_CONFIGURATION as course } from '@traitverse/content/catalog/index'
import {
  MAX_CONFIGURATION_IMPORT_BYTES,
  MAX_DECODED_SCENARIO_BYTES,
  MAX_SCENARIO_FRAGMENT_LENGTH,
  SCENARIO_FRAGMENT_PREFIX,
  SHARE_FORMAT,
  SHARE_VERSION,
  SharingError,
  bytesToBase64Url,
  createScenarioShareUrl,
  encodeScenarioFragment,
  exportConfiguration,
  exportRawReplayEnvelope,
  exportReplay,
  exportTemplate,
  importConfiguration,
  importReplay,
  importTemplate,
  inspectReplayImport,
  parseScenarioFragment,
} from './index'

async function deflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new CompressionStream('deflate-raw')
  const writer = stream.writable.getWriter()
  const reader = stream.readable.getReader()
  const readAll = (async () => {
    const chunks: Uint8Array[] = []
    let total = 0
    for (;;) {
      const result = await reader.read()
      if (result.done) break
      if (result.value) {
        chunks.push(result.value)
        total += result.value.byteLength
      }
    }
    const merged = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      merged.set(chunk, offset)
      offset += chunk.byteLength
    }
    return merged
  })()
  await writer.write(bytes as BufferSource)
  await writer.close()
  return readAll
}

describe('bounded JSON import/export', () => {
  it('round-trips configurations, templates and replays inside share envelopes', () => {
    const fixedDate = new Date('2026-12-25T00:00:00.000Z')
    const configJson = exportConfiguration(course, fixedDate)
    expect(importConfiguration(configJson)).toEqual(course)
    expect(importConfiguration(new TextEncoder().encode(configJson))).toEqual(course)

    const template = course.characters[0]!
    const templateJson = exportTemplate(template, fixedDate)
    expect(importTemplate(templateJson)).toEqual(template)

    const replay = recordReplay(course, {
      runId: 'run:share-roundtrip',
      throughTick: 30,
      checkpointInterval: 15,
    })
    const replayJson = exportReplay(replay, fixedDate)
    expect(importReplay(replayJson)).toEqual(replay)
  })

  it('rejects oversized, malformed, circular, reserved-key and incompatible envelopes', () => {
    const oversized = ' '.repeat(MAX_CONFIGURATION_IMPORT_BYTES + 1) + '{}'
    expect(() => importConfiguration(oversized)).toThrowError(SharingError)
    try {
      importConfiguration(oversized)
    } catch (error) {
      expect(error).toBeInstanceOf(SharingError)
      expect((error as SharingError).code).toBe('too-large')
    }

    const oversizedBytes = new Uint8Array(MAX_CONFIGURATION_IMPORT_BYTES + 1)
    expect(() => importConfiguration(oversizedBytes)).toThrowError(SharingError)

    expect(() => importConfiguration('{not json')).toThrowError(SharingError)

    const circular: Record<string, unknown> = {}
    circular.self = circular
    expect(() => importTemplate(circular)).toThrowError(SharingError)

    const futureEnvelope = JSON.stringify({
      format: SHARE_FORMAT,
      shareVersion: SHARE_VERSION + 1,
      kind: 'configuration',
      exportedAt: '2026-12-25T00:00:00.000Z',
      data: course,
    })
    try {
      importConfiguration(futureEnvelope)
      expect.unreachable('should reject unsupported shareVersion')
    } catch (error) {
      expect(error).toBeInstanceOf(SharingError)
      expect((error as SharingError).code).toBe('incompatible')
    }

    const wrongKind = exportTemplate(course.characters[0]!)
    try {
      importConfiguration(wrongKind)
      expect.unreachable('should reject mismatched share kind')
    } catch (error) {
      expect(error).toBeInstanceOf(SharingError)
      expect((error as SharingError).code).toBe('incompatible')
    }

    const reserved = '{"format":"traitverse-share","shareVersion":1,"kind":"configuration","data":{"__proto__":{}}}'
    expect(() => importConfiguration(reserved)).toThrowError(SharingError)
  })

  it('reports incompatible-engine replays cleanly and offers snapshot-only inspection', () => {
    const replay = recordReplay(course, {
      runId: 'run:old-engine-share',
      throughTick: 30,
      checkpointInterval: 15,
    })
    const oldEngineReplay = { ...replay, engineVersion: '0.8.0' }
    const exported = exportRawReplayEnvelope(oldEngineReplay)

    try {
      importReplay(exported)
      expect.unreachable('strict importReplay should reject mismatched engine')
    } catch (error) {
      expect(error).toBeInstanceOf(SharingError)
      expect((error as SharingError).code).toBe('incompatible')
      expect((error as SharingError).message).toContain('0.8.0')
      expect((error as SharingError).message).toContain(ENGINE_VERSION)
    }

    const inspected = inspectReplayImport(exported)
    expect(inspected.compatibility.status).toBe('snapshot-only')
    expect(inspected.compatibility.canPlayExact).toBe(false)
    expect(inspected.compatibility.canPlaySnapshots).toBe(true)
    expect(inspected.replay).toBeNull()

    const badReplayVersion = exportRawReplayEnvelope({ ...replay, replayVersion: REPLAY_VERSION + 1 })
    const unsupported = inspectReplayImport(badReplayVersion)
    expect(unsupported.compatibility.status).toBe('unsupported')
    expect(unsupported.compatibility.canPlaySnapshots).toBe(false)
  })
})

describe('compressed scenario URL fragments', () => {
  it('round-trips scenarios through compressed URL fragments and full URLs', async () => {
    const fragment = await encodeScenarioFragment(course)
    expect(fragment.startsWith(SCENARIO_FRAGMENT_PREFIX)).toBe(true)
    expect(fragment.length).toBeLessThan(MAX_SCENARIO_FRAGMENT_LENGTH)
    expect(await parseScenarioFragment(fragment)).toEqual(course)

    const url = await createScenarioShareUrl(course, 'https://traitverse.local/play?mode=offline')
    expect(url).toContain('#scenario=v1.')
    expect(await parseScenarioFragment(url)).toEqual(course)
    expect(await parseScenarioFragment(`other=1&${fragment}`)).toEqual(course)
  })

  it('enforces decoded-size caps against decompression bombs and rejects corrupt or future links', async () => {
    // Highly compressible payload expands well past MAX_DECODED_SCENARIO_BYTES (256 KiB)
    const bombPayload = new TextEncoder().encode(
      JSON.stringify({ padding: 'a'.repeat(MAX_DECODED_SCENARIO_BYTES + 64 * 1024) }),
    )
    const compressedBomb = await deflateRaw(bombPayload)
    expect(compressedBomb.byteLength).toBeLessThan(2048)
    const bombFragment = `${SCENARIO_FRAGMENT_PREFIX}${bytesToBase64Url(compressedBomb)}`
    expect(bombFragment.length).toBeLessThan(MAX_SCENARIO_FRAGMENT_LENGTH)

    await expect(parseScenarioFragment(bombFragment)).rejects.toMatchObject({
      name: 'SharingError',
      code: 'too-large',
    })

    // Oversized fragment length rejected before decoding
    const hugeFragment = `${SCENARIO_FRAGMENT_PREFIX}${'A'.repeat(MAX_SCENARIO_FRAGMENT_LENGTH + 1)}`
    await expect(parseScenarioFragment(hugeFragment)).rejects.toMatchObject({
      code: 'too-large',
    })

    // Unsupported fragment version
    await expect(parseScenarioFragment('scenario=v2.AAAA')).rejects.toMatchObject({
      code: 'incompatible',
    })

    // Non-canonical leading-zero version matches sw.js rejection
    await expect(parseScenarioFragment('scenario=v01.AAAA')).rejects.toMatchObject({
      code: 'malformed',
    })

    // Truncated / malformed deflate stream
    await expect(parseScenarioFragment(`${SCENARIO_FRAGMENT_PREFIX}AAAA`)).rejects.toMatchObject({
      code: 'malformed',
    })

    // Incompatible configVersion inside valid compressed JSON
    const oldConfigBytes = new TextEncoder().encode(JSON.stringify({ ...course, configVersion: 99 }))
    const oldConfigFragment = `${SCENARIO_FRAGMENT_PREFIX}${bytesToBase64Url(await deflateRaw(oldConfigBytes))}`
    await expect(parseScenarioFragment(oldConfigFragment)).rejects.toMatchObject({
      code: 'incompatible',
    })

    // Missing CompressionStream / DecompressionStream produces honest unsupported error
    const originalDecompress = globalThis.DecompressionStream
    Object.defineProperty(globalThis, 'DecompressionStream', { value: undefined, configurable: true })
    try {
      const validFragment = await encodeScenarioFragment(course)
      await expect(parseScenarioFragment(validFragment)).rejects.toMatchObject({
        code: 'unsupported',
      })
    } finally {
      Object.defineProperty(globalThis, 'DecompressionStream', { value: originalDecompress, configurable: true })
    }

    expect(MAX_DECODED_SCENARIO_BYTES).toBe(LIMITS.configBytes)
  })
})
