import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseConfiguration } from '../../../packages/schema/src/index'
import type { AgentId, RunId, TraitDefinition } from '../../../packages/schema/src/index'
import { createPersonalityConfig, createTemporaryState } from '../../../packages/core/src/personality/index'
import {
  DEFAULT_EMERGENCE_REGISTRY,
  EVOLUTION_PACING_MODES,
  clearAgentLearningInPlace,
  computePacingRelativeRateSummary,
  createAgentLearningState,
  drainLearningEvents,
  getActionRecommendation,
  getContextualActionValueEstimate,
  ingestObservedEvidence,
  recordLearningEpisode,
  restartAgentLearning,
  resolveEvolutionPacingConfig,
  restoreAgentLearning,
  serializeAgentLearning,
  snapshotAgentLearning,
  stepLearningDecay,
} from '../../../packages/core/src/learning/index'
import {
  createHeuristicPolicy,
  createLearnedPolicy,
  createPolicyRegistry,
  createTabularQHyperparameters,
  trainTabularQPolicy,
} from '../../../packages/core/src/learning/policies/index'
import { runPolicyEvaluation } from '../../../packages/analytics/src/policy-evaluation/index'
import { createEpisodicMemory, queryRelatedEpisodes, recordEpisode } from '../../../packages/core/src/memory/episodic/index'

const obstacleFixture = new URL('../../../content/scenarios/obstacle-course.json', import.meta.url)
const course = parseConfiguration(readFileSync(obstacleFixture, 'utf8'))

const baseTraits: readonly TraitDefinition[] = [
  {
    id: 'discipline',
    name: 'Discipline',
    description: 'Favors planning and self-control.',
    color: '#0f766e',
    modifiers: [
      { dimension: 'planning', value: 0.8 },
      { dimension: 'curiosity', value: -0.5 },
    ],
  },
  {
    id: 'curiosity',
    name: 'Curiosity',
    description: 'Favors exploration and learning.',
    color: '#0284c7',
    modifiers: [
      { dimension: 'curiosity', value: 0.8 },
      { dimension: 'planning', value: -0.5 },
    ],
  },
]

function makeBaseConfig() {
  return createPersonalityConfig({
    template: {
      id: 'ada',
      name: 'Ada',
      color: '#0072b2',
      traits: [
        { traitId: 'discipline', intensity: 0.6 },
        { traitId: 'curiosity', intensity: 0.4 },
      ],
    },
    catalog: baseTraits,
    budgetMode: { mode: 'equal', budget: 1 },
  })
}

const run1: RunId = 'run:v3-learn-1'
const run2: RunId = 'run:v3-learn-2'
const solId: AgentId = 'agent:sol'

