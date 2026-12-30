import {
  PROTOCOL_VERSION,
  TICKS_PER_SECOND,
  parseConfiguration,
  parseWorkerResponse,
} from '../../../packages/schema/src/index'
import type {
  Configuration,
  Event,
  RunId,
  Snapshot,
  WorldObject,
} from '../../../packages/schema/src/index'
import { describe, expect, it, vi } from 'vitest'
import { Run } from '../../../packages/core/src/simulation/run'
import { committedReplay } from '../../../packages/core/src/simulation/replay'
import { ENABLE_FRAME_WINDOW, FRAME_WINDOW, isScheduledFrame } from '../../../apps/web/src/worker/delivery'
import { ATTACH_TELEMETRY_KIND, TELEMETRY_CONSUMED, TELEMETRY_MESSAGE_KIND, createTelemetrySimulationClient } from '../../../apps/web/src/worker/telemetry'
import {
  SPEED_MULTIPLIERS,
  TickScheduler,
  createWorkerRuntime,
  isAttachTelemetryMessage,
  isTelemetryMessage,
} from '../../../apps/web/src/worker/index'
import type { LagReport, SchedulerClock, SpeedMultiplier } from '../../../apps/web/src/worker/index'
import {
  createSimulationClient,
  selectFirstGoalCrossings,
  selectRunResult,
} from '../../../apps/web/src/simulation-client/client'
import { createBrowserSimulationClient, createWorkerTransport } from '../../../apps/web/src/simulation-client/browser'
import { createHeadlessSimulationClient } from '../../../apps/web/src/simulation-client/headless'
import type { WorkerTransport } from '../../../apps/web/src/simulation-client/types'

interface ScheduledTask {
  readonly id: number
  readonly atMs: number
  readonly callback: () => void
  cancelled: boolean
}

function createFakeClock(startMs = 0) {
  let nowMs = startMs
  let nextId = 1
  const tasks: ScheduledTask[] = []
  const delays: number[] = []

  const clock: SchedulerClock = {
    now: () => nowMs,
    setTimeout(callback, delayMs) {
      delays.push(delayMs)
      const task: ScheduledTask = {
        id: nextId++,
        atMs: nowMs + Math.max(0, delayMs),
        callback,
        cancelled: false,
      }
      tasks.push(task)
      return task
    },
    clearTimeout(handle) {
      const task = handle as ScheduledTask
      task.cancelled = true
    },
  }

  function advanceBy(ms: number) {
    const targetMs = nowMs + ms
    for (;;) {
      const ready = tasks
        .filter((task) => !task.cancelled && task.atMs <= targetMs)
        .sort((a, b) => a.atMs - b.atMs || a.id - b.id)[0]
      if (!ready) break
      ready.cancelled = true
      nowMs = ready.atMs
      ready.callback()
    }
    nowMs = targetMs
  }

  function jumpClock(ms: number) {
    nowMs += ms
  }

  return {
    clock,
    delays,
    advanceBy,
    jumpClock,
    getNow: () => nowMs,
  }
}

function createMockTransport() {
  const messageListeners = new Set<(data: unknown) => void>()
  const errorListeners = new Set<(error: { message: string }) => void>()
  const messageErrorListeners = new Set<() => void>()
  const sent: unknown[] = []
  let terminateCount = 0

  const transport: WorkerTransport = {
    postMessage(message) {
      if (terminateCount > 0) throw new Error('Mock transport terminated')
      sent.push(message)
    },
    onMessage(listener) {
      if (terminateCount > 0) return () => {}
      messageListeners.add(listener)
      return () => { messageListeners.delete(listener) }
    },
    onError(listener) {
      if (terminateCount > 0) return () => {}
      errorListeners.add(listener)
      return () => { errorListeners.delete(listener) }
    },
    onMessageError(listener) {
      if (terminateCount > 0) return () => {}
      messageErrorListeners.add(listener)
      return () => { messageErrorListeners.delete(listener) }
    },
    terminate() {
      terminateCount++
      messageListeners.clear()
      errorListeners.clear()
      messageErrorListeners.clear()
    },
  }

  return {
    transport,
    sent,
    getTerminateCount: () => terminateCount,
    emitMessage: (data: unknown) => {
      for (const listener of messageListeners) listener(data)
    },
    emitError: (message: string) => {
      for (const listener of errorListeners) listener({ message })
    },
  }
}

const goal: WorldObject = {
  id: 'exit',
  kind: 'goal',
  active: true,
  position: { x: 28, y: 0 },
  width: 2,
  height: 16,
  actionIds: ['walk'],
}

const marker: WorldObject = {
  id: 'marker',
  kind: 'checkpoint',
  active: true,
  position: { x: 10, y: 4 },
  width: 1,
  height: 2,
  actionIds: [],
}

function makeConfig(tickLimit = 240, objects: WorldObject[] = [goal]): Configuration {
  const ids = ['ada', 'sol']
  return parseConfiguration({
    kind: 'configuration',
    configVersion: 1,
    seed: 20261220,
    scenario: {
      id: 'scheduler-course',
      name: 'Scheduler Course',
      width: 32,
      height: 16,
      tickLimit,
      objects,
      starts: ids.map((templateId, i) => ({ templateId, position: { x: 2, y: 5 + i * 6 } })),
      objectives: [{ id: 'finish', name: 'Finish', completeWhen: { op: 'atObject', objectId: goal.id } }],
    },
    traits: [{ id: 'focus', name: 'Focus', description: '', color: '#123456', modifiers: [] }],
    characters: ids.map((id) => ({ id, name: id, color: '#123456', traits: [{ traitId: 'focus', intensity: 1 }] })),
    actions: [{
      id: 'walk',
      name: 'Walk',
      handler: 'move',
      durationTicks: 1,
      energyCost: 0,
      interruptible: true,
      precondition: { op: 'always' },
      effects: [],
    }],
  })
}

const header = (requestId: number | null, runId: RunId) => ({
  protocolVersion: PROTOCOL_VERSION,
  requestId,
  runId,
})

function makeSnapshot(runId: RunId, tick: number, status: Snapshot['status'] = 'running'): Snapshot {
  return {
    runId,
    tick,
    status,
    objects: [],
    agents: ['ada', 'sol'].map((id) => ({
      id: `agent:${id}` as const,
      position: { x: 2, y: 2 },
      radius: 0.5,
      energy: 1,
      result: status === 'ended' ? { status: 'dnf' as const } : { status: 'active' as const },
      lastDecision: null,
    })),
  }
}

