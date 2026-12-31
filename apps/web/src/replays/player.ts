import {
  ReplaySeekError,
  ReplayStepper,
  checkReplayCompatibility,
  readRecordedCheckpoints,
  simulateReplay,
} from '@traitverse/core/replay/index'
import type { RecordedCheckpoint, ReplayCompatibility, ReplaySimulation } from '@traitverse/core/replay/index'
import { TICKS_PER_SECOND, parseReplay } from '@traitverse/schema/index'
import type { Configuration, Event, Replay, RunId, Snapshot } from '@traitverse/schema/index'
import type { SpeedMultiplier } from '../worker/index'
import type { ReplayPlaybackMode, ReplayPlayerState, ReplayRecording } from './types'

export interface ReplayPlayerClock {
  setInterval(handler: () => void, ms: number): ReturnType<typeof setInterval>
  clearInterval(id: ReturnType<typeof setInterval>): void
  now(): number
}

export interface ReplayPlayerOptions {
  readonly speed?: SpeedMultiplier | undefined
  readonly clock?: ReplayPlayerClock | undefined
  readonly tickIntervalMs?: number | undefined
}

const DEFAULT_TICK_INTERVAL_MS = 1000 / TICKS_PER_SECOND
const DEFAULT_FRAME_POLL_MS = 16
const EVENTS_UNAVAILABLE_REASON =
  'Events are not stored in V1 replays and cannot be re-simulated when the engine or configuration version differs.'

const defaultClock: ReplayPlayerClock = {
  setInterval: (handler, ms) => setInterval(handler, ms),
  clearInterval: (id) => clearInterval(id),
  now: () => Date.now(),
}

function findCheckpointIndexAtOrBefore(
  checkpoints: readonly RecordedCheckpoint[],
  tick: number,
): number {
  let result = 0
  for (let i = 0; i < checkpoints.length; i++) {
    if (checkpoints[i]!.tick <= tick) result = i
    else break
  }
  return result
}

function uniqueSorted(values: readonly number[]): readonly number[] {
  return [...new Set(values)].sort((a, b) => a - b)
}

/**
 * Version-aware replay playback controller.
 * - Compatible replays run in `exact` mode through ReplayStepper with full
 *   tick seeking (including across live edits) and deterministic event history.
 * - Incompatible engine/config replays with readable checkpoints run honestly
 *   in `snapshot-only` mode without invoking the current engine.
 * - Incompatible replays without readable checkpoints stay in `unsupported` mode.
 */
export class ReplayPlayer {
  private readonly compatibility: ReplayCompatibility
  private readonly mode: ReplayPlaybackMode
  private readonly clock: ReplayPlayerClock
  private readonly tickIntervalMs: number
  private readonly listeners = new Set<() => void>()

  private stepper: ReplayStepper | null = null
  private replay: Replay | null = null
  private checkpoints: readonly RecordedCheckpoint[] = []
  private checkpointIndex = 0
  private commandTicks: readonly number[] = []

  private speed: SpeedMultiplier
  private playing = false
  private timer: ReturnType<typeof setInterval> | null = null
  private lastTickTimeMs: number | null = null
  private accumulatorMs = 0
  private error: string | null = null
  private disposed = false
  private cachedState: ReplayPlayerState
  private cachedRecording: ReplayRecording | null = null
  private recordingResolved = false

