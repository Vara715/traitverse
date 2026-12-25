import {
  LIMITS,
  parseReplay,
} from '@traitverse/schema/index'
import type {
  Event,
  Replay,
  Snapshot,
} from '@traitverse/schema/index'
import {
  asWorkerSimulation,
  createSimulation,
} from '../index'
import type { Rejection } from '../index'
import { canonicalJson, snapshotChecksum } from './checksum'

export type ReplaySeekErrorCode =
  | 'tick-range'
  | 'ended'
  | 'command-rejected'
  | 'checkpoint-mismatch'
  | 'invalid-replay'

export class ReplaySeekError extends Error {
  readonly code: ReplaySeekErrorCode
  readonly tick: number | null

  constructor(code: ReplaySeekErrorCode, message: string, tick: number | null = null) {
    super(message)
    this.name = code === 'checkpoint-mismatch' ? 'ReplayIntegrityError' : 'ReplaySeekError'
    this.code = code
    this.tick = tick
  }
}

export interface ReplayTickFrame {
  readonly tick: number
  readonly snapshot: Snapshot
  readonly events: readonly Event[]
  readonly checkpoint: boolean
}

export interface ReplaySeekResult {
  readonly replay: Replay
  readonly tick: number
  readonly snapshot: Snapshot
  readonly events: readonly Event[]
  readonly tickEvents: readonly Event[]
  readonly commandsApplied: number
  readonly ended: boolean
  readonly checkpointTicksVerified: readonly number[]
}

export interface ReplaySimulation {
  readonly replay: Replay
  readonly frames: readonly ReplayTickFrame[]
  readonly events: readonly Event[]
  readonly snapshot: Snapshot
}

/**
 * Incremental deterministic replay runner. Seeking backwards restarts from the
 * initial configuration and reapplies recorded tick commands in order.
 */
export class ReplayStepper {
  readonly replay: Replay
  private readonly checkpoints: ReadonlyMap<number, Replay['checkpoints'][number]>
  private simulation!: ReturnType<typeof asWorkerSimulation>
  private currentTick = 0
  private currentSnapshot!: Snapshot
  private history: Event[] = []
  private lastTickEvents: readonly Event[] = []
  private commandIndex = 0
  private ended = false
  private rejection: Rejection | null = null
  private readonly verified: number[] = []

  constructor(input: Replay) {
    this.replay = parseReplay(input)
    this.checkpoints = new Map(
      this.replay.checkpoints.map(checkpoint => [checkpoint.snapshot.tick, checkpoint]),
    )
    this.reset()
  }

  getTick(): number {
    return this.currentTick
  }

  getSnapshot(): Snapshot {
    return this.currentSnapshot
  }

  getEvents(): readonly Event[] {
    return this.history
  }

  getLastTickEvents(): readonly Event[] {
    return this.lastTickEvents
  }

  getCommandsApplied(): number {
    return this.commandIndex
  }

  isEnded(): boolean {
    return this.ended
  }

  getVerifiedCheckpointTicks(): readonly number[] {
    return this.verified
  }

  reset(): void {
    this.rejection = null
    this.simulation = asWorkerSimulation(
      createSimulation(this.replay.initialConfig, this.replay.runId),
      rejection => {
        this.rejection ??= rejection
      },
    )
    this.currentTick = 0
    this.currentSnapshot = this.simulation.snapshot()
    this.history = []
    this.lastTickEvents = []
    this.commandIndex = 0
    this.ended = this.currentSnapshot.status === 'ended'
    this.verified.length = 0
    this.verifyCheckpointAt(0)
  }

  step(): ReplayTickFrame | null {
    if (this.ended || this.currentTick >= this.replay.throughTick) return null
    const nextTick = this.currentTick + 1
    while (this.commandIndex < this.replay.commands.length) {
      const envelope = this.replay.commands[this.commandIndex]!
      if (envelope.tick > nextTick) break
      if (envelope.tick < nextTick) {
        throw new ReplaySeekError(
          'command-rejected',
          `Command sequence ${envelope.sequence} targets tick ${envelope.tick}, before the next tick ${nextTick}`,
          envelope.tick,
        )
      }
      this.simulation.dispatch(envelope)
      this.commandIndex++
    }
    this.simulation.step()
    const events = [...this.simulation.events()]
    if (this.rejection) {
      const rejection = this.rejection
      this.rejection = null
      throw new ReplaySeekError(
        'command-rejected',
        `Recorded command was rejected at tick ${rejection.tick}: ${rejection.reason}`,
        rejection.tick,
      )
    }
    const snapshot = this.simulation.snapshot()
    this.currentTick = snapshot.tick
    this.currentSnapshot = snapshot
    this.lastTickEvents = events
    this.history.push(...events)
    this.ended = this.currentSnapshot.status === 'ended'
    const checkpoint = this.verifyCheckpointAt(this.currentTick)
    return {
      tick: this.currentTick,
      snapshot: this.currentSnapshot,
      events,
      checkpoint,
    }
  }