describe('TickScheduler pacing, throttling, and bounded turns', () => {
  it('shows demand while delivery is blocked without committing or dropping any intervals', () => {
    const fake = createFakeClock()
    let credit = false
    let tick = 0
    const scheduler = new TickScheduler({
      clock: fake.clock, canDeliver: () => credit,
      getTick: () => tick, onTick: () => { tick++; return true },
    })
    scheduler.start()
    fake.advanceBy(1000)
    expect(fake.delays).toHaveLength(0)
    expect(scheduler.getMetrics()).toMatchObject({ dueTicks: 30, executedTicks: 0, droppedTicks: 0 })
    credit = true
    scheduler.wake()
    scheduler.wake()
    expect(fake.delays).toEqual([0])
    fake.advanceBy(0)
    expect(scheduler.getMetrics()).toMatchObject({ dueTicks: 0, executedTicks: 10, droppedTicks: 20 })
    scheduler.dispose()
  })

  it('enforces lagReportIntervalMs even when slow and fast ticks alternate', () => {
    const fake = createFakeClock()
    let tick = 0
    const reports: LagReport[] = []
    const intervalMs = 1000 / TICKS_PER_SECOND
    const scheduler = new TickScheduler({
      clock: fake.clock,
      speed: 1,
      lagReportIntervalMs: 250,
      getTick: () => tick,
      onTick: () => {
        tick++
        const costMs = (tick - 1) % 6 === 0 ? intervalMs + 6 : 1
        fake.jumpClock(costMs)
        return tick < 180
      },
      onLag: (report) => reports.push(report),
    })

    scheduler.start()
    while (scheduler.isRunning()) {
      const delay = fake.delays.at(-1) ?? 0
      fake.jumpClock(Math.max(0, delay))
      scheduler.flush(fake.getNow())
    }

    expect(tick).toBe(180)
    expect(reports.length).toBeGreaterThan(0)
    for (let i = 1; i < reports.length; i++) {
      expect(reports[i]!.atMs - reports[i - 1]!.atMs).toBeGreaterThanOrEqual(250)
    }
    const metrics = scheduler.getMetrics()
    expect(metrics.executedTicks).toBe(180)
    expect(metrics.droppedTicks).toBe(0)
    expect(metrics.emittedLagReports).toBe(reports.length)
    expect(metrics.suppressedLagReports).toBeGreaterThan(0)
    expect(metrics.laggedFlushes).toBe(metrics.emittedLagReports + metrics.suppressedLagReports)
    scheduler.dispose()
  })

  it('schedules next tick accounting for elapsed work time without extra interval sleep', () => {
    const fake = createFakeClock()
    let tick = 0
    const scheduler = new TickScheduler({
      clock: fake.clock,
      speed: 1,
      lagReportIntervalMs: 250,
      getTick: () => tick,
      onTick: () => {
        tick++
        fake.jumpClock(40)
        return tick < 30
      },
    })

    scheduler.start()
    while (scheduler.isRunning()) {
      const delay = fake.delays.at(-1) ?? 0
      fake.jumpClock(Math.max(0, delay))
      scheduler.flush(fake.getNow())
    }

    expect(tick).toBe(30)
    // Every slow tick (> 33.33ms) schedules delay 0 instead of adding a full interval sleep.
    for (const delay of fake.delays.slice(1)) {
      expect(delay).toBe(0)
    }
    expect(scheduler.getMetrics().droppedTicks).toBe(0)
    expect(fake.getNow()).toBeCloseTo(30 * 40 + 1000 / TICKS_PER_SECOND, 3)
    scheduler.dispose()
  })

  it('yields catch-up turns at maxTurnDurationMs while preserving remaining debt ticks', () => {
    const fake = createFakeClock()
    let tick = 0
    const executedPerFlush: number[] = []
    const scheduler = new TickScheduler({
      clock: fake.clock,
      speed: 1,
      maxCatchUpTicks: 8,
      maxTurnDurationMs: 25,
      getTick: () => tick,
      onTick: () => {
        tick++
        fake.jumpClock(10)
        return tick < 20
      },
    })

    scheduler.start()
    fake.jumpClock(1000 / TICKS_PER_SECOND * 6)
    const first = scheduler.flush(fake.getNow())
    expect(first).not.toBeNull()
    expect(first?.catchUpTicks).toBe(3)
    expect(first?.droppedTicks).toBe(0)
    expect(scheduler.getBacklogTicks()).toBe(3)
    expect(scheduler.getMetrics().turnYields).toBe(1)
    expect(scheduler.getMetrics().deferredTicks).toBe(3)
    executedPerFlush.push(first?.catchUpTicks ?? 0)

    // Remaining 3 debt ticks run on the immediate follow-up flush (delay 0).
    expect(fake.delays.at(-1)).toBe(0)
    const second = scheduler.flush(fake.getNow())
    expect(second?.catchUpTicks).toBe(3)
    expect(second?.droppedTicks).toBe(0)
    expect(scheduler.getBacklogTicks()).toBe(0)
    executedPerFlush.push(second?.catchUpTicks ?? 0)

    expect(tick).toBe(6)
    expect(executedPerFlush).toEqual([3, 3])
    scheduler.dispose()
  })

  it('updates lastLagReport and metrics when setSpeed clamps overflow backlog', () => {
    const fake = createFakeClock()
    let tick = 0
    const reports: LagReport[] = []
    const scheduler = new TickScheduler({
      clock: fake.clock,
      speed: 1,
      maxCatchUpTicks: 4,
      lagReportIntervalMs: 100,
      getTick: () => tick,
      onTick: () => { tick++; return true },
      onLag: (report) => reports.push(report),
    })

    scheduler.start()
    fake.jumpClock(1000)
    scheduler.setSpeed(5)

    expect(reports).toHaveLength(1)
    expect(scheduler.getLastLagReport()).toEqual(reports[0])
    expect(scheduler.getLastLagReport()?.droppedTicks).toBe(26)
    expect(scheduler.getMetrics().droppedTicks).toBe(26)
    expect(scheduler.getBacklogTicks()).toBe(4)
    scheduler.dispose()
  })

  it('guards against non-finite flush timestamps and keeps dispose idempotent', () => {
    const fake = createFakeClock(100)
    let tick = 0
    const scheduler = new TickScheduler({
      clock: fake.clock,
      getTick: () => tick,
      onTick: () => { tick++; return true },
    })

    scheduler.start()
    const bad = scheduler.flush(Number.NaN)
    expect(bad?.catchUpTicks).toBe(0)
    expect(Number.isFinite(scheduler.getMetrics().debtTicks)).toBe(true)

    scheduler.dispose()
    scheduler.dispose()
    expect(scheduler.isDisposed()).toBe(true)
    expect(scheduler.isRunning()).toBe(false)
    expect(scheduler.start()).toBe(false)
  })

  it('does not suppress lag reports after clock rollback or emit after synchronous dispose', () => {
    let nowMs = 500
    let tick = 0
    const reports: LagReport[] = []
    const clock: SchedulerClock = {
      now: () => nowMs,
      setTimeout: () => 0,
      clearTimeout: () => {},
    }
    const scheduler = new TickScheduler({
      clock,
      speed: 1,
      maxCatchUpTicks: 2,
      lagReportIntervalMs: 250,
      getTick: () => tick,
      onTick: () => { tick++; return true },
      onLag: (report) => reports.push(report),
    })

    scheduler.start()
    nowMs = 1500
    scheduler.flush(nowMs)
    expect(reports).toHaveLength(1)

    // Clock steps backwards before lagReportIntervalMs elapses.
    nowMs = 1000
    scheduler.flush(nowMs)
    nowMs = 1200
    scheduler.flush(nowMs)
    expect(reports.length).toBeGreaterThanOrEqual(2)
    scheduler.dispose()

    const fake2 = createFakeClock(0)
    let disposedReports = 0
    const selfDisposing = new TickScheduler({
      clock: fake2.clock,
      speed: 1,
      maxCatchUpTicks: 2,
      getTick: () => 0,
      onTick: () => {
        selfDisposing.dispose()
        return true
      },
      onLag: () => { disposedReports++ },
    })
    selfDisposing.start()
    fake2.jumpClock(1000)
    expect(selfDisposing.flush(1000)).toBeNull()
    expect(disposedReports).toBe(0)
  })
})