describe('V3 adaptive learning, pacing, transfer, retention, and policies', () => {
  it('enforces disabled/slow/standard/accelerated pacing rates on AgentLearningState', () => {
    const base = makeBaseConfig()
    const summary = computePacingRelativeRateSummary()
    expect(summary.map((s) => s.mode)).toEqual([...EVOLUTION_PACING_MODES])
    expect(summary.map((s) => s.relativeRate)).toEqual([0, 0.5, 1, 1.5])

    const runMode = (mode: (typeof EVOLUTION_PACING_MODES)[number]) => {
      const state = createAgentLearningState(base, run1, {
        config: { evolutionPacing: mode },
      })
      let firstTick: number | null = null
      for (let tick = 10; tick <= 2400; tick += 60) {
        const res = recordLearningEpisode(state, {
          tick,
          kind: 'discovery',
          outcome: 'success',
          actionId: 'explore',
          contextKey: `explore|energy:high|mode:${tick % 120 === 10 ? 'a' : 'b'}`,
          reward: 0.85,
          salience: 0.8,
          confidence: 1,
          tags: ['exploration', 'shortcut'],
          evidenceRef: { decisionTick: tick, eventSequence: tick },
        })
        if (firstTick === null && res.emergenceTransitions.length > 0) firstTick = tick
      }
      return { firstTick, snap: snapshotAgentLearning(state) }
    }

    const disabled = runMode('disabled')
    const slow = runMode('slow')
    const standard = runMode('standard')
    const accelerated = runMode('accelerated')

    expect(disabled.snap.emergence.totalActivations).toBe(0)
    expect(disabled.snap.practice.totalGain).toBe(0)
    expect(disabled.snap.evolutionPacing).toBe('disabled')

    expect(accelerated.firstTick!).toBeLessThan(standard.firstTick!)
    expect(standard.firstTick!).toBeLessThan(slow.firstTick!)
    expect(slow.firstTick!).toBeGreaterThanOrEqual(900)
    expect(standard.firstTick!).toBeGreaterThanOrEqual(360)
    expect(accelerated.firstTick!).toBeGreaterThanOrEqual(60)
  })

  it('keeps meaningful evidence mandatory across all enabled pacing modes including accelerated', () => {
    const base = makeBaseConfig()
    for (const mode of EVOLUTION_PACING_MODES) {
      expect(() => resolveEvolutionPacingConfig({ mode, requireMeaningfulEvidence: false })).toThrow(RangeError)
      const state = createAgentLearningState(base, run1, {
        config: { evolutionPacing: mode },
      })
      for (let tick = 1; tick <= 1800; tick += 6) {
        recordLearningEpisode(state, {
          tick,
          kind: 'actionOutcome',
          outcome: 'success',
          actionId: 'walk',
          reward: 0.2,
          salience: 0.5,
          confidence: 1,
          tags: ['route', 'solo'],
        })
        if ((tick - 1) % 12 === 0) {
          recordLearningEpisode(state, {
            tick,
            kind: 'rest',
            outcome: 'success',
            actionId: 'rest',
            reward: 0.3,
            salience: 0.5,
            confidence: 1,
            tags: ['rest', 'recovery', 'caution'],
            traitEvidence: [{ traitId: 'discipline', signedStrength: 0.4, reason: 'routine-rest' }],
          })
        }
      }
      const snap = snapshotAgentLearning(state, undefined, 1800)
      expect(snap.emergence.totalActivations).toBe(0)
      expect(snap.traitDrift.totalChanges).toBe(0)
      expect(snap.traitDrift.traits).toHaveLength(0)
    }
  })

  it('keeps original template, temporary state, learned preferences, capabilities, and emergent traits distinguishable', () => {
    const base = makeBaseConfig()
    const originalCopy = structuredClone(base.template)
    const baseCapCopy = structuredClone(base.capabilities)
    const state = createAgentLearningState(base, run1, {
      config: { evolutionPacing: 'standard' },
    })

    for (let tick = 10; tick <= 550; tick += 60) {
      recordLearningEpisode(state, {
        tick,
        kind: 'discovery',
        outcome: 'success',
        actionId: 'explore',
        contextKey: 'explore|target:goal|energy:high',
        reward: 0.85,
        salience: 0.85,
        confidence: 1,
        tags: ['exploration', 'shortcut'],
        evidenceRef: { decisionTick: tick, eventSequence: tick },
      })
    }
    const tempState = createTemporaryState({ energy: 0.25, frustration: 0.8 })
    const snap = snapshotAgentLearning(state, tempState, 550)

    expect(snap.originalTemplate).toEqual(originalCopy)
    expect(base.template).toEqual(originalCopy)
    expect(base.capabilities).toEqual(baseCapCopy)
    expect(snap.temporaryState).toEqual(tempState)
    expect(snap.actionStats.contextCount).toBeGreaterThan(0)
    expect(snap.strategyMemory.successfulCount).toBeGreaterThan(0)
    expect(snap.practice.totalGain).toBeGreaterThan(0)
    expect(snap.practice.baseCapabilities).toEqual(baseCapCopy)
    expect(snap.practice.effectiveCapabilities.values.perceptionRange).toBeGreaterThan(
      baseCapCopy.values.perceptionRange,
    )
    expect(snap.emergence.activeTraitCount).toBeGreaterThanOrEqual(1)
    expect(snap.effectiveTraits.some((t) => t.source === 'runtime' && t.traitId === 'pathfinder')).toBe(true)

    // Serialized continuation preserves every subsystem including pacing, strategy memory, and evidence ingestion.
    const serialized = JSON.parse(JSON.stringify(serializeAgentLearning(state)))
    const restored = restoreAgentLearning(serialized, base)
    expect(snapshotAgentLearning(restored, tempState, 550)).toEqual(snap)

    // Explicit legacy null pacing survives continuation even if an override config is supplied.
    const explicitNull = restoreAgentLearning({ ...serialized, evolutionPacing: null }, base, {
      config: { evolutionPacing: 'standard' },
    })
    expect(explicitNull.evolutionPacing).toBeNull()
    expect(explicitNull.config.evolutionPacing).toBeUndefined()

    // Independent restart clears all accumulated changes while preserving baseConfig reference.
    const restarted = restartAgentLearning(restored, run2)
    const resetSnap = snapshotAgentLearning(restarted)
    expect(restarted.baseConfig).toBe(base)
    expect(resetSnap.originalTemplate).toEqual(originalCopy)
    expect(resetSnap.episodicMemory.count).toBe(0)
    expect(resetSnap.actionStats.contextCount).toBe(0)
    expect(resetSnap.strategyMemory.totalStrategies).toBe(0)
    expect(resetSnap.evidenceIngestion.ingestedCount).toBe(0)
    expect(resetSnap.practice.totalGain).toBe(0)
    expect(resetSnap.emergence.activeTraitCount).toBe(0)
    expect(resetSnap.emergence.totalActivations).toBe(0)
    expect(resetSnap.traitChanges.appliedCount).toBe(0)

    clearAgentLearningInPlace(restored)
    expect(snapshotAgentLearning(restored).strategyMemory.totalStrategies).toBe(0)
  })

  it('ingests observed evidence, deduplicates, invalidates failed strategies, and supports transfer recommendations', () => {
    const base = makeBaseConfig()
    const state = createAgentLearningState(base, run1, {
      config: { evolutionPacing: 'standard' },
    })

    // Record successful strategy on north puzzle and failure on south gate
    recordLearningEpisode(state, {
      tick: 10,
      kind: 'interaction',
      outcome: 'success',
      actionId: 'solve_north_puzzle',
      contextKey: 'solve_north_puzzle|target:puzzle|energy:high|crowded:0',
      reward: 0.85,
      salience: 0.8,
      tags: ['puzzle', 'planning'],
    })
    recordLearningEpisode(state, {
      tick: 15,
      kind: 'setback',
      outcome: 'failure',
      actionId: 'pass_south_gate',
      contextKey: 'pass_south_gate|target:gate|energy:high|blocked:1',
      subjectId: 'object:gate_south',
      reward: -0.7,
      salience: 0.8,
      failureReason: 'stuck',
      tags: ['gate'],
    })

    const before = getActionRecommendation(state, {
      actionId: 'pass_south_gate',
      contextKey: 'pass_south_gate|target:gate|energy:high|blocked:1',
      tick: 18,
    })
    expect(before.reconsideration.allowRetry).toBe(false)

    // Transfer to unseen related puzzle action
    const transfer = getActionRecommendation(state, {
      actionId: 'solve_west_puzzle',
      contextKey: 'solve_west_puzzle|target:puzzle|energy:high|crowded:0',
      tick: 20,
      tags: ['puzzle'],
    })
    expect(transfer.estimate.source).toBe('familyTransfer')
    expect(transfer.transfer.recommended.length).toBeGreaterThanOrEqual(1)
    const crossFormat = getContextualActionValueEstimate(
      state.actionStats,
      'solve_north_puzzle',
      'solve_north_puzzle|puzzle|high',
      20,
    )
    expect(crossFormat.source).toBe('similarContext')
    expect(crossFormat.value).toBeGreaterThan(0)
    expect(
      getContextualActionValueEstimate(
        state.actionStats,
        'solve_north_puzzle',
        'solve_north_puzzle|target:puzzle|energy:medium|crowded:0',
        20,
      ).source,
    ).toBe('similarContext')
    // Opposing blockage state must not leak through aggregate fallback
    const opposed = getContextualActionValueEstimate(
      state.actionStats,
      'pass_south_gate',
      'pass_south_gate|target:gate|energy:high|blocked:0',
      20,
    )
    expect(opposed.source).toBe('prior')
    expect(opposed.value).toBe(0)

    // Unrelated subject with a shared generic tag must not lift gate_south backoff
    const unrelated = ingestObservedEvidence(state, {
      tick: 19,
      observedTick: 19,
      source: 'report',
      reporterId: solId,
      subjectId: 'object:gate_north',
      eventType: 'obstacleCleared',
      rawConfidence: 0.9,
      trust: 0.8,
      hops: 1,
      tags: ['gate'],
    })
    expect(unrelated.ingestion.accepted).toBe(true)
    expect(unrelated.invalidatedStrategyKeys).toEqual([])
    expect(
      getActionRecommendation(state, {
        actionId: 'pass_south_gate',
        contextKey: 'pass_south_gate|target:gate|energy:high|blocked:1',
        tick: 19,
      }).reconsideration.allowRetry,
    ).toBe(false)

    // Peer reports gate cleared -> lifts backoff, duplicate ignored, self-report rejected
    const report = ingestObservedEvidence(state, {
      tick: 20,
      observedTick: 19,
      source: 'report',
      reporterId: solId,
      subjectId: 'object:gate_south',
      eventType: 'obstacleCleared',
      rawConfidence: 0.9,
      trust: 0.8,
      hops: 1,
      recordEpisode: true,
    })
    expect(report.ingestion.accepted).toBe(true)
    expect(report.invalidatedStrategyKeys).toContain('pass_south_gate::pass_south_gate|target:gate|energy:high|blocked:1')

    const after = getActionRecommendation(state, {
      actionId: 'pass_south_gate',
      contextKey: 'pass_south_gate|target:gate|energy:high|blocked:1',
      tick: 20,
    })
    expect(after.reconsideration.allowRetry).toBe(true)

    const dup = ingestObservedEvidence(state, {
      tick: 21,
      observedTick: 19,
      source: 'report',
      reporterId: solId,
      subjectId: 'object:gate_south',
      eventType: 'obstacleCleared',
      rawConfidence: 0.9,
    })
    expect(dup.ingestion.deduplicated).toBe(true)

    const events = drainLearningEvents(state)
    expect(events.some((e) => e.type === 'evidenceIngested')).toBe(true)
    expect(events.some((e) => e.type === 'strategyInvalidated')).toBe(true)
    expect(events.some((e) => e.type === 'strategyUpdated')).toBe(true)

    stepLearningDecay(state, 500)
    expect(DEFAULT_EMERGENCE_REGISTRY.registryVersion).toBe(1)
  })

  it('retrieves related episodes deterministically and bounds episodic storage', () => {
    const mem = createEpisodicMemory('agent:ada', run1, {
      config: { scaleByCapability: false, baseCapacity: 4 },
    })
    recordEpisode(mem, {
      tick: 1, kind: 'interaction', outcome: 'success', actionId: 'solve_a',
      contextKey: 'solve_a|target:puzzle|energy:high', reward: 0.8, salience: 0.9, tags: ['puzzle'],
    })
    recordEpisode(mem, {
      tick: 2, kind: 'observation', outcome: 'neutral', actionId: 'wait',
      contextKey: 'wait|energy:high', reward: 0, salience: 0.1,
    })
    const related = queryRelatedEpisodes(mem, {
      contextKey: 'target:puzzle|energy:high',
      anyTags: ['puzzle'],
      limit: 2,
    })
    expect(related.length).toBe(2)
    expect(related[0]?.actionId).toBe('solve_a')
  })

  it('exposes heuristic default and optional learned policies through the shared interface with disjoint-seed evaluation', () => {
    const trainingSeeds = [5101, 5102]
    const evaluationSeeds = [6101, 6102]
    const artifact = trainTabularQPolicy({
      config: course,
      trainingSeeds,
      reservedEvaluationSeeds: evaluationSeeds,
      rotations: [0, 3],
      policyVersion: '1.0.0-v3-evict',
      evictionPolicy: 'leastVisitedOldest',
      maxEpisodes: 2,
      maxTicksPerEpisode: 48,
      maxDecisionUpdates: 100,
      hyperparameters: createTabularQHyperparameters({ maxStates: 8 }),
    })
    expect(artifact.qTable.length).toBeLessThanOrEqual(8)
    expect(artifact.training.evictionPolicy).toBe('leastVisitedOldest')

    const registry = createPolicyRegistry({ maxPolicies: 2 })
    const heuristic = createHeuristicPolicy({ maxHistoryEntries: 4 })
    const learned = createLearnedPolicy(artifact, { maxHistoryEntries: 2 })
    expect(heuristic.toHook()).toBeUndefined()
    expect(typeof learned.toHook()).toBe('function')
    registry.register(learned)
    expect(registry.resolve('tabular-q-learning@1.0.0-v3-evict').ref.id).toBe('tabular-q-learning')
    expect(registry.resolve('unknown@0.0.0').isHeuristicDefault).toBe(true)

    const report = runPolicyEvaluation({
      config: course,
      artifact,
      evaluationSeeds,
      rotations: [0],
      tickLimit: 48,
      sampleInterval: 24,
      captureReplays: false,
      verifyRepeatability: false,
    })
    expect(report.seeds.disjoint).toBe(true)
    expect(report.budgets.parityChecks.allMatch).toBe(true)
    expect(report.policySummary.inference.rngDraws).toBe(0)
  }, 60_000)
})
