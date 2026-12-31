import { describe, expect, it } from 'vitest'
import { course, historyHash, referenceRun } from '../../integration/first-course/history'
import {
  DISABLED_EXPERIMENTS, FeatureEventSchema, STREAM_NAMES, V3_LIMITS, legacySnapshot, parseConfiguration,
  parseReplay, parseSimulationSave, parseSnapshot, parseTournamentCarryover, parseWorkerRequest,
  parseWorkerResponse, resolveV3Options,
} from '../../../packages/schema/src/index'
import { createSimulation, NamedStreams, RandomStream } from '../../../packages/core/src/index'
import { Run } from '../../../packages/core/src/simulation/run'
import { checkReplayCompatibility, snapshotAtTick, verifyReplayCheckpoints } from '../../../packages/core/src/replay/index'
import { buildFeatureExperimentPlan, withExperimentToggles } from '../../../packages/analytics/src/experiments'
import { buildTournamentCarryover } from '../../../packages/analytics/src/tournament'
import { ScenarioRecordSchema } from '../../../apps/web/src/storage/records'
import { exportConfiguration, exportReplay, importConfiguration, importReplay } from '../../../apps/web/src/sharing/envelope'

const runId = 'run:contracts'
const options = {
  version: 1,
  experiments: { uncertainty: true, traits: true, transientStates: true, learning: true, evolution: true,
    socialKnowledge: true, worldActions: true, explanations: true },
  uncertainty: { perceptionNoise: 0.1, choiceNoise: 0, executionFailure: 0, environmentVariability: 0 },
  traits: [{ traitId: 'ego', weight: -0.5 }],
  transientStates: { recoveryTicks: 12, maxChange: 0.1 },
  learning: { rate: 0.1, retention: 1 },
  evolution: { minEvidence: 3, cooldownTicks: 30, maxDelta: 0.05 },
  socialKnowledge: { ttlTicks: 60, maxHops: 2, trust: 0.5 },
  worldActions: [{ actionId: 'walk', targetObjectId: 'goal_finish', cooldownTicks: 1, successProbability: 1 }],
  explanations: { history: 4 },
}
function configure(v3: unknown) {
  return parseConfiguration({ ...course, runtime: { version: 1, v3 } })
}

