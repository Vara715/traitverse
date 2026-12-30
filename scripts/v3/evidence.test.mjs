// Audit the saved observations offline. Live release thresholds remain in the project tests.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { config } from '../../benchmarks/v3/scenario.mjs'

const load = name => readFileSync(new URL('../../benchmarks/v3/' + name, import.meta.url))
const json = name => JSON.parse(load(name + '.json'))
const sha = data => createHash('sha256').update(data).digest('hex')
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6, actual + ' ≠ ' + expected)

for (const mode of ['core', 'native']) {
  test(mode + ' traces reconcile elapsed time, ordered events, backlog and retained samples', () => {
    const original = json(mode)
    const variants = [mode, mode + '-headless', mode + '-recheck', 'v21/' + mode]
    if (mode === 'core') variants.push('core-hour', 'v21/core-hour')
    else variants.push('v21/native-500k-first', 'v21/native-500k')
    for (const name of variants) {
      const r = json(name)
      assert.equal(r.configSha256, sha(JSON.stringify(config)))
      assert.deepEqual([r.agents, r.hz, r.seed, r.warmup], [10, 30, 20261220, 60])
      assert.equal(r.trials.length, 3)
      for (const trial of r.trials) {
        assert.equal(trial.count, 240)
        assert.ok(trial.cpuMsPerTick > 0)
        near(trial.perSecond, 240000 / trial.wallMs)
      }
      assert.deepEqual(r.reference, original.reference)
      assert.equal(r.costs.serialize.samples, 24)
      assert.equal(r.costs.cloneAndCount.samples, 240)
      assert.equal(Object.values(r.costs.eventCounts).reduce((a, b) => a + b), r.reference.events)
      assert.deepEqual(r.scheduled.map(row => row.speed), [0.5, 1, 2, 5, 10])
      for (const row of r.scheduled) {
        assert.equal(row.digest, r.reference.digest)
        assert.equal(row.events, r.reference.events)
        assert.equal(row.ticks, 240)
        assert.equal(row.peakBacklog, r.hz * row.speed)
        assert.equal(row.dropped, row.peakBacklog - 10)
        assert.equal(row.recovery.remaining, 0)
        near(row.virtualMs * row.speed * r.hz / 1000, row.ticks + row.dropped)
      }
      const longNative = name.startsWith('v21/native-500k')
      const longCore = name.endsWith('core-hour')
      const duration = longNative ? 500000 : longCore || mode === 'native' ? 108000 : 3600
      const intervals = longNative ? 10 : 12
      if (name.startsWith('v21/') || longCore) assert.equal(r.soak.duration, duration)
      assert.deepEqual(r.soak.samples.map(s => s.tick),
        Array.from({ length: intervals + 1 }, (_, i) => i * duration / intervals))
      for (const s of r.soak.samples) assert.ok(s.heapUsed > 0 && s.rss > 0 && s.bytes > 0)
      const baseline = longNative ? json('v21/native-500k-first') : longCore ? json('core-hour') : original
      assert.equal(r.soak.events, baseline.soak.events)
      assert.deepEqual(r.soak.samples.map(s => s.bytes), baseline.soak.samples.map(s => s.bytes))
    }
  })
}

test('both native retention runs reproduce the same bounded state at every sample', () => {
  const first = json('v21/native-500k-first')
  const repeat = json('v21/native-500k')
  assert.equal(repeat.command, 'node scripts/v3/verify.mjs soak-native')
  assert.equal(repeat.soak.events, 1199985)
  assert.deepEqual(repeat.soak.samples.map(s => s.retention), first.soak.samples.map(s => s.retention))
  for (const { tick, retention: r } of repeat.soak.samples) {
    if (!tick) {
      assert.ok(Object.values(r).every(n => n === 0))
      continue
    }
    assert.deepEqual([r.messages, r.indexed, r.rejected, r.dialogue, r.edges], [48, 48, 48, 32, 10])
    assert.ok(r.pending >= 0 && r.pending <= 16 && r.inTransit >= 0 && r.inTransit <= 2)
    assert.ok(r.largestInbox >= 0 && r.largestInbox <= 8)
  }
})

test('Chromium rates derive from the captured interval and IndexedDB has 24 measured pairs', () => {
  const render = json('chromium-2026-12-29')
  const db = json('indexeddb-2026-12-29')
  for (const r of [render, db]) assert.deepEqual([r.seed, r.agents], [20261220, 10])
  near(render.elapsed, (render.end.at - render.start.at) / 1000)
  near(render.ticksPerSecond, (render.end.tick - render.start.tick) / render.elapsed)
  near(render.fps, render.frames / render.elapsed)
  assert.deepEqual([db.warmup, db.samples.length, db.throughTick], [1, 24, 240])
  for (const s of db.samples) assert.ok(s.writeMs >= 0 && s.readMs >= 0)
})

test('archived browser reports include the earlier failure and both complete project reruns', () => {
  for (const [folder, passes, failures] of [['', 29, 1], ['quick-start/', 3, 0], ['smoke/', 27, 0]]) {
    const dir = 'browser-results/' + folder
    const report = json(dir + 'report')
    const cases = report.suites.flatMap(s => s.specs).flatMap(s => s.tests)
    assert.equal(cases.length, passes + failures)
    assert.equal(cases.filter(t => t.status === 'unexpected').length, failures)
    assert.equal(cases.filter(t => t.expectedStatus === 'passed' && t.results.at(-1).status === 'passed').length, passes)
    assert.deepEqual([report.stats.skipped, report.stats.flaky, report.errors.length], [0, 0, 0])
    if (folder === 'quick-start/') continue
    const attachments = cases.flatMap(t => t.results).flatMap(r => r.attachments)
    const video = attachments.find(a => a.contentType === 'video/webm')
    const metadata = attachments.find(a => a.name === 'representative-export-report.json')
    const bytes = load(dir + 'representative-export-video.webm')
    assert.equal(sha(bytes), video.sha256)
    assert.equal(bytes.length, JSON.parse(Buffer.from(metadata.body, 'base64')).byteSize)
    assert.equal(bytes.subarray(0, 4).toString('hex'), '1a45dfa3')
  }
})
