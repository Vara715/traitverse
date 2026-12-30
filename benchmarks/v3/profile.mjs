import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { arch, availableParallelism, cpus, platform, totalmem } from 'node:os'
import { config } from './scenario.mjs'
import { loadCollection, saveCollection } from '../../apps/web/src/progression/collection.ts'

const profile = process.argv[2]
const longRun = profile === 'soak-core' || profile === 'soak-native'
const mode = longRun ? profile.slice(5) : profile
assert.ok(mode === 'core' || mode === 'native')
assert.ok(global.gc, 'Use verify.mjs bench-native or bench-core with GC enabled')
assert.ok(process.execArgv.some(arg => arg.startsWith('--localstorage-file=')), 'Use a dedicated storage file')

// Follow tests/acceptance/native.mjs for Node's extensionless TS imports.
// Only the component diagnostic uses the numeric constant in place of schema imports.
const shared = readFileSync(new URL('../../packages/schema/src/shared.ts', import.meta.url), 'utf8')
const declaration = shared.match(/^export const TICKS_PER_SECOND = \d+$/m)?.[0]
assert.ok(declaration)
const hooks = registerHooks({
  resolve(name, context, next) {
    if (mode === 'native' && name === '@traitverse/schema/index') {
      return next('data:text/javascript,' + encodeURIComponent(declaration), context)
    }
    if (name.startsWith('.') && context.parentURL?.endsWith('.ts') && !name.split('/').at(-1).includes('.')) {
      name += existsSync(new URL(name + '.ts', context.parentURL)) ? '.ts' : '/index.ts'
    }
    return next(name, context)
  },
})
const { create, soakTicks } = await import('./' + mode + '.mjs')
const { TickScheduler, SPEED_MULTIPLIERS, DEFAULT_MAX_CATCH_UP_TICKS } =
  await import('../../apps/web/src/worker/scheduler.ts')
const { SnapshotInterpolator } = await import('../../packages/renderer/src/interpolation.ts')
hooks.deregister()

const hz = Number(declaration.split(' ').at(-1))
const stall = { flush: 31, gapMs: 1000, catchUpCap: DEFAULT_MAX_CATCH_UP_TICKS }
assert.equal(config.characters.length, 10)
assert.equal(config.seed, 20261220)

function stats(ms) {
  const sorted = ms.toSorted((a, b) => a - b)
  return { samples: ms.length, meanMs: ms.reduce((a, b) => a + b) / ms.length,
    p95Ms: sorted[Math.ceil(ms.length * 0.95) - 1] }
}

function trial(count) {
  const run = create(config)
  const times = { step: [], drain: [], snapshot: [] }
  let events = 0
  const before = process.cpuUsage()
  const start = performance.now()
  for (let tick = 1; tick <= count; tick++) {
    const t0 = performance.now()
    run.step()
    const t1 = performance.now()
    events += run.drain().length
    const t2 = performance.now()
    const frame = run.snapshot()
    const t3 = performance.now()
    assert.equal(frame.tick, tick)
    times.step.push(t1 - t0)
    times.drain.push(t2 - t1)
    times.snapshot.push(t3 - t2)
  }
  const wallMs = performance.now() - start
  const cpu = process.cpuUsage(before)
  return { count, events, wallMs, perSecond: 1000 * count / wallMs,
    cpuMsPerTick: (cpu.user + cpu.system) / 1000 / count,
    step: stats(times.step), drain: stats(times.drain), snapshot: stats(times.snapshot) }
}

// The same elapsed stall requests different amounts of work at each speed.
// Compare every ordered event and frame against direct stepping at equal tick count.
function trace(speed) {
  const run = create(config)
  const hash = createHash('sha256')
  let ticks = 0, events = 0, now = 0, flushes = 0, dropped = 0, peakBacklog = 0
  let recovery
  function step() {
    run.step()
    assert.equal(run.tick, ++ticks)
    const batch = run.drain()
    events += batch.length
    const frame = run.snapshot()
    assert.equal(frame.tick, ticks)
    hash.update(JSON.stringify([frame, batch]) + '\n')
    return ticks < 240
  }
  if (speed) {
    const scheduler = new TickScheduler({ speed, getTick: () => run.tick, onTick: step,
      clock: { now: () => now, setTimeout: () => 0, clearTimeout() {} } })
    assert.ok(scheduler.start())
    while (scheduler.isRunning()) {
      assert.ok(++flushes <= 250)
      now += flushes === stall.flush ? stall.gapMs : 1000 / (hz * speed)
      const before = ticks
      const report = scheduler.flush()
      assert.equal(report.catchUpTicks, ticks - before)
      assert.equal(report.tick, ticks)
      if (flushes === stall.flush) {
        const due = Math.floor(stall.gapMs * hz * speed / 1000)
        assert.equal(report.backlogTicks, due)
        assert.equal(report.catchUpTicks, Math.min(due, stall.catchUpCap))
        assert.equal(report.droppedTicks, due - report.catchUpTicks)
        recovery = { before, after: ticks, behindMs: report.behindMs, remaining: scheduler.getBacklogTicks() }
      }
      peakBacklog = Math.max(peakBacklog, report.backlogTicks)
      dropped += report.droppedTicks
    }
    scheduler.dispose()
    assert.ok(dropped > 0)
    assert.equal(Math.round(now * hz * speed / 1000), ticks + dropped)
  } else {
    while (ticks < 240) step()
  }
  assert.equal(ticks, 240)
  return { speed, ticks, events, flushes, virtualMs: now, peakBacklog, dropped, recovery, digest: hash.digest('hex') }
}