  seek(targetTick: number): ReplaySeekResult {
    if (!Number.isSafeInteger(targetTick) || targetTick < 0 || targetTick > this.replay.throughTick) {
      throw new ReplaySeekError(
        'tick-range',
        `Seek tick must be an integer from 0 to ${this.replay.throughTick}`,
        targetTick,
      )
    }
    if (targetTick < this.currentTick) this.reset()
    while (this.currentTick < targetTick) {
      const frame = this.step()
      if (!frame) {
        if (this.ended) {
          throw new ReplaySeekError(
            'ended',
            `Replay ended at tick ${this.currentTick}; cannot seek to tick ${targetTick}`,
            targetTick,
          )
        }
        throw new ReplaySeekError(
          'tick-range',
          `Replay recording ends at tick ${this.replay.throughTick}`,
          targetTick,
        )
      }
    }
    return this.result()
  }

  result(): ReplaySeekResult {
    return {
      replay: this.replay,
      tick: this.currentTick,
      snapshot: this.currentSnapshot,
      events: this.history,
      tickEvents: this.lastTickEvents,
      commandsApplied: this.commandIndex,
      ended: this.ended,
      checkpointTicksVerified: this.verified,
    }
  }

  private verifyCheckpointAt(tick: number): boolean {
    const checkpoint = this.checkpoints.get(tick)
    if (!checkpoint) return false
    const actual = canonicalJson(this.currentSnapshot)
    const recorded = canonicalJson(checkpoint.snapshot)
    const actualChecksum = snapshotChecksum(this.currentSnapshot)
    if (
      actual !== recorded
      || checkpoint.checksum !== actualChecksum
      || checkpoint.checksum !== snapshotChecksum(checkpoint.snapshot)
    ) {
      throw new ReplaySeekError(
        'checkpoint-mismatch',
        `Replay checkpoint mismatch at tick ${tick}`,
        tick,
      )
    }
    if (!this.verified.includes(tick)) this.verified.push(tick)
    return true
  }
}

export interface ReplayVerificationIssue {
  readonly tick: number | null
  readonly message: string
}

export interface ReplayVerification {
  readonly ok: boolean
  readonly throughTick: number | null
  readonly checkpointCount: number
  readonly checkpointsVerified: number
  readonly issues: readonly ReplayVerificationIssue[]
}

export function seekReplay(input: Replay, tick: number): ReplaySeekResult {
  return new ReplayStepper(input).seek(tick)
}

export function simulateReplay(input: Replay): ReplaySimulation {
  const stepper = new ReplayStepper(input)
  const initial = stepper.result()
  const frames: ReplayTickFrame[] = [{
    tick: 0,
    snapshot: initial.snapshot,
    events: [],
    checkpoint: initial.checkpointTicksVerified.includes(0),
  }]
  for (;;) {
    const frame = stepper.step()
    if (!frame) break
    frames.push(frame)
  }
  const final = stepper.result()
  return {
    replay: stepper.replay,
    frames,
    events: final.events,
    snapshot: final.snapshot,
  }
}

export function verifyReplay(input: Replay): ReplayVerification {
  let replay: Replay
  try {
    replay = parseReplay(input)
  } catch (error) {
    return {
      ok: false,
      throughTick: null,
      checkpointCount: 0,
      checkpointsVerified: 0,
      issues: [{ tick: null, message: error instanceof Error ? error.message : 'Invalid replay' }],
    }
  }
  const stepper = new ReplayStepper(replay)
  try {
    let target = replay.throughTick
    if (!Number.isSafeInteger(target) || target < 0 || target > LIMITS.replayTicks) target = LIMITS.replayTicks
    stepper.seek(target)
    return {
      ok: true,
      throughTick: replay.throughTick,
      checkpointCount: replay.checkpoints.length,
      checkpointsVerified: stepper.getVerifiedCheckpointTicks().length,
      issues: [],
    }
  } catch (error) {
    return {
      ok: false,
      throughTick: replay.throughTick,
      checkpointCount: replay.checkpoints.length,
      checkpointsVerified: stepper.getVerifiedCheckpointTicks().length,
      issues: [{
        tick: error instanceof ReplaySeekError ? error.tick : null,
        message: error instanceof Error ? error.message : 'Replay verification failed',
      }],
    }
  }
}

export function snapshotAtTick(input: Replay, tick: number): Snapshot {
  return seekReplay(input, tick).snapshot
}
