import {
  checkReplayCompatibility,
  readRecordedCheckpoints,
} from '@traitverse/core/replay/index'
import type { ReplayCompatibility } from '@traitverse/core/replay/index'
import {
  LIMITS,
  parseConfiguration,
  parseReplay,
} from '@traitverse/schema/index'
import type { Configuration, Replay } from '@traitverse/schema/index'
import {
  SharingError,
  exportRawReplayEnvelope,
  exportReplay,
  inspectReplayImport,
  toSharingErrorInfo,
  utf8ByteLength,
} from '../sharing/index'
import type { SharingErrorInfo } from '../sharing/index'
import {
  ReplayRecordSchema,
} from '../storage/index'
import type {
  ReplayRecord,
  ScenarioRecord,
  StorageErrorInfo,
  StorageResult,
  TraitverseStorage,
} from '../storage/index'
import type { LoadedReplayEntry, ReplayLibraryItem } from './types'

export interface ReplayLibraryError {
  readonly code: StorageErrorInfo['code'] | SharingErrorInfo['code'] | 'incompatible'
  readonly message: string
  readonly recoverable: boolean
}

export type ReplayLibraryResult<T> =
  | {
    readonly ok: true
    readonly value: T
    readonly warning?: string | undefined
    readonly skipped?: readonly StorageErrorInfo[] | undefined
  }
  | {
    readonly ok: false
    readonly error: ReplayLibraryError
  }

export interface SaveReplayOptions {
  readonly id?: string | undefined
  readonly name?: string | undefined
  readonly createdAt?: number | undefined
  readonly updatedAt?: number | undefined
  readonly allowUnsupported?: boolean | undefined
}

const MAX_REPLAY_RECORD_BYTES = LIMITS.replayBytes + 16 * 1024

