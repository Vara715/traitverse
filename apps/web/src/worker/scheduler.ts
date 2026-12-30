import { TICKS_PER_SECOND } from '@traitverse/schema/index'

export const SPEED_MULTIPLIERS = [0.5, 1, 2, 5, 10] as const
export type SpeedMultiplier = (typeof SPEED_MULTIPLIERS)[number]

export const DEFAULT_MAX_CATCH_UP_TICKS = 10
export const DEFAULT_LAG_REPORT_INTERVAL_MS = 250
export const DEFAULT_MAX_TURN_DURATION_MS = 32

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

export interface SchedulerMetrics {
  readonly flushes: number
  readonly executedTicks: number
  readonly droppedTicks: number
  readonly deferredTicks: number
  readonly turnYields: number
  readonly laggedFlushes: number
  readonly emittedLagReports: number
  readonly suppressedLagReports: number
  readonly peakBacklogTicks: number
  readonly lastWorkDurationMs: number
  readonly maxWorkDurationMs: number
  /** Whole wall intervals due now, including elapsed time since the last turn. */
  readonly dueTicks: number
  /** Admitted work still waiting at the last accounting boundary. */
  readonly backlogTicks: number
  readonly debtTicks: number
  readonly lastFlushAtMs: number | null
}

export interface TickSchedulerOptions {
  readonly onTick: () => boolean
  readonly getTick: () => number
  readonly canRun?: (() => boolean) | undefined
  /** Wait for delivery credit without scheduling a busy loop. */
  readonly canDeliver?: (() => boolean) | undefined
  readonly canStep?: (() => boolean) | undefined
  readonly onLag?: ((report: LagReport) => void) | undefined
  readonly onError?: ((error: unknown) => void) | undefined
  readonly onFlushStart?: (() => void) | undefined
  readonly onFlushEnd?: (() => void) | undefined
  readonly clock?: SchedulerClock | undefined
  readonly speed?: SpeedMultiplier | undefined
  readonly maxCatchUpTicks?: number | undefined
  readonly maxTurnDurationMs?: number | undefined
  readonly lagReportIntervalMs?: number | undefined
}

