import { resolveRunPolicy } from '../simulation/options'
import {
  CONFIG_VERSION,
  parseConfiguration,
  ENGINE_VERSION,
  engineVersionFor,
  LIMITS,
  REPLAY_VERSION,
  RunIdSchema,
  parseSnapshot,
} from '@traitverse/schema/index'
import type { RunId, Snapshot } from '@traitverse/schema/index'
import { verifySnapshotChecksum } from './checksum'

export type ReplayCompatibilityStatus = 'compatible' | 'snapshot-only' | 'unsupported'

export interface ReplayCompatibility {
  readonly status: ReplayCompatibilityStatus
  readonly compatible: boolean
  readonly canPlayExact: boolean
  readonly canPlaySnapshots: boolean
  readonly reason: string
  readonly engineVersion: string | null
  readonly replayVersion: number | null
  readonly configVersion: number | null
  readonly runId: RunId | null
  readonly seed: number | null
  readonly scenarioName: string | null
  readonly throughTick: number | null
  readonly checkpointTicks: readonly number[]
  readonly invalidCheckpointTicks: readonly number[]
}

export interface RecordedCheckpoint {
  readonly tick: number
  readonly snapshot: Snapshot
  readonly checksum: string
  readonly checksumValid: boolean
}

const CHECKSUM_PATTERN = /^[0-9a-f]{8}$/

function ownValue(input: unknown, key: string): unknown {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined
  const descriptor = Object.getOwnPropertyDescriptor(input, key)
  return descriptor && 'value' in descriptor ? descriptor.value : undefined
}

function isRecord(input: unknown): input is Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false
  const proto: unknown = Object.getPrototypeOf(input)
  return proto === Object.prototype || proto === null
}

function readString(input: unknown): string | null {
  return typeof input === 'string' ? input : null
}

function readNumber(input: unknown): number | null {
  return typeof input === 'number' && Number.isSafeInteger(input) && input >= 0 ? input : null
}

function readRunId(input: unknown): RunId | null {
  if (typeof input !== 'string') return null
  const parsed = RunIdSchema.safeParse(input)
  return parsed.success ? parsed.data : null
}

/**
 * Read checkpoint snapshots from a replay-shaped record without requiring the
 * current engine or replay version. Returns null if any recorded checkpoint is
 * not a valid V1 snapshot/checksum pair.
 */
export function readRecordedCheckpoints(input: unknown): readonly RecordedCheckpoint[] | null {
  if (!isRecord(input)) return null
  const checkpoints = ownValue(input, 'checkpoints')
  if (!Array.isArray(checkpoints) || checkpoints.length > LIMITS.checkpoints) return null
  const runId = readRunId(ownValue(input, 'runId'))
  const throughTick = readNumber(ownValue(input, 'throughTick'))
  if (runId === null || throughTick === null) return null

  const result: RecordedCheckpoint[] = []
  let previousTick = -1
  for (let index = 0; index < checkpoints.length; index++) {
    const rawCheckpoint: unknown = Object.getOwnPropertyDescriptor(checkpoints, String(index))?.value
    if (!isRecord(rawCheckpoint)) return null
    const rawSnapshot = ownValue(rawCheckpoint, 'snapshot')
    const checksum = readString(ownValue(rawCheckpoint, 'checksum'))
    if (checksum === null || !CHECKSUM_PATTERN.test(checksum)) return null
    if (!isRecord(rawSnapshot)) return null
    let snapshot: Snapshot
    try { snapshot = parseSnapshot(rawSnapshot) } catch { return null }
    if (snapshot.runId !== runId) return null
    if (snapshot.tick <= previousTick || snapshot.tick > throughTick) return null
    if (snapshot.status === 'ended' && snapshot.tick !== throughTick) return null
    previousTick = snapshot.tick
    result.push({
      tick: snapshot.tick,
      snapshot,
      checksum,
      checksumValid: verifySnapshotChecksum(snapshot, checksum),
    })
  }
  return result
}