describe('WorkerRuntime determinism, ordering, and telemetry coalescing', () => {
  it('matches headless results across all supported speeds and injected stalls with tick-indexed commands', () => {
    const config = makeConfig(120)
    const runScenario = (speed: SpeedMultiplier | null) => {
      const fake = createFakeClock()
      const events: Event[] = []
      const ticks: number[] = []
      let finalSnapshot: Snapshot | undefined
      const runtime = createWorkerRuntime({
        clock: fake.clock,
        emit: (reply) => {
          const parsed = parseWorkerResponse(reply)
          if (parsed.type === 'frame') {
            events.push(...parsed.events)
            finalSnapshot = parsed.snapshot
            if (ticks.at(-1) !== parsed.tick) ticks.push(parsed.tick)
          }
        },
      })

      runtime.handleMessage({ ...header(1, 'run:det'), type: 'start', config })
      runtime.handleMessage({ ...header(2, 'run:det'), type: 'dispatch', command: { type: 'addObject', object: marker } })
      runtime.handleMessage({ ...header(3, 'run:det'), type: 'dispatch', command: { type: 'removeObject', objectId: 'object:marker' } })

      if (speed === null) {
        runtime.advanceTicks(120)
      } else {
        runtime.handleMessage({ ...header(4, 'run:det'), type: 'speed', multiplier: speed })
        runtime.handleMessage({ ...header(5, 'run:det'), type: 'resume' })
        let flushes = 0
        while (!runtime.isEnded() && flushes < 1000) {
          flushes++
          const stepMs = flushes === 15 ? 1000 : 1000 / (TICKS_PER_SECOND * speed)
          fake.jumpClock(stepMs)
          runtime.flushScheduler(fake.getNow())
        }
      }
      runtime.dispose()
      return { events, finalSnapshot, ticks }
    }

    const reference = runScenario(null)
    expect(reference.ticks).toEqual(Array.from({ length: 121 }, (_, i) => i))
    expect(reference.events.filter((e) => e.type === 'commandApplied').map((e) => e.commandSequence)).toEqual([1, 2])
    expect(reference.events.at(-1)).toMatchObject({ type: 'ended', reason: 'tickLimit', tick: 120 })

    for (const speed of SPEED_MULTIPLIERS) {
      const actual = runScenario(speed)
      expect(actual.ticks).toEqual(reference.ticks)
      expect(actual.events).toEqual(reference.events)
      expect(actual.finalSnapshot).toEqual(reference.finalSnapshot)
    }
  })

  it('skips telemetry serialization without a consumer and coalesces running telemetry at 10x', () => {
    const config = makeConfig(90)
    const noConsumer = createWorkerRuntime({
      emit: () => {},
      shouldEmitTelemetry: () => false,
      onTelemetry: () => {
        throw new Error('Must not emit telemetry without consumer')
      },
    })
    noConsumer.handleMessage({ ...header(1, 'run:noconsumer'), type: 'start', config })
    noConsumer.advanceTicks(60)
    expect(noConsumer.getMetrics().telemetryEmitted).toBe(0)
    expect(noConsumer.getMetrics().telemetrySkippedNoConsumer).toBeGreaterThan(0)
    noConsumer.dispose()

    const fake = createFakeClock()
    const telemetryTicks: number[] = []
    const withConsumer = createWorkerRuntime({
      clock: fake.clock,
      speed: 10,
      telemetryIntervalMs: 120,
      emit: () => {},
      shouldEmitTelemetry: () => true,
      onTelemetry: (telemetry) => telemetryTicks.push(telemetry.tick),
    })
    withConsumer.handleMessage({ ...header(1, 'run:throttle'), type: 'start', config })
    withConsumer.handleMessage({ ...header(2, 'run:throttle'), type: 'resume' })

    // Run 90 ticks at 10x (300 ms virtual time). Without throttling tick % 6 would emit 15+ times.
    let flushes = 0
    while (!withConsumer.isEnded() && flushes < 200) {
      flushes++
      fake.jumpClock(1000 / (TICKS_PER_SECOND * 10))
      withConsumer.flushScheduler(fake.getNow())
    }

    expect(telemetryTicks[0]).toBe(0)
    expect(telemetryTicks.at(-1)).toBe(90)
    expect(telemetryTicks.length).toBeLessThanOrEqual(5)
    expect(withConsumer.getMetrics().telemetryThrottled).toBeGreaterThan(0)
    withConsumer.dispose()
  })

  it('stops executing the old run if a listener resets synchronously during frame emission', () => {
    const fake = createFakeClock()
    const config = makeConfig(30)
    const run1: RunId = 'run:sync-a'
    const run2: RunId = 'run:sync-b'
    let switched = false
    const seen: { runId: RunId; tick: number }[] = []

    const runtime = createWorkerRuntime({
      clock: fake.clock,
      emit: (reply) => {
        if (reply.type !== 'frame') return
        seen.push({ runId: reply.runId, tick: reply.tick })
        if (!switched && reply.runId === run1 && reply.tick === 1) {
          switched = true
          runtime.handleMessage({ ...header(2, run1), type: 'reset', newRunId: run2 })
        }
      },
    })

    runtime.handleMessage({ ...header(1, run1), type: 'start', config })
    runtime.handleMessage({ ...header(3, run1), type: 'resume' })
    fake.jumpClock(1000)
    runtime.flushScheduler(fake.getNow())

    expect(runtime.getRunId()).toBe(run2)
    expect(runtime.getTick()).toBe(0)
    expect(seen.filter((f) => f.runId === run1 && f.tick > 1)).toEqual([])
    expect(seen.at(-1)).toEqual({ runId: run2, tick: 0 })
    // Synchronous reset inside flush must not leak old run's scheduler metrics or lag report.
    expect(runtime.getMetrics().scheduler.executedTicks).toBe(0)
    expect(runtime.getMetrics().scheduler.droppedTicks).toBe(0)
    expect(runtime.getMetrics().scheduler.flushes).toBe(0)
    expect(runtime.getLastLagReport()).toBeNull()
    runtime.dispose()
  })

  it('flushes deferred throttled telemetry when paused so inspectors stay current', () => {
    const fake = createFakeClock()
    const config = makeConfig(90)
    const telemetryTicks: number[] = []
    const runtime = createWorkerRuntime({
      clock: fake.clock,
      speed: 10,
      telemetryIntervalMs: 500,
      emit: () => {},
      shouldEmitTelemetry: () => true,
      onTelemetry: (telemetry) => telemetryTicks.push(telemetry.tick),
    })

    runtime.handleMessage({ ...header(1, 'run:pause-tel'), type: 'start', config })
    runtime.handleMessage({ ...header(2, 'run:pause-tel'), type: 'resume' })
    fake.jumpClock(1000 / (TICKS_PER_SECOND * 10) * 6)
    runtime.flushScheduler(fake.getNow())
    expect(telemetryTicks).toEqual([0])

    runtime.handleMessage({ ...header(3, 'run:pause-tel'), type: 'pause' })
    expect(telemetryTicks).toEqual([0, 6])
    runtime.dispose()
  })

  it('validates telemetry message guards safely without triggering accessors', () => {
    const getterPayload = Object.defineProperty({}, 'kind', {
      enumerable: true,
      get() {
        throw new Error('getter must not run')
      },
    })
    expect(isAttachTelemetryMessage(getterPayload)).toBe(false)
    expect(isTelemetryMessage(getterPayload)).toBe(false)
    expect(isAttachTelemetryMessage({ kind: 'traitverse:attachTelemetry', port: {} })).toBe(false)
    expect(
      isAttachTelemetryMessage({
        kind: 'traitverse:attachTelemetry',
        port: { postMessage: () => {} },
      }),
    ).toBe(true)
  })
})

