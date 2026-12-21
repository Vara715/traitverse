import { TICKS_PER_SECOND } from '@traitverse/schema/index'

export const SPEED_MULTIPLIERS = [0.5, 1, 2, 5, 10] as const
export type SpeedMultiplier = (typeof SPEED_MULTIPLIERS)[number]

export const DEFAULT_MAX_CATCH_UP_TICKS = 10
export const DEFAULT_LAG_REPORT_INTERVAL_MS = 250

export function isSpeedMultiplier(value: unknown): value is SpeedMultiplier {
  return value === 0.5 || value === 1 || value === 2 || value === 5 || value === 10
}

export interface SchedulerClock {
  now(): number
  setTimeout(callback: () => void, delayMs: number): unknown
  clearTimeout(handle: unknown): void
}

export interface LagReport {
  readonly tick: number
  readonly speed: SpeedMultiplier
  readonly elapsedMs: number
  readonly backlogTicks: number
  readonly catchUpTicks: number
  readonly droppedTicks: number
  readonly behindMs: number
  readonly maxCatchUpTicks: number
  readonly lastStepDurationMs: number
  readonly lagged: boolean
  readonly atMs: number
}

export interface TickSchedulerOptions {
  readonly onTick: () => boolean
  readonly getTick: () => number
  readonly canRun?: (() => boolean) | undefined
  readonly canStep?: (() => boolean) | undefined
  readonly onLag?: ((report: LagReport) => void) | undefined
  readonly onError?: ((error: unknown) => void) | undefined
  readonly clock?: SchedulerClock | undefined
  readonly speed?: SpeedMultiplier | undefined
  readonly maxCatchUpTicks?: number | undefined
  readonly lagReportIntervalMs?: number | undefined
}

const defaultClock: SchedulerClock = {
  now: () => (typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now()),
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

function validatePositiveInt(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${label} must be a positive safe integer`)
  }
  return value
}

function validateNonNegativeInt(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative safe integer`)
  }
  return value
}

function tickIntervalMsFor(speed: SpeedMultiplier): number {
  return 1000 / (TICKS_PER_SECOND * speed)
}

export class TickScheduler {
  private readonly onTick: () => boolean
  private readonly getTick: () => number
  private readonly canRun: () => boolean
  private readonly canStep: () => boolean
  private readonly onLag: ((report: LagReport) => void) | undefined
  private readonly onError: ((error: unknown) => void) | undefined
  private readonly clock: SchedulerClock
  private readonly maxCatchUpTicks: number
  private readonly lagReportIntervalMs: number

  private speed: SpeedMultiplier
  private running = false
  private disposed = false
  private timer: unknown = null
  private lastWallMs: number | null = null
  private debtTicks = 0
  private lastLagReportAtMs: number | null = null
  private lastLagReport: LagReport | null = null
  private flushing = false

  constructor(options: TickSchedulerOptions) {
    this.onTick = options.onTick
    this.getTick = options.getTick
    this.canRun = options.canRun ?? (() => true)
    this.canStep = options.canStep ?? this.canRun
    this.onLag = options.onLag
    this.onError = options.onError
    this.clock = options.clock ?? defaultClock
    this.speed = options.speed ?? 1
    if (!isSpeedMultiplier(this.speed)) {
      throw new RangeError(`Unsupported speed multiplier: ${String(this.speed)}`)
    }
    this.maxCatchUpTicks = validatePositiveInt(
      options.maxCatchUpTicks ?? DEFAULT_MAX_CATCH_UP_TICKS,
      'maxCatchUpTicks',
    )
    this.lagReportIntervalMs = validateNonNegativeInt(
      options.lagReportIntervalMs ?? DEFAULT_LAG_REPORT_INTERVAL_MS,
      'lagReportIntervalMs',
    )
  }

  isRunning(): boolean {
    return this.running
  }

  isDisposed(): boolean {
    return this.disposed
  }

  getSpeed(): SpeedMultiplier {
    return this.speed
  }

  getBacklogTicks(): number {
    return Math.floor(this.debtTicks + 1e-9)
  }

