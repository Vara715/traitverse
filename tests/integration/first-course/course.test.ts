import { expect, it } from 'vitest'
import { createSimulation } from '../../../packages/core/src/index'
import type { CoreEvent } from '../../../packages/core/src/index'
import { deriveRankings } from '../../../packages/core/src/objectives/rankings'
import { SnapshotInterpolator } from '../../../packages/renderer/src/interpolation'
import { parseConfiguration, PROTOCOL_VERSION } from '../../../packages/schema/src/index'
import type { Snapshot, SimulationCommand } from '../../../packages/schema/src/index'
import { createWorkerRuntime } from '../../../apps/web/src/worker/runtime'
import { getQuickStartConfiguration } from '../../../apps/web/src/app/courseCatalog'
import { course, finishRun, historyHash, referenceRun, verifyCourseFinish } from './history'

const runId = 'run:first-course'
const limit = course.scenario.tickLimit!
const marker: SimulationCommand = {
  type: 'addObject',
  object: { id: 'marker', kind: 'checkpoint', active: true, position: { x: 3, y: 3 },
    width: 1, height: 1, actionIds: [] },
}
const remove: SimulationCommand = { type: 'removeObject', objectId: 'object:marker' }

it('runs the default Quick Start fixture to six recorded finishes and resets to a fresh race', () => {
  const quick = getQuickStartConfiguration()
  if (!quick.ok) throw new Error(quick.message)
  expect(quick.config).toEqual(course)
  const sim = createSimulation(quick.config, runId)
  const first = finishRun(sim, limit)
  const finishes = verifyCourseFinish(first.events, first.snapshot)
  const digest = historyHash(first.events, runId)
  const repeated = referenceRun(runId)
  expect(historyHash(repeated.events, runId)).toBe(digest)
  expect(repeated.snapshot).toEqual(first.snapshot)

  const next = 'run:again'
  sim.reset(next)
  expect(sim.events()).toEqual([])
  expect(sim.snapshot()).toEqual(createSimulation(course, next).snapshot())
  const reset = finishRun(sim, limit)
  expect(historyHash(reset.events, next)).toBe(digest)
  expect(reset.snapshot).toEqual({ ...first.snapshot, runId: next })
  console.info('Default course', { seed: course.seed, tick: first.snapshot.tick, events: first.events.length, digest,
    finishes: finishes.map(e => [e.agentId, e.tick]) })
}, 120_000)

it('restores a JSON checkpoint with an applied edit and a pending command', () => {
  const sim = createSimulation(course, runId)
  sim.dispatch({ runId, tick: 1, sequence: 1, command: marker })
  const prefix: CoreEvent[] = []
  for (let tick = 1; tick <= 100; tick++) {
    sim.step()
    prefix.push(...sim.events())
  }
  expect(sim.snapshot().objects.some(o => o.id === 'object:marker')).toBe(true)
  sim.dispatch({ runId, tick: 101, sequence: 2, command: remove })
  const restored = createSimulation(course, 'run:restore-target')
  restored.restore(JSON.parse(JSON.stringify(sim.serialize())))
  expect(restored.events()).toEqual([])
  expect(restored.snapshot()).toEqual(sim.snapshot())

  const direct = finishRun(sim, limit - 100, [...prefix])
  const resumed = finishRun(restored, limit - 100, [...prefix])
  verifyCourseFinish(resumed.events, resumed.snapshot)
  expect(direct.events.filter(e => e.type === 'commandApplied').map(e => [e.tick, e.commandSequence]))
    .toEqual([[1, 1], [101, 2]])
  expect(direct.events.some(e => e.type === 'commandRejected')).toBe(false)
  expect(direct.snapshot.objects.some(o => o.id === 'object:marker')).toBe(false)
  const digest = historyHash(direct.events, runId)
  expect(historyHash(resumed.events, runId)).toBe(digest)
  expect(resumed.snapshot).toEqual(direct.snapshot)
  console.info('Restored course', { seed: course.seed, checkpoint: 100, tick: resumed.snapshot.tick, digest })
}, 120_000)

it('continues from a recorded finish and discards a queued stop on mid-race reset', () => {
  const original = createSimulation(course, runId)
  const prefix: CoreEvent[] = []
  for (let tick = 0; tick < limit; tick++) {
    original.step()
    const batch = original.events()
    prefix.push(...batch)
    if (batch.some(event => event.type === 'goalCrossed')) break
  }
  const checkpoint = original.snapshot()
  expect(checkpoint.agents.filter(a => a.result.status === 'finished')).toHaveLength(1)
  const restored = createSimulation(course, 'run:target')
  restored.restore(JSON.parse(JSON.stringify(original.serialize())))
  expect(restored.snapshot()).toEqual(checkpoint)
  expect(restored.events()).toEqual([])
  const resumed = finishRun(restored, limit - checkpoint.tick, prefix)
  verifyCourseFinish(resumed.events, resumed.snapshot)

  original.dispatch({ runId, tick: checkpoint.tick + 1, sequence: 1, command: { type: 'stop' } })
  const nextId = 'run:mid-race-reset'
  original.reset(nextId)
  expect(original.snapshot()).toEqual(createSimulation(course, nextId).snapshot())
  const fresh = finishRun(original, limit)
  expect(historyHash(resumed.events, runId)).toBe(historyHash(fresh.events, nextId))
  expect(resumed.snapshot).toEqual({ ...fresh.snapshot, runId })
}, 120_000)