describe('SimulationClient lag consistency, bounded memory, and lifecycle', () => {
  it('does not let slow-work lag reports clobber active dropped-debt lag state during cooldown', async () => {
    const fake = createFakeClock(0)
    const mock = createMockTransport()
    const client = createSimulationClient({
      transport: mock.transport,
      clock: fake.clock,
      lagClearCooldownMs: 500,
    })

    const runId: RunId = 'run:lag-state'
    const startPromise = client.start(makeConfig(), { runId })
    mock.emitMessage({ ...header(1, runId), type: 'frame', tick: 0, snapshot: makeSnapshot(runId, 0), events: [] })
    mock.emitMessage({ ...header(1, runId), type: 'ack', tick: 0 })
    await startPromise

    const resumePromise = client.resume()
    mock.emitMessage({ ...header(2, runId), type: 'ack', tick: 0 })
    await resumePromise

    // First report: 22 wall-clock debt intervals discarded.
    fake.jumpClock(100)
    mock.emitMessage({
      ...header(0, runId),
      type: 'error',
      tick: 10,
      code: 'limit',
      path: ['scheduler', 'lag'],
      message: 'Scheduler lag: dropped=22 backlog=32 maxCatchUp=10 behindMs=733',
    })
    expect(client.getState().lag.droppedTicks).toBe(22)
    expect(client.getState().lag.totalDroppedTicks).toBe(22)
    expect(client.getState().lag.behindMs).toBe(733)

    // Second report during cooldown: slow work only (dropped=0).
    fake.jumpClock(100)
    mock.emitMessage({
      ...header(0, runId),
      type: 'error',
      tick: 11,
      code: 'limit',
      path: ['scheduler', 'lag'],
      message: 'Scheduler lag: dropped=0 backlog=1 maxCatchUp=10 behindMs=14',
    })

    expect(client.getState().lag.droppedTicks).toBe(22)
    expect(client.getState().lag.totalDroppedTicks).toBe(22)
    expect(client.getState().lag.behindMs).toBe(733)
    expect(client.getState().lag.lastMessage).toContain('dropped=22')

    const diag = client.getDiagnostics?.()
    expect(diag?.droppedDebtReports).toBe(1)
    expect(diag?.slowWorkReports).toBe(1)

    // After ending, a delayed lag error never flips isLagging back to true.
    mock.emitMessage({ ...header(null, runId), type: 'frame', tick: 12, snapshot: makeSnapshot(runId, 12, 'ended'), events: [] })
    mock.emitMessage({
      ...header(0, runId),
      type: 'error',
      tick: 12,
      code: 'limit',
      path: ['scheduler', 'lag'],
      message: 'Scheduler lag: dropped=0 backlog=1 maxCatchUp=10 behindMs=10',
    })
    expect(client.getState().lag.isLagging).toBe(false)

    client.dispose()
  })

  it('skips cloning empty event batches, keeps buffers bounded across restarts, and preserves goalCrossed/ended', async () => {
    const fake = createFakeClock()
    const client = createHeadlessSimulationClient({
      clock: fake.clock,
      maxEvents: 3,
      maxRejections: 2,
      maxErrors: 2,
    })

    const config = makeConfig(180)
    await client.start(config, { runId: 'run:bound-0' as RunId })
    client.advanceTicks(1)
    const afterEvent = client.getState().events
    client.advanceTicks(1)
    const afterEmpty = client.getState().events
    expect(afterEmpty).toBe(afterEvent)
    expect(client.getDiagnostics?.().emptyEventBatchesSkipped).toBeGreaterThanOrEqual(1)

    client.advanceTicks(180)
    const endedState = client.getState()
    expect(selectRunResult(endedState)).toMatchObject({ type: 'ended' })
    expect(selectFirstGoalCrossings(endedState)).toHaveLength(2)
    expect(endedState.events.length).toBeLessThanOrEqual(3)

    // Bound seenRunIds across >1024 restarts.
    for (let i = 1; i <= 1050; i++) {
      await client.reset(`run:bound-${i}` as RunId)
    }
    const diag = client.getDiagnostics?.()
    expect(diag?.seenRunIdsSize).toBeLessThanOrEqual(1024)
    expect(diag?.seenRunIdsSize).toBe(diag?.maxSeenRunIds)

    client.dispose()
    expect(client.getDiagnostics?.().seenRunIdsSize).toBe(0)
  })

  it('makes browser worker transport termination idempotent and rejects postMessage after terminate', () => {
    let terminated = 0
    let posted = 0
    let added = 0
    let removed = 0
    const fakeWorker = {
      addEventListener: () => { added++ },
      removeEventListener: () => { removed++ },
      postMessage: () => { posted++ },
      terminate: () => { terminated++ },
    } as unknown as Worker

    const transport = createWorkerTransport(() => fakeWorker)
    expect(added).toBe(3)
    transport.postMessage({ ok: true })
    expect(posted).toBe(1)

    transport.terminate()
    transport.terminate()
    expect(terminated).toBe(1)
    expect(removed).toBe(3)
    expect(() => transport.postMessage({ ok: false })).toThrow('terminated')
    expect(posted).toBe(1)
  })

  it('routes unsolicited errors for the target run during transitions while dropping stale run errors', async () => {
    const fake = createFakeClock(0)
    const mock = createMockTransport()
    const client = createSimulationClient({ transport: mock.transport, clock: fake.clock })
    const run1: RunId = 'run:trans-a'
    const run2: RunId = 'run:trans-b'

    const startPromise = client.start(makeConfig(), { runId: run1 })
    mock.emitMessage({ ...header(1, run1), type: 'frame', tick: 0, snapshot: makeSnapshot(run1, 0), events: [] })
    mock.emitMessage({ ...header(1, run1), type: 'ack', tick: 0 })
    await startPromise

    const resetPromise = client.reset(run2)
    // Stale unsolicited error from run1 is dropped.
    mock.emitMessage({
      ...header(0, run1),
      type: 'error',
      tick: 0,
      code: 'conflict',
      path: ['command'],
      message: 'stale rejection',
    })
    // Unsolicited error for target run2 during transition is preserved.
    mock.emitMessage({
      ...header(0, run2),
      type: 'error',
      tick: 0,
      code: 'conflict',
      path: ['command'],
      message: 'target rejection',
    })
    mock.emitMessage({ ...header(2, run2), type: 'frame', tick: 0, snapshot: makeSnapshot(run2, 0), events: [] })
    mock.emitMessage({ ...header(2, run2), type: 'ack', tick: 0 })
    await resetPromise

    // Note: reset clears rejections on transition frame; verify using non-command error.
    expect(client.getState().rejections).toHaveLength(0)

    const run3: RunId = 'run:trans-c'
    const resetPromise2 = client.reset(run3)
    mock.emitMessage({
      ...header(0, run2),
      type: 'error',
      tick: 0,
      code: 'invalid',
      path: ['worker'],
      message: 'stale worker error',
    })
    mock.emitMessage({
      ...header(0, run3),
      type: 'error',
      tick: 0,
      code: 'invalid',
      path: ['worker'],
      message: 'target worker error',
    })
    mock.emitMessage({ ...header(3, run3), type: 'frame', tick: 0, snapshot: makeSnapshot(run3, 0), events: [] })
    mock.emitMessage({ ...header(3, run3), type: 'ack', tick: 0 })
    await resetPromise2

    expect(client.getState().errors.map((e) => e.message)).toEqual(['target worker error'])
    client.dispose()
  })
})

