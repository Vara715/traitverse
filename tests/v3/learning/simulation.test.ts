import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseConfiguration } from '../../../packages/schema/src/index'
import { createSimulation } from '../../../packages/core/src/index'
import { Run } from '../../../packages/core/src/simulation/run'
import { recordActionLearningEpisode } from '../../../packages/core/src/simulation/subsystems'
import {
  EVOLUTION_PACING_MODES, createAgentLearningState, getActionRecommendation,
  ingestObservedEvidence, initializeRunLearning, recordLearningEpisode,
  restoreAgentLearning, serializeAgentLearning, snapshotAgentLearning,
} from '../../../packages/core/src/learning/index'
import { createPolicyRegistry } from '../../../packages/core/src/learning/policies/index'

// Two equally feasible interactions at the same puzzle, or two social
// alternatives with a visible peer. No planner, trained artifact or overrides.
function scenario(social = false, seed = 0, adaptive = true) {
  const ids = social ? ['social_offer', 'social_request'] : ['inspect', 'solve_east']
  return parseConfiguration({
    kind: 'configuration', configVersion: 1, seed,
    scenario: {
      id: 'choice', name: 'Choice', width: 32, height: 16, tickLimit: 500,
      objects: [
        { id: 'east', kind: 'puzzle', active: true, position: { x: 3, y: 5 },
          width: 1, height: 1, actionIds: social ? [] : ids },
        { id: 'exit', kind: 'goal', active: true, position: { x: 28, y: 0 },
          width: 1, height: 16, actionIds: [] },
      ],
      starts: [
        { templateId: 'ada', position: { x: 3, y: 5 } },
        { templateId: 'sol', position: { x: 5, y: 5 } },
      ],
      objectives: [{ id: 'finish', name: 'Finish', completeWhen: { op: 'atObject', objectId: 'exit' } }],
    },
    traits: [{ id: 'focus', name: 'Focus', description: '', color: '#123456', modifiers: [] }],
    characters: ['ada', 'sol'].map(id => ({ id, name: id, color: '#123456',
      traits: [{ traitId: 'focus', intensity: 1 }] })),
    actions: ids.map(id => ({ id, name: id, handler: social ? 'wait' : 'interact',
      durationTicks: 1, energyCost: 0, interruptible: true, precondition: { op: 'always' }, effects: [] })),
    runtime: { version: 1, adaptive },
  })
}

function firstChoice(run: Run) {
  run.step()
  return run.actors[0]!.lastDecision!.selected
}