  getLastLagReport(): LagReport | null {
    return this.lastLagReport
  }

  start(): boolean {
    if (this.disposed || this.running || !this.canRun()) return false
    this.running = true
    this.debtTicks = 0
    this.lastWallMs = this.clock.now()
    this.lastLagReportAtMs = null
    this.scheduleNext()
    return true
  }

  pause(): void {
    this.running = false
    this.clearTimer()
    this.debtTicks = 0
    this.lastWallMs = null
    this.lastLagReportAtMs = null
  }

  resetClock(): void {
    this.clearTimer()
    this.debtTicks = 0
    this.lastLagReportAtMs = null
    this.lastLagReport = null
    this.lastWallMs = this.running ? this.clock.now() : null
    if (this.running && !this.disposed && this.canRun()) {
      this.scheduleNext()
    }
  }

  setSpeed(multiplier: SpeedMultiplier): void {
    if (!isSpeedMultiplier(multiplier)) {
      throw new RangeError(`Unsupported speed multiplier: ${String(multiplier)}`)
    }
    if (multiplier === this.speed) return
    if (this.running && !this.disposed) {
      const now = this.clock.now()
      const elapsedMs = this.lastWallMs === null ? 0 : Math.max(0, now - this.lastWallMs)
      const oldIntervalMs = tickIntervalMsFor(this.speed)
      this.lastWallMs = now
      if (elapsedMs > 0) {
        this.debtTicks += elapsedMs / oldIntervalMs
        const backlogTicks = Math.floor(this.debtTicks + 1e-9)
        if (backlogTicks > this.maxCatchUpTicks) {
          const droppedTicks = backlogTicks - this.maxCatchUpTicks
          this.debtTicks = this.maxCatchUpTicks
          this.emitLag({
            tick: this.getTick(),
            speed: this.speed,
            elapsedMs,
            backlogTicks,
            catchUpTicks: 0,
            droppedTicks,
            behindMs: droppedTicks * oldIntervalMs,
            maxCatchUpTicks: this.maxCatchUpTicks,
            lastStepDurationMs: 0,
            lagged: true,
            atMs: now,
          })
        }
      }
      this.speed = multiplier
      this.scheduleNext()
      return
    }
    this.speed = multiplier
  }

  /** Advance exactly one simulation tick directly, independent of wall-clock time or speed. */
  stepOnce(): boolean {
    if (this.disposed) throw new Error('Scheduler has been disposed')
    if (this.running) throw new Error('Pause before single-stepping')
    if (!this.canStep()) return false
    return this.onTick()
  }

  /** Advance whole simulation ticks directly for headless callers. */
  advanceTicks(count: number): number {
    if (this.disposed) throw new Error('Scheduler has been disposed')
    if (this.running) throw new Error('Pause before advancing ticks directly')
    validateNonNegativeInt(count, 'count')
    let advanced = 0
    for (let i = 0; i < count; i++) {
      if (this.disposed || !this.canStep()) break
      advanced++
      const keepGoing = this.onTick()
      if (!keepGoing) break
    }
    return advanced
  }

