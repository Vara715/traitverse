import {
  CommandEnvelopeSchema,
  engineVersionFor,
  LIMITS,
  REPLAY_VERSION,
  RunIdSchema,
  SnapshotSchema,
  parseConfiguration,
  parseReplay,
} from '@traitverse/schema/index'
import type {
  CommandEnvelope,
  Configuration,
  Replay,
  RunId,
  Snapshot,
} from '@traitverse/schema/index'
import { asWorkerSimulation, createSimulation } from '../index'
import { snapshotChecksum, canonicalJson } from './checksum'

export const DEFAULT_CHECKPOINT_INTERVAL = 300
export const MAX_REPLAY_CHECKPOINTS = LIMITS.checkpoints

export interface ReplayRecorderOptions {
  readonly runId?: RunId | undefined
  readonly checkpointInterval?: number | undefined
  readonly maxCheckpoints?: number | undefined
  readonly includeTickZero?: boolean | undefined
  readonly throughTick?: number | undefined
  readonly seed?: number | undefined
  readonly extraCheckpointTicks?: readonly number[] | undefined
}

export interface RecordReplayOptions extends ReplayRecorderOptions {
  readonly commands?: readonly CommandEnvelope[] | undefined
}

function assertTick(value: number, label: string, maximum = LIMITS.replayTicks): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > maximum) {
    throw new RangeError(`${label} must be an integer from 0 to ${maximum}`)
  }
  return value
}

function assertPositiveInt(value: number, label: string, maximum?: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || (maximum !== undefined && value > maximum)) {
    throw new RangeError(`${label} must be a positive integer${maximum === undefined ? '' : ` up to ${maximum}`}`)
  }
  return value
}

/**
 * Select checkpoint ticks periodic through the recording plus any explicitly
 * requested ticks, capped at the V1 checkpoint limit.
 */
export function selectCheckpointTicks(
  throughTick: number,
  interval: number,
  maxCheckpoints: number,
  includeTickZero: boolean,
  extraTicks: readonly number[] = [],
): readonly number[] {
  const end = assertTick(throughTick, 'throughTick')
  const spacing = assertPositiveInt(interval, 'checkpointInterval', LIMITS.replayTicks)
  const cap = assertPositiveInt(maxCheckpoints, 'maxCheckpoints', MAX_REPLAY_CHECKPOINTS)
  const extras = [...new Set(extraTicks.map(tick => assertTick(tick, 'extra checkpoint tick')))].sort((a, b) => a - b)
  if (extras.length > cap) throw new RangeError('Too many explicit checkpoint ticks')
  if (end === 0) return [0]

  const required = new Set<number>(extras)
  if (includeTickZero) required.add(0)
  required.add(end)
  if (required.size > cap) throw new RangeError('Checkpoint selection exceeds the maximum checkpoint count')

  const selected = new Set<number>(required)
  const remaining = cap - required.size
  if (remaining > 0) {
    let effective = spacing
    const periodicCount = Math.floor((end - 1) / effective)
    if (periodicCount > remaining) {
      effective = Math.ceil(end / (remaining + 1))
      if (effective < spacing) effective = spacing
    }
    let added = 0
    for (let tick = effective; tick < end && added < remaining; tick += effective) {
      if (selected.has(tick)) continue
      selected.add(tick)
      added++
    }
  }
  return [...selected].sort((a, b) => a - b)
}

export class ReplayRecorder {
  readonly runId: RunId
  private readonly config: Configuration
  private readonly interval: number
  private readonly maxCheckpoints: number
  private readonly includeTickZero: boolean
  private readonly extraTicks: readonly number[]
  private readonly defaultThroughTick: number | undefined
  private readonly snapshots = new Map<number, Snapshot>()
  private readonly commands: CommandEnvelope[] = []
  private latestTick = -1
  private latestSequence = 0

