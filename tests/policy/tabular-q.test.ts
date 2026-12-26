import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseConfiguration } from '../../packages/schema/src/index'
import type { DecisionRecord, Replay, RunId } from '../../packages/schema/src/index'
import { createSimulation } from '../../packages/core/src/index'
import type { DecisionEvidence } from '../../packages/core/src/decision/evidence'
import {
  DEFAULT_REWARD_CONFIG,
  HEURISTIC_POLICY_ID,
  HEURISTIC_POLICY_METADATA_REF,
  HEURISTIC_POLICY_VERSION,
  OBSERVATION_SCHEMA_VERSION,
  POLICY_ACTION_IDS,
  POLICY_NON_SCIENTIFIC_DISCLAIMER,
  TABULAR_Q_POLICY_ID,
  assertDisjointSeedSets,
  buildSignedPolicyArtifact,
  buildTabularQIndex,
  checkSeedDisjointness,
  computeGoalProgress,
  computeTransitionReward,
  createHeuristicDecisionHook,
  createPolicyDecisionHook,
  createPolicyRunMetadata,
  createRewardConfig,
  createTabularQHyperparameters,
  createTabularQLearningHook,
  deserializePolicyArtifact,
  encodeObservation,
  getDefaultPolicyRef,
  hashSeedSet,
  mapFeasibleActions,
  parsePolicyArtifact,
  selectTabularQAction,
  serializeObservationKey,
  serializePolicyArtifact,
  trainTabularQPolicy,
  verifyPolicyArtifactChecksum,
  verifyPolicyReplayEnvelope,
  wrapReplayWithPolicyMetadata,
} from '../../packages/core/src/learning/policies/index'

const obstacleFixture = new URL('../../content/scenarios/obstacle-course.json', import.meta.url)
const course = parseConfiguration(readFileSync(obstacleFixture, 'utf8'))

const zeroFactors = {
  progress: 0,
  personality: 0,
  learned: 0,
  social: 0,
  information: 0,
  cost: 0,
  uncertainty: 0,
  repeatedFailure: 0,
  noise: 0,
}