describe('versioned feature contract', () => {
  it('keeps the legacy wire shape and default Quick Start event digest with all flags disabled', () => {
    expect(resolveV3Options().experiments).toEqual(DISABLED_EXPERIMENTS)
    expect(resolveV3Options().enabled).toBe(false)
    expect(parseConfiguration(JSON.stringify(course))).toEqual(course)
    const legacy = createSimulation(course, runId)
    expect(legacy.snapshot()).not.toHaveProperty('v3')
    expect(legacy.serialize()).toEqual(legacy.serializeReplay())
    expect(parseSimulationSave(JSON.stringify(legacy.serialize()))).toEqual(legacy.serialize())
    const disabled = configure({ ...options, experiments: DISABLED_EXPERIMENTS })
    const result = referenceRun(runId, disabled)
    expect(result.snapshot).not.toHaveProperty('v3')
    expect(result.snapshot.tick).toBe(390)
    expect(result.events).toHaveLength(279)
    expect(historyHash(result.events, runId)).toBe('d61b1815b472aef60f8d1eade079b44106400e699ceee7f023a90e2c71e92e2b')
  }, 60_000)

  it('isolates streams, preserves exact words and rejects partial, extra and invalid state', () => {
    const bank = new NamedStreams(0, 'agent:ada')
    const legacy = RandomStream.named(0, 'agent:ada')
    for (let i = 0; i < 32; i++) bank.get('learning').next()
    expect(bank.get('decision').next()).toBe(legacy.next())
    const state = bank.serialize()
    const restored = NamedStreams.restore(JSON.stringify(state))
    for (const name of [...STREAM_NAMES].reverse()) expect(restored.get(name).next()).toBe(bank.get(name).next())
    expect(restored.serialize()).toEqual(bank.serialize())
    for (const words of [{}, { ...state.words, unknown: 0 }, { ...state.words, world: -1 },
      { ...state.words, choice: 2 ** 32 }]) expect(() => NamedStreams.restore({ ...state, words })).toThrow()
    expect(() => NamedStreams.restore({ ...state, version: 2 })).toThrow()
  })

  it('keeps projection-only features and zero-strength controls transparent to the legacy run', () => {
    const projected = createSimulation(configure({ version: 1,
      experiments: { explanations: true, uncertainty: true, transientStates: true, learning: true },
    }), runId)
    const old = createSimulation(course, runId)
    for (let i = 0; i < 13; i++) {
      projected.step()
      old.step()
      expect(projected.events()).toEqual(old.events())
      expect(legacySnapshot(projected.snapshot())).toEqual(old.snapshot())
    }
    expect(projected.snapshot().v3?.history.some(e => e.change.type === 'decisionExplained')).toBe(true)
  })

  it('round-trips scenario storage, share, worker, bounded views, replay and a pending save', () => {
    const config = configure(options)
    const record = { id: 'demo', name: 'Demo', createdAt: 0, updatedAt: 1, config }
    expect(ScenarioRecordSchema.parse(record)).toEqual(record)
    expect(importConfiguration(exportConfiguration(config))).toEqual(config)
    expect(Object.isFrozen(config.runtime?.v3?.experiments)).toBe(true)
    const header = { protocolVersion: 1, runId, requestId: 1 }
    expect(parseWorkerRequest({ ...header, type: 'start', config })).toMatchObject({ config })
    const direct = createSimulation(config, runId)
    const old = createSimulation(course, runId)
    for (let i = 0; i < 13; i++) { direct.step(); old.step() }
    const snapshot = direct.snapshot()
    const events = direct.events()
    expect(events).not.toEqual(old.events())
    const legacy = legacySnapshot(snapshot)
    expect(legacy).not.toHaveProperty('v3')
    expect(legacy.agents.flatMap(a => a.lastDecision?.alternatives ?? []).some(a => 'influences' in a)).toBe(false)
    expect(snapshot.agents[0]!.lastDecision?.alternatives.some(a => a.feasible && a.influences)).toBe(true)
    expect(snapshot.v3?.agents.map(a => a.agentId)).toEqual(snapshot.agents.map(a => a.id))
    expect(snapshot.v3?.history).toHaveLength(4)
    expect(snapshot.v3?.history[0]!.sequence).toBeGreaterThan(1)
    expect(snapshot.v3?.history.at(-1)?.change.type).toBe('decisionExplained')
    expect(parseSnapshot(JSON.stringify(snapshot))).toEqual(snapshot)
    expect(direct.snapshot()).toEqual(snapshot)
    expect(parseWorkerResponse({ ...header, type: 'frame', snapshot, events, tick: 13 })).toMatchObject({ snapshot })
    const replay = importReplay(exportReplay(direct.serializeReplay()))
    expect(checkReplayCompatibility(replay).status).toBe('compatible')
    expect(verifyReplayCheckpoints(replay).ok).toBe(true)
    expect(snapshotAtTick(replay, 13)).toEqual(snapshot)
    expect(checkReplayCompatibility({ ...replay, engineVersion: 'future' }).status).toBe('snapshot-only')
    direct.dispatch({ runId, tick: 14, sequence: 1, command: { type: 'stop' } })
    const save = parseSimulationSave(JSON.stringify(direct.serialize()))
    expect(save.saveVersion).toBe(1)
    expect(save.streams).toHaveLength(course.characters.length)
    expect(() => parseReplay(save)).toThrow()
    const restored = createSimulation(course)
    restored.restore(save)
    const unchanged = restored.snapshot()
    save.streams![0]!.words.decision = 123
    expect(() => restored.restore(save)).toThrow(/stream/i)
    expect(restored.snapshot()).toEqual(unchanged)
    direct.step()
    restored.step()
    expect(restored.events()).toEqual(direct.events())
    expect(restored.serialize()).toEqual(direct.serialize())
    restored.reset('run:fresh')
    expect(restored.snapshot().v3?.history).toEqual([])
  }, 30_000)

  it('gates trusted ports, stamps their outputs and keeps the history detached', () => {
    const run = new Run(configure({ version: 1, experiments: { learning: true } }), runId)
    const features = run.features!
    const actor = run.actors[0]!
    const action = { actionId: 'walk', reward: 0.5, previousValue: 0 }
    const ignored = features.invoke('uncertainty', () => { throw new Error('disabled port ran') },
      0, actor.id, { stream: 'choice', draw: 0.25 })
    expect(ignored).toBeNull()
    const proposed = features.invoke('learning', (context, input) => ({
      type: 'actionLearned', actionId: input.actionId, reward: input.reward, value: context.options.learning.rate,
    }), 0, actor.id, action)
    expect(proposed?.value).toBe(0)
    proposed!.value = 0.7
    expect(parseSnapshot(run.snapshot()).v3?.history).toEqual([
      { runId, agentId: actor.id, tick: 0, sequence: 1,
        change: { type: 'actionLearned', actionId: 'walk', reward: 0.5, value: 0 } },
    ])
    expect(() => features.invoke('learning', () => ({
      type: 'actionLearned', actionId: 'walk', reward: 2, value: 0,
    }), 0, actor.id, action)).toThrow()
    expect(run.snapshot().v3?.history).toHaveLength(1)
  })

  it('rejects code, unsupported versions, dangling references and over-budget options before launching', () => {
    let invoked = false
    for (const bad of [
      { version: 2 }, { version: 1, experiments: { unknown: true } }, { version: 1, script: 'run()' },
      { version: 1, learning: { get rate() { invoked = true; return 1 }, retention: 1 } },
      { version: 1, choice: () => { invoked = true } }, { ...options, uncertainty: { ...options.uncertainty, choiceNoise: Infinity } },
      { ...options, learning: { ...options.learning, pacing: 'turbo' } },
      { ...options, uncertainty: { ...options.uncertainty, world: { mode: 'high', eligibleObjectIds: ['unknown'] } } },
      { ...options, uncertainty: { ...options.uncertainty, world: { mode: 'custom' } } },
      { ...options, explanations: { history: V3_LIMITS.history + 1 } },
      { ...options, worldActions: [{ ...options.worldActions[0], targetObjectId: 'missing' }] },
      { ...options, traits: [...options.traits, ...options.traits] }, { ...options, traits: [{ traitId: 'missing', weight: 1 }] },
      { ...options, worldActions: [{ ...options.worldActions[0], handler: 'eval' }] },
    ]) expect(() => configure(bad)).toThrow()
    expect(invoked).toBe(false)
    expect(() => withExperimentToggles(course, { explanations: 'true' })).toThrow()
    expect(() => parseSimulationSave({ get continuation() { invoked = true; return {} } })).toThrow()
    expect(invoked).toBe(false)
  })

  it('checks feature event ownership, order, bounds and versions at the snapshot boundary', () => {
    const sim = createSimulation(configure(options), runId)
    sim.step()
    const snapshot = sim.snapshot()
    const view = snapshot.v3!
    const event = view.history[0]!
    expect(FeatureEventSchema.parse(event)).toEqual(event)
    for (const invalid of [
      { ...view, version: 2 }, { ...view, agents: view.agents.slice(1) },
      { ...view, history: [event, event] }, { ...view, history: [{ ...event, runId: 'run:elsewhere' }] },
      { ...view, history: [{ ...event, tick: 2 }] }, { ...view, history: [{ ...event, agentId: 'agent:absent' }] },
      { ...view, history: Array.from({ length: V3_LIMITS.history + 1 }, (_, i) => ({ ...event, sequence: i + 1 })) },
    ]) expect(() => parseSnapshot({ ...snapshot, v3: invalid })).toThrow()
  })

  it('carries only allowed summaries between adjacent rounds by template ID across rotations', () => {
    const tournament = { id: 'cup', round: 1, carryTraits: true, carryLearning: false }
    const first = configure({ version: 1, experiments: { tournament: true }, tournament })
    const sim = createSimulation(first, runId)
    expect(() => buildTournamentCarryover(sim.serializeReplay())).toThrow(/completed/)
    sim.dispatch({ runId, tick: 1, sequence: 1, command: { type: 'stop' } })
    sim.step()
    const previous = buildTournamentCarryover(sim.serializeReplay())
    expect(previous.entrants.every(a => a.traits.length > 0 && !a.learning.length)).toBe(true)
    expect(parseTournamentCarryover(JSON.stringify(previous))).toEqual(previous)
    const round = { ...tournament, previous, round: 2 }
    const next = (settings: unknown) => configure({ version: 1, experiments: { tournament: true }, tournament: settings })
    const config = next(round)
    const plan = buildFeatureExperimentPlan({ config, experiments: { explanations: true }, seeds: [42], rotations: [0, 1] })
    expect(plan.runs[0]!.config.runtime?.v3?.tournament?.previous).toEqual(previous)
    expect(plan.runs[1]!.config.runtime?.v3?.experiments?.explanations).toBe(true)
    expect(config.runtime?.v3?.experiments?.explanations).toBeUndefined()
    expect(() => createSimulation(config, runId)).toThrow(/fresh/)
    expect(() => next({ ...round, round: 3 })).toThrow()
    expect(() => next({ ...round, id: 'other' })).toThrow()
    expect(() => next({ ...round, previous: { ...previous, entrants: previous.entrants.slice(1) } })).toThrow()
    expect(() => parseTournamentCarryover({ ...previous, streams: [] })).toThrow()
  })
})
