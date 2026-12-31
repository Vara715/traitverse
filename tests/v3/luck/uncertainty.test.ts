import { describe, expect, it } from 'vitest'
import { course } from '../../integration/first-course/history'
import { createSimulation } from '../../../packages/core/src/index'
import { defineAction } from '../../../packages/core/src/actions/registry'
import { createUncertaintySimulation, parseUncertaintySettings, sampleUncertainty } from '../../../packages/core/src/uncertainty'
import type { UncertaintySettings } from '../../../packages/core/src/uncertainty'
import { EffectSchema, parseConfiguration, parseSnapshot, resolveV3Options, STREAM_NAMES } from '../../../packages/schema/src/index'
import type { WorldObject } from '../../../packages/schema/src/index'

const runId = 'run:weather'
const controls = { environmentVariability: 1, perceptionNoise: 0, choiceNoise: 0, executionFailure: 0 }
const custom = {
  mode: 'custom', probabilities: {
    temporaryRoute: 1, resourceChange: 1, obstacleVariation: 1,
    discovery: 1, interactionOpportunity: 1, minorSetback: 1,
  },
  severity: 1, durationTicks: 8, cooldownTicks: 4, eligibleObjectIds: ['site'],
} satisfies UncertaintySettings

function scenario(kind: WorldObject['kind'] = 'gate', active = true, enabled = true) {
  const interaction = kind === 'puzzle'
  const site = { id: 'site', kind, active, position: { x: interaction ? 10 : 25, y: 10 },
    width: 4, height: 4, actionIds: interaction ? ['inspect'] : [] }
  const goal = { ...site, id: 'exit', kind: 'goal', active: true, position: { x: 170, y: 50 }, actionIds: [] }
  const screen = { ...goal, id: 'screen', kind: 'wall', position: { x: 50, y: 0 }, height: 80 }
  const actions = [defineAction('wait').definition]
  if (interaction) actions.push(defineAction('inspect', { targetId: 'site' }).definition)
  return parseConfiguration({
    ...course, seed: 1, characters: course.characters.slice(0, 2), actions,
    runtime: { version: 1, v3: { version: 1, experiments: { uncertainty: enabled }, uncertainty: controls } },
    scenario: { ...course.scenario, width: 180, height: 80, tickLimit: 260,
      starts: [{ templateId: 'ada', position: { x: 10, y: 12 } }, { templateId: 'sol', position: { x: 70, y: 12 } }],
      objects: [site, screen, goal],
      objectives: [{ id: 'finish', name: 'Finish', completeWhen: { op: 'atObject', objectId: 'exit' } }],
    },
  })
}

function start(config = scenario(), settings: UncertaintySettings = custom) {
  return createUncertaintySimulation(config, runId, settings)
}
function advance(sim: ReturnType<typeof start>, count: number) {
  for (let i = 0; i < count; i++) sim.step()
  return sim.uncertaintyEvents()
}