describe('Delivery and request boundaries', () => {
  it('distinguishes demand before catch-up from outstanding work after the turn', async () => {
    const fake = createFakeClock()
    const client = createHeadlessSimulationClient({ clock: fake.clock, maxCatchUpTicks: 2 })
    try {
      await client.start(makeConfig(), { autoResume: true })
      fake.jumpClock(1000)
      expect(client.flushScheduler()).toMatchObject({ backlogTicks: 30, catchUpTicks: 2, droppedTicks: 28 })
      expect(client.getState().lag).toMatchObject({
        observedTick: 2, expectedTick: 2, backlogTicks: 0, totalDroppedTicks: 28, isLagging: true,
      })
      fake.advanceBy(34)
      expect(client.measureLag()).toMatchObject({ observedTick: 3, expectedTick: 3, backlogTicks: 0 })
    } finally {
      client.dispose()
    }
  })

  it('keeps an acknowledged speed across a reset submitted before the worker replies', async () => {
    const mock = createMockTransport()
    const client = createSimulationClient({ transport: mock.transport })
    const started = client.start(makeConfig(), { runId: 'run:old' })
    mock.emitMessage({ ...header(1, 'run:old'), type: 'ack', tick: 0 })
    await started
    const speed = client.setSpeed(5)
    const reset = client.reset('run:new')
    mock.emitMessage({ ...header(2, 'run:old'), type: 'ack', tick: 1 })
    mock.emitMessage({ ...header(3, 'run:new'), type: 'ack', tick: 0 })
    const results = await Promise.allSettled([speed, reset])
    expect(client.getState()).toMatchObject({ runId: 'run:new', paused: true, speed: 5, pendingRequests: 0 })
    expect(results.map(r => r.status)).toEqual(['fulfilled', 'fulfilled'])
    client.dispose()
  })

  it('finishes the current step before processing commands and steps from a frame subscriber', async () => {
    const fake = createFakeClock()
    const client = createHeadlessSimulationClient({ clock: fake.clock })
    await client.start(makeConfig())
    await client.dispatch({ type: 'addObject', object: marker })
    await client.dispatch({ type: 'addObject', object: marker })
    const deliveries: string[] = []
    client.onEvents(events => {
      for (const event of events) {
        if (event.type === 'commandApplied') deliveries.push(`applied ${event.commandSequence}`)
      }
    })
    client.onRejection(rejection => deliveries.push(`rejected ${rejection.commandSequence}`))
    const nested: Promise<unknown>[] = []
    let requested = false
    client.subscribe(() => {
      if (requested || client.getState().tick !== 1) return
      requested = true
      nested.push(client.dispatch({ type: 'removeObject', objectId: 'object:marker' }),
        client.dispatch({ type: 'removeObject', objectId: 'object:marker' }), client.step())
    })
    try {
      const first = await client.step()
      const following = client.dispatch({ type: 'addObject', object: marker })
      const third = client.step()
      expect(client.runtime.getTick()).toBe(1)
      fake.advanceBy(0)
      const [, , second] = await Promise.all(nested)
      expect(await following).toMatchObject({ tick: 3, sequence: 5 })
      expect(deliveries).toEqual(['applied 1', 'rejected 2', 'applied 3', 'rejected 4', 'applied 5'])
      expect(first?.tick).toBe(1)
      expect(second).toMatchObject({ tick: 2 })
      expect(await third).toMatchObject({ tick: 3 })
      expect(client.getState().pendingRequests).toBe(0)
    } finally {
      client.dispose()
    }
  })

  it('settles suppressed drops when an on-time tick ends the run during cooldown', async () => {
    const fake = createFakeClock()
    const client = createHeadlessSimulationClient({ clock: fake.clock, maxCatchUpTicks: 2 })
    try {
      await client.start(makeConfig(5), { autoResume: true })
      for (const ms of [1000, 200, 34]) {
        fake.jumpClock(ms)
        client.flushScheduler()
      }
      expect(client.runtime.getMetrics().scheduler).toMatchObject({ executedTicks: 5, droppedTicks: 32 })
      expect(client.getState()).toMatchObject({
        status: 'ended', tick: 5, lag: {
          isLagging: false, totalDroppedTicks: 32, backlogTicks: 0, behindMs: 0, expectedTick: 5, observedTick: 5,
        },
      })
    } finally {
      client.dispose()
    }
  })

  it('accounts for every command in a burst, including deferred rejections', () => {
    const replies: number[] = []
    const accepted: number[] = []
    const applied: number[] = []
    const runtime = createWorkerRuntime({
      emit(response) {
        if (response.type === 'queued') accepted.push(response.requestId)
        if (response.type === 'error') replies.push(response.requestId)
        if (response.type === 'frame') {
          for (const event of response.events) {
            if (event.type === 'commandApplied') applied.push(event.commandSequence)
          }
        }
      },
    })
    const runId = 'run:burst'
    runtime.handleMessage({ ...header(1, runId), type: 'start', config: makeConfig() })
    for (let i = 2; i <= 301; i++) {
      runtime.handleMessage({ ...header(i, runId), type: 'dispatch', command: { type: 'addObject', object: marker } })
    }
    expect(runtime.getMetrics().mappedRequestIds).toBe(accepted.length)
    runtime.advanceTicks(1)
    expect({ applied, errors: replies.length, queued: accepted.length }).toMatchObject({ applied: [1], errors: 299 })
    expect(replies.sort((a, b) => a - b)).toEqual(Array.from({ length: 299 }, (_, i) => i + 3))
    expect(runtime.getMetrics()).toMatchObject({ mappedRequestIds: 0, pendingCommands: 0, pendingRejections: 0 })
    runtime.dispose()
  })

  it('returns each concurrent step snapshot and sends fresh telemetry for explicit steps', async () => {
    const client = createHeadlessSimulationClient()
    await client.start(makeConfig())
    const steps = await Promise.all([client.step(), client.step(), client.step()])
    expect(steps.map(snapshot => snapshot?.tick)).toEqual([1, 2, 3])
    client.dispose()
    const telemetry: number[] = []
    const runtime = createWorkerRuntime({ emit: () => {}, onTelemetry: t => telemetry.push(t.tick) })
    runtime.handleMessage({ ...header(1, 'run:single'), type: 'start', config: makeConfig() })
    runtime.handleMessage({ ...header(2, 'run:single'), type: 'step' })
    expect(telemetry).toEqual([0, 1])
    runtime.dispose()
  })

  it('reconciles debt discarded inside a lag notification cooldown on recovery', async () => {
    const fake = createFakeClock()
    const client = createHeadlessSimulationClient({ clock: fake.clock, maxCatchUpTicks: 2 })
    await client.start(makeConfig(), { autoResume: true })
    for (const ms of [1000, 200]) {
      fake.jumpClock(ms)
      client.flushScheduler()
    }
    expect(client.runtime.getMetrics().scheduler.droppedTicks).toBe(32)
    fake.advanceBy(1000)
    expect(client.getState().lag).toMatchObject({ totalDroppedTicks: 32, isLagging: false, backlogTicks: 0 })
    client.dispose()
  })

  it('stops a catch-up turn on pause even if resumed inside the frame listener', async () => {
    const fake = createFakeClock()
    const client = createHeadlessSimulationClient({ clock: fake.clock })
    await client.start(makeConfig(), { autoResume: true })
    let switched = false
    client.subscribe(() => {
      if (client.getState().tick !== 1 || switched) return
      switched = true
      void client.pause()
      void client.resume()
    })
    fake.jumpClock(1000)
    client.flushScheduler()
    expect(client.getState().tick).toBe(1)
    expect(client.runtime.getMetrics().scheduler.droppedTicks).toBe(20)
    expect(client.getState().lag.totalDroppedTicks).toBe(20)
    fake.advanceBy(34)
    expect(client.getState().tick).toBe(2)
    expect(client.getState().lag.expectedTick).toBe(2)
    client.dispose()
  })

  it('keeps accrued ticks visible when speed changes before the overdue timer runs', async () => {
    const fake = createFakeClock()
    const client = createHeadlessSimulationClient({ clock: fake.clock })
    try {
      await client.start(makeConfig(), { autoResume: true })
      fake.jumpClock(150)
      await client.setSpeed(2)
      expect(client.runtime.getMetrics().scheduler.debtTicks).toBeCloseTo(4.5)
      expect(client.measureLag()).toMatchObject({ expectedTick: 4, backlogTicks: 4 })
      fake.advanceBy(10)
      expect(client.getState().tick).toBe(5)
      expect(client.measureLag()).toMatchObject({ expectedTick: 5, backlogTicks: 0 })
    } finally {
      client.dispose()
    }
  })

  it('yields before nested explicit steps and cancels queued work at teardown', async () => {
    const fake = createFakeClock()
    const client = createHeadlessSimulationClient({ clock: fake.clock, maxCatchUpTicks: 2 })
    const steps: ReturnType<typeof client.step>[] = []
    await client.start(makeConfig(), { autoResume: true })
    let paused = false
    client.subscribe(() => {
      if (paused || client.getState().tick !== 1) return
      paused = true
      void client.pause()
      for (let i = 0; i < 12; i++) steps.push(client.step())
    })
    fake.jumpClock(1000)
    client.flushScheduler()
    const tickAfterFlush = client.runtime.getTick()
    client.dispose()
    fake.advanceBy(1000)
    const settled = await Promise.allSettled(steps)
    expect(tickAfterFlush).toBe(1)
    expect(client.runtime.getTick()).toBe(1)
    expect(settled).toHaveLength(12)
    expect(settled.every(result => result.status === 'rejected')).toBe(true)
  })

  it('never lets an older start continuation resume a replacement run', async () => {
    const client = createHeadlessSimulationClient({ clock: createFakeClock().clock })
    const start = client.start(makeConfig(), { speed: 10, autoResume: true })
    await client.reset('run:replacement')
    await expect(start).rejects.toMatchObject({ code: 'staleRun' })
    expect(client.getState()).toMatchObject({ runId: 'run:replacement', speed: 1, paused: true })
    client.dispose()
  })
})