function makeDecisionFixture(overrides?: {
  readonly energy?: number
  readonly selected?: string | null
  readonly goalVisible?: boolean
  readonly goalDistance?: number
  readonly crowded?: boolean
  readonly lastFailureTick?: number | null
  readonly tick?: number
}): { record: DecisionRecord; evidence: DecisionEvidence } {
  const tick = overrides?.tick ?? 12
  const energy = overrides?.energy ?? 0.8
  const goalVisible = overrides?.goalVisible ?? true
  const goalX = 10 + (overrides?.goalDistance ?? 20)
  const knownObjects = goalVisible
    ? [
        {
          id: 'goal_finish',
          kind: 'goal' as const,
          position: { x: goalX, y: 10 },
          width: 4,
          height: 4,
          active: true,
          actionIds: ['walk'],
        },
      ]
    : []
  const observations: DecisionRecord['observations'] = overrides?.crowded
    ? [
        {
          subject: 'agent:sol',
          position: { x: 12, y: 10 },
          tick,
          confidence: 1,
          source: { type: 'sight' },
        },
      ]
    : []
  const alternatives: DecisionRecord['alternatives'] = [
    { feasible: true, actionId: 'walk', utility: 0.65, factors: zeroFactors },
    { feasible: true, actionId: 'wait', utility: 0.2, factors: zeroFactors },
    { feasible: true, actionId: 'explore', utility: 0.35, factors: zeroFactors },
    { feasible: false, actionId: 'toggle_north_gate', reason: 'noTarget' },
  ]
  const record: DecisionRecord = {
    tick,
    agentId: 'agent:ada',
    observations,
    selected: overrides?.selected === undefined ? 'walk' : overrides.selected,
    alternatives,
  }
  const evidence: DecisionEvidence = {
    tick,
    agentId: 'agent:ada',
    position: { x: 10, y: 10 },
    radius: 1.8,
    stats: { energy, morale: 0.5, focus: 0.5, confidence: 0.5 },
    incumbent: 'walk',
    remainingTicks: 0,
    proposed: 'walk',
    lastFailure:
      overrides?.lastFailureTick !== undefined && overrides.lastFailureTick !== null
        ? { tick: overrides.lastFailureTick, actionId: 'walk', reason: 'stuck' }
        : null,
    knownObjects,
    options: [
      {
        id: 'walk',
        targetId: goalVisible ? 'goal_finish' : null,
        destination: { x: goalX, y: 10 },
        cooldownUntil: 0,
        continuing: false,
        inputs: {
          kind: 'navigate',
          dimensions: {
            competitiveness: 0.5,
            riskTolerance: 0.5,
            planning: 0.5,
            selfControl: 0.5,
            learningRate: 0.5,
            adaptability: 0.5,
            persistence: 0.5,
            resourceEfficiency: 0.5,
            creativity: 0.5,
            curiosity: 0.5,
            emotionalStability: 0.5,
            cooperation: 0.5,
          },
          progress: 0.7,
          information: 0,
          confidence: 1,
          congestion: overrides?.crowded ? 1 : 0,
          experience: 0,
          failures: 0,
          energyCost: 0.01,
          durationTicks: 1,
          draw: 0.5,
        },
      },
      {
        id: 'wait',
        targetId: null,
        destination: null,
        cooldownUntil: 0,
        continuing: false,
        inputs: {
          kind: 'wait',
          dimensions: {
            competitiveness: 0.5,
            riskTolerance: 0.5,
            planning: 0.5,
            selfControl: 0.5,
            learningRate: 0.5,
            adaptability: 0.5,
            persistence: 0.5,
            resourceEfficiency: 0.5,
            creativity: 0.5,
            curiosity: 0.5,
            emotionalStability: 0.5,
            cooperation: 0.5,
          },
          progress: 0.04,
          information: 0,
          confidence: 1,
          congestion: 0,
          experience: 0,
          failures: 0,
          energyCost: 0,
          durationTicks: 1,
          draw: 0.5,
        },
      },
      {
        id: 'explore',
        targetId: null,
        destination: { x: 40, y: 20 },
        cooldownUntil: 0,
        continuing: false,
        inputs: {
          kind: 'explore',
          dimensions: {
            competitiveness: 0.5,
            riskTolerance: 0.5,
            planning: 0.5,
            selfControl: 0.5,
            learningRate: 0.5,
            adaptability: 0.5,
            persistence: 0.5,
            resourceEfficiency: 0.5,
            creativity: 0.5,
            curiosity: 0.5,
            emotionalStability: 0.5,
            cooperation: 0.5,
          },
          progress: 0.15,
          information: 0.5,
          confidence: 1,
          congestion: 0,
          experience: 0,
          failures: 0,
          energyCost: 0.01,
          durationTicks: 1,
          draw: 0.5,
        },
      },
    ],
  }
  return { record, evidence }
}

function runTicks(sim: ReturnType<typeof createSimulation>, maxTicks: number): Replay {
  for (let i = 0; i < maxTicks; i += 1) {
    sim.step()
    const batch = sim.events()
    if (batch.some(event => event.type === 'ended')) break
  }
  return sim.serializeReplay()
}

