import {
  PROTOCOL_VERSION,
  TICKS_PER_SECOND,
  parseConfiguration,
  parseReplay,
  parseWorkerResponse,
} from '@traitverse/schema/index'
import type { Configuration, RunId, WorkerResponse, WorldObject } from '@traitverse/schema/index'
import { describe, expect, it } from 'vitest'
import {
  TickScheduler,
  createWorkerRuntime,
  parseLagMessage,
} from './index'
import type { LagReport, SchedulerClock, SpeedMultiplier } from './index'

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

  const clock: SchedulerClock = {
    now: () => nowMs,
    setTimeout(callback, delayMs) {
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

  return { clock, advanceBy, jumpClock, getNow: () => nowMs }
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

const panel: WorldObject = {
  id: 'panel',
  kind: 'wall',
  active: true,
  position: { x: 14, y: 4 },
  width: 1,
  height: 6,
  actionIds: [],
}

function makeConfig(tickLimit = 300, objects: WorldObject[] = [goal]): Configuration {
  const ids = ['ada', 'sol']
  return parseConfiguration({
    kind: 'configuration',
    configVersion: 1,
    seed: 42,
    scenario: {
      id: 'course',
      name: 'Course',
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

const header = (requestId: number, runId: RunId) => ({
  protocolVersion: PROTOCOL_VERSION,
  requestId,
  runId,
})

describe('TickScheduler', () => {
  it('pauses simulation time, steps exactly one tick, and advances headlessly without timers', () => {
    const fake = createFakeClock()
    let tick = 0
    const scheduler = new TickScheduler({
      clock: fake.clock,
      getTick: () => tick,
      onTick: () => { tick++; return true },
    })

    expect(scheduler.stepOnce()).toBe(true)
    expect(tick).toBe(1)

    expect(scheduler.advanceTicks(5)).toBe(5)
    expect(tick).toBe(6)

    // Wall-clock movement while paused never advances ticks.
    fake.advanceBy(10_000)
    expect(tick).toBe(6)

    scheduler.start()
    fake.advanceBy(100)
    expect(tick).toBe(9)

    scheduler.pause()
    expect(() => scheduler.stepOnce()).not.toThrow()
    expect(tick).toBe(10)

    // Resuming after a long pause does not create catch-up debt.
    fake.advanceBy(5_000)
    expect(tick).toBe(10)
    scheduler.start()
    scheduler.flush(fake.getNow())
    expect(tick).toBe(10)

    scheduler.dispose()
  })

  it('bounds catch-up ticks and reports lag when wall-clock debt exceeds the cap', () => {
    const fake = createFakeClock()
    let tick = 0
    const reports: LagReport[] = []
    const scheduler = new TickScheduler({
      clock: fake.clock,
      getTick: () => tick,
      maxCatchUpTicks: 4,
      lagReportIntervalMs: 100,
      onTick: () => { tick++; return true },
      onLag: (report) => reports.push(report),
    })

    scheduler.start()
    fake.jumpClock(1000)
    const report = scheduler.flush(fake.getNow())

    expect(tick).toBe(4)
    expect(report).not.toBeNull()
    expect(report?.backlogTicks).toBe(30)
    expect(report?.catchUpTicks).toBe(4)
    expect(report?.droppedTicks).toBe(26)
    expect(report?.lagged).toBe(true)
    expect(reports).toHaveLength(1)
    expect(scheduler.getBacklogTicks()).toBe(0)

    scheduler.dispose()
  })

  it('preserves fractional tick progress when speed changes without bursting ticks', () => {
    const fake = createFakeClock()
    let tick = 0
    const scheduler = new TickScheduler({
      clock: fake.clock,
      getTick: () => tick,
      onTick: () => { tick++; return true },
    })

    scheduler.start()
    // 20ms at 1x (30 Hz = 33.33ms/tick) is 0.6 ticks.
    fake.advanceBy(20)
    expect(tick).toBe(0)

    scheduler.setSpeed(2)
    expect(tick).toBe(0)

    // Remaining 0.4 ticks at 2x (60 Hz = 16.67ms/tick) takes ~6.67ms.
    fake.advanceBy(7)
    expect(tick).toBe(1)

    // One full second at 2x runs 60 ticks.
    fake.advanceBy(1000)
    expect(tick).toBe(61)

    scheduler.dispose()
  })

  it('stops scheduling if an error is thrown during a tick', () => {
    const fake = createFakeClock()
    const errors: unknown[] = []
    let count = 0
    const scheduler = new TickScheduler({
      clock: fake.clock,
      getTick: () => count,
      onTick: () => {
        count++
        throw new Error('boom')
      },
      onError: (error) => errors.push(error),
    })

    scheduler.start()
    fake.advanceBy(200)
    expect(count).toBe(1)
    expect(errors).toHaveLength(1)
    expect(scheduler.isRunning()).toBe(false)
  })
})

describe('WorkerRuntime', () => {
  it('validates requests and replies, rejects malformed payloads safely, and honors run freshness', () => {
    const out: WorkerResponse[] = []
    const runtime = createWorkerRuntime({
      emit: (reply) => {
        out.push(parseWorkerResponse(reply))
      },
    })

    const getterInput = Object.defineProperty({}, 'requestId', {
      enumerable: true,
      get() {
        throw new Error('getter must not run')
      },
    })
    runtime.handleMessage(getterInput)
    expect(out.at(-1)).toMatchObject({ type: 'error', code: 'invalid', requestId: 0 })

    // No active run yet.
    runtime.handleMessage({ ...header(1, 'run:a'), type: 'pause' })
    expect(out.at(-1)).toMatchObject({ type: 'error', code: 'conflict', requestId: 1 })

    const config = makeConfig()
    runtime.handleMessage({ ...header(2, 'run:a'), type: 'start', config })
    expect(out.slice(-2).map((r) => r.type)).toEqual(['frame', 'ack'])
    expect(out.at(-2)).toMatchObject({ type: 'frame', requestId: 2, runId: 'run:a', tick: 0 })

    // Reusing an already used run ID fails.
    runtime.handleMessage({ ...header(3, 'run:a'), type: 'start', config })
    expect(out.at(-1)).toMatchObject({ type: 'error', code: 'conflict', requestId: 3, path: ['runId'] })

    // Stale run ID is rejected.
    runtime.handleMessage({ ...header(4, 'run:stale'), type: 'step' })
    expect(out.at(-1)).toMatchObject({ type: 'error', code: 'staleRun', requestId: 4 })

    // Reset requires a distinct new run ID and starts fresh at tick 0.
    runtime.handleMessage({ ...header(5, 'run:a'), type: 'step' })
    expect(runtime.getTick()).toBe(1)

    runtime.handleMessage({ ...header(6, 'run:a'), type: 'reset', newRunId: 'run:b' })
    expect(runtime.getRunId()).toBe('run:b')
    expect(runtime.getTick()).toBe(0)
    expect(out.at(-2)).toMatchObject({ type: 'frame', requestId: 6, runId: 'run:b', tick: 0 })
    expect(out.at(-1)).toMatchObject({ type: 'ack', requestId: 6, runId: 'run:b', tick: 0 })

    // Cannot reset back to a previously used run ID.
    runtime.handleMessage({ ...header(7, 'run:b'), type: 'reset', newRunId: 'run:a' })
    expect(out.at(-1)).toMatchObject({ type: 'error', code: 'conflict', requestId: 7, path: ['newRunId'] })

    runtime.dispose()
  })

  it('routes core command rejections to correlated error responses while keeping frames valid', () => {
    const out: WorkerResponse[] = []
    const runtime = createWorkerRuntime({ emit: (reply) => out.push(parseWorkerResponse(reply)) })
    const config = makeConfig()

    runtime.handleMessage({ ...header(1, 'run:cmd'), type: 'start', config })
    runtime.handleMessage({ ...header(2, 'run:cmd'), type: 'dispatch', command: { type: 'addObject', object: panel } })
    runtime.handleMessage({ ...header(3, 'run:cmd'), type: 'dispatch', command: { type: 'addObject', object: panel } })

    const queued = out.filter((r): r is Extract<WorkerResponse, { type: 'queued' }> => r.type === 'queued')
    expect(queued.map((q) => q.envelope.sequence)).toEqual([1, 2])
    expect(queued.map((q) => q.envelope.tick)).toEqual([1, 1])

    out.length = 0
    runtime.handleMessage({ ...header(4, 'run:cmd'), type: 'step' })

    expect(out.map((r) => r.type)).toEqual(['frame', 'error', 'ack'])
    const frame = out[0]
    expect(frame?.type).toBe('frame')
    if (frame?.type === 'frame') {
      expect(frame.events.some((e) => e.type === 'commandApplied' && e.commandSequence === 1)).toBe(true)
      expect(frame.snapshot.objects).toHaveLength(2)
    }
    expect(out[1]).toMatchObject({
      type: 'error',
      code: 'conflict',
      requestId: 3,
      runId: 'run:cmd',
      tick: 1,
      path: ['command', 2],
      message: 'Duplicate object ID',
    })
    expect(out[2]).toMatchObject({ type: 'ack', requestId: 4, tick: 1 })

    // Serialize and restore preserve committed work only.
    out.length = 0
    runtime.handleMessage({ ...header(5, 'run:cmd'), type: 'serialize' })
    const replayReply = out[0]
    expect(replayReply?.type).toBe('replay')
    if (replayReply?.type === 'replay') {
      const replay = parseReplay(replayReply.replay)
      expect(replay.commands).toHaveLength(1)
      expect(replay.throughTick).toBe(1)

      // Corrupt checkpoint leaves active run untouched.
      const bad = parseReplay(JSON.stringify(replay))
      bad.checkpoints[0]!.snapshot.agents[0]!.position.x = 15
      runtime.handleMessage({ ...header(6, 'run:cmd'), type: 'restore', replay: bad })
      expect(out.at(-1)).toMatchObject({ type: 'error', code: 'invalid', requestId: 6 })
      expect(runtime.getTick()).toBe(1)
    }

    runtime.dispose()
  })

  it('produces identical ordered event sequences across speed settings and headless stepping', () => {
    const config = makeConfig(120)
    const runAtSpeed = (multiplier: SpeedMultiplier) => {
      const fake = createFakeClock()
      const frames: Extract<WorkerResponse, { type: 'frame' }>[] = []
      const runtime = createWorkerRuntime({
        clock: fake.clock,
        emit: (reply) => {
          const parsed = parseWorkerResponse(reply)
          if (parsed.type === 'frame') frames.push(parsed)
        },
      })
      runtime.handleMessage({ ...header(1, 'run:speed'), type: 'start', config })
      runtime.handleMessage({ ...header(2, 'run:speed'), type: 'speed', multiplier })
      runtime.handleMessage({ ...header(3, 'run:speed'), type: 'resume' })
      fake.advanceBy((120 / (TICKS_PER_SECOND * multiplier)) * 1000 + 200)
      const events = frames.flatMap((frame) => frame.events)
      const finalSnapshot = frames.at(-1)?.snapshot
      runtime.dispose()
      return { events, finalSnapshot }
    }

    const headlessFrames: Extract<WorkerResponse, { type: 'frame' }>[] = []
    const headless = createWorkerRuntime({
      emit: (reply) => {
        const parsed = parseWorkerResponse(reply)
        if (parsed.type === 'frame') headlessFrames.push(parsed)
      },
    })
    headless.handleMessage({ ...header(1, 'run:speed'), type: 'start', config })
    const advanced = headless.advanceTicks(120)
    expect(advanced).toBe(120)
    const headlessEvents = headlessFrames.flatMap((frame) => frame.events)
    const headlessSnapshot = headlessFrames.at(-1)?.snapshot
    headless.dispose()

    const slow = runAtSpeed(0.5)
    const fast = runAtSpeed(10)

    expect(slow.events).toEqual(headlessEvents)
    expect(fast.events).toEqual(headlessEvents)
    expect(slow.finalSnapshot).toEqual(headlessSnapshot)
    expect(fast.finalSnapshot).toEqual(headlessSnapshot)
    expect(headlessEvents.at(-1)).toMatchObject({ type: 'ended', reason: 'tickLimit', tick: 120 })
  })

  it('rejects single-step while running and emits parseable lag error responses on overflow', () => {
    const fake = createFakeClock()
    const out: WorkerResponse[] = []
    const runtime = createWorkerRuntime({
      clock: fake.clock,
      maxCatchUpTicks: 3,
      lagReportIntervalMs: 100,
      emit: (reply) => out.push(parseWorkerResponse(reply)),
    })

    runtime.handleMessage({ ...header(1, 'run:lag'), type: 'start', config: makeConfig() })
    runtime.handleMessage({ ...header(2, 'run:lag'), type: 'resume' })
    runtime.handleMessage({ ...header(3, 'run:lag'), type: 'step' })
    expect(out.at(-1)).toMatchObject({ type: 'error', code: 'conflict', requestId: 3 })

    out.length = 0
    fake.jumpClock(1000)
    runtime.flushScheduler(fake.getNow())

    const lagError = out.find(
      (r): r is Extract<WorkerResponse, { type: 'error' }> =>
        r.type === 'error' && r.path[0] === 'scheduler' && r.path[1] === 'lag',
    )
    expect(lagError).toBeDefined()
    expect(lagError?.code).toBe('limit')
    expect(lagError?.requestId).toBe(0)
    const parsedLag = parseLagMessage(lagError?.message ?? '')
    expect(parsedLag).toMatchObject({
      droppedTicks: 27,
      backlogTicks: 30,
      maxCatchUpTicks: 3,
    })

    runtime.dispose()
  })
})