  constructor(input: unknown, options?: ReplayPlayerOptions) {
    this.speed = options?.speed ?? 1
    this.clock = options?.clock ?? defaultClock
    this.tickIntervalMs = options?.tickIntervalMs !== undefined
      && Number.isFinite(options.tickIntervalMs)
      && options.tickIntervalMs > 0
      ? options.tickIntervalMs
      : DEFAULT_TICK_INTERVAL_MS
    this.compatibility = checkReplayCompatibility(input)

    if (this.compatibility.status === 'compatible') {
      try {
        const parsed = parseReplay(input)
        this.replay = parsed
        this.stepper = new ReplayStepper(parsed)
        this.checkpoints = readRecordedCheckpoints(parsed) ?? []
        this.commandTicks = uniqueSorted(parsed.commands.map(envelope => envelope.tick))
        this.mode = 'exact'
      } catch (err) {
        const fallbackCheckpoints = readRecordedCheckpoints(input)
        if (fallbackCheckpoints && fallbackCheckpoints.length > 0) {
          this.checkpoints = fallbackCheckpoints
          this.mode = 'snapshot-only'
          this.error = err instanceof Error
            ? `Exact playback failed validation; falling back to recorded snapshots. ${err.message}`
            : 'Exact playback failed validation; falling back to recorded snapshots.'
        } else {
          this.mode = 'unsupported'
          this.error = err instanceof Error ? err.message : 'Replay failed validation.'
        }
      }
    } else if (this.compatibility.status === 'snapshot-only') {
      this.checkpoints = readRecordedCheckpoints(input) ?? []
      this.mode = this.checkpoints.length > 0 ? 'snapshot-only' : 'unsupported'
      if (this.mode === 'unsupported') {
        this.error = this.compatibility.reason
      }
    } else {
      this.mode = 'unsupported'
      this.error = this.compatibility.reason
    }

    this.cachedState = this.buildState()
  }