describe('uncertainty world adapter', () => {
  it.each([
    ['gate', true, 'temporaryRoute'], ['wall', true, 'obstacleVariation'], ['resource', false, 'resourceChange'],
    ['checkpoint', false, 'discovery'], ['puzzle', false, 'interactionOpportunity'], ['rest', true, 'minorSetback'],
  ] as const)('applies and expires the %s change through world effects', (kind, active, expected) => {
    const config = scenario(kind, active)
    const sim = start(config)
    const [event] = advance(sim, 1)
    expect(event).toMatchObject({ runId, tick: 1, sequence: 1, agentId: 'agent:ada', kind: expected,
      target: 'object:site', phase: 'started', expiresAt: 9 })
    expect(EffectSchema.parse(event!.effect)).toEqual({ op: 'setObjectActive', objectId: 'site', value: !active })
    const snapshot = parseSnapshot(sim.snapshot())
    expect(snapshot.objects.find(o => o.id === 'object:site')?.active).toBe(!active)
    expect(snapshot.v3?.history[0]?.change).toMatchObject({ type: 'uncertaintySampled', stream: 'world' })
    expect(snapshot.agents.every(a => a.result.status === 'active')).toBe(true)
    expect(advance(sim, 8)).toMatchObject([{ phase: 'expired', tick: 9, sequence: 2, effect: { value: active } }])
    expect(sim.mapRevision).toBe(2)
    expect(config.scenario.objects[0]!.active).toBe(active)
    expect(sim.events().some(event => event.type === 'goalCrossed')).toBe(false)
  })

  it('lets only the observer in sight and contact consider an interaction', () => {
    const sim = start(scenario('puzzle', false))
    sim.step()
    const [near, hidden] = sim.snapshot().agents.map(a => a.lastDecision!)
    expect(near!.observations).toContainEqual(expect.objectContaining({ subject: 'object:site', source: { type: 'sight' } }))
    expect(near!.alternatives).toContainEqual(expect.objectContaining({ actionId: 'inspect', feasible: true }))
    expect(hidden!.observations.some(o => o.subject === 'object:site')).toBe(false)
    expect(hidden!.alternatives).toContainEqual(expect.objectContaining({ actionId: 'inspect', feasible: false }))
  })

  it('checks predicates, contact and capability-adjusted energy costs without executing the action', () => {
    const config = scenario('puzzle', false)
    const profile = { moveSpeed: 0.5, maxEnergy: 0, perceptionRange: 0.5, puzzleProficiency: 0,
      interactionSkill: 0.5, planningCapacity: 0.5, learningCapacity: 0.5, memoryCapacity: 0.5 }
    const gated = parseConfiguration({ ...config,
      runtime: { ...config.runtime, capabilitiesByCharacterId: { ada: profile } },
      actions: [defineAction('wait', { energyCost: 0.1 }).definition,
        defineAction('inspect', { targetId: 'site', energyCost: 0.6 }).definition],
    })
    const delayed = { ...custom, durationTicks: 1, cooldownTicks: 0 }
    const sim = start(gated, delayed)
    // First attempt is possible at full energy. On the next Ada round even one
    // wait has reduced her reserve below the adjusted cost of 1.
    expect(advance(sim, 13).map(e => e.phase)).toEqual(['started', 'expired'])
    const blocked = defineAction('inspect', { precondition: { op: 'compareStat', stat: 'energy', cmp: 'lt', value: 0 } })
    expect(advance(start(parseConfiguration({ ...config, actions: [blocked.definition] })), 1)).toEqual([])
    const distant = parseConfiguration({ ...config, scenario: { ...config.scenario,
      objects: config.scenario.objects.map(o => o.id === 'site' ? { ...o, position: { x: 20, y: 10 } } : o) } })
    expect(advance(start(distant), 1)).toEqual([])
  })

  it('protects objectives, controlled gates and excluded objects, even at probability one', () => {
    const config = scenario()
    const controlled = defineAction('wait', { effects: [{ op: 'setObjectActive', objectId: 'site', value: true }] })
    const wired = parseConfiguration({ ...config, actions: [controlled.definition] })
    const required = parseConfiguration({ ...config, scenario: { ...config.scenario, objectives: [
      { id: 'finish', name: 'Finish', completeWhen: { op: 'objectActive', objectId: 'site', value: false } },
    ] } })
    for (const sim of [start(required), start(wired), start(config, { ...custom, eligibleObjectIds: [] })]) {
      const before = sim.serialize().simulation.streams
      expect(advance(sim, 8)).toEqual([])
      expect(sim.snapshot().v3?.history).toEqual([])
      expect(sim.serialize().simulation.streams![0]!.words.world).toBe(before![0]!.words.world)
    }
  })
})