describe('tabular Q-learning policies', () => {
  it('preserves the heuristic default without any training artifact', () => {
    expect(getDefaultPolicyRef()).toEqual({
      id: HEURISTIC_POLICY_ID,
      version: HEURISTIC_POLICY_VERSION,
      kind: 'heuristic',
    })
    const resolved = createPolicyDecisionHook(null)
    expect(resolved.hook).toBeUndefined()
    expect(resolved.stats).toBeNull()
    expect(resolved.policy).toEqual(HEURISTIC_POLICY_METADATA_REF)

    const config = { ...course, scenario: { ...course.scenario, tickLimit: 60 } }
    const directSim = createSimulation(config, 'run:heur-check' as RunId)
    const passthrough = createHeuristicDecisionHook()
    const hookSim = createSimulation(config, 'run:heur-check' as RunId, passthrough.hook)
    const directReplay = runTicks(directSim, 60)
    const hookReplay = runTicks(hookSim, 60)

    expect(hookSim.snapshot()).toEqual(directSim.snapshot())
    expect(directReplay.checkpoints[0]?.checksum).toBe(hookReplay.checkpoints[0]?.checksum)
    expect(passthrough.stats.decisions).toBeGreaterThan(0)
    expect(passthrough.stats.rngDraws).toBe(0)
    expect(passthrough.stats.fallbackSelections).toBe(0)
  })

  it('encodes bounded local observations, canonical actions, and decomposed rewards', () => {
    const { record, evidence } = makeDecisionFixture({
      energy: 0.25,
      goalVisible: true,
      goalDistance: 10,
      crowded: true,
      lastFailureTick: 10,
      tick: 12,
    })
    const obs = encodeObservation(record, evidence)
    expect(obs).toEqual({
      schemaVersion: OBSERVATION_SCHEMA_VERSION,
      energyBucket: 'low',
      goalRelation: 'near',
      hasInteractable: false,
      needsRest: false,
      blocked: true,
      crowded: true,
      incumbentKind: 'move',
    })
    expect(serializeObservationKey(obs)).toBe('e=low|g=near|i=0|r=0|b=1|c=1|p=move')

    const mapped = mapFeasibleActions(record, evidence)
    expect([...mapped.keys()].sort()).toEqual(['explore', 'navigate_goal', 'wait'])
    for (const actionClass of mapped.keys()) {
      expect(POLICY_ACTION_IDS).toContain(actionClass)
    }

    const rewardCfg = createRewardConfig({ rewardMin: -1, rewardMax: 1 })
    const reward = computeTransitionReward(
      { energy: 0.8, progress: 0.2, lastFailureTick: null, status: 'active' },
      { energy: 0.78, progress: 0.35, lastFailureTick: 10, status: 'active' },
      rewardCfg,
    )
    expect(reward.total).toBeGreaterThanOrEqual(rewardCfg.rewardMin)
    expect(reward.total).toBeLessThanOrEqual(rewardCfg.rewardMax)
    expect(reward.failure).toBe(DEFAULT_REWARD_CONFIG.failurePenalty)
    expect(reward.progress).toBeGreaterThan(0)

    const terminalReward = computeTransitionReward(
      { energy: 0.5, progress: 0.9, lastFailureTick: null, status: 'active' },
      { energy: 0.5, progress: 1, lastFailureTick: null, status: 'finished' },
      rewardCfg,
    )
    expect(terminalReward.total).toBe(1)
    expect(terminalReward.clamped).toBe(true)

    const progress = computeGoalProgress({ x: 10, y: 10 }, course)
    expect(progress).not.toBeNull()
    expect(progress!).toBeGreaterThanOrEqual(0)
    expect(progress!).toBeLessThanOrEqual(1)
  })

  it('trains reproducibly under hard bounds, validates round-trip serialization, and rejects tampering', () => {
    const trainOpts = {
      config: course,
      trainingSeeds: [101, 102],
      reservedEvaluationSeeds: [201, 202],
      rotations: [0, 3],
      policyVersion: '1.0.0-test',
      maxEpisodes: 4,
      maxTicksPerEpisode: 48,
      maxDecisionUpdates: 120,
      hyperparameters: createTabularQHyperparameters({
        maxStates: 32,
        epsilonStart: 0.3,
        epsilonEnd: 0.05,
        epsilonDecayEpisodes: 4,
      }),
    }
    const artifactA = trainTabularQPolicy(trainOpts)
    const artifactB = trainTabularQPolicy(trainOpts)

    expect(artifactA).toEqual(artifactB)
    expect(artifactA.policy).toEqual({
      id: TABULAR_Q_POLICY_ID,
      version: '1.0.0-test',
      kind: 'tabular-q',
    })
    expect(artifactA.training.trainingSeeds).toEqual([101, 102])
    expect(artifactA.training.trainingSeedHash).toBe(hashSeedSet([101, 102]))
    expect(artifactA.training.budgetSummary.episodesExecuted).toBeLessThanOrEqual(4)
    expect(artifactA.training.budgetSummary.decisionUpdatesApplied).toBeLessThanOrEqual(120)
    expect(artifactA.qTable.length).toBeLessThanOrEqual(32)
    expect(verifyPolicyArtifactChecksum(artifactA)).toBe(true)
    expect(artifactA.disclaimer).toBe(POLICY_NON_SCIENTIFIC_DISCLAIMER)
    expect(artifactA.disclaimer.toLowerCase()).toContain('no scientific claims')

    const json = serializePolicyArtifact(artifactA)
    const restored = deserializePolicyArtifact(json)
    expect(restored).toEqual(artifactA)

    const tampered = { ...artifactA, checksum: artifactA.checksum === '00000000' ? '11111111' : '00000000' }
    expect(verifyPolicyArtifactChecksum(tampered)).toBe(false)
    expect(() => parsePolicyArtifact(tampered)).toThrow(/checksum/i)

    expect(() =>
      parsePolicyArtifact({ ...artifactA, schemaVersion: 999 }),
    ).toThrow(/schemaVersion/i)

    expect(() =>
      parsePolicyArtifact(JSON.parse('{"__proto__":{"polluted":true}}')),
    ).toThrow()

    expect(() =>
      trainTabularQPolicy({
        ...trainOpts,
        reservedEvaluationSeeds: [102, 202],
      }),
    ).toThrow(/disjoint/i)
  }, 60_000)

  it('performs deterministic inference with canonical tie-breaking and heuristic fallback on unseen states', () => {
    const trainingSeeds = [501]
    const seenFixture = makeDecisionFixture({ energy: 0.8, goalVisible: true, goalDistance: 20 })
    const seenKey = serializeObservationKey(encodeObservation(seenFixture.record, seenFixture.evidence))
    const syntheticArtifact = buildSignedPolicyArtifact({
      kind: 'policyArtifact',
      schemaVersion: 1,
      algorithm: 'tabular-q-learning',
      policy: { id: TABULAR_Q_POLICY_ID, version: '1.0.0-tie', kind: 'tabular-q' },
      observationSchemaVersion: '1.0.0',
      actionSchemaVersion: '1.0.0',
      rewardSchemaVersion: '1.0.0',
      rewardConfig: DEFAULT_REWARD_CONFIG,
      hyperparameters: createTabularQHyperparameters({ minVisitsForInference: 1, tieTolerance: 1e-12 }),
      training: {
        trainingSeeds,
        trainingSeedHash: hashSeedSet(trainingSeeds),
        rotations: [0],
        scenarioId: course.scenario.id,
        scenarioName: course.scenario.name,
        episodesPlanned: 1,
        episodesCompleted: 1,
        episodesIncomplete: 0,
        totalTicks: 10,
        maxTicksPerEpisode: 10,
        maxDecisionUpdates: 10,
        decisionUpdatesApplied: 2,
        statesDiscovered: 1,
        stateUpdatesDropped: 0,
        budgetSummary: {
          maxEpisodes: 1,
          maxTicksPerEpisode: 10,
          maxDecisionUpdates: 10,
          maxStates: 1024,
          episodesExecuted: 1,
          ticksExecuted: 10,
          decisionUpdatesApplied: 2,
          totalUpdatesBudgetUsed: 0.2,
        },
        convergence: {
          firstEpisodeMeanReward: 0,
          lastEpisodeMeanReward: 0,
          finalAbsTdErrorMean: 0,
          rewardHistory: [0],
        },
      },
      qTable: [
        {
          stateKey: seenKey,
          actions: [
            { action: 'explore', value: 0.5, visits: 1 },
            { action: 'wait', value: 0.5, visits: 1 },
          ],
          totalVisits: 2,
        },
      ],
      disclaimer: POLICY_NON_SCIENTIFIC_DISCLAIMER,
    })

    const index = buildTabularQIndex(syntheticArtifact)
    // Exact tie between 'explore' and 'wait' resolves lexically to 'explore' (zero RNG).
    const first = selectTabularQAction(index, seenFixture.record, seenFixture.evidence)
    const second = selectTabularQAction(index, seenFixture.record, seenFixture.evidence)
    expect(first).toEqual(second)
    expect(first.usedPolicy).toBe(true)
    expect(first.selectedActionClass).toBe('explore')
    expect(first.selectedActionId).toBe('explore')

    // Unseen state falls back deterministically to the heuristic proposal ('walk').
    const unseenFixture = makeDecisionFixture({ energy: 0.2, goalVisible: false })
    const fallback = selectTabularQAction(index, unseenFixture.record, unseenFixture.evidence)
    expect(fallback.stateSeen).toBe(false)
    expect(fallback.usedPolicy).toBe(false)
    expect(fallback.usedFallback).toBe(true)
    expect(fallback.selectedActionId).toBe('walk')

    // Unseen state with heuristic null selection stays null under heuristic fallback.
    const unseenNullFixture = makeDecisionFixture({ energy: 0.2, goalVisible: false, selected: null })
    const nullFallback = selectTabularQAction(index, unseenNullFixture.record, unseenNullFixture.evidence, {
      fallback: 'heuristic',
    })
    expect(nullFallback.stateSeen).toBe(false)
    expect(nullFallback.usedPolicy).toBe(false)
    expect(nullFallback.usedFallback).toBe(false)
    expect(nullFallback.selectedActionId).toBeNull()

    const hookRunner = createTabularQLearningHook(syntheticArtifact)
    expect(hookRunner.hook(seenFixture.record, seenFixture.evidence)).toBe('explore')
    expect(hookRunner.hook(unseenFixture.record, unseenFixture.evidence)).toBe('walk')
    expect(hookRunner.hook(unseenNullFixture.record, unseenNullFixture.evidence)).toBeNull()
    expect(hookRunner.stats.decisions).toBe(3)
    expect(hookRunner.stats.seenStateDecisions).toBe(1)
    expect(hookRunner.stats.unseenStateDecisions).toBe(2)
    expect(hookRunner.stats.policySelections).toBe(1)
    expect(hookRunner.stats.fallbackSelections).toBe(1)
    expect(hookRunner.stats.nullSelections).toBe(1)
    expect(hookRunner.stats.rngDraws).toBe(0)
  })

  it('checks seed disjointness and wraps V1 replays with policy and baseline metadata', () => {
    const disjoint = checkSeedDisjointness([1, 2, 3], [4, 5, 6])
    expect(disjoint.disjoint).toBe(true)
    expect(disjoint.overlap).toEqual([])
    expect(() => assertDisjointSeedSets([1, 2, 3], [3, 4, 5])).toThrow(/disjoint/i)

    const config = { ...course, scenario: { ...course.scenario, tickLimit: 24 } }
    const sim = createSimulation(config, 'run:meta-wrap' as RunId)
    const replay = runTicks(sim, 24)
    const metadata = createPolicyRunMetadata({
      runId: 'run:meta-wrap' as RunId,
      seed: config.seed,
      rotation: 0,
      tickLimit: 24,
      policy: HEURISTIC_POLICY_METADATA_REF,
      baseline: HEURISTIC_POLICY_METADATA_REF,
      trainingSeeds: [10, 11],
      evaluationSeedHash: hashSeedSet([20, 21]),
    })
    const envelope = wrapReplayWithPolicyMetadata(replay, metadata)
    const checked = verifyPolicyReplayEnvelope(envelope)
    expect(checked.ok).toBe(true)
    expect(checked.envelope?.metadata.policy.id).toBe(HEURISTIC_POLICY_ID)
    expect(checked.envelope?.metadata.baseline.id).toBe(HEURISTIC_POLICY_ID)
    expect(checked.envelope?.replay.kind).toBe('replay')

    const tamperedEnvelope = {
      ...envelope,
      metadata: { ...envelope.metadata, rotation: 2 },
    }
    expect(verifyPolicyReplayEnvelope(tamperedEnvelope).ok).toBe(false)
  })
})