describe('Browser worker delivery', () => {
  it.each(['messageerror', 'postMessage'])('releases a blocked browser worker after %s failure', async (failure) => {
    const worker = Object.assign(new EventTarget(), { postMessage: vi.fn(), terminate: vi.fn() })
    const client = createBrowserSimulationClient({ createWorker: () => worker as unknown as Worker })
    const started = client.start(makeConfig(), { runId: 'run:transport' })
    worker.dispatchEvent(new MessageEvent('message', { data: { ...header(1, 'run:transport'), type: 'ack', tick: 0 } }))
    await started
    const waiting = client.step()
    if (failure === 'messageerror') {
      worker.dispatchEvent(new globalThis.Event('messageerror'))
    } else {
      worker.postMessage.mockImplementationOnce(() => { throw new Error('posting failed') })
      await expect(client.pause()).rejects.toMatchObject({ code: 'workerError' })
    }
    const result = Promise.allSettled([waiting])
    try {
      expect(client.getState()).toMatchObject({ status: 'error', pendingRequests: 0 })
      expect(worker.terminate).toHaveBeenCalledOnce()
      expect((await result)[0]?.status).toBe('rejected')
    } finally {
      client.dispose()
    }
    expect(worker.terminate).toHaveBeenCalledOnce()
  })

  it('blocks without polling at the frame window and resumes in order on delivery', async () => {
    const builds = vi.spyOn(Run.prototype, 'telemetry')
    vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
    const outgoing: unknown[] = []
    const workerEvents = new EventTarget()
    const browserEvents = new EventTarget()
    vi.stubGlobal('postMessage', (response: unknown) => outgoing.push(response))
    vi.stubGlobal('addEventListener', workerEvents.addEventListener.bind(workerEvents))
    const worker = {
      postMessage(data: unknown) { workerEvents.dispatchEvent(new MessageEvent('message', { data })) },
      addEventListener: browserEvents.addEventListener.bind(browserEvents),
      removeEventListener: browserEvents.removeEventListener.bind(browserEvents),
      terminate: vi.fn(),
    }
    const deliver = () => {
      while (outgoing.length) browserEvents.dispatchEvent(new MessageEvent('message', { data: outgoing.shift() }))
    }
    try {
      await import('../../../apps/web/src/worker/simulation.worker')
      const client = createBrowserSimulationClient({
        createWorker: () => worker as unknown as Worker, lagPollIntervalMs: 0, maxEvents: 1,
      })
      const ticks: number[] = []
      client.subscribe(() => {
        const { snapshot } = client.getState()
        if (snapshot && ticks.at(-1) !== snapshot.tick) ticks.push(snapshot.tick)
      })
      const port = {
        postMessage: vi.fn(), close: vi.fn(),
        onmessage: null as ((event: { data: string }) => void) | null,
      }
      worker.postMessage({ kind: ATTACH_TELEMETRY_KIND, port })
      const started = client.start(makeConfig(60))
      deliver()
      await started
      const resumed = client.resume()
      deliver()
      await resumed
      for (let i = 0; i < 7; i++) {
        vi.advanceTimersByTime(1000)
        expect(outgoing.filter(isScheduledFrame)).toHaveLength(FRAME_WINDOW)
        expect(vi.getTimerCount()).toBe(0)
        deliver()
      }
      vi.advanceTimersByTime(1000)
      deliver()
      expect(ticks).toEqual(Array.from({ length: 61 }, (_, i) => i))
      expect(client.getState().status).toBe('ended')
      expect(client.getState().events).toHaveLength(1)
      expect(selectRunResult(client.getState())?.tick).toBe(60)
      expect(port.postMessage).toHaveBeenCalledTimes(1)
      expect(builds).toHaveBeenCalledTimes(1)
      port.onmessage?.({ data: TELEMETRY_CONSUMED })
      expect(builds).toHaveBeenCalledTimes(2)
      expect(port.postMessage).toHaveBeenLastCalledWith(expect.objectContaining({
        telemetry: expect.objectContaining({ tick: 60 }),
      }))
      const broken = { postMessage() { throw new Error('closed') }, close: vi.fn() }
      worker.postMessage({ kind: ATTACH_TELEMETRY_KIND, port: broken })
      expect(port.close).toHaveBeenCalledOnce()
      expect(broken.close).toHaveBeenCalledOnce()
      client.dispose()
      expect(worker.terminate).toHaveBeenCalledOnce()
      expect(client.getState().snapshot).toBeNull()
      expect(client.getDiagnostics?.()).toMatchObject({ retainedEvents: 0, retainedErrors: 0, pendingRequests: 0 })
    } finally {
      builds.mockRestore()
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })

  it('bounds pending requests, ignores mismatched replies and settles waiters on worker failure', async () => {
    const mock = createMockTransport()
    const client = createSimulationClient({ transport: mock.transport })
    const runId = 'run:blocked'
    const started = client.start(makeConfig(), { runId })
    mock.emitMessage({ ...header(1, 'run:wrong'), type: 'ack', tick: 0 })
    expect(client.getState()).toMatchObject({ status: 'starting', pendingRequests: 1 })
    mock.emitMessage({ ...header(1, runId), type: 'ack', tick: 0 })
    await started
    const requests = Array.from({ length: 256 }, () => client.step())
    await expect(client.step()).rejects.toMatchObject({ code: 'limit' })
    expect(mock.sent).toHaveLength(257)
    mock.emitError('worker stopped')
    const settled = await Promise.allSettled(requests)
    expect(settled.every(result => result.status === 'rejected')).toBe(true)
    expect(client.getState()).toMatchObject({ status: 'error', pendingRequests: 0 })
    mock.emitMessage({ ...header(null, runId), type: 'frame', tick: 1, snapshot: makeSnapshot(runId, 1), events: [] })
    expect(client.getState()).toMatchObject({ status: 'error', tick: 0 })
    await expect(client.resume()).rejects.toMatchObject({ code: 'workerError' })
    client.dispose()
    expect(mock.getTerminateCount()).toBe(1)
  })

  it('keeps first crossings available independently of a one-event inspector', async () => {
    const client = createHeadlessSimulationClient({ maxEvents: 1 })
    await client.start(makeConfig(180))
    client.advanceTicks(180)
    expect(client.getState().events).toHaveLength(1)
    expect(selectFirstGoalCrossings(client.getState())).toHaveLength(2)
    expect(selectRunResult(client.getState())).not.toBeNull()
    client.dispose()
  })
})

describe('Command continuity with sparse presentation', () => {
  it('matches direct stepping through multiple command ticks, a pause, a stall and a stop', () => {
    const runId = 'run:timeline'
    function trace(speed: SpeedMultiplier | null) {
      const fake = createFakeClock()
      const events: Event[] = []
      const outcomes: number[][] = []
      const errors: number[][] = []
      let snapshot: Snapshot | undefined
      const runtime = createWorkerRuntime({
        clock: fake.clock, thinFrames: true, speed: speed ?? 1,
        emit(reply) {
          if (reply.type === 'queued') outcomes.push([reply.envelope.tick, reply.envelope.sequence])
          if (reply.type === 'error' && reply.path[0] !== 'scheduler') errors.push([reply.tick, reply.requestId])
          if (reply.type === 'frame') {
            events.push(...reply.events)
            snapshot = reply.snapshot
          }
        },
      })
      function advance(count: number, stall = false) {
        if (speed === null) {
          runtime.advanceTicks(count)
          return
        }
        fake.jumpClock(stall ? 1000 : count * 1000 / (TICKS_PER_SECOND * speed))
        expect(runtime.flushScheduler()?.catchUpTicks).toBe(count)
      }
      const add = { type: 'dispatch', command: { type: 'addObject', object: marker } }
      runtime.handleMessage({ ...header(1, runId), type: 'start', config: makeConfig() })
      if (speed) runtime.handleMessage({ ...header(2, runId), type: 'resume' })
      advance(2)
      runtime.handleMessage({ ...header(3, runId), type: 'pause' })
      expect(snapshot?.tick).toBe(2)
      fake.advanceBy(5000)
      runtime.handleMessage({ ...header(4, runId), ...add })
      runtime.handleMessage({ ...header(5, runId), ...add })
      if (speed) runtime.handleMessage({ ...header(6, runId), type: 'resume' })
      advance(10, true)
      runtime.handleMessage({ ...header(7, runId), type: 'dispatch', command: { type: 'removeObject', objectId: 'object:marker' } })
      advance(4)
      runtime.handleMessage({ ...header(8, runId), type: 'dispatch', command: { type: 'stop' } })
      runtime.handleMessage({ ...header(9, runId), ...add })
      advance(1)
      expect(runtime.isEnded()).toBe(true)
      expect(runtime.getMetrics()).toMatchObject({ pendingCommands: 0, mappedRequestIds: 0 })
      runtime.dispose()
      return { outcomes, events, errors, snapshot }
    }
    const reference = trace(null)
    expect(reference.outcomes).toEqual([[3, 1], [3, 2], [13, 3], [17, 4], [17, 5]])
    expect(reference.errors).toEqual([[3, 5], [17, 9]])
    expect(reference.events.at(-1)).toMatchObject({ type: 'ended', tick: 17, reason: 'stopped' })
    for (const speed of SPEED_MULTIPLIERS) expect(trace(speed)).toEqual(reference)
  })

  it('releases command maps and caps client histories throughout a long blocked course', async () => {
    const seal: WorldObject = {
      id: 'seal', kind: 'wall', position: { x: 18, y: 0 }, width: 2, height: 16, active: true, actionIds: [],
    }
    const fake = createFakeClock()
    const client = createHeadlessSimulationClient({
      clock: fake.clock, maxEvents: 8, maxErrors: 3, maxRejections: 4,
    })
    await client.start(makeConfig(2000, [goal, seal]), { autoResume: true, speed: 10 })
    for (let turn = 1; turn <= 200; turn++) {
      const command = await client.dispatch({ type: 'removeObject', objectId: 'object:missing' })
      expect(command.tick).toBe((turn - 1) * 10 + 1)
      fake.jumpClock(1000)
      expect(client.flushScheduler()?.catchUpTicks).toBe(10)
      expect(client.runtime.getMetrics()).toMatchObject({ pendingCommands: 0, pendingRejections: 0, mappedRequestIds: 0 })
      expect(client.getState().events.length).toBeLessThanOrEqual(8)
    }
    expect(client.getState()).toMatchObject({ tick: 2000, status: 'ended' })
    expect(client.getDiagnostics?.()).toMatchObject({ retainedRejections: 4, retainedErrors: 3, pendingRequests: 0 })
    expect(client.runtime.getMetrics()).toMatchObject({ commandsQueued: 200, commandsRejected: 200 })
    client.dispose()
    expect(client.runtime.getMetrics().rememberedRunIds).toBe(0)
    expect(client.getDiagnostics?.()).toMatchObject({ retainedRejections: 0, retainedErrors: 0, retainedEvents: 0 })
  }, 30_000)
})

it('isolates early and late telemetry when restoring an earlier tick of the same run', async () => {
  const runId = 'run:rewind'
  const config = makeConfig()
  const replay = committedReplay(new Run(config, runId))
  const port = Object.assign(new EventTarget(), { start: vi.fn(), postMessage: vi.fn(), close: vi.fn() })
  const worker = Object.assign(new EventTarget(), { postMessage: vi.fn(), terminate: vi.fn() })
  vi.stubGlobal('MessageChannel', class { port1 = port; port2 = { close: vi.fn() } })
  const telemetry = (transitionRequestId: number, tick: number) => port.dispatchEvent(new MessageEvent('message', {
    data: { kind: TELEMETRY_MESSAGE_KIND, transitionRequestId, telemetry: { runId, tick } },
  }))
  const acknowledge = (id: number) => {
    for (const data of [
      { ...header(id, runId), type: 'frame', tick: 0, snapshot: makeSnapshot(runId, 0), events: [] },
      { ...header(id, runId), type: 'ack', tick: 0 },
    ]) worker.dispatchEvent(new MessageEvent('message', { data }))
  }
  const handle = createTelemetrySimulationClient({ createWorker: () => worker as unknown as Worker })
  try {
    const started = handle.client.start(config, { runId })
    acknowledge(1)
    await started
    telemetry(1, 12)
    const rewind = handle.client.restore(replay)
    telemetry(2, 0)
    expect(handle.getTelemetry()?.tick).toBe(12)
    acknowledge(2)
    await rewind
    expect(handle.getTelemetry()?.tick).toBe(0)
    const again = handle.client.restore(replay)
    acknowledge(3)
    await again
    expect(handle.getTelemetry()).toBeNull()
    telemetry(2, 18)
    expect(handle.getTelemetry()).toBeNull()
    telemetry(3, 0)
    expect(handle.getTelemetry()?.tick).toBe(0)
    expect(port.postMessage).toHaveBeenCalledTimes(4)
  } finally {
    handle.dispose()
    vi.unstubAllGlobals()
  }
})

it.each(['disposal', 'worker failure'])('aligns telemetry across ports and releases both on %s', async (exit) => {
  const events = new EventTarget()
  const port = Object.assign(new EventTarget(), { start: vi.fn(), postMessage: vi.fn(), close: vi.fn() })
  const worker = Object.assign(events, { postMessage: vi.fn(), terminate: vi.fn() })
  vi.stubGlobal('MessageChannel', class { port1 = port; port2 = { close: vi.fn() } })
  const telemetry = (runId: RunId) => port.dispatchEvent(new MessageEvent('message', {
    data: { kind: TELEMETRY_MESSAGE_KIND, telemetry: { runId, tick: 0 } },
  }))
  const acknowledge = (id: number, runId: RunId) => {
    for (const data of [
      { ...header(id, runId), type: 'frame', tick: 0, snapshot: makeSnapshot(runId, 0), events: [] },
      { ...header(id, runId), type: 'ack', tick: 0 },
    ]) events.dispatchEvent(new MessageEvent('message', { data }))
  }
  try {
    const handle = createTelemetrySimulationClient({ createWorker: () => worker as unknown as Worker })
    const started = handle.client.start(makeConfig(), { runId: 'run:before' })
    telemetry('run:before')
    expect(handle.getTelemetry()).toBeNull()
    acknowledge(1, 'run:before')
    await started
    expect(handle.getTelemetry()?.runId).toBe('run:before')
    const reset = handle.client.reset('run:after')
    acknowledge(2, 'run:after')
    await reset
    expect(handle.getTelemetry()).toBeNull()
    telemetry('run:after')
    telemetry('run:before')
    expect(handle.getTelemetry()?.runId).toBe('run:after')
    if (exit === 'worker failure') {
      events.dispatchEvent(Object.assign(new globalThis.Event('error'), { message: 'Worker stopped' }))
      expect(handle.client.getState().status).toBe('error')
      expect(port.close).toHaveBeenCalledOnce()
      expect(handle.getTelemetry()).toBeNull()
    }
    handle.client.dispose()
    handle.dispose()
    telemetry('run:after')
    expect(port.postMessage).toHaveBeenCalledTimes(3)
    expect(port.close).toHaveBeenCalledOnce()
    expect(worker.terminate).toHaveBeenCalledOnce()
    expect(handle.getTelemetry()).toBeNull()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('allows for quiet ticks during lag polling and flushes the exact snapshot on pause', async () => {
  const fake = createFakeClock()
  const client = createHeadlessSimulationClient({ clock: fake.clock, thinFrames: true })
  await client.start(makeConfig(), { speed: 10, autoResume: true })
  fake.jumpClock(1000 / 60)
  client.flushScheduler()
  expect(client.runtime.getTick()).toBe(5)
  expect(client.getState().tick).toBe(1)
  expect(client.measureLag().isLagging).toBe(false)
  fake.jumpClock(100)
  expect(client.measureLag().isLagging).toBe(true)
  await client.pause()
  expect(client.getState()).toMatchObject({ tick: 5, paused: true, snapshot: { tick: 5 } })
  client.dispose()
})

it('preserves reentrant speed changes during setSpeed overflow reporting', () => {
  const fake = createFakeClock()
  const reportedSpeeds: SpeedMultiplier[] = []
  let tick = 0
  const scheduler = new TickScheduler({
    clock: fake.clock,
    speed: 1,
    maxCatchUpTicks: 4,
    lagReportIntervalMs: 100,
    getTick: () => tick,
    onTick: () => { tick++; return true },
    onLag: (report) => {
      reportedSpeeds.push(report.speed)
      if (scheduler.getSpeed() === 2) scheduler.setSpeed(10)
    },
  })

  scheduler.start()
  fake.jumpClock(1000)
  scheduler.setSpeed(2)

  expect(reportedSpeeds).toEqual([1])
  expect(scheduler.getSpeed()).toBe(10)
  expect(scheduler.getLastLagReport()?.speed).toBe(1)
  expect(scheduler.getMetrics().droppedTicks).toBe(26)
  expect(fake.delays.at(-1)).toBe(0)
  scheduler.dispose()
})

it('expires client lag cooldown on clock rollback', async () => {
  let nowMs = 500
  const clock: SchedulerClock = {
    now: () => nowMs,
    setTimeout: () => 0,
    clearTimeout: () => {},
  }
  const mock = createMockTransport()
  const client = createSimulationClient({
    transport: mock.transport,
    clock,
    lagClearCooldownMs: 500,
  })

  const runId: RunId = 'run:rollback'
  const startPromise = client.start(makeConfig(), { runId })
  mock.emitMessage({ ...header(1, runId), type: 'frame', tick: 0, snapshot: makeSnapshot(runId, 0), events: [] })
  mock.emitMessage({ ...header(1, runId), type: 'ack', tick: 0 })
  await startPromise
  const resumePromise = client.resume()
  mock.emitMessage({ ...header(2, runId), type: 'ack', tick: 0 })
  await resumePromise

  mock.emitMessage({
    ...header(0, runId),
    type: 'error',
    tick: 0,
    code: 'limit',
    path: ['scheduler', 'lag'],
    message: 'Scheduler lag: dropped=10 backlog=12 maxCatchUp=2 behindMs=333',
  })
  expect(client.getState().lag.isLagging).toBe(true)

  // Clock steps backward before lagClearCooldownMs elapses.
  nowMs = 100
  expect(client.measureLag(nowMs)).toMatchObject({ isLagging: false, droppedTicks: 0 })
  client.dispose()
})

it('does not let an older transitionRequestId overwrite a newer buffered telemetry update', async () => {
  const config = makeConfig()
  const port = Object.assign(new EventTarget(), { start: vi.fn(), postMessage: vi.fn(), close: vi.fn() })
  const worker = Object.assign(new EventTarget(), { postMessage: vi.fn(), terminate: vi.fn() })
  vi.stubGlobal('MessageChannel', class { port1 = port; port2 = { close: vi.fn() } })
  const emitTelemetry = (transitionRequestId: number, runId: RunId, tick: number) => port.dispatchEvent(new MessageEvent('message', {
    data: { kind: TELEMETRY_MESSAGE_KIND, transitionRequestId, telemetry: { runId, tick } },
  }))
  const acknowledge = (id: number, runId: RunId) => {
    for (const data of [
      { ...header(id, runId), type: 'frame', tick: 0, snapshot: makeSnapshot(runId, 0), events: [] },
      { ...header(id, runId), type: 'ack', tick: 0 },
    ]) worker.dispatchEvent(new MessageEvent('message', { data }))
  }
  const handle = createTelemetrySimulationClient({ createWorker: () => worker as unknown as Worker })
  try {
    const start1 = handle.client.start(config, { runId: 'run:first' })
    const start2 = handle.client.start(config, { runId: 'run:second' })
    emitTelemetry(2, 'run:second', 0)
    emitTelemetry(1, 'run:first', 0)
    acknowledge(2, 'run:second')
    await expect(start1).rejects.toMatchObject({ code: 'staleRun' })
    await start2
    expect(handle.getTelemetry()).toMatchObject({ runId: 'run:second', tick: 0 })
  } finally {
    handle.dispose()
    vi.unstubAllGlobals()
  }
})

it('defers flushScheduler while a nested explicit step timer is pending', async () => {
  const fake = createFakeClock()
  const client = createHeadlessSimulationClient({ clock: fake.clock })
  let paused = false
  let pendingStep: ReturnType<typeof client.step> | undefined
  await client.start(makeConfig(), { autoResume: true })
  client.subscribe(() => {
    if (paused || client.getState().tick !== 1) return
    paused = true
    void client.pause()
    pendingStep = client.step()
  })
  fake.jumpClock(1000)
  client.flushScheduler()
  expect(client.runtime.getTick()).toBe(1)
  expect(client.flushScheduler()).toBeNull()
  expect(client.runtime.getTick()).toBe(1)
  fake.advanceBy(0)
  expect(await pendingStep).toMatchObject({ tick: 2 })
  client.dispose()
})

it('preserves frame credits and telemetry acks when port attaches early or acks synchronously', async () => {
  vi.resetModules()
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] })
  const workerEvents = new EventTarget()
  const browserEvents = new EventTarget()
  const worker = {
    postMessage(data: unknown) { workerEvents.dispatchEvent(new MessageEvent('message', { data })) },
    addEventListener: browserEvents.addEventListener.bind(browserEvents),
    removeEventListener: browserEvents.removeEventListener.bind(browserEvents),
    terminate: vi.fn(),
  }
  const telemetryTicks: number[] = []
  const port = {
    onmessage: null as ((event: { data: string }) => void) | null,
    close: vi.fn(),
    postMessage(message: { telemetry: { tick: number } }) {
      telemetryTicks.push(message.telemetry.tick)
      // Synchronously acknowledge telemetry during postMessage.
      port.onmessage?.({ data: TELEMETRY_CONSUMED })
    },
  }
  // Deliver worker messages synchronously so CONSUMED_FRAME_BATCH reenters emit().
  vi.stubGlobal('postMessage', (response: unknown) => {
    browserEvents.dispatchEvent(new MessageEvent('message', { data: response }))
  })
  vi.stubGlobal('addEventListener', workerEvents.addEventListener.bind(workerEvents))
  try {
    await import('../../../apps/web/src/worker/simulation.worker')
    // Attach telemetry before ENABLE_FRAME_WINDOW arrives.
    worker.postMessage({ kind: ATTACH_TELEMETRY_KIND, port })
    const client = createBrowserSimulationClient({
      createWorker: () => worker as unknown as Worker, lagPollIntervalMs: 0,
    })
    await client.start(makeConfig(40), { autoResume: true })
    // Run more than FRAME_WINDOW (8) batches synchronously; credit drift would stall before tick 40.
    vi.advanceTimersByTime(2000)
    expect(client.getState()).toMatchObject({ status: 'ended', tick: 40 })
    expect(telemetryTicks[0]).toBe(0)
    expect(telemetryTicks.at(-1)).toBe(40)
    expect(telemetryTicks.length).toBeGreaterThanOrEqual(2)
    worker.postMessage(ENABLE_FRAME_WINDOW)
    client.dispose()
  } finally {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

it('closes the telemetry port cleanly if acknowledging telemetry throws', async () => {
  const events = new EventTarget()
  const port = Object.assign(new EventTarget(), {
    start: vi.fn(),
    close: vi.fn(),
    postMessage: vi.fn(() => { throw new Error('port closed') }),
  })
  const worker = Object.assign(events, { postMessage: vi.fn(), terminate: vi.fn() })
  vi.stubGlobal('MessageChannel', class { port1 = port; port2 = { close: vi.fn() } })
  const handle = createTelemetrySimulationClient({ createWorker: () => worker as unknown as Worker })
  try {
    const started = handle.client.start(makeConfig(), { runId: 'run:port-fail' })
    for (const data of [
      { ...header(1, 'run:port-fail'), type: 'frame', tick: 0, snapshot: makeSnapshot('run:port-fail', 0), events: [] },
      { ...header(1, 'run:port-fail'), type: 'ack', tick: 0 },
    ]) events.dispatchEvent(new MessageEvent('message', { data }))
    await started
    expect(() => port.dispatchEvent(new MessageEvent('message', {
      data: { kind: TELEMETRY_MESSAGE_KIND, transitionRequestId: 1, telemetry: { runId: 'run:port-fail', tick: 0 } },
    }))).not.toThrow()
    expect(port.close).toHaveBeenCalledOnce()
    expect(handle.getTelemetry()).toMatchObject({ runId: 'run:port-fail', tick: 0 })
  } finally {
    handle.dispose()
    vi.unstubAllGlobals()
  }
})

it('ignores a mismatched targetRunId error for a surviving speed request during reset', async () => {
  const mock = createMockTransport()
  const client = createSimulationClient({ transport: mock.transport })
  const started = client.start(makeConfig(), { runId: 'run:old' })
  mock.emitMessage({ ...header(1, 'run:old'), type: 'ack', tick: 0 })
  await started
  const speed = client.setSpeed(5)
  const reset = client.reset('run:new')
  // Bogus error for speed requestId=2 carrying reset's targetRunId='run:new' must be ignored.
  mock.emitMessage({
    ...header(2, 'run:new'),
    type: 'error',
    tick: 0,
    code: 'conflict',
    path: ['speed'],
    message: 'wrong run id',
  })
  mock.emitMessage({ ...header(2, 'run:old'), type: 'ack', tick: 0 })
  mock.emitMessage({ ...header(3, 'run:new'), type: 'ack', tick: 0 })
  await expect(speed).resolves.toBeUndefined()
  await expect(reset).resolves.toBe('run:new')
  expect(client.getState()).toMatchObject({ runId: 'run:new', speed: 5, pendingRequests: 0, errors: [] })
  client.dispose()
})

it('stops transition-frame event delivery if a subscriber disposes synchronously', async () => {
  const mock = createMockTransport()
  const client = createSimulationClient({ transport: mock.transport })
  const eventListener = vi.fn()
  client.onEvents(eventListener)
  let disposedOnReset = false
  client.subscribe(() => {
    if (!disposedOnReset && client.getState().runId === 'run:dispose-on-frame') {
      disposedOnReset = true
      client.dispose()
    }
  })
  const started = client.start(makeConfig(), { runId: 'run:dispose-on-frame' })
  mock.emitMessage({
    ...header(1, 'run:dispose-on-frame'),
    type: 'frame',
    tick: 1,
    snapshot: makeSnapshot('run:dispose-on-frame', 1),
    events: [{ runId: 'run:dispose-on-frame', tick: 1, sequence: 1, type: 'commandApplied', commandSequence: 1 }],
  })
  await expect(started).rejects.toMatchObject({ code: 'terminated' })
  expect(eventListener).not.toHaveBeenCalled()
})