/** Check replay/engine/config compatibility before exact validation or playback. */
export function checkReplayCompatibility(input: unknown): ReplayCompatibility {
  const kind = ownValue(input, 'kind')
  const engineVersion = readString(ownValue(input, 'engineVersion'))
  const replayVersion = readNumber(ownValue(input, 'replayVersion'))
  const runId = readRunId(ownValue(input, 'runId'))
  const throughTick = readNumber(ownValue(input, 'throughTick'))
  const initialConfig = ownValue(input, 'initialConfig')
  const configVersion = readNumber(ownValue(initialConfig, 'configVersion'))
  const seed = readNumber(ownValue(initialConfig, 'seed'))
  const scenarioName = readString(ownValue(ownValue(initialConfig, 'scenario'), 'name'))
  const checkpoints = readRecordedCheckpoints(input)

  const invalidCheckpointTicks = checkpoints
    ? checkpoints.filter(checkpoint => !checkpoint.checksumValid).map(checkpoint => checkpoint.tick)
    : []

  const base = {
    engineVersion,
    replayVersion,
    configVersion,
    runId,
    seed,
    scenarioName,
    throughTick,
    checkpointTicks: checkpoints?.map(checkpoint => checkpoint.tick) ?? [],
    invalidCheckpointTicks,
  }

  if (kind !== 'replay') {
    return {
      ...base,
      status: 'unsupported',
      compatible: false,
      canPlayExact: false,
      canPlaySnapshots: false,
      reason: 'The file is not a Traitverse replay record.',
    }
  }

  if (replayVersion !== REPLAY_VERSION) {
    return {
      ...base,
      status: 'unsupported',
      compatible: false,
      canPlayExact: false,
      canPlaySnapshots: false,
      reason: `Replay format version ${String(replayVersion)} is not supported; this build reads version ${REPLAY_VERSION}.`,
    }
  }

  let expectedEngine: string = ENGINE_VERSION
  const configMatches = configVersion === CONFIG_VERSION
  let optionsMatch = true
  if (configMatches && ownValue(initialConfig, 'runtime') !== undefined) {
    try {
      const config = parseConfiguration(initialConfig)
      expectedEngine = engineVersionFor(config)
      resolveRunPolicy(config)
    } catch {
      optionsMatch = false
    }
  }
  const engineMatches = engineVersion === expectedEngine
  if (engineMatches && configMatches && optionsMatch) {
    return {
      ...base,
      status: 'compatible',
      compatible: true,
      canPlayExact: true,
      canPlaySnapshots: checkpoints !== null,
      reason: '',
    }
  }

  const differences: string[] = []
  if (!engineMatches) {
    differences.push(`recorded with engine ${engineVersion ?? 'unknown'}, current engine is ${expectedEngine}`)
  }
  if (!configMatches) {
    differences.push(`recorded with configuration version ${String(configVersion)}, current version is ${CONFIG_VERSION}`)
  }
  if (!optionsMatch) differences.push('unsupported or invalid runtime rules, generation metadata or policy')
  const cause = differences.join('; ')

  if (checkpoints !== null && checkpoints.length > 0) {
    const checksumNote = invalidCheckpointTicks.length > 0
      ? ` Warning: checkpoint checksum mismatch at tick(s) ${invalidCheckpointTicks.join(', ')}.`
      : ''
    return {
      ...base,
      status: 'snapshot-only',
      compatible: false,
      canPlayExact: false,
      canPlaySnapshots: true,
      reason: `This replay was ${cause}. Exact re-simulation is unavailable, so only the recorded snapshots can be played.${checksumNote}`,
    }
  }

  return {
    ...base,
    status: 'unsupported',
    compatible: false,
    canPlayExact: false,
    canPlaySnapshots: false,
    reason: `This replay was ${cause}, and it has no readable recorded snapshots.`,
  }
}

export function isReplayCompatible(input: unknown): boolean {
  return checkReplayCompatibility(input).status === 'compatible'
}