function defaultReplayId(): string {
  const uuid = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}_${Math.floor(Math.random() * 0xffff_ffff).toString(36)}`
  return `replay_${uuid}`
}

function clampName(name: string | null | undefined, fallback: string): string {
  const cleaned = (name ?? '').trim()
  const chosen = cleaned.length > 0 ? cleaned : fallback
  return chosen.slice(0, 80)
}

function toLibraryItem(record: ReplayRecord): ReplayLibraryItem {
  const compatibility = checkReplayCompatibility(record.replay)
  return {
    id: record.id,
    name: record.name,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    engineVersion: record.engineVersion ?? compatibility.engineVersion,
    replayVersion: record.replayVersion ?? compatibility.replayVersion,
    configVersion: record.configVersion ?? compatibility.configVersion,
    runId: record.runId ?? compatibility.runId,
    seed: record.seed ?? compatibility.seed,
    scenarioName: record.scenarioName ?? compatibility.scenarioName,
    throughTick: record.throughTick ?? compatibility.throughTick,
    checkpointCount: record.checkpointCount,
    byteSize: record.byteSize,
    compatibilityStatus: compatibility.status,
    compatibilityReason: compatibility.reason,
    canPlayExact: compatibility.canPlayExact,
    canPlaySnapshots: compatibility.canPlaySnapshots,
    invalidCheckpointTicks: compatibility.invalidCheckpointTicks,
  }
}

function fromStorageError(error: StorageErrorInfo): ReplayLibraryError {
  return {
    code: error.code,
    message: error.message,
    recoverable: error.recoverable,
  }
}

function fromSharingError(error: unknown): ReplayLibraryError {
  const info = toSharingErrorInfo(error)
  return {
    code: info.code,
    message: info.message,
    recoverable: info.recoverable,
  }
}

/**
 * Validate and wrap a replay payload (compatible or snapshot-only legacy
 * replay) into a bounded ReplayRecord suitable for the IndexedDB replays store.
 */
export function buildReplayRecord(
  input: unknown,
  options?: SaveReplayOptions,
): ReplayLibraryResult<{ readonly record: ReplayRecord; readonly compatibility: ReplayCompatibility }> {
  let serialized: string
  try {
    serialized = JSON.stringify(input)
  } catch {
    return {
      ok: false,
      error: { code: 'validation', message: 'Replay is not JSON serializable.', recoverable: true },
    }
  }
  if (serialized === undefined) {
    return {
      ok: false,
      error: { code: 'validation', message: 'Replay must be a JSON object.', recoverable: true },
    }
  }
  const byteSize = utf8ByteLength(serialized)
  if (byteSize > MAX_REPLAY_RECORD_BYTES) {
    return {
      ok: false,
      error: {
        code: 'too-large',
        message: `Replay exceeds the ${MAX_REPLAY_RECORD_BYTES}-byte storage limit.`,
        recoverable: true,
      },
    }
  }

  const compatibility = checkReplayCompatibility(input)
  if (compatibility.status === 'unsupported' && !options?.allowUnsupported) {
    return {
      ok: false,
      error: {
        code: 'incompatible',
        message: compatibility.reason,
        recoverable: false,
      },
    }
  }

  let validatedReplay: unknown = input
  if (compatibility.status === 'compatible') {
    try {
      validatedReplay = parseReplay(input)
    } catch (error) {
      return {
        ok: false,
        error: {
          code: 'validation',
          message: error instanceof Error ? error.message : 'Replay failed validation.',
          recoverable: true,
        },
      }
    }
  }

  const timestamp = Date.now()
  const fallbackName = compatibility.scenarioName
    ? `${compatibility.scenarioName} (${compatibility.seed ?? 'run'})`
    : 'Saved replay'
  const candidate = {
    id: options?.id ?? defaultReplayId(),
    recordVersion: 1 as const,
    name: clampName(options?.name, fallbackName),
    createdAt: options?.createdAt ?? timestamp,
    updatedAt: options?.updatedAt ?? timestamp,
    engineVersion: compatibility.engineVersion,
    replayVersion: compatibility.replayVersion,
    configVersion: compatibility.configVersion,
    runId: compatibility.runId,
    seed: compatibility.seed,
    scenarioName: compatibility.scenarioName,
    throughTick: compatibility.throughTick,
    checkpointCount: compatibility.checkpointTicks.length,
    byteSize,
    replay: validatedReplay,
  }
  const parsed = ReplayRecordSchema.safeParse(candidate)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return {
      ok: false,
      error: {
        code: 'validation',
        message: first ? `${first.path.join('.') || 'replay'}: ${first.message}` : 'Invalid replay record.',
        recoverable: true,
      },
    }
  }

  return {
    ok: true,
    value: { record: parsed.data, compatibility },
    ...(compatibility.status === 'snapshot-only' ? { warning: compatibility.reason } : {}),
  }
}

export async function saveReplayToLibrary(
  storage: TraitverseStorage,
  input: unknown,
  options?: SaveReplayOptions,
): Promise<ReplayLibraryResult<ReplayLibraryItem>> {
  const built = buildReplayRecord(input, options)
  if (!built.ok) return built
  const stored = await storage.putReplayRecord(built.value.record)
  if (!stored.ok) return { ok: false, error: fromStorageError(stored.error) }
  return {
    ok: true,
    value: toLibraryItem(stored.value),
    ...(built.warning ? { warning: built.warning } : {}),
  }
}

export async function listReplayLibrary(
  storage: TraitverseStorage,
): Promise<ReplayLibraryResult<readonly ReplayLibraryItem[]>> {
  const result = await storage.listReplayRecords()
  if (!result.ok) return { ok: false, error: fromStorageError(result.error) }
  return {
    ok: true,
    value: result.value.map(toLibraryItem),
    ...(result.skipped ? { skipped: result.skipped } : {}),
  }
}

export async function loadReplayEntry(
  storage: TraitverseStorage,
  id: string,
): Promise<ReplayLibraryResult<LoadedReplayEntry>> {
  const result = await storage.getReplayRecord(id)
  if (!result.ok) return { ok: false, error: fromStorageError(result.error) }
  if (!result.value) {
    return {
      ok: false,
      error: { code: 'not-found', message: `Replay "${id}" was not found.`, recoverable: true },
    }
  }
  const record = result.value
  const compatibility = checkReplayCompatibility(record.replay)
  const item = toLibraryItem(record)
  const checkpoints = readRecordedCheckpoints(record.replay) ?? []
  let replay: Replay | null = null
  if (compatibility.status === 'compatible') {
    try {
      replay = parseReplay(record.replay)
    } catch {
      replay = null
    }
  }
  return {
    ok: true,
    value: {
      item,
      compatibility,
      replay,
      checkpoints,
      raw: record.replay,
    },
    ...(compatibility.status !== 'compatible' ? { warning: compatibility.reason } : {}),
  }
}

export async function renameReplayInLibrary(
  storage: TraitverseStorage,
  id: string,
  name: string,
): Promise<ReplayLibraryResult<ReplayLibraryItem>> {
  const trimmed = name.trim()
  if (!trimmed || trimmed.length > 80) {
    return {
      ok: false,
      error: { code: 'validation', message: 'Replay name must be 1 to 80 characters.', recoverable: true },
    }
  }
  const existing = await storage.getReplayRecord(id)
  if (!existing.ok) return { ok: false, error: fromStorageError(existing.error) }
  if (!existing.value) {
    return {
      ok: false,
      error: { code: 'not-found', message: `Replay "${id}" was not found.`, recoverable: true },
    }
  }
  const updated = await storage.putReplayRecord({
    ...existing.value,
    name: trimmed,
    updatedAt: Date.now(),
  })
  if (!updated.ok) return { ok: false, error: fromStorageError(updated.error) }
  return { ok: true, value: toLibraryItem(updated.value) }
}

export async function deleteReplayFromLibrary(
  storage: TraitverseStorage,
  id: string,
): Promise<StorageResult<boolean>> {
  return storage.deleteReplayRecord(id)
}

export async function importReplayIntoLibrary(
  storage: TraitverseStorage,
  input: unknown,
  options?: SaveReplayOptions,
): Promise<ReplayLibraryResult<ReplayLibraryItem>> {
  let inspected: ReturnType<typeof inspectReplayImport>
  try {
    inspected = inspectReplayImport(input)
  } catch (error) {
    return { ok: false, error: fromSharingError(error) }
  }
  if (inspected.compatibility.status === 'unsupported') {
    return {
      ok: false,
      error: {
        code: 'incompatible',
        message: inspected.compatibility.reason,
        recoverable: false,
      },
    }
  }
  const target = inspected.replay ?? inspected.raw
  return saveReplayToLibrary(storage, target, options)
}

export async function exportReplayFromLibrary(
  storage: TraitverseStorage,
  id: string,
  now = new Date(),
): Promise<ReplayLibraryResult<string>> {
  const loaded = await loadReplayEntry(storage, id)
  if (!loaded.ok) return loaded
  try {
    const json = loaded.value.replay
      ? exportReplay(loaded.value.replay, now)
      : exportRawReplayEnvelope(loaded.value.raw, now)
    return {
      ok: true,
      value: json,
      ...(loaded.value.compatibility.status === 'snapshot-only'
        ? { warning: loaded.value.compatibility.reason }
        : {}),
    }
  } catch (error) {
    if (error instanceof SharingError) return { ok: false, error: fromSharingError(error) }
    return { ok: false, error: fromSharingError(error) }
  }
}

/**
 * Produce a validated, immutable Configuration copy to launch a fresh run from
 * a saved scenario completely independently of any recorded replays.
 */
export function startScenarioRunConfig(
  scenario: ScenarioRecord | Configuration,
  seedOverride?: number,
): Configuration {
  const baseConfig = 'config' in scenario ? scenario.config : scenario
  const candidate = seedOverride === undefined
    ? baseConfig
    : { ...baseConfig, seed: seedOverride }
  return parseConfiguration(candidate)
}