  constructor(config: Configuration, options?: ReplayRecorderOptions) {
    const source = options?.seed === undefined ? config : { ...config, seed: options.seed }
    this.config = parseConfiguration(source)
    this.runId = RunIdSchema.parse(options?.runId ?? 'run:local')
    this.interval = assertPositiveInt(
      options?.checkpointInterval ?? DEFAULT_CHECKPOINT_INTERVAL,
      'checkpointInterval',
      LIMITS.replayTicks,
    )
    this.maxCheckpoints = assertPositiveInt(
      options?.maxCheckpoints ?? MAX_REPLAY_CHECKPOINTS,
      'maxCheckpoints',
      MAX_REPLAY_CHECKPOINTS,
    )
    this.includeTickZero = options?.includeTickZero ?? true
    this.extraTicks = options?.extraCheckpointTicks ? [...options.extraCheckpointTicks] : []
    for (const tick of this.extraTicks) assertTick(tick, 'extra checkpoint tick')
    this.defaultThroughTick = options?.throughTick === undefined
      ? undefined
      : assertTick(options.throughTick, 'throughTick')
  }

  getConfig(): Configuration {
    return this.config
  }

  getCheckpointTicks(throughTick = this.latestSnapshotTick()): readonly number[] {
    const end = assertTick(throughTick, 'throughTick')
    const extras = this.extraTicks.filter(tick => tick <= end)
    return selectCheckpointTicks(end, this.interval, this.maxCheckpoints, this.includeTickZero, extras)
  }

  recordSnapshot(input: Snapshot): Snapshot {
    const snapshot = SnapshotSchema.parse(input)
    if (snapshot.runId !== this.runId) throw new Error('Snapshot belongs to a different run')
    assertTick(snapshot.tick, 'snapshot tick')
    if (snapshot.tick < this.latestTick) throw new RangeError('Snapshots must be recorded in tick order')
    this.snapshots.set(snapshot.tick, snapshot)
    this.latestTick = snapshot.tick
    return snapshot
  }

  recordCommand(input: CommandEnvelope): CommandEnvelope {
    const envelope = CommandEnvelopeSchema.parse(input)
    if (envelope.runId !== this.runId) throw new Error('Command belongs to a different run')
    if (envelope.sequence <= this.latestSequence) throw new RangeError('Command sequences must strictly increase')
    const previous = this.commands.at(-1)
    if (previous && envelope.tick < previous.tick) throw new RangeError('Commands must be ordered by tick')
    this.commands.push(envelope)
    this.latestSequence = envelope.sequence
    return envelope
  }

  latestSnapshotTick(): number {
    if (this.latestTick < 0) throw new Error('No snapshot has been recorded')
    return this.latestTick
  }

  build(throughTick = this.defaultThroughTick ?? this.latestSnapshotTick()): Replay {
    const requested = assertTick(throughTick, 'throughTick')
    let end = requested
    if (!this.snapshots.has(end)) {
      let candidate = -1
      for (const tick of this.snapshots.keys()) if (tick <= requested && tick > candidate) candidate = tick
      if (candidate < 0) throw new Error(`No snapshot recorded at or before tick ${requested}`)
      end = candidate
    }
    const ticks = this.getCheckpointTicks(end)
    const checkpoints = []
    for (const tick of ticks) {
      const snapshot = this.snapshots.get(tick)
      if (!snapshot) continue
      checkpoints.push({ snapshot, checksum: snapshotChecksum(snapshot) })
    }
    const finalSnapshot = this.snapshots.get(end)
    if (!finalSnapshot) throw new Error(`No snapshot recorded at tick ${end}`)
    if (!checkpoints.some(checkpoint => checkpoint.snapshot.tick === end)) {
      checkpoints.push({ snapshot: finalSnapshot, checksum: snapshotChecksum(finalSnapshot) })
    }
    return parseReplay({
      kind: 'replay',
      replayVersion: REPLAY_VERSION,
      engineVersion: engineVersionFor(this.config),
      runId: this.runId,
      throughTick: end,
      initialConfig: this.config,
      commands: this.commands.filter(command => command.tick <= end),
      checkpoints,
    })
  }
}

