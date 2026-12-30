import assert from 'node:assert/strict'
import { test } from 'node:test'
import { RandomStream } from '../../../packages/core/src/random/stream.ts'
import { streamKey } from '../../../packages/schema/src/v3/keys.ts'
import { classify, UncertaintyTimeline } from '../../../packages/core/src/uncertainty/schedule.ts'

const agentId = 'agent:ada'
const cases = [
  ['gate', true, 'temporaryRoute', 'environmental'],
  ['wall', true, 'obstacleVariation', 'environmental'],
  ['resource', false, 'resourceChange', 'environmental'],
  ['checkpoint', false, 'discovery', 'environmental'],
  ['puzzle', false, 'interactionOpportunity', 'environmental'],
  ['rest', true, 'minorSetback', 'environmental'],
]
const custom = {
  mode: 'custom', probabilities: Object.fromEntries(cases.map(([, , kind]) => [kind, 1])),
  severity: 1, durationTicks: 4, cooldownTicks: 6,
}

function fixture(settings, [kind, active] = cases[0], variability = 1, seed = 1) {
  const timeline = new UncertaintyTimeline('run:fixture', settings, variability)
  const objects = new Map([['site', { id: 'site', kind, active, actionIds: [] }]])
  const stream = RandomStream.named(seed, streamKey('world', agentId))
  const initial = stream.serialize()
  const events = []
  const world = {
    objects,
    focus: new Map([[agentId, 0.5], ['agent:sol', 0.5]]),
    changeFocus(ids, effect) {
      for (const id of ids) this.focus.set(id, this.focus.get(id) + effect.delta)
    },
    candidates() {
      const object = objects.get('site')
      return [{ object, kind: classify(object), agentId, recipients: [] }]
    },
    draw: () => stream.next(),
    commit(effect) {
      assert.equal(effect.op, 'setObjectActive')
      const next = { ...objects.get(effect.objectId), active: effect.value }
      objects.set(effect.objectId, next)
      return { object: next, separations: [] }
    },
  }
  function step(tick) {
    const event = timeline.advance(tick, 6, world)
    if (event) events.push(event)
    return event
  }
  return { step, events, world, stream, initial, timeline }
}

test('seed 1 fixes the first draw that passes each mode and its expiry', () => {
  for (const [settings, first, length] of [
    [{ mode: 'disabled' }, null, null], [{ mode: 'low' }, 49, 30],
    [{ mode: 'moderate' }, 25, 90], [{ mode: 'high' }, 13, 180], [custom, 1, 4],
  ]) {
    const f = fixture(settings)
    for (let tick = 1; tick <= (first ? first + length : 600); tick++) f.step(tick)
    assert.deepEqual(f.events.map(e => [e.phase, e.tick]), first
      ? [['started', first], ['expired', first + length]] : [])
    if (!first) assert.equal(f.stream.serialize(), f.initial)
    assert.equal(f.world.objects.get('site').active, true)
  }
})

test('six environmental changes reverse exactly, then respect cooldown', () => {
  for (const row of cases) {
    const [, active, kind, category] = row
    const f = fixture(custom, row)
    for (let tick = 1; tick <= 13; tick++) f.step(tick)
    assert.deepEqual(f.events.map(e => [e.sequence, e.tick, e.kind, e.category, e.effect.value]), [
      [1, 1, kind, category, !active], [2, 5, kind, category, active], [3, 13, kind, category, !active],
    ])
  }
  for (const kind of ['switch', 'goal', 'wall', 'gate']) {
    assert.equal(classify({ kind, active: true, actionIds: ['unlock'] }), null)
  }
})

test('personal and shared changes are scoped, reversible and leave the site alone', () => {
  for (const recipients of [[agentId], [agentId, 'agent:sol']]) {
    const f = fixture(custom, ['checkpoint', true])
    const site = f.world.objects.get('site')
    f.world.candidates = () => [{ object: site, kind: 'discovery', agentId, recipients }]
    const event = f.step(1)
    assert.equal(event.category, recipients.length === 1 ? 'personal' : 'shared')
    assert.deepEqual(event.recipients, recipients)
    assert.deepEqual(event.effect, { op: 'changeStat', stat: 'focus', delta: 0.09375 })
    assert.equal(f.world.focus.get(agentId), 0.59375)
    assert.equal(f.world.focus.get('agent:sol'), recipients.length === 1 ? 0.5 : 0.59375)
    assert.equal(f.world.objects.get('site'), site)
    assert.equal(f.step(5).effect.delta, -0.09375)
    assert.deepEqual([...f.world.focus.values()], [0.5, 0.5])
    assert.equal(f.world.objects.get('site'), site)
  }
})

test('no draw on zero controls, empty eligibility, expiry, or cooldown', () => {
  for (const f of [fixture({ ...custom, severity: 0 }), fixture(custom, cases[0], 0),
    fixture({ ...custom, probabilities: { ...custom.probabilities, temporaryRoute: 0 } })]) {
    assert.equal(f.step(1), null)
    assert.equal(f.stream.serialize(), f.initial)
  }
  const f = fixture(custom)
  f.step(1)
  const word = f.stream.serialize()
  assert.equal(f.world.objects.get('site').active, false)
  assert.equal(f.step(5).phase, 'expired')
  assert.equal(f.world.objects.get('site').active, true)
  assert.equal(f.step(7), null)
  assert.equal(f.step(8), null)
  assert.equal(f.stream.serialize(), word)
  f.world.candidates = () => []
  assert.equal(f.step(19), null)
  assert.equal(f.stream.serialize(), word)
})

test('a replacement or consumption takes priority over the pending inverse effect', () => {
  const f = fixture(custom, cases[2])
  f.step(1)
  const replacement = { ...f.world.objects.get('site') }
  f.world.objects.set('site', replacement)
  const event = f.timeline.settle(2, f.world.objects, false)
  assert.equal(event.phase, 'superseded')
  assert.equal(event.effect, null)
  assert.equal(f.step(5), null)
  assert.equal(f.world.objects.get('site'), replacement)
})

test('individual adjustments require opt-in, remain bounded and reverse for setbacks', () => {
  const entries = [{ agentId, adjustment: 0.5 }]
  for (const enabled of [false, true]) {
    const settings = { ...custom, individualModifiers: { enabled, entries } }
    assert.equal(fixture(settings, cases[0], 0.8).step(1).probability, enabled ? 1 : 0.8)
    assert.equal(fixture(settings, cases[5], 0.8).step(1).probability, enabled ? 0.4 : 0.8)
  }
})

test('serialized replay prefixes rebuild expiry, cooldown, draw order and event identity', () => {
  const makeRecord = throughTick => JSON.stringify({
    seed: 1, throughTick, settings: { ...custom, probabilities: { ...custom.probabilities, temporaryRoute: 0.45 } },
  })
  const replay = (input, end) => {
    const { seed, throughTick, settings } = JSON.parse(input)
    const f = fixture(settings, cases[0], 1, seed)
    for (let tick = 1; tick <= throughTick; tick++) f.step(tick)
    const events = []
    for (let tick = throughTick + 1; tick <= end; tick++) {
      const event = f.step(tick)
      if (event) events.push(event)
    }
    return { events, word: f.stream.serialize(), active: f.world.objects.get('site').active }
  }
  const full = replay(makeRecord(0), 150)
  assert.ok(full.events.length > 6)
  for (const tick of [2, 5, 8, 30, 61, 92]) {
    const resumed = replay(makeRecord(tick), 150)
    assert.deepEqual(resumed, { ...full, events: full.events.filter(event => event.tick > tick) })
  }
})
