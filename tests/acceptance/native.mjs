// Dependency-free diagnostic for Node 24.6+/26. Resolve extensionless TS imports and
// expose only the numeric tick constant to modules that otherwise import no schema code.
// This intentionally cannot run the validated Run, worker or Phaser.
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cpus, availableParallelism, totalmem, platform, arch } from 'node:os'
import { createHash } from 'node:crypto'
import course from '../../content/scenarios/obstacle-course.json' with { type: 'json' }
import { buildExperimentPlan } from '../../packages/analytics/src/plan.ts'

const shared = readFileSync(new URL('../../packages/schema/src/shared.ts', import.meta.url), 'utf8')
const tickDeclaration = shared.match(/^export const TICKS_PER_SECOND = \d+$/m)?.[0]
assert.ok(tickDeclaration)
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === '@traitverse/schema/index') return next('data:text/javascript,' + encodeURIComponent(tickDeclaration))
    return next(name.startsWith('.') && !name.split('/').at(-1).includes('.') ? name + '.ts' : name, context)
  },
})
const { plannerBudgets, plannerOracle, limitedSight, staleReport, allianceTransition } = await import('./behavior.ts')
const { assetControls, directoryControls, scannerControls } = await import('./scanner-controls.ts')
const { slotControls } = await import('./slots.ts')
const { clueInTransit, socialTraffic } = await import('./social.ts')
const { move, solid, distanceToRect } = await import('../../packages/core/src/physics/movement.ts')
const { perceiveWorld, headingFromVelocity } = await import('../../packages/core/src/perception/sensor.ts')
const { createBeliefState, integratePerception } = await import('../../packages/core/src/memory/beliefs/store.ts')
const { SnapshotInterpolator } = await import('../../packages/renderer/src/interpolation.ts')
const { RandomStream } = await import('../../packages/core/src/random/stream.ts')
hooks.deregister()

test('seeded search budgets', plannerBudgets)
test('bounded search matches exhaustive walks', plannerOracle)
test('range, occlusion and field-of-view boundaries', limitedSight)
test('production scanner positive and negative controls', scannerControls)
test('production asset inventory and redaction', assetControls)
test('production directory scan rejects dotfiles, key files and nested findings', directoryControls)
test('clue delivery and range loss', clueInTransit)
test('bounded social event replay', socialTraffic)
test('stale report across restore', staleReport)
test('alliance departure across restore', allianceTransition)
test('slot analytics distinguish ties from physical head starts across paired lanes', () => slotControls(course))
test('100 jobs balance ten starts and seeds', () => {
  const config = tenAgentConfig()
  const plan = buildExperimentPlan({ config, seeds: '1-10' })
  assert.equal(new Set(plan.runs.map(r => r.runId)).size, 100)
  for (const { id } of config.characters) {
    const counts = Array(10).fill(0)
    for (const job of plan.runs) counts[job.startAssignments.find(a => a.templateId === id).slot]++
    assert.deepEqual(counts, Array(10).fill(10))
  }
})

function tenAgentConfig() {
  const characters = Array.from({ length: 10 }, (_, i) => ({ ...course.characters[i % 6], id: 'runner' + i }))
  const starts = characters.map(({ id }, i) => ({ templateId: id, position: { x: 10, y: 7 + i * 6 } }))
  return { ...course, characters, scenario: { ...course.scenario, starts } }
}

