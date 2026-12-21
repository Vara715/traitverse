import {
  PROTOCOL_VERSION,
  TICKS_PER_SECOND,
  parseConfiguration,
} from '@traitverse/schema/index'
import type { Configuration, Event, RunId, Snapshot, WorldObject } from '@traitverse/schema/index'
import { describe, expect, it } from 'vitest'
import type { SchedulerClock } from '../worker/scheduler'
import {
  SimulationClientError,
  createSimulationClient,
  selectFirstGoalCrossings,
  selectRunResult,
} from './client'
import { createHeadlessSimulationClient } from './headless'
import type { WorkerTransport } from './types'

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

const wall: WorldObject = {
  id: 'panel',
  kind: 'wall',
  active: true,
  position: { x: 14, y: 4 },
  width: 1,
  height: 6,
  actionIds: [],
}

function makeConfig(tickLimit = 300): Configuration {
  const ids = ['ada', 'sol']
  return parseConfiguration({
    kind: 'configuration',
    configVersion: 1,
    seed: 99,
    scenario: {
      id: 'course',
      name: 'Course',
      width: 32,
      height: 16,
      tickLimit,
      objects: [goal],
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

function createMockTransport() {
  const messageListeners = new Set<(data: unknown) => void>()
  const errorListeners = new Set<(error: { message: string }) => void>()
  const messageErrorListeners = new Set<() => void>()
  const sent: unknown[] = []
  let terminated = false

  const transport: WorkerTransport = {
    postMessage(message) {
      sent.push(message)
    },
    onMessage(listener) {
      messageListeners.add(listener)
      return () => { messageListeners.delete(listener) }
    },
    onError(listener) {
      errorListeners.add(listener)
      return () => { errorListeners.delete(listener) }
    },
    onMessageError(listener) {
      messageErrorListeners.add(listener)
      return () => { messageErrorListeners.delete(listener) }
    },
    terminate() {
      terminated = true
      messageListeners.clear()
      errorListeners.clear()
      messageErrorListeners.clear()
    },
  }

  return {
    transport,
    sent,
    isTerminated: () => terminated,
    emitMessage: (data: unknown) => {
      for (const listener of messageListeners) listener(data)
    },
    emitError: (message: string) => {
      for (const listener of errorListeners) listener({ message })
    },
    emitMessageError: () => {
      for (const listener of messageErrorListeners) listener()
    },
  }
}

describe('HeadlessSimulationClient', () => {
  it('supports start, pause/resume, single-step, reset, serialize/restore, and headless advanceTicks', async () => {
    const fake = createFakeClock()
    const client = createHeadlessSimulationClient({ clock: fake.clock })
    const config = makeConfig(200)

    const seenEvents: Event[] = []
    client.onEvents((events) => seenEvents.push(...events))

    const runId = await client.start(config)
    expect(client.getState().runId).toBe(runId)
    expect(client.getState().status).toBe('paused')
    expect(client.getState().tick).toBe(0)
    expect(Object.isFrozen(client.getState().snapshot)).toBe(true)

    // Single-step advances exactly one tick.
    const stepped = await client.step()
    expect(stepped?.tick).toBe(1)
    expect(client.getState().tick).toBe(1)

    // Direct headless advancement does not depend on wall clock or speed.
    expect(client.advanceTicks(10)).toBe(10)
    expect(client.getState().tick).toBe(11)
    expect(client.getState().lag.isLagging).toBe(false)

    // Speed changes scheduling only.
    await client.setSpeed(5)
    expect(client.getState().speed).toBe(5)
    expect(client.getState().tick).toBe(11)

    const replay = await client.serialize()
    expect(replay.throughTick).toBe(11)

    // Reset produces a fresh run ID at tick 0 while keeping speed preference.
    const nextRunId = await client.reset()
    expect(nextRunId).not.toBe(runId)
    expect(client.getState().runId).toBe(nextRunId)
    expect(client.getState().tick).toBe(0)
    expect(client.getState().events).toEqual([])
    expect(client.getState().speed).toBe(5)

    // Restore brings back the saved run state at tick 11.
    await client.restore(replay)
    expect(client.getState().runId).toBe(runId)
    expect(client.getState().tick).toBe(11)

    // Advance to completion and verify goal crossings / ended event.
    client.advanceTicks(200)
    expect(client.getState().status).toBe('ended')
    expect(client.getState().paused).toBe(true)
    expect(selectRunResult(client.getState())).not.toBeNull()
    expect(selectFirstGoalCrossings(client.getState())).toHaveLength(2)
    const finalEvents = client.getState().events
    expect(finalEvents.every((event, i) => i === 0 || event.sequence > finalEvents[i - 1]!.sequence)).toBe(true)
    expect(seenEvents.length).toBeGreaterThan(0)

    client.dispose()
    expect(client.getState().disposed).toBe(true)
    expect(client.getState().status).toBe('disposed')
  })

  it('exposes command rejections and bounded catch-up lag to observers', async () => {
    const fake = createFakeClock()
    const client = createHeadlessSimulationClient({
      clock: fake.clock,
      maxCatchUpTicks: 3,
      lagReportIntervalMs: 100,
    })

    const rejections: string[] = []
    const lagMessages: string[] = []
    const errorSources: string[] = []
    client.onRejection((r) => rejections.push(r.message))
    client.onLag((lag) => { if (lag.lastMessage) lagMessages.push(lag.lastMessage) })
    client.onError((error) => errorSources.push(error.source))

    await client.start(makeConfig())
    const env1 = await client.dispatch({ type: 'addObject', object: wall })
    const env2 = await client.dispatch({ type: 'addObject', object: wall })
    expect(env1.sequence).toBe(1)
    expect(env2.sequence).toBe(2)

    await client.step()
    expect(client.getState().rejections).toHaveLength(1)
    expect(client.getState().rejections[0]?.commandSequence).toBe(2)
    expect(rejections).toEqual(['Duplicate object ID'])

    await client.resume()
    fake.jumpClock(1000)
    client.flushScheduler(fake.getNow())

    expect(client.getState().lag.isLagging).toBe(true)
    expect(client.getState().lag.droppedTicks).toBe(27)
    expect(client.getState().lag.totalDroppedTicks).toBe(27)
    expect(client.getState().lag.maxCatchUpTicks).toBe(3)
    expect(lagMessages.length).toBeGreaterThan(0)
    expect(errorSources).toContain('lag')

    // After the cooldown passes and frames arrive on cadence, lag clears while keeping totals.
    fake.advanceBy(600)
    expect(client.getState().lag.isLagging).toBe(false)
    expect(client.getState().lag.totalDroppedTicks).toBe(27)

    client.dispose()
  })

  it('retains goalCrossed and ended events even when maxEvents forces eviction', async () => {
    const fake = createFakeClock()
    const client = createHeadlessSimulationClient({
      clock: fake.clock,
      maxEvents: 4,
    })

    await client.start(makeConfig(200))
    client.advanceTicks(200)

    const state = client.getState()
    expect(state.eventHistoryTruncated).toBe(true)
    expect(state.droppedEventCount).toBeGreaterThan(0)
    expect(selectRunResult(state)).toMatchObject({ type: 'ended' })
    expect(selectFirstGoalCrossings(state).length).toBe(2)

    client.dispose()
  })
})

describe('SimulationClient transport guards', () => {
  it('discards stale run frames and duplicate event sequences, and handles worker/protocol errors and teardown', async () => {
    const fake = createFakeClock()
    const mock = createMockTransport()
    const client = createSimulationClient({
      transport: mock.transport,
      clock: fake.clock,
      lagThresholdTicks: 2,
    })

    const run1: RunId = 'run:one'
    const run2: RunId = 'run:two'
    const baseSnapshot = (runId: RunId, tick: number): Snapshot => ({
      runId,
      tick,
      status: 'running',
      objects: [],
      agents: ['ada', 'sol'].map((id) => ({
        id: `agent:${id}` as const,
        position: { x: 2, y: 2 },
        radius: 0.5,
        energy: 1,
        result: { status: 'active' as const },
        lastDecision: null,
      })),
    })

    const startPromise = client.start(makeConfig(), { runId: run1 })
    mock.emitMessage({
      protocolVersion: PROTOCOL_VERSION,
      requestId: 1,
      runId: run1,
      tick: 0,
      type: 'ack',
    })
    await startPromise

    // Accept frame at tick 1 with event seq 1, then drop duplicate seq 1 and stale tick 0.
    mock.emitMessage({
      protocolVersion: PROTOCOL_VERSION,
      requestId: null,
      runId: run1,
      tick: 1,
      type: 'frame',
      snapshot: baseSnapshot(run1, 1),
      events: [{ runId: run1, tick: 1, sequence: 1, type: 'commandApplied', commandSequence: 1 }],
    })
    mock.emitMessage({
      protocolVersion: PROTOCOL_VERSION,
      requestId: null,
      runId: run1,
      tick: 1,
      type: 'frame',
      snapshot: baseSnapshot(run1, 1),
      events: [{ runId: run1, tick: 1, sequence: 1, type: 'commandApplied', commandSequence: 1 }],
    })
    mock.emitMessage({
      protocolVersion: PROTOCOL_VERSION,
      requestId: null,
      runId: run1,
      tick: 0,
      type: 'frame',
      snapshot: baseSnapshot(run1, 0),
      events: [],
    })
    expect(client.getState().events).toHaveLength(1)
    expect(client.getState().outOfOrderEventsDropped).toBe(1)
    expect(client.getState().staleFramesDropped).toBe(1)

    // Resume and verify wall-clock lag detection when no frames arrive.
    const resumePromise = client.resume()
    mock.emitMessage({
      protocolVersion: PROTOCOL_VERSION,
      requestId: 2,
      runId: run1,
      tick: 1,
      type: 'ack',
    })
    await resumePromise
    fake.jumpClock((5 / TICKS_PER_SECOND) * 1000)
    const lag = client.measureLag(fake.getNow())
    expect(lag.isLagging).toBe(true)
    expect(lag.backlogTicks).toBe(5)

    // Reset to run2 and verify late frames from run1 are discarded.
    const resetPromise = client.reset(run2)
    mock.emitMessage({
      protocolVersion: PROTOCOL_VERSION,
      requestId: null,
      runId: run1,
      tick: 2,
      type: 'frame',
      snapshot: baseSnapshot(run1, 2),
      events: [],
    })
    mock.emitMessage({
      protocolVersion: PROTOCOL_VERSION,
      requestId: 3,
      runId: run2,
      tick: 0,
      type: 'frame',
      snapshot: baseSnapshot(run2, 0),
      events: [],
    })
    mock.emitMessage({
      protocolVersion: PROTOCOL_VERSION,
      requestId: 3,
      runId: run2,
      tick: 0,
      type: 'ack',
    })
    await resetPromise
    mock.emitMessage({
      protocolVersion: PROTOCOL_VERSION,
      requestId: null,
      runId: run1,
      tick: 3,
      type: 'frame',
      snapshot: baseSnapshot(run1, 3),
      events: [],
    })
    expect(client.getState().runId).toBe(run2)
    expect(client.getState().tick).toBe(0)
    expect(client.getState().staleFramesDropped).toBe(3)

    // Malformed worker reply & messageerror are observable as errors.
    mock.emitMessage({ bogus: true })
    mock.emitMessageError()
    expect(client.getState().errors.map((e) => e.source)).toEqual(['protocol', 'transport'])

    // Worker crash rejects in-flight requests and transitions to error state.
    const pendingPause = client.pause()
    mock.emitError('Worker crashed')
    await expect(pendingPause).rejects.toBeInstanceOf(SimulationClientError)
    expect(client.getState().status).toBe('error')
    expect(client.getState().errors.at(-1)?.code).toBe('workerError')

    // Dispose is idempotent and terminates the worker transport.
    client.dispose()
    client.dispose()
    expect(mock.isTerminated()).toBe(true)
    expect(client.getState().status).toBe('disposed')
  })
})