function costs() {
  const run = create(config)
  const painter = new SnapshotInterpolator()
  const render = [], encode = [], write = [], read = [], collection = [], transport = []
  const eventCounts = {}
  let bytes = 0
  for (let tick = 1; tick <= 240; tick++) {
    run.step()
    const batch = run.drain()
    const sent = performance.now()
    for (const event of structuredClone(batch)) {
      eventCounts[event.type] = (eventCounts[event.type] ?? 0) + 1
    }
    transport.push(performance.now() - sent)
    const frame = run.snapshot()
    const nowMs = tick * 1000 / hz
    const t = performance.now()
    painter.push(frame, { paused: false, nowMs })
    painter.sample(nowMs)
    const view = painter.sample(nowMs + 500 / hz)
    render.push(performance.now() - t)
    assert.equal(view.agents.length, config.characters.length)
    if (tick % 10) continue
    const t0 = performance.now()
    const record = run.serialize()
    const t1 = performance.now()
    localStorage.setItem('v3-sample', record)
    const t2 = performance.now()
    const loaded = localStorage.getItem('v3-sample')
    const t3 = performance.now()
    assert.equal(loaded, record)
    const medal = { version: 1, enabled: tick % 20 === 0, unlocked: ['finish'], equipped: 'finish' }
    const start = performance.now()
    const ok = saveCollection(medal)
    const restored = loadCollection()
    collection.push(performance.now() - start)
    assert.ok(ok)
    assert.deepEqual(restored, medal)
    bytes += Buffer.byteLength(record)
    encode.push(t1 - t0)
    write.push(t2 - t1)
    read.push(t3 - t2)
  }
  return { eventCounts, cloneAndCount: stats(transport), interpolatePair: stats(render),
    serialize: stats(encode), meanBytes: bytes / encode.length,
    write: stats(write), read: stats(read), collectionRoundTrip: stats(collection) }
}

function soak(duration) {
  const run = create(config, duration)
  const interval = profile === 'soak-native' ? 50_000 : duration / 12
  const samples = []
  const start = performance.now()
  let events = 0
  for (let tick = 0; tick <= duration; tick++) {
    if (tick) {
      run.step()
      assert.equal(run.tick, tick)
      events += run.drain().length
    }
    if (tick % interval === 0) {
      const bytes = Buffer.byteLength(run.serialize())
      const retention = profile === 'soak-native' ? run.retention() : undefined
      if (retention) {
        // One request per tick with a 16-tick TTL and two-tick delivery latency.
        assert.ok(retention.messages <= 48 && retention.rejected <= 48 && retention.indexed <= 128)
        assert.ok(retention.pending <= 16 && retention.inTransit <= 2 && retention.largestInbox <= 8)
        assert.ok(retention.dialogue <= 32 && retention.edges <= config.characters.length)
      }
      global.gc()
      const { heapUsed, rss } = process.memoryUsage()
      samples.push({ tick, heapUsed, rss, bytes, retention })
      if (longRun) console.error(mode, 'soak', tick, '/', duration)
    }
  }
  if (mode === 'core') assert.ok(run.ended, 'Sealed run should end at the configured limit')
  return { duration, simulatedSeconds: duration / hz, events, wallMs: performance.now() - start, samples }
}

trial(60)
const trials = Array.from({ length: 3 }, () => trial(240))
const reference = trace(null)
const scheduled = SPEED_MULTIPLIERS.map(trace)
assert.deepEqual(SPEED_MULTIPLIERS, [0.5, 1, 2, 5, 10])
for (const row of scheduled) assert.equal(row.digest, reference.digest, 'Diverged at speed ' + row.speed)
const measurements = costs()
assert.equal(Object.values(measurements.eventCounts).reduce((a, b) => a + b, 0), reference.events)
console.info(JSON.stringify({
  command: 'node scripts/v3/verify.mjs ' + (longRun ? profile : 'bench-' + mode),
  configSha256: createHash('sha256').update(JSON.stringify(config)).digest('hex'),
  rendering: 'SnapshotInterpolator only', storage: 'Node file-backed localStorage',
  mode, node: process.version, platform: platform(), arch: arch(), cpu: cpus()[0]?.model,
  parallelism: availableParallelism(), memoryGiB: totalmem() / 2 ** 30, hz,
  seed: config.seed, agents: config.characters.length, scenario: config.scenario.id,
  warmup: 60, trials, reference, stall, scheduled, costs: measurements,
  soak: soak(profile === 'soak-native' ? 500_000 : longRun ? hz * 3600 : soakTicks),
}, null, 2))