describe('deterministic uncertainty records', () => {
  it.each([['low', 97, 127], ['moderate', 49, 139], ['high', 25, 205]] as const)(
    'pins %s timing when every other observer is occluded', (mode, first, expiry) => {
      const sim = start(scenario(), { mode, eligibleObjectIds: ['site'] })
      expect(advance(sim, expiry).map(e => [e.phase, e.tick, e.agentId])).toEqual([
        ['started', first, 'agent:ada'], ['expired', expiry, 'agent:ada'],
      ])
    })

  it('isolates pending expiry from consumers and resets per-run lifecycle state', () => {
    const sim = start()
    const [startEvent] = advance(sim, 1)
    Object.assign(startEvent!, { expiresAt: 2, target: 'object:exit' })
    expect(advance(sim, 8)).toMatchObject([{ phase: 'expired', tick: 9, target: 'object:site' }])
    sim.reset('run:fresh')
    expect(advance(sim, 1)).toMatchObject([{ runId: 'run:fresh', sequence: 1, tick: 1 }])
  })

  it('rebuilds an active timer, subsequent draws and cooldown after a serialized restart', () => {
    const live = start()
    const twin = start()
    expect(advance(live, 4)).toEqual(advance(twin, 4))
    const save = JSON.stringify(live.serialize())
    const resumed = start(scenario(), { mode: 'disabled' })
    resumed.restore(save)
    const tail = advance(live, 30)
    expect(tail.map(e => e.tick)).toEqual([9, 13, 21, 25, 33])
    expect(advance(resumed, 30)).toEqual(tail)
    expect(advance(twin, 30)).toEqual(tail)
    expect(resumed.serialize()).toEqual(live.serialize())
    const replay = live.serializeReplay()
    expect(replay.simulation.streams).toBeUndefined()
    resumed.restore(JSON.stringify(replay))
    expect(resumed.snapshot()).toEqual(live.snapshot())
    const corrupt = live.serialize()
    const words = corrupt.simulation.streams![0]!.words
    words.world = (words.world ^ 1) >>> 0
    expect(() => resumed.restore(corrupt)).toThrow(/stream mismatch/)
    expect(() => resumed.restore({ ...replay, lifecycleChecksum: 'aaaaaaaa' })).toThrow()
    expect(resumed.snapshot()).toEqual(live.snapshot())
  })

  it('preserves pending edits, cancels stale expiry and skips draws on an accepted stop', () => {
    const sim = start()
    advance(sim, 3)
    sim.dispatch({ runId, tick: 4, sequence: 1, command: { type: 'removeObject', objectId: 'object:site' } })
    const resumed = start()
    resumed.restore(JSON.stringify(sim.serialize()))
    expect(advance(resumed, 8)).toMatchObject([{ tick: 4, phase: 'superseded', effect: null }])
    expect(resumed.snapshot().objects.some(o => o.id === 'object:site')).toBe(false)
    const stopped = start()
    stopped.dispatch({ runId, tick: 1, sequence: 1, command: { type: 'stop' } })
    expect(advance(stopped, 1)).toEqual([])
    expect(stopped.snapshot().v3?.history).toEqual([])
  })

  it('honors embedded settings without a separate policy argument', () => {
    const base = scenario()
    const config = parseConfiguration({ ...base, runtime: { ...base.runtime,
      v3: { ...base.runtime!.v3, uncertainty: { ...controls, world: custom } } } })
    const facade = createUncertaintySimulation(config, runId)
    const direct = createSimulation(config, runId)
    for (let i = 0; i < 25; i++) {
      facade.step()
      direct.step()
      expect(facade.snapshot()).toEqual(direct.snapshot())
    }
    expect(facade.uncertaintyEvents().map(e => e.tick)).toEqual([1, 9, 13, 21, 25])
    expect(facade.serialize().simulation).toEqual(direct.serialize())
  })

  it('leaves unrelated streams untouched and reproduces ordinary Run when disabled', () => {
    const config = scenario()
    const disabled = start(config, { mode: 'disabled' })
    const normal = createSimulation(parseConfiguration({ ...config, runtime: { ...config.runtime,
      v3: { ...config.runtime!.v3, uncertainty: { ...controls, world: { mode: 'disabled' } } } } }), runId)
    const enabled = start(config)
    for (let i = 0; i < 25; i++) { disabled.step(); normal.step(); enabled.step() }
    expect(disabled.uncertaintyEvents()).toEqual([])
    expect(disabled.serialize().simulation).toEqual(normal.serialize())
    expect(disabled.events()).toEqual(normal.events())
    expect(advance(start(scenario('gate', true, false)), 7)).toEqual([])
    const before = normal.serialize().streams!
    const after = enabled.serialize().simulation.streams!
    for (const [i, stream] of before.entries()) {
      for (const name of STREAM_NAMES) {
        if (name !== 'world') expect(after[i]!.words[name]).toBe(stream.words[name])
      }
    }
    expect(after[0]!.words.world).not.toBe(before[0]!.words.world)
  })

  it('validates settings, roster membership and bounded feature samples', () => {
    for (const overrides of [{ mode: 'unknown' }, { severity: -1 }, { durationTicks: 0 }, { durationTicks: 1801 },
      { cooldownTicks: 0.5 }, { cooldownTicks: 3601 }, { eligibleObjectIds: ['site', 'site'] },
      { probabilities: { ...custom.probabilities, discovery: 1.1 } }, { severity: Infinity }, { callback: () => 1 },
      { individualModifiers: { enabled: true, entries: [{ agentId: 'agent:ada', adjustment: -0.6 }] } }]) {
      expect(() => parseUncertaintySettings({ ...custom, ...overrides })).toThrow()
    }
    expect(() => start(scenario(), { ...custom, eligibleObjectIds: ['missing'] })).toThrow()
    expect(() => start(scenario(), { mode: 'low',
      individualModifiers: { enabled: true, entries: [{ agentId: 'agent:missing', adjustment: 0.1 }] } })).toThrow()
    const options = resolveV3Options(scenario().runtime!.v3)
    const context = { runId, agentId: 'agent:ada', tick: 1, options } as const
    expect(sampleUncertainty(context, { stream: 'perception', draw: 0.8 })).toBeNull()
    expect(() => sampleUncertainty(context, { stream: 'world', draw: NaN })).toThrow()
  })

  it('applies opt-in individual modifiers in simulation without bypassing caps', () => {
    const entries = [{ agentId: 'agent:ada' as const, adjustment: 0.5 }]
    const base = scenario('gate', true)
    const scaled = parseConfiguration({ ...base, runtime: { ...base.runtime,
      v3: { ...base.runtime!.v3, uncertainty: { ...controls, environmentVariability: 0.8 } } } })
    const disabledMod = start(scaled, { ...custom, individualModifiers: { enabled: false, entries } })
    const enabledMod = start(scaled, { ...custom, individualModifiers: { enabled: true, entries } })
    expect(advance(disabledMod, 1)).toMatchObject([{ probability: 0.8, kind: 'temporaryRoute' }])
    expect(advance(enabledMod, 1)).toMatchObject([{ probability: 1, kind: 'temporaryRoute' }])

    const setbackBase = contactScenario('rest', false)
    const setbackCfg = parseConfiguration({ ...setbackBase, runtime: { ...setbackBase.runtime,
      v3: { ...setbackBase.runtime!.v3, uncertainty: { ...controls, environmentVariability: 0.8 } } } })
    const offSetback = start(setbackCfg, { ...custom, individualModifiers: { enabled: false, entries } })
    const onSetback = start(setbackCfg, { ...custom, individualModifiers: { enabled: true, entries } })
    expect(advance(offSetback, 1)).toMatchObject([{ probability: 0.8, kind: 'minorSetback', category: 'personal' }])
    expect(advance(onSetback, 1)).toMatchObject([{ probability: 0.4, kind: 'minorSetback', category: 'personal' }])
  })
})