export const defaultSchedulerClock: SchedulerClock = {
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
  private readonly canDeliver: () => boolean
  private readonly canStep: () => boolean
  private readonly onLag: ((report: LagReport) => void) | undefined
  private readonly onError: ((error: unknown) => void) | undefined
  private readonly onFlushStart: (() => void) | undefined
  private readonly onFlushEnd: (() => void) | undefined
  private readonly clock: SchedulerClock
  private readonly maxCatchUpTicks: number
  private readonly maxTurnDurationMs: number
  private readonly lagReportIntervalMs: number

  private speed: SpeedMultiplier
  private running = false
  private disposed = false
  private timer: { handle: unknown } | null = null
  private lastWallMs: number | null = null
  private debtTicks = 0
  private lastLagReportAtMs: number | null = null
  private lastLagReport: LagReport | null = null
  private pendingLag: LagReport | null = null
  private flushing = false
  private startGeneration = 0
  private resetGeneration = 0
  private flushes = 0
  private executedTicksTotal = 0
  private droppedTicksTotal = 0
  private deferredTicksTotal = 0
  private turnYieldsTotal = 0
  private laggedFlushesTotal = 0
  private emittedLagReportsTotal = 0
  private suppressedLagReportsTotal = 0
  private peakBacklogTicks = 0
  private lastWorkDurationMs = 0
  private maxWorkDurationMs = 0
  private lastFlushAtMs: number | null = null

  constructor(options: TickSchedulerOptions) {
    this.onTick = options.onTick
    this.getTick = options.getTick
    this.canRun = options.canRun ?? (() => true)
    this.canDeliver = options.canDeliver ?? (() => true)
    this.canStep = options.canStep ?? this.canRun
    this.onLag = options.onLag
    this.onError = options.onError
    this.onFlushStart = options.onFlushStart
    this.onFlushEnd = options.onFlushEnd
    this.clock = options.clock ?? defaultSchedulerClock
    this.speed = options.speed ?? 1
    if (!isSpeedMultiplier(this.speed)) {
      throw new RangeError(`Unsupported speed multiplier: ${String(this.speed)}`)
    }
    this.maxCatchUpTicks = validatePositiveInt(
      options.maxCatchUpTicks ?? DEFAULT_MAX_CATCH_UP_TICKS,
      'maxCatchUpTicks',
    )
    this.maxTurnDurationMs = validateNonNegativeInt(
      options.maxTurnDurationMs ?? DEFAULT_MAX_TURN_DURATION_MS,
      'maxTurnDurationMs',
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

  getMetrics(): SchedulerMetrics {
    return {
      flushes: this.flushes,
      executedTicks: this.executedTicksTotal,
      droppedTicks: this.droppedTicksTotal,
      deferredTicks: this.deferredTicksTotal,
      turnYields: this.turnYieldsTotal,
      laggedFlushes: this.laggedFlushesTotal,
      emittedLagReports: this.emittedLagReportsTotal,
      suppressedLagReports: this.suppressedLagReportsTotal,
      peakBacklogTicks: this.peakBacklogTicks,
      lastWorkDurationMs: this.lastWorkDurationMs,
      maxWorkDurationMs: this.maxWorkDurationMs,
      dueTicks: Math.floor(this.projectedDebt(this.safeNow()) + 1e-9),
      backlogTicks: this.getBacklogTicks(),
      debtTicks: this.debtTicks,
      lastFlushAtMs: this.lastFlushAtMs,
    }
  }

  start(): boolean {
    if (this.disposed || this.running || !this.canRun()) return false
    const now = this.safeNow()
    this.startGeneration++
    this.running = true
    this.debtTicks = 0
    this.lastWallMs = now
    this.lastLagReportAtMs = null
    this.scheduleNext(now)
    return true
  }

  pause(): void {
    this.running = false
    this.clearTimer()
    this.debtTicks = 0
    this.lastWallMs = null
    this.lastLagReportAtMs = null
  }

  /** A blocked worker is woken by delivery acknowledgements, never by polling. */
  wake(): void {
    if (this.running && !this.flushing && !this.timer) this.scheduleNext()
  }

  resetClock(): void {
    this.resetGeneration++
    this.clearTimer()
    this.debtTicks = 0
    this.lastLagReportAtMs = null
    this.lastLagReport = null
    this.pendingLag = null
    this.flushes = 0
    this.executedTicksTotal = 0
    this.droppedTicksTotal = 0
    this.deferredTicksTotal = 0
    this.turnYieldsTotal = 0
    this.laggedFlushesTotal = 0
    this.emittedLagReportsTotal = 0
    this.suppressedLagReportsTotal = 0
    this.peakBacklogTicks = 0
    this.lastWorkDurationMs = 0
    this.maxWorkDurationMs = 0
    this.lastFlushAtMs = null
    const now = this.running && !this.disposed && this.canRun() ? this.safeNow() : null
    this.lastWallMs = now
    if (now !== null) {
      this.scheduleNext(now)
    }
  }

  setSpeed(multiplier: SpeedMultiplier): void {
    if (!isSpeedMultiplier(multiplier)) {
      throw new RangeError(`Unsupported speed multiplier: ${String(multiplier)}`)
    }
    if (multiplier === this.speed) return
    if (this.running && !this.disposed) {
      if (!this.canRun()) {
        this.pause()
        this.speed = multiplier
        return
      }
      const now = this.safeNow()
      const elapsedMs = this.lastWallMs === null ? 0 : Math.max(0, now - this.lastWallMs)
      const oldSpeed = this.speed
      const oldIntervalMs = tickIntervalMsFor(oldSpeed)
      const start = this.startGeneration
      const generation = this.resetGeneration
      this.speed = multiplier
      this.lastWallMs = now
      if (elapsedMs > 0) {
        this.debtTicks += elapsedMs / oldIntervalMs
        const backlogTicks = Math.floor(this.debtTicks + 1e-9)
        if (backlogTicks > this.peakBacklogTicks) this.peakBacklogTicks = backlogTicks
        if (backlogTicks > this.maxCatchUpTicks) {
          const droppedTicks = backlogTicks - this.maxCatchUpTicks
          this.debtTicks = Math.max(0, this.debtTicks - droppedTicks)
          this.droppedTicksTotal += droppedTicks
          this.laggedFlushesTotal++
          const report: LagReport = {
            tick: this.getTick(),
            speed: oldSpeed,
            elapsedMs,
            backlogTicks,
            catchUpTicks: 0,
            droppedTicks,
            behindMs: droppedTicks * oldIntervalMs,
            maxCatchUpTicks: this.maxCatchUpTicks,
            lastStepDurationMs: 0,
            lagged: true,
            atMs: now,
          }
          this.lastLagReport = report
          this.emitLag(report)
        }
      }
      if (!this.flushing && this.startGeneration === start
          && this.resetGeneration === generation && this.speed === multiplier) {
        this.scheduleNext(now)
      }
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
    const generation = this.resetGeneration
    let advanced = 0
    for (let i = 0; i < count; i++) {
      if (this.running || this.disposed || this.resetGeneration !== generation || !this.canStep()) break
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
    const rawCurrentMs = nowMs !== undefined ? nowMs : this.safeNow()
    const currentMs = Number.isFinite(rawCurrentMs) ? rawCurrentMs : (this.lastWallMs ?? 0)
    const elapsedMs = this.lastWallMs === null ? 0 : Math.max(0, currentMs - this.lastWallMs)
    this.lastWallMs = currentMs

    const speed = this.speed
    const intervalMs = tickIntervalMsFor(speed)
    this.debtTicks += elapsedMs / intervalMs

    const backlogTicks = Math.floor(this.debtTicks + 1e-9)
    if (backlogTicks > this.peakBacklogTicks) this.peakBacklogTicks = backlogTicks
    const catchUpTicks = Math.min(backlogTicks, this.maxCatchUpTicks)
    const droppedTicks = backlogTicks > this.maxCatchUpTicks ? backlogTicks - this.maxCatchUpTicks : 0
    // Retire each admitted interval only as its tick starts. Keep fractional
    // progress and all unstarted ticks across time and delivery yields.
    this.debtTicks = Math.max(0, this.debtTicks - droppedTicks)

    let executedTicks = 0
    const start = this.startGeneration
    let keepGoing = true
    const generation = this.resetGeneration
    const workStartMs = this.safeNow()
    try {
      this.onFlushStart?.()
      while (executedTicks < catchUpTicks) {
        if (this.disposed || this.resetGeneration !== generation || !this.running || this.startGeneration !== start) break
        if (!this.canRun()) {
          keepGoing = false
          break
        }
        const outOfTime = executedTicks > 0 && this.maxTurnDurationMs > 0
          && this.safeNow() - workStartMs >= this.maxTurnDurationMs
        if (outOfTime || !this.canDeliver()) {
          this.deferredTicksTotal += catchUpTicks - executedTicks
          this.turnYieldsTotal++
          break
        }
        this.debtTicks = Math.max(0, this.debtTicks - 1)
        executedTicks++
        keepGoing = this.onTick()
        if (!keepGoing) break
      }
      if (!this.disposed && this.resetGeneration === generation) this.onFlushEnd?.()
    } catch (error) {
      this.pause()
      if (this.onError) this.onError(error)
      else throw error
      return null
    } finally {
      this.flushing = false
    }
    if (this.disposed || this.resetGeneration !== generation) return null

    const afterMs = this.safeNow()
    const workDurationMs = Math.max(0, afterMs - workStartMs)
    this.flushes++
    this.executedTicksTotal += executedTicks
    this.droppedTicksTotal += droppedTicks
    this.lastWorkDurationMs = workDurationMs
    if (workDurationMs > this.maxWorkDurationMs) this.maxWorkDurationMs = workDurationMs
    this.lastFlushAtMs = afterMs

    const remainingDebtMs = this.debtTicks * intervalMs
    const droppedMs = droppedTicks * intervalMs
    const slowWork = executedTicks > 0 && workDurationMs > intervalMs * Math.max(1, executedTicks)
    const behindMs = Math.max(droppedMs + remainingDebtMs, slowWork ? workDurationMs - intervalMs * executedTicks : 0)
    const lagged = droppedTicks > 0 || slowWork || this.getBacklogTicks() > 0

    // An in-turn pause/resume owns its new timer. The interrupted turn still
    // owes the client an accounting of discarded intervals for this run.
    if (this.startGeneration === start) {
      if (!keepGoing || !this.canRun()) {
        this.pause()
      } else if (this.running && !this.disposed) {
        this.scheduleNext(afterMs)
      }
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
      this.laggedFlushesTotal++
      this.emitLag(report)
    } else if (this.pendingLag && this.canReport(afterMs)) {
      this.flushPendingLag()
    }
    return report
  }

  dispose(): void {
    this.pause()
    this.disposed = true
    this.pendingLag = null
  }

  private safeNow(): number {
    const value = this.clock.now()
    if (Number.isFinite(value)) return value
    return this.lastWallMs ?? 0
  }

  private canReport(now: number): boolean {
    return this.lastLagReportAtMs === null || now < this.lastLagReportAtMs
      || now - this.lastLagReportAtMs >= this.lagReportIntervalMs
  }

  // Slow-work samples may be omitted. Discarded wall intervals must reach
  // the client exactly once so it can rebase its wall-clock estimate.
  private emitLag(report: LagReport): void {
    if (!this.onLag) return
    const prior = this.pendingLag
    const combined = prior ? {
      ...report,
      droppedTicks: prior.droppedTicks + report.droppedTicks,
      backlogTicks: Math.max(prior.backlogTicks, report.backlogTicks),
      behindMs: prior.behindMs + report.behindMs,
    } : report
    if (!this.canReport(report.atMs)) {
      this.suppressedLagReportsTotal++
      if (report.droppedTicks > 0) this.pendingLag = combined
      return
    }
    this.pendingLag = null
    this.lastLagReportAtMs = report.atMs
    this.emittedLagReportsTotal++
    this.onLag(combined)
  }

  flushPendingLag(): void {
    if (this.pendingLag && !this.disposed) {
      const report = this.pendingLag
      this.pendingLag = null
      this.lastLagReportAtMs = null
      this.emitLag({ ...report, tick: this.getTick(), atMs: this.safeNow() })
    }
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      this.clock.clearTimeout(this.timer.handle)
      this.timer = null
    }
  }

  private projectedDebt(nowMs: number): number {
    const elapsed = this.lastWallMs === null ? 0 : Math.max(0, nowMs - this.lastWallMs)
    return this.debtTicks + elapsed / tickIntervalMsFor(this.speed)
  }

  private scheduleNext(nowMs?: number): void {
    this.clearTimer()
    if (this.disposed || !this.running || !this.canDeliver()) return
    const intervalMs = tickIntervalMsFor(this.speed)
    const remainingTicks = Math.max(0, 1 - this.projectedDebt(nowMs ?? this.safeNow()))
    const delayMs = Math.max(0, remainingTicks * intervalMs)
    const timer: { handle: unknown } = { handle: null }
    this.timer = timer
    timer.handle = this.clock.setTimeout(() => {
      if (this.timer !== timer) return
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