function sample(ticks) {
  const { seed, scenario: { starts, width, height, objects } } = tenAgentConfig()
  const walls = objects.filter(solid)
  const agents = starts.map(s => ({ id: 'agent:' + s.templateId, position: s.position,
    velocity: { x: 0, y: 0 }, radius: 1.8, energy: 1, result: { status: 'active' }, lastDecision: null }))
  const memories = agents.map(a => createBeliefState(a.id, width, height, { maxGridCells: 1024 }))
  const streams = agents.map(a => RandomStream.named(seed, a.id))
  const targets = []
  const digest = createHash('sha256')
  const buffer = new SnapshotInterpolator()
  const start = performance.now()
  for (let tick = 1; tick <= ticks; tick++) {
    for (const [i, a] of agents.entries()) {
      if (tick % 60 === 1) targets[i] = { x: streams[i].next() * width, y: streams[i].next() * height }
      if (tick % 6 === 1) {
        const frame = perceiveWorld({ ...a, heading: headingFromVelocity(a.velocity) },
          { agents, objects, width, height }, tick)
        integratePerception(memories[i], frame, a.radius)
        digest.update(JSON.stringify(frame.observations))
      }
      move(a, targets[i], width, height, walls, agents)
      const { x, y } = a.position
      assert.ok(x >= a.radius && x <= width - a.radius && y >= a.radius && y <= height - a.radius)
      assert.ok(walls.every(w => distanceToRect(a.position, w) >= a.radius - 1e-9))
      assert.ok(agents.every(b => a === b || Math.hypot(x - b.position.x, y - b.position.y) >= 3.6 - 1e-9))
    }
    const nowMs = tick * 1000 / 30
    buffer.push({ tick, runId: 'run:native', status: 'running', agents, objects }, { nowMs, paused: false })
    for (const t of [nowMs, nowMs + 1000 / 60]) {
      const frame = buffer.sample(t)
      assert.ok(frame.agents.every(a => Number.isFinite(a.x) && Number.isFinite(a.y)))
    }
  }
  const ms = performance.now() - start
  for (const [i, m] of memories.entries()) {
    assert.ok(m.grid.states.length <= 1024 && m.objects.size <= m.config.maxObjectBeliefs)
    assert.ok(m.hypotheses.size <= m.config.maxHypotheses && m.recentChanges.length <= m.config.maxRecentChanges)
    assert.ok(buffer.getTrail(agents[i].id).length <= 28)
  }
  return { ticks, ms, iterationsPerSecond: ticks * 1000 / ms, observationHash: digest.digest('hex') }
}

test('ten moving bodies, bounded perception memory and two interpolation samples per iteration', () => {
  sample(120)
  const first = sample(1800), second = sample(1800)
  console.info({ node: process.version, platform: platform(), arch: arch(), cpu: cpus()[0]?.model,
    parallelism: availableParallelism(), memoryGiB: totalmem() / 2 ** 30, first, second })
  assert.equal(first.observationHash, second.observationHash)
})

// Measure first-mover sensitivity of the actual swept movement primitive in
// isolation. Keep targets and physical slots paired across both schedules.
// This is a contention diagnostic, not a full race or a worker-pool result.
test('paired ten-body contention across 100 rotated starts', () => {
  const config = tenAgentConfig()
  const plan = buildExperimentPlan({ config, seeds: '1-10' })
  const { width, height, objects } = config.scenario
  const walls = objects.filter(solid)
  function advance(job, reverse) {
    const bodies = job.startAssignments.map(({ position, agentId, slot }) => ({
      id: agentId, slot, position: { ...position }, radius: 1.8, velocity: { x: 0, y: 0 },
    }))
    const order = [...bodies].sort((a, b) => a.id.localeCompare(b.id))
    if (reverse) order.reverse()
    const random = new RandomStream(job.seed)
    const target = { x: 32, y: 30 + random.next() * 12 }
    for (let tick = 0; tick < 90; tick++) {
      for (let i = 0; i < order.length; i++) {
        const body = order[(tick + i) % order.length]
        move(body, target, width, height, walls, bodies)
        const { x, y } = body.position
        assert.ok(Number.isFinite(body.velocity.x) && Number.isFinite(body.velocity.y))
        assert.ok(Math.min(x, y, width - x, height - y) >= body.radius)
        assert.ok(walls.every(w => distanceToRect(body.position, w) >= body.radius - 1e-9))
        assert.ok(bodies.every(b => b === body || Math.hypot(x - b.position.x, y - b.position.y) >= 3.6 - 1e-9))
      }
    }
    return bodies.map(b => Math.hypot(b.position.x - target.x, b.position.y - target.y))
  }
  const totals = Array(10).fill(0)
  let changed = 0, maxDelta = 0
  for (const job of plan.runs) {
    const forward = advance(job, false)
    const reverse = advance(job, true)
    for (const { slot } of job.startAssignments) {
      const delta = Math.abs(forward[slot] - reverse[slot])
      if (delta > 1e-8) changed++
      maxDelta = Math.max(delta, maxDelta)
      totals[slot] += (forward[slot] + reverse[slot]) / 2
    }
  }
  assert.equal(plan.runs.length, 100)
  console.info('Physics only', { pairs: plan.runs.length, changed, maxDelta,
    meanDistanceBySlot: totals.map(total => Number((total / plan.runs.length).toFixed(3))) })
})