function contactScenario(kind: 'checkpoint' | 'rest', together: boolean) {
  const base = scenario(kind)
  const challenge = defineAction('wait', { id: 'concentrate', precondition: {
    op: 'compareStat', stat: 'focus', cmp: 'gt', value: 0.55,
  } })
  return parseConfiguration({
    ...base, characters: course.characters.slice(0, 3),
    runtime: { ...base.runtime, v3: { ...base.runtime!.v3, experiments: { uncertainty: true, transientStates: true } } },
    actions: [...base.actions, challenge.definition],
    scenario: { ...base.scenario,
      starts: [...base.scenario.starts, { templateId: 'mira', position: { x: together ? 16 : 30, y: 12 } }],
      objects: base.scenario.objects.map(o => o.id === 'site' ? { ...o, position: { x: 10, y: 10 }, width: 8 } : o),
    },
  })
}

describe('local uncertainty scopes', () => {
  it.each([false, true])('applies a discovery only to observers in contact, together=%s', together => {
    const config = contactScenario('checkpoint', together)
    const sim = start(config)
    const recipients = together ? ['agent:ada', 'agent:mira'] : ['agent:ada']
    const prefix = advance(sim, 4)
    expect(prefix).toMatchObject([{ tick: 1, category: together ? 'shared' : 'personal', recipients,
      kind: 'discovery', expiresAt: 9, effect: { op: 'changeStat', stat: 'focus', delta: 0.09375 } }])
    expect(EffectSchema.parse(prefix[0]!.effect)).toEqual(prefix[0]!.effect)
    const snapshot = sim.snapshot()
    expect(snapshot.objects).toEqual(start(config, { mode: 'disabled' }).snapshot().objects)
    expect(sim.mapRevision).toBe(0)
    for (const agent of snapshot.agents) {
      const participant = recipients.includes(agent.id)
      const focus = snapshot.v3!.agents.find(view => view.agentId === agent.id)!.transientStates!.focus
      expect(focus).toBe(participant ? 0.59375 : 0.5)
      expect(agent.lastDecision!.alternatives).toContainEqual(expect.objectContaining({
        actionId: 'concentrate', feasible: participant,
      }))
      expect(agent.lastDecision!.observations.some(o => o.subject === 'object:site' && o.source.type === 'sight'))
        .toBe(agent.id !== 'agent:sol')
    }
    const resumed = start()
    resumed.restore(JSON.stringify(sim.serialize()))
    const tail = advance(sim, 5)
    expect(tail).toMatchObject([{ phase: 'expired', tick: 9, recipients, effect: { delta: -0.09375 } }])
    expect(advance(resumed, 5)).toEqual(tail)
    expect(resumed.serialize()).toEqual(sim.serialize())
    expect(sim.snapshot().v3!.agents.map(a => a.transientStates!.focus)).toEqual([0.5, 0.5, 0.5])
    const next = advance(sim, 10)
    expect(next).toMatchObject([{ tick: 19, category: together ? 'shared' : 'personal' }])
    expect(advance(resumed, 10)).toEqual(next)
  })

  it('caps a personal setback, keeps the site available and excludes outcome-dependent focus', () => {
    const config = contactScenario('rest', false)
    const sim = start(config, { ...custom, durationTicks: 1800 })
    expect(advance(sim, 1)).toMatchObject([{ category: 'personal', kind: 'minorSetback',
      recipients: ['agent:ada'], expiresAt: 61, effect: { op: 'changeStat', stat: 'focus', delta: -0.09375 } }])
    expect(sim.snapshot().v3!.agents.map(a => a.transientStates!.focus)).toEqual([0.40625, 0.5, 0.5])
    expect(sim.snapshot().objects.find(o => o.id === 'object:site')!.active).toBe(true)
    expect(advance(sim, 60)).toMatchObject([{ tick: 61, phase: 'expired' }])
    expect(sim.snapshot().v3!.agents.map(a => a.transientStates!.focus)).toEqual([0.5, 0.5, 0.5])
    const objective = { id: 'finish', name: 'Finish', completeWhen: {
      op: 'not', child: { op: 'compareStat', stat: 'focus', cmp: 'gte', value: 0.5 },
    } }
    const protectedRun = start(parseConfiguration({ ...config, scenario: { ...config.scenario, objectives: [objective] } }))
    expect(advance(protectedRun, 1)).toEqual([])
    expect(protectedRun.snapshot().agents.every(a => a.result.status === 'active')).toBe(true)
  })
})