  subscribe = (listener: () => void): (() => void) => {
    if (this.disposed) return () => {}
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getState = (): ReplayPlayerState => {
    return this.cachedState
  }

  /** Full deterministic recording for chronological storytelling; cached on first request. */
  getFullRecording(): ReplayRecording | null {
    if (this.disposed) return null
    if (this.recordingResolved) return this.cachedRecording
    this.recordingResolved = true
    if (this.mode === 'exact' && this.replay) {
      let simulation: ReplaySimulation | null = null
      try {
        simulation = simulateReplay(this.replay)
      } catch (err) {
        this.error = err instanceof Error ? err.message : 'Unable to reconstruct full replay history.'
        this.emit()
      }
      if (simulation) {
        this.cachedRecording = {
          mode: 'exact',
          config: this.replay.initialConfig,
          events: simulation.events,
          initialSnapshot: simulation.frames[0]?.snapshot ?? null,
          finalSnapshot: simulation.snapshot,
          throughTick: this.replay.throughTick,
          eventsUnavailableReason: null,
        }
        return this.cachedRecording
      }
      if (this.checkpoints.length > 0) {
        this.cachedRecording = {
          mode: 'snapshot-only',
          config: null,
          events: [],
          initialSnapshot: this.checkpoints[0]!.snapshot,
          finalSnapshot: this.checkpoints.at(-1)!.snapshot,
          throughTick: this.cachedState.throughTick,
          eventsUnavailableReason: this.error ?? EVENTS_UNAVAILABLE_REASON,
        }
        return this.cachedRecording
      }
    }
    if (this.mode === 'snapshot-only' && this.checkpoints.length > 0) {
      this.cachedRecording = {
        mode: 'snapshot-only',
        config: null,
        events: [],
        initialSnapshot: this.checkpoints[0]!.snapshot,
        finalSnapshot: this.checkpoints.at(-1)!.snapshot,
        throughTick: this.cachedState.throughTick,
        eventsUnavailableReason: EVENTS_UNAVAILABLE_REASON,
      }
      return this.cachedRecording
    }
    return null
  }

  play(): void {
    if (this.disposed || this.mode === 'unsupported') return
    if (this.isAtEnd() && (!this.jumpToStart() || this.isAtEnd())) return
    if (this.playing) return
    this.playing = true
    this.accumulatorMs = 0
    this.lastTickTimeMs = this.clock.now()
    this.timer = this.clock.setInterval(() => {
      const now = this.clock.now()
      const elapsed = Math.max(0, now - (this.lastTickTimeMs ?? now))
      this.lastTickTimeMs = now
      this.advance(elapsed)
    }, DEFAULT_FRAME_POLL_MS)
    this.emit()
  }

  pause(): void {
    if (!this.playing && this.timer === null) return
    this.stopPlayback()
    this.emit()
  }

  private stopPlayback(): void {
    this.playing = false
    this.accumulatorMs = 0
    this.lastTickTimeMs = null
    if (this.timer !== null) {
      this.clock.clearInterval(this.timer)
      this.timer = null
    }
  }

  togglePlay(): void {
    if (this.playing) this.pause()
    else this.play()
  }

  setSpeed(speed: SpeedMultiplier): void {
    if (this.disposed || this.speed === speed) return
    this.speed = speed
    this.accumulatorMs = 0
    this.emit()
  }

  /** Deterministically advance playback by elapsed wall-clock milliseconds. */
  advance(elapsedMs: number): number {
    if (this.disposed || !this.playing || !Number.isFinite(elapsedMs) || elapsedMs <= 0) return 0
    if (this.mode === 'unsupported') {
      this.pause()
      return 0
    }
    this.accumulatorMs += elapsedMs * this.speed
    let stepped = 0
    if (this.mode === 'exact') {
      while (this.accumulatorMs >= this.tickIntervalMs) {
        this.accumulatorMs -= this.tickIntervalMs
        if (!this.stepForwardInternal()) {
          this.pause()
          return stepped
        }
        stepped++
      }
    } else if (this.mode === 'snapshot-only') {
      // Move between recorded snapshots using their tick gap at playback speed.
      while (this.checkpointIndex < this.checkpoints.length - 1) {
        const current = this.checkpoints[this.checkpointIndex]!
        const next = this.checkpoints[this.checkpointIndex + 1]!
        const neededMs = Math.max(1, next.tick - current.tick) * this.tickIntervalMs
        if (this.accumulatorMs < neededMs) break
        this.accumulatorMs -= neededMs
        this.checkpointIndex++
        stepped++
      }
    }
    if (this.isAtEnd()) this.pause()
    else if (stepped > 0) this.emit()
    return stepped
  }

  stepForward(): boolean {
    if (this.disposed || this.mode === 'unsupported') return false
    this.pause()
    const hadError = this.error !== null
    this.error = null
    if (this.mode === 'exact') {
      const moved = this.stepForwardInternal()
      if (moved || this.error || hadError) this.emit()
      return moved
    }
    if (this.checkpointIndex >= this.checkpoints.length - 1) {
      if (hadError) this.emit()
      return false
    }
    this.checkpointIndex++
    this.emit()
    return true
  }

  stepBackward(): boolean {
    if (this.disposed || this.mode === 'unsupported') return false
    this.pause()
    const hadError = this.error !== null
    this.error = null
    if (this.mode === 'exact' && this.stepper) {
      const current = this.stepper.getTick()
      if (current <= 0) {
        if (hadError) this.emit()
        return false
      }
      return this.seek(current - 1)
    }
    if (this.checkpointIndex <= 0) {
      if (hadError) this.emit()
      return false
    }
    this.checkpointIndex--
    this.emit()
    return true
  }

  seek(targetTick: number): boolean {
    if (!Number.isFinite(targetTick) || this.disposed || this.mode === 'unsupported') return false
    this.error = null
    if (this.mode === 'exact' && this.stepper && this.replay) {
      const clamped = Math.max(0, Math.min(this.replay.throughTick, Math.trunc(targetTick)))
      try {
        this.stepper.seek(clamped)
        if (this.playing && this.isAtEnd()) this.stopPlayback()
        this.emit()
        return true
      } catch (err) {
        this.stopPlayback()
        this.error = err instanceof ReplaySeekError
          ? err.message
          : (err instanceof Error ? err.message : 'Unable to seek replay.')
        this.emit()
        return false
      }
    }
    if (this.checkpoints.length === 0) return false
    const nextIndex = findCheckpointIndexAtOrBefore(this.checkpoints, targetTick)
    this.checkpointIndex = nextIndex
    if (this.playing && this.isAtEnd()) this.stopPlayback()
    this.emit()
    return true
  }

  jumpToStart(): boolean {
    if (this.disposed) return false
    if (this.mode === 'snapshot-only') {
      if (this.checkpoints.length === 0) return false
      this.pause()
      this.checkpointIndex = 0
      this.emit()
      return true
    }
    return this.seek(0)
  }

  jumpToEnd(): boolean {
    if (this.disposed) return false
    if (this.mode === 'snapshot-only') {
      if (this.checkpoints.length === 0) return false
      this.pause()
      this.checkpointIndex = this.checkpoints.length - 1
      this.emit()
      return true
    }
    if (!this.replay) return false
    return this.seek(this.replay.throughTick)
  }

  jumpToCheckpoint(tick: number): boolean {
    if (this.disposed) return false
    if (this.mode === 'snapshot-only') {
      const idx = this.checkpoints.findIndex(cp => cp.tick === tick)
      if (idx < 0) return false
      this.pause()
      this.checkpointIndex = idx
      this.emit()
      return true
    }
    return this.seek(tick)
  }

  jumpToCommandTick(commandIndex: number): boolean {
    if (this.disposed || this.mode !== 'exact' || !this.replay) return false
    const envelope = this.replay.commands[commandIndex]
    if (!envelope) return false
    return this.seek(envelope.tick)
  }

  jumpToNextEvent(predicate?: (event: Event) => boolean): boolean {
    if (this.disposed) return false
    if (this.mode !== 'exact' || !this.replay || !this.stepper) return false
    const startTick = this.stepper.getTick()
    if (startTick >= this.replay.throughTick) return false
    const match = predicate ?? (() => true)
    try {
      for (;;) {
        const frame = this.stepper.step()
        if (!frame) {
          this.stepper.seek(startTick)
          return false
        }
        if (frame.events.some(match)) {
          this.emit()
          return true
        }
      }
    } catch (err) {
      this.error = err instanceof Error ? err.message : 'Unable to advance to next event.'
      this.pause()
      this.emit()
      return false
    }
  }

  jumpToPrevEvent(predicate?: (event: Event) => boolean): boolean {
    if (this.disposed) return false
    if (this.mode !== 'exact' || !this.stepper) return false
    const currentTick = this.stepper.getTick()
    const match = predicate ?? (() => true)
    const prior = this.stepper.getEvents()
    let target: number | null = null
    for (let i = prior.length - 1; i >= 0; i--) {
      const event = prior[i]!
      if (event.tick < currentTick && match(event)) {
        target = event.tick
        break
      }
    }
    if (target === null) return false
    return this.seek(target)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.listeners.clear()
    this.pause()
  }

  private stepForwardInternal(): boolean {
    if (!this.stepper) return false
    try {
      const frame = this.stepper.step()
      return frame !== null
    } catch (err) {
      this.error = err instanceof ReplaySeekError
        ? err.message
        : (err instanceof Error ? err.message : 'Unable to advance replay.')
      return false
    }
  }

  private isAtEnd(): boolean {
    if (this.mode === 'exact' && this.stepper && this.replay) {
      return this.stepper.isEnded() || this.stepper.getTick() >= this.replay.throughTick
    }
    if (this.mode === 'snapshot-only') {
      return this.checkpointIndex >= this.checkpoints.length - 1
    }
    return true
  }

  private buildState(): ReplayPlayerState {
    if (this.mode === 'exact' && this.stepper && this.replay) {
      const snapshot = this.stepper.getSnapshot()
      const currentCheckpoint = this.checkpoints.find(cp => cp.tick === snapshot.tick) ?? null
      return {
        mode: 'exact',
        exactAvailable: true,
        compatibility: this.compatibility,
        playing: this.playing,
        speed: this.speed,
        tick: snapshot.tick,
        throughTick: this.replay.throughTick,
        snapshot,
        events: [...this.stepper.getEvents()],
        tickEvents: [...this.stepper.getLastTickEvents()],
        eventsUnavailableReason: null,
        commandsApplied: this.stepper.getCommandsApplied(),
        commandTicks: this.commandTicks,
        checkpointTicks: this.checkpoints.map(cp => cp.tick),
        verifiedCheckpointTicks: [...this.stepper.getVerifiedCheckpointTicks()],
        invalidCheckpointTicks: this.compatibility.invalidCheckpointTicks,
        currentCheckpointTick: currentCheckpoint?.tick ?? null,
        currentCheckpointChecksumValid: currentCheckpoint?.checksumValid ?? null,
        ended: this.stepper.isEnded(),
        error: this.error,
        config: this.replay.initialConfig,
        runId: this.replay.runId,
        seed: this.replay.initialConfig.seed,
        scenarioName: this.replay.initialConfig.scenario.name,
        engineVersion: this.replay.engineVersion,
      }
    }

    if (this.mode === 'snapshot-only' && this.checkpoints.length > 0) {
      const current = this.checkpoints[this.checkpointIndex] ?? this.checkpoints[0]!
      const throughTick = this.compatibility.throughTick ?? this.checkpoints.at(-1)!.tick
      return {
        mode: 'snapshot-only',
        exactAvailable: false,
        compatibility: this.compatibility,
        playing: this.playing,
        speed: this.speed,
        tick: current.tick,
        throughTick,
        snapshot: current.snapshot,
        events: [],
        tickEvents: [],
        eventsUnavailableReason: EVENTS_UNAVAILABLE_REASON,
        commandsApplied: 0,
        commandTicks: [],
        checkpointTicks: this.checkpoints.map(cp => cp.tick),
        verifiedCheckpointTicks: this.checkpoints
          .filter(cp => cp.checksumValid)
          .map(cp => cp.tick),
        invalidCheckpointTicks: this.compatibility.invalidCheckpointTicks,
        currentCheckpointTick: current.tick,
        currentCheckpointChecksumValid: current.checksumValid,
        ended: current.snapshot.status === 'ended',
        error: this.error,
        config: null,
        runId: this.compatibility.runId as RunId | null,
        seed: this.compatibility.seed,
        scenarioName: this.compatibility.scenarioName,
        engineVersion: this.compatibility.engineVersion,
      }
    }

    return {
      mode: 'unsupported',
      exactAvailable: false,
      compatibility: this.compatibility,
      playing: false,
      speed: this.speed,
      tick: 0,
      throughTick: this.compatibility.throughTick ?? 0,
      snapshot: null,
      events: [],
      tickEvents: [],
      eventsUnavailableReason: this.compatibility.reason || 'This replay cannot be played in this build.',
      commandsApplied: 0,
      commandTicks: [],
      checkpointTicks: [],
      verifiedCheckpointTicks: [],
      invalidCheckpointTicks: this.compatibility.invalidCheckpointTicks,
      currentCheckpointTick: null,
      currentCheckpointChecksumValid: null,
      ended: false,
      error: this.error ?? this.compatibility.reason,
      config: null,
      runId: this.compatibility.runId as RunId | null,
      seed: this.compatibility.seed,
      scenarioName: this.compatibility.scenarioName,
      engineVersion: this.compatibility.engineVersion,
    }
  }

  private emit(): void {
    this.cachedState = this.buildState()
    for (const listener of this.listeners) listener()
  }
}

export function createReplayPlayer(
  input: unknown,
  options?: ReplayPlayerOptions,
): ReplayPlayer {
  return new ReplayPlayer(input, options)
}

export type { Configuration, Event, Replay, Snapshot }
