import { createHash } from 'node:crypto'
import { expect, it } from 'vitest'
import { PROTOCOL_VERSION, TICKS_PER_SECOND, parseConfiguration } from '../../../packages/schema/src/index'
import type { Event, Snapshot } from '../../../packages/schema/src/index'
import { createWorkerRuntime } from '../../../apps/web/src/worker/runtime'
import { course } from '../../integration/first-course/history'

// Same ten-agent fixture and stalled flush as benchmarks/v3/scenario.mjs and profile.mjs.
const characters = Array.from({ length: 10 }, (_, i) => ({
  ...course.characters[i % 6], id: 'runner' + i,
}))
const starts = characters.map(({ id }, i) => ({ templateId: id, position: { x: 10, y: 7 + i * 6 } }))
const config = parseConfiguration({ ...course, characters, scenario: { ...course.scenario, starts } })

function trace(thinFrames: boolean) {
  let now = 0
  let bytes = 0
  let snapshot: Snapshot | undefined
  const events: Event[] = []
  const ticks: number[] = []
  const snapshots = new Map<number, string>()
  const runtime = createWorkerRuntime({
    speed: 10,
    thinFrames,
    clock: { now: () => now, setTimeout: () => 0, clearTimeout() {} },
    emit(response) {
      if (response.type === 'error' && response.path[0] !== 'scheduler') throw new Error(response.message)
      if (response.type !== 'frame') return
      bytes += Buffer.byteLength(JSON.stringify(response))
      events.push(...response.events)
      snapshot = response.snapshot
      snapshots.set(response.tick, createHash('sha256').update(JSON.stringify(snapshot)).digest('hex'))
      ticks.push(response.tick)
    },
  })
  const header = { protocolVersion: PROTOCOL_VERSION, runId: 'run:v3' }
  try {
    runtime.handleMessage({ ...header, type: 'start', requestId: 1, config })
    runtime.handleMessage({ ...header, type: 'resume', requestId: 2 })
    for (let turn = 1; turn <= 231; turn++) {
      now += turn === 31 ? 1000 : 1000 / (10 * TICKS_PER_SECOND)
      runtime.flushScheduler()
    }
    runtime.handleMessage({ ...header, type: 'pause', requestId: 3 })
    const metrics = runtime.getMetrics()
    expect(metrics.scheduler).toMatchObject({ executedTicks: 240, peakBacklogTicks: 300, droppedTicks: 290 })
    expect(snapshot?.tick).toBe(240)
    return { events, snapshot, snapshots, ticks, bytes, skipped: metrics.snapshotsSkipped }
  } finally {
    runtime.dispose()
  }
}

it('measures browser frame traffic against full delivery at equal authoritative ticks', () => {
  const full = trace(false)
  const sampled = trace(true)
  expect(full.ticks).toEqual(Array.from({ length: 241 }, (_, tick) => tick))
  expect(sampled.events).toEqual(full.events)
  expect(sampled.snapshot).toEqual(full.snapshot)
  for (const [tick, digest] of sampled.snapshots) expect(digest).toBe(full.snapshots.get(tick))
  expect(sampled.events.length).toBeGreaterThan(0)
  const delivered = new Set(sampled.ticks)
  expect(sampled.events.every(event => delivered.has(event.tick))).toBe(true)
  expect(sampled.ticks.length).toBeLessThan(full.ticks.length / 2)
  expect(sampled.bytes).toBeLessThan(full.bytes * 0.65)
  console.info('Scheduled 10× delivery', {
    frames: [full.ticks.length, sampled.ticks.length], bytes: [full.bytes, sampled.bytes],
    events: sampled.events.length, skipped: sampled.skipped,
  })
}, 60_000)