describe('barrier deadlines', () => {
  it.each(['gate', 'wall'] as const)('closes a %s under a stationary occupant and resumes generation', kind => {
    const base = scenario(kind)
    // One non-interruptible movement, then no remaining energy. Ada stops inside
    // the temporarily passable rectangle well before its restoration deadline.
    const config = parseConfiguration({
      ...base, actions: [defineAction('navigate', { energyCost: 1, durationTicks: 18, interruptible: false }).definition],
      scenario: { ...base.scenario, objects: [...base.scenario.objects,
        { ...base.scenario.objects[0], id: 'marker', kind: 'checkpoint', position: { x: 40, y: 10 } }] },
    })
    const sim = start(config, { ...custom, durationTicks: 60 })
    expect(advance(sim, 30)).toMatchObject([{ tick: 1, phase: 'started', expiresAt: 61, category: 'environmental' }])
    const occupant = sim.snapshot().agents[0]!
    expect(occupant.position.x).toBeGreaterThan(23)
    expect(occupant.position.x).toBeLessThan(31)
    const resumed = start()
    resumed.restore(JSON.stringify(sim.serialize()))
    expect(advance(sim, 30)).toEqual([])
    expect(sim.snapshot().agents[0]!.position).toEqual(occupant.position)
    const words = sim.serialize().simulation.streams
    const expired = advance(sim, 1)
    expect(expired).toMatchObject([{ tick: 61, phase: 'expired', effect: { value: true },
      separations: [{ agentId: occupant.id, from: occupant.position }] }])
    expect(sim.serialize().simulation.streams).toEqual(words)
    const closed = sim.snapshot()
    expect(closed.objects.find(o => o.id === 'object:site')!.active).toBe(true)
    const { x, y } = closed.agents[0]!.position
    expect(Math.hypot(Math.max(25 - x, x - 29, 0), Math.max(10 - y, y - 14, 0))).toBeGreaterThan(occupant.radius)
    expect(closed.agents[0]!.position).toEqual(expired[0]!.separations[0]!.to)
    const subsequent = advance(sim, 12)
    expect(subsequent).toMatchObject([{ phase: 'started', tick: 73 }])
    expect(advance(resumed, 43)).toEqual([...expired, ...subsequent])
    expect(resumed.serialize()).toEqual(sim.serialize())
  })

  it('rejects edits obstructing a reserved barrier exit corridor while keeping expiry safe', () => {
    const base = scenario('gate')
    const config = parseConfiguration({
      ...base, actions: [defineAction('navigate', { energyCost: 1, durationTicks: 18, interruptible: false }).definition],
      scenario: { ...base.scenario, objects: [...base.scenario.objects,
        { ...base.scenario.objects[0], id: 'marker', kind: 'checkpoint', position: { x: 40, y: 10 } }] },
    })
    const sim = start(config, { ...custom, durationTicks: 60 })
    expect(advance(sim, 30)).toMatchObject([{ tick: 1, phase: 'started', expiresAt: 61, category: 'environmental' }])
    const occupant = sim.snapshot().agents[0]!
    // Thin wall strictly between the gate's right face (x=29) and the right exit center (x=33+eps).
    sim.dispatch({ runId, tick: 31, sequence: 1, command: { type: 'addObject', object: {
      id: 'plug', kind: 'wall', active: true, position: { x: 29.5, y: 10 }, width: 1, height: 4, actionIds: [],
    } } })
    sim.step()
    expect(sim.events()).toContainEqual(expect.objectContaining({
      type: 'commandRejected', commandSequence: 1, reason: 'Object obstructs a temporary barrier exit',
    }))
    expect(sim.snapshot().objects.some(o => o.id === 'object:plug')).toBe(false)
    expect(advance(sim, 29)).toEqual([])
    expect(advance(sim, 1)).toMatchObject([{ tick: 61, phase: 'expired', effect: { value: true },
      separations: [{ agentId: occupant.id, from: occupant.position }] }])
    expect(sim.snapshot().objects.find(o => o.id === 'object:site')!.active).toBe(true)
  })
})