it('commits simultaneous finish ticks before timeout and leaves the other four unranked', () => {
  const config = parseConfiguration({ ...course, scenario: { ...course.scenario, tickLimit: 1,
    objects: course.scenario.objects.map(o => o.id === 'goal_finish'
      ? { ...o, position: { x: 8, y: 9 }, width: 4, height: 14 } : o) } })
  const sim = createSimulation(config, runId)
  const { events, snapshot } = finishRun(sim, 1)
  const objectives = events.filter(e => e.type === 'goalCrossed' || e.type === 'ended')
  expect(objectives.map(e => e.type === 'goalCrossed' ? [e.agentId, e.objectiveId, e.tick] : [e.reason, e.tick]))
    .toEqual([['agent:ada', 'finish', 1], ['agent:sol', 'finish', 1], ['tickLimit', 1]])
  const report = deriveRankings(objectives, snapshot.agents.map(a => ({ agentId: a.id, teamId: null })),
    { mode: 'completionOrder' })
  expect(report.rankings.slice(0, 2).map(r => [r.agentId, r.rank, r.tied]))
    .toEqual([['agent:ada', 1, true], ['agent:sol', 1, true]])
  expect(report.rankings.slice(2).map(r => [r.rank, r.status])).toEqual(Array(4).fill([null, 'dnf']))
  sim.step()
  expect(sim.events()).toEqual([])
  expect(sim.snapshot()).toEqual(snapshot)
})

it.each([
  [0.5, 1], [10, 1], [10, 4],
] as const)('preserves every event at %s× with a renderer sample every %i frames', (multiplier, stride) => {
  const sim = createSimulation(course, runId)
  sim.dispatch({ runId, tick: 1, sequence: 1, command: marker })
  sim.dispatch({ runId, tick: 1, sequence: 2, command: remove })
  const direct = finishRun(sim, limit)
  expect(direct.events.filter(e => e.type === 'commandApplied').map(e => e.commandSequence)).toEqual([1, 2])
  verifyCourseFinish(direct.events, direct.snapshot)

  let now = 0
  let interpolatedFrames = 0
  const renderer = new SnapshotInterpolator()
  const events: CoreEvent[] = []
  const errors: string[] = []
  let snapshot: Snapshot | undefined
  const runtime = createWorkerRuntime({
    // Drive the production scheduler with explicit elapsed time, including
    // frames that accumulate less than a tick and frames that batch ticks.
    clock: { now: () => now, setTimeout: () => 0, clearTimeout: () => {} },
    emit: reply => {
      if (reply.type === 'frame') {
        events.push(...reply.events)
        snapshot = reply.snapshot
        renderer.push(snapshot, { paused: false, speed: multiplier, nowMs: now })
      } else if (reply.type === 'error') errors.push(reply.message)
    },
  })
  const header = { protocolVersion: PROTOCOL_VERSION, runId }
  try {
    runtime.handleMessage({ ...header, requestId: 1, type: 'start', config: course })
    runtime.handleMessage({ ...header, requestId: 2, type: 'dispatch', command: marker })
    runtime.handleMessage({ ...header, requestId: 3, type: 'dispatch', command: remove })
    runtime.handleMessage({ ...header, requestId: 4, type: 'speed', multiplier })
    runtime.handleMessage({ ...header, requestId: 5, type: 'resume' })
    for (let frame = 0; frame < limit * 10 && !runtime.isEnded() && !errors.length; frame++) {
      now += frame % 2 === 0 ? 8 : 18
      runtime.flushScheduler(now)
      if (frame % stride === 0 && renderer.sample(now)?.positionSource === 'interpolated') interpolatedFrames++
    }
    expect(errors).toEqual([])
    expect(runtime.isEnded()).toBe(true)
    expect(snapshot).toEqual(direct.snapshot)
    expect(interpolatedFrames).toBeGreaterThan(0)
    const terminal = renderer.sample(now)
    expect(terminal?.positionSource).toBe('exact')
    expect(terminal?.agents.map(a => [a.id, a.x, a.y])).toEqual(
      direct.snapshot.agents.map(a => [a.id, a.position.x, a.position.y]),
    )
    const digest = historyHash(events, runId)
    expect(digest).toBe(historyHash(direct.events, runId))
    console.info('Scheduled course', { seed: course.seed, multiplier, stride, interpolatedFrames, tick: runtime.getTick(), digest })
  } finally {
    runtime.dispose()
  }
}, 120_000)