describe('learning at the simulation boundary', () => {
  it('reproduces the 390-tick obstacle course baseline across three seeds', () => {
    const course = parseConfiguration(readFileSync(new URL('../../../content/scenarios/obstacle-course.json', import.meta.url), 'utf8'))
    function measure(seed: number, legacy: boolean) {
      const run = new Run({ ...course, seed }, 'run:course')
      if (legacy) {
        for (const actor of run.actors) {
          actor.learning = restoreAgentLearning({
            ...serializeAgentLearning(actor.learning), evolutionPacing: null,
          }, actor.personalityConfig, { emergenceRegistry: actor.learning.emergenceRegistry })
        }
      }
      for (let tick = 1; tick <= 390; tick++) { run.step(); run.drain() }
      expect(run.tick).toBe(390)
      const results = run.actors.map(actor => snapshotAgentLearning(actor.learning).emergence)
      return {
        agents: results.filter(result => result.everActivatedTraitCount > 0).length,
        first: Math.min(...results.flatMap(result => result.provenance.map(event => event.tick))),
        activations: results.reduce((sum, result) => sum + result.totalActivations, 0),
      }
    }
    const seeds = [0, 42, 20261220]
    expect(seeds.map(seed => measure(seed, true))).toEqual([
      { agents: 6, first: 61, activations: 30 },
      { agents: 6, first: 61, activations: 28 },
      { agents: 6, first: 61, activations: 28 },
    ])
    expect(seeds.map(seed => measure(seed, false))).toEqual([
      { agents: 2, first: 360, activations: 5 },
      { agents: 1, first: 360, activations: 1 },
      { agents: 1, first: 360, activations: 2 },
    ])
  }, 60_000)

  it('defaults fresh runs to standard and suppresses the legacy dispatch loop', () => {
    const run = new Run(scenario(), 'run:ordinary')
    const actor = run.actors[0]!
    expect(createAgentLearningState(actor.personalityConfig, run.id).evolutionPacing?.mode).toBe('standard')
    for (let tick = 1; tick <= 390; tick += 6) {
      recordActionLearningEpisode(actor, {
        tick, actionId: 'walk', actionKind: 'navigate', targetId: 'exit', targetKind: 'goal',
        outcome: 'success', eventSequence: tick, detail: 'Applied walk on exit',
      })
    }
    const snapshot = snapshotAgentLearning(actor.learning)
    expect(snapshot.evolutionPacing).toBe('standard')
    expect(snapshot.episodicMemory.totalRecorded).toBe(65)
    expect(snapshot.emergence.totalActivations).toBe(0)
    expect(snapshot.practice.totalGain).toBe(0)
    expect(() => initializeRunLearning(run, 'accelerated')).toThrow()
    expect(new Run(scenario(), 'run:independent').actors[0]!.learning.memory.totalRecorded).toBe(0)
  })

  it.each(EVOLUTION_PACING_MODES)('initializes the whole roster and continues %s pacing', mode => {
    const run = initializeRunLearning(new Run(scenario(true), 'run:pace'), mode)
    for (let i = 0; i < 19; i++) run.step()
    expect(() => initializeRunLearning(run, 'slow')).toThrow()
    const restored = new Run(run.config, run.id)
    restored.restoreSubsystems(JSON.parse(JSON.stringify(run.serializeSubsystems())))
    for (const actor of restored.actors) {
      expect(actor.learning.evolutionPacing?.mode).toBe(mode)
      expect(actor.learning.practice.pacing?.mode).toBe(mode)
      expect(actor.learning.traitDrift.pacing?.mode).toBe(mode)
      expect(actor.learning.emergence.pacing?.mode).toBe(mode)
      expect(actor.learning.strategyMemory.totalRecorded).toBeGreaterThan(0)
    }
    expect(restored.serializeSubsystems()).toEqual(run.serializeSubsystems())
  })

  it('retains pre-pacing rules on V1 continuation even in a newly spawned host', () => {
    const run = new Run(scenario(), 'run:v1')
    const state = run.actors[0]!.learning
    const { evolutionPacing: _pacing, ...legacy } = serializeAgentLearning(state)
    const restored = restoreAgentLearning(legacy, state.baseConfig, { config: state.config })
    expect(restored.evolutionPacing).toBeNull()
    expect(restored.emergence.pacing).toBeNull()
    expect(serializeAgentLearning(restored).evolutionPacing).toBeNull()
  })

  it.each([false, true])('backs off and reconsiders an actual decision (social = %s)', social => {
    const config = scenario(social)
    const actionId = social ? 'social_request' : 'inspect'
    const contextKey = social ? 'social_request|agent|high' : 'inspect|puzzle|high'
    const other = social ? 'social_offer' : 'solve_east'
    expect(firstChoice(new Run(config, 'run:before'))).toBe(actionId)
    const run = new Run(config, 'run:hold')
    const state = run.actors[0]!.learning
    recordLearningEpisode(state, {
      tick: 0, kind: 'setback', actionId, contextKey, outcome: 'failure', reward: -0.35,
    })
    const retry = new Run(config, run.id)
    retry.restoreSubsystems(JSON.parse(JSON.stringify(run.serializeSubsystems())))
    const restored = retry.actors[0]!.learning
    expect(getActionRecommendation(restored, { actionId, contextKey, tick: 1 }).reconsideration.allowRetry).toBe(false)
    expect(firstChoice(run)).toBe(other)
    const report = ingestObservedEvidence(restored, {
      tick: 1, observedTick: 1, actionId, contextKey, source: 'sight', eventType: 'stateChange', rawConfidence: 1,
    })
    expect(report.invalidatedStrategyKeys).toHaveLength(1)
    expect(firstChoice(retry)).toBe(actionId)
  })

  it.each([
    { seed: 0, outcome: 'success' as const, before: 'inspect', after: 'solve_east' },
    { seed: 2, outcome: 'failure' as const, before: 'solve_east', after: 'inspect' },
  ])('transfers a $outcome from a related puzzle to a new decision', ({ seed, outcome, before, after }) => {
    const config = scenario(false, seed)
    expect(firstChoice(new Run(config, 'run:baseline'))).toBe(before)
    const run = new Run(config, 'run:transfer')
    const state = run.actors[0]!.learning
    for (let i = 0; i < 16; i++) {
      recordLearningEpisode(state, {
        tick: 0, kind: 'interaction', actionId: 'solve_west', contextKey: 'solve_west|puzzle|high',
        outcome, reward: outcome === 'success' ? 1 : -1,
      })
    }
    const recommendation = getActionRecommendation(state, { actionId: 'solve_east', contextKey: 'solve_east|puzzle|high', tick: 1 })
    expect(recommendation.decision.source).toBe('familyTransfer')
    expect(firstChoice(run)).toBe(after)
    const option = run.actors[0]!.lastDecision!.alternatives.find(item => item.actionId === 'solve_east')
    expect(option?.feasible && option.factors.learned).toBeCloseTo(
      0.07 * 0.35 * recommendation.decision.value * recommendation.decision.confidence, 12,
    )
  })

  it('discounts reports, ignores stale changes and preserves the evidence FIFO across direct restore', () => {
    const actor = new Run(scenario(), 'run:reports').actors[0]!
    const state = createAgentLearningState(actor.personalityConfig, 'run:reports', {
      config: { evidenceIngestion: { maxDedupKeys: 2 }, maxEventBuffer: 3, actionStats: { maxActionContexts: 4 } },
    })
    const action = { actionId: 'inspect', contextKey: 'inspect|puzzle|high', subjectId: 'object:east' as const }
    recordLearningEpisode(state, {
      ...action, tick: 5, kind: 'setback', reward: -0.35, outcome: 'failure', practiceCapability: null,
    })
    const report = { ...action, source: 'report' as const, reporterId: 'agent:sol', rawConfidence: 1,
      trust: 0.5, eventType: 'stateChange' as const, observedTick: 4, tick: 6,
      rewardHint: 1, recordEpisode: true }
    const stale = ingestObservedEvidence(state, report)
    expect(stale.invalidatedStrategyKeys).toEqual([])
    expect(stale.episodeResult?.actionUpdate?.clampedReward).toBeCloseTo(0.4)
    expect(state.practice.totalGain).toBe(0)
    expect(getActionRecommendation(state, action).reconsideration.allowRetry).toBe(false)
    const saved = serializeAgentLearning(state)
    const restored = restoreAgentLearning(saved, actor.personalityConfig)
    expect(ingestObservedEvidence(restored, report).ingestion.deduplicated).toBe(true)
    const fresh = ingestObservedEvidence(restored, { ...report, observedTick: 7, tick: 7 })
    expect(fresh.invalidatedStrategyKeys).toHaveLength(1)
    expect(ingestObservedEvidence(restored, { ...report, tick: 8, observedTick: 8 }).invalidatedStrategyKeys).toEqual([])
    expect(restored.evidenceIngestion.dedupKeys).toHaveLength(2)
    expect(restored.events).toHaveLength(3)
    expect(saved.evidenceIngestion!.dedupKeys).toHaveLength(1)
    expect(restored.strategyMemory.totalRecorded).toBe(1)
  })

  it('keeps the offline heuristic and its replay independent of missing policies', () => {
    const registry = createPolicyRegistry()
    const fallback = registry.resolve('unknown@1')
    expect(() => registry.register(fallback)).toThrow(/reserved/)
    const plain = createSimulation(scenario(), 'run:offline')
    const offline = createSimulation(scenario(), 'run:offline', fallback.toHook())
    for (let i = 0; i < 31; i++) { plain.step(); offline.step() }
    expect(offline.snapshot()).toEqual(plain.snapshot())
    const copy = createSimulation(scenario())
    copy.restore(JSON.parse(JSON.stringify(offline.serialize())))
    expect(copy.telemetry()).toEqual(plain.telemetry())
    offline.reset('run:fresh')
    expect(offline.telemetry().learningByAgent['agent:ada']!.strategyMemory.totalStrategies).toBe(0)
  })
})