export function createReplayRecorder(
  config: Configuration,
  options?: ReplayRecorderOptions,
): ReplayRecorder {
  return new ReplayRecorder(config, options)
}

/** Deterministically run a configuration and record periodic checkpoints. */
export function recordReplay(config: Configuration, options?: RecordReplayOptions): Replay {
  const recorder = createReplayRecorder(config, options)
  const runId = recorder.runId
  const sourceConfig = recorder.getConfig()
  const envelopes: CommandEnvelope[] = []
  for (const input of options?.commands ?? []) {
    const envelope = CommandEnvelopeSchema.parse(input)
    if (envelope.runId !== runId) {
      throw new Error(`Command belongs to ${envelope.runId}, expected ${runId}`)
    }
    envelopes.push(envelope)
  }

  const target = options?.throughTick
    ?? (sourceConfig.scenario.tickLimit ?? LIMITS.replayTicks)
  assertTick(target, 'throughTick')

  const rejected: { current: { reason: string; tick: number; sequence: number | null } | null } = { current: null }
  const simulation = asWorkerSimulation(
    createSimulation(sourceConfig, runId),
    rejection => {
      rejected.current ??= {
        reason: rejection.reason,
        tick: rejection.tick,
        sequence: rejection.commandSequence,
      }
    },
  )

  let snapshot = simulation.snapshot()
  recorder.recordSnapshot(snapshot)
  let commandIndex = 0
  let tick = 0
  let ended = snapshot.status === 'ended'
  while (!ended && tick < target) {
    const nextTick = tick + 1
    while (commandIndex < envelopes.length && envelopes[commandIndex]!.tick < nextTick) {
      throw new RangeError(`Command tick ${envelopes[commandIndex]!.tick} was already passed`)
    }
    while (commandIndex < envelopes.length && envelopes[commandIndex]!.tick === nextTick) {
      const envelope = envelopes[commandIndex]!
      simulation.dispatch(envelope)
      recorder.recordCommand(envelope)
      commandIndex++
    }
    simulation.step()
    simulation.events()
    if (rejected.current) {
      throw new Error(`Recorded command was rejected at tick ${rejected.current.tick}: ${rejected.current.reason}`)
    }
    snapshot = simulation.snapshot()
    tick = snapshot.tick
    recorder.recordSnapshot(snapshot)
    ended = snapshot.status === 'ended'
  }

  return recorder.build(tick)
}

/**
 * Rebuild a replay with periodic checkpoints. Existing checkpoints are
 * verified against the deterministic reconstruction before they are replaced.
 */
export function expandReplay(input: Replay, options?: ReplayRecorderOptions): Replay {
  const replay = parseReplay(input)
  const extra = replay.checkpoints.map(checkpoint => checkpoint.snapshot.tick)
  const expanded = recordReplay(replay.initialConfig, {
    runId: replay.runId,
    commands: replay.commands,
    throughTick: replay.throughTick,
    checkpointInterval: options?.checkpointInterval,
    maxCheckpoints: options?.maxCheckpoints,
    includeTickZero: options?.includeTickZero,
    extraCheckpointTicks: [...extra, ...(options?.extraCheckpointTicks ?? [])],
  })
  const byTick = new Map(expanded.checkpoints.map(checkpoint => [checkpoint.snapshot.tick, checkpoint]))
  for (const checkpoint of replay.checkpoints) {
    const rebuilt = byTick.get(checkpoint.snapshot.tick)
    if (!rebuilt) throw new Error(`Rebuilt replay is missing checkpoint at tick ${checkpoint.snapshot.tick}`)
    if (
      canonicalJson(rebuilt.snapshot) !== canonicalJson(checkpoint.snapshot)
      || rebuilt.checksum !== checkpoint.checksum
      || snapshotChecksum(checkpoint.snapshot) !== checkpoint.checksum
    ) {
      throw new Error(`Replay checkpoint mismatch at tick ${checkpoint.snapshot.tick}`)
    }
  }
  return expanded
}