  /** Run one wall-clock scheduling cycle with bounded catch-up and lag reporting. */
  flush(nowMs?: number): LagReport | null {
    if (this.disposed || !this.running || this.flushing) return null
    if (!this.canRun()) {
      this.pause()
      return null
    }
    this.clearTimer()
    this.flushing = true
    const currentMs = nowMs ?? this.clock.now()
    const elapsedMs = this.lastWallMs === null ? 0 : Math.max(0, currentMs - this.lastWallMs)
    this.lastWallMs = currentMs

    const speed = this.speed
    const intervalMs = tickIntervalMsFor(speed)
    this.debtTicks += elapsedMs / intervalMs

    const backlogTicks = Math.floor(this.debtTicks + 1e-9)
    const catchUpTicks = Math.min(backlogTicks, this.maxCatchUpTicks)
    const droppedTicks = backlogTicks > this.maxCatchUpTicks ? backlogTicks - this.maxCatchUpTicks : 0
    if (droppedTicks > 0) {
      this.debtTicks = 0
    } else {
      this.debtTicks = Math.max(0, this.debtTicks - catchUpTicks)
    }

    let executedTicks = 0
    let keepGoing = true
    const workStartMs = this.clock.now()
    try {
      for (let i = 0; i < catchUpTicks; i++) {
        if (this.disposed || !this.running || !this.canRun()) {
          keepGoing = false
          break
        }
        executedTicks++
        keepGoing = this.onTick()
        if (!keepGoing) break
      }
    } catch (error) {
      this.pause()
      if (this.onError) this.onError(error)
      else throw error
      return null
    } finally {
      this.flushing = false
    }

    const afterMs = this.clock.now()
    const workDurationMs = Math.max(0, afterMs - workStartMs)
    const remainingDebtMs = this.debtTicks * intervalMs
    const droppedMs = droppedTicks * intervalMs
    const slowWork = executedTicks > 0 && workDurationMs > intervalMs * Math.max(1, executedTicks)
    const behindMs = Math.max(droppedMs + remainingDebtMs, slowWork ? workDurationMs - intervalMs * executedTicks : 0)
    const lagged = droppedTicks > 0 || slowWork

    if (!keepGoing || !this.canRun()) {
      this.pause()
    } else if (this.running && !this.disposed) {
      this.scheduleNext()
    }

    const report: LagReport = {
      tick: this.getTick(),
      speed,
      elapsedMs,
      backlogTicks,
      catchUpTicks: executedTicks,
      droppedTicks,
      behindMs,
      maxCatchUpTicks: this.maxCatchUpTicks,
      lastStepDurationMs: workDurationMs,
      lagged,
      atMs: afterMs,
    }
    this.lastLagReport = report
    if (lagged) {
      this.emitLag(report)
    } else {
      this.lastLagReportAtMs = null
    }
    return report
  }

  dispose(): void {
    this.pause()
    this.disposed = true
  }

  private emitLag(report: LagReport): void {
    if (!this.onLag) return
    if (
      this.lastLagReportAtMs !== null
      && report.atMs - this.lastLagReportAtMs < this.lagReportIntervalMs
    ) {
      return
    }
    this.lastLagReportAtMs = report.atMs
    this.onLag(report)
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      this.clock.clearTimeout(this.timer)
      this.timer = null
    }
  }

  private scheduleNext(): void {
    this.clearTimer()
    if (this.disposed || !this.running) return
    const intervalMs = tickIntervalMsFor(this.speed)
    const remainingTicks = Math.max(0, 1 - this.debtTicks)
    const delayMs = Math.max(0, remainingTicks * intervalMs)
    this.timer = this.clock.setTimeout(() => {
      this.timer = null
      this.flush()
    }, delayMs)
  }
}

export function createTickScheduler(options: TickSchedulerOptions): TickScheduler {
  return new TickScheduler(options)
}

const LAG_MESSAGE_PATTERN = /^Scheduler lag: dropped=(\d+) backlog=(\d+) maxCatchUp=(\d+) behindMs=(\d+)$/

export interface ParsedLagMessage {
  readonly droppedTicks: number
  readonly backlogTicks: number
  readonly maxCatchUpTicks: number
  readonly behindMs: number
}

export function formatLagMessage(report: LagReport): string {
  return `Scheduler lag: dropped=${report.droppedTicks} backlog=${report.backlogTicks} maxCatchUp=${report.maxCatchUpTicks} behindMs=${Math.round(Math.max(0, report.behindMs))}`
}

export function parseLagMessage(message: string): ParsedLagMessage | null {
  const match = LAG_MESSAGE_PATTERN.exec(message)
  if (!match) return null
  const droppedTicks = Number(match[1])
  const backlogTicks = Number(match[2])
  const maxCatchUpTicks = Number(match[3])
  const behindMs = Number(match[4])
  if (
    !Number.isSafeInteger(droppedTicks)
    || !Number.isSafeInteger(backlogTicks)
    || !Number.isSafeInteger(maxCatchUpTicks)
    || !Number.isSafeInteger(behindMs)
  ) {
    return null
  }
  return { droppedTicks, backlogTicks, maxCatchUpTicks, behindMs }
}
