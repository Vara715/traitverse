import { describe, expect, it } from 'vitest'
import type { TraitDefinition } from '../../../packages/schema/src/index'
import {
  FeatureChangeSchema,
  FeatureEventSchema,
  TransientStateSchema,
} from '../../../packages/schema/src/index'
import {
  computeEffectiveDimensions,
  createPersonalityConfig,
  deriveStateContextDeltas,
  evaluateAgentPersonality,
} from '../../../packages/core/src/personality/index'
import { scoreAction } from '../../../packages/core/src/decision/utility'
import {
  DEFAULT_INTERNAL_STATE_CONFIG,
  DEFAULT_INTERNAL_STATE_VALUES,
  INTERNAL_STATE_KEYS,
  applyInternalStateEvent,
  buildInternalStateReport,
  computeInternalStateDecisionContribution,
  createInternalStateRuntime,
  deriveInternalStateContextDeltas,
  drainInternalStateSignals,
  evaluateCandidateDecisionContributions,
  resetInternalStateRuntime,
  restoreInternalStates,
  serializeInternalStates,
  snapshotInternalStates,
  stepInternalStateDecay,
  toFeatureStateChange,
  toTemporaryState,
  toTransientState,
} from '../../../packages/core/src/internal-states/index'

const catalog: readonly TraitDefinition[] = [
  {
    id: 'steady',
    name: 'Steady',
    description: 'Fictional bias favoring emotional stability, self-control, and persistence.',
    color: '#009e73',
    modifiers: [
      { dimension: 'emotionalStability', value: 0.9 },
      { dimension: 'selfControl', value: 0.8 },
      { dimension: 'persistence', value: 0.7 },
      { dimension: 'resourceEfficiency', value: 0.6 },
      { dimension: 'riskTolerance', value: -0.5 },
    ],
  },
  {
    id: 'impulsive',
    name: 'Impulsive',
    description: 'Fictional bias favoring curiosity and competitiveness over calm pacing.',
    color: '#d55e00',
    modifiers: [
      { dimension: 'emotionalStability', value: -0.9 },
      { dimension: 'selfControl', value: -0.8 },
      { dimension: 'curiosity', value: 0.8 },
      { dimension: 'competitiveness', value: 0.7 },
      { dimension: 'persistence', value: -0.5 },
    ],
  },
]

const steadyConfig = createPersonalityConfig({
  template: { id: 'calm', name: 'Calm', color: '#009e73', traits: [{ traitId: 'steady', intensity: 1 }] },
  catalog,
})
const impulsiveConfig = createPersonalityConfig({
  template: { id: 'spark', name: 'Spark', color: '#d55e00', traits: [{ traitId: 'impulsive', intensity: 1 }] },
  catalog,
})

describe('v3 internal states integration', () => {
  it('integrates with personality config, schema views, and utility scoring without mutating authored configs', () => {
    const originalSteady = JSON.stringify(steadyConfig)
    const originalImpulsive = JSON.stringify(impulsiveConfig)
    const steadyDims = computeEffectiveDimensions(steadyConfig).values
    const impulsiveDims = computeEffectiveDimensions(impulsiveConfig).values

    let steady = createInternalStateRuntime({
      runId: 'run:v3-int',
      agentId: 'agent:calm',
      characterId: steadyConfig.characterId,
      dimensions: steadyDims,
    })
    let impulsive = createInternalStateRuntime({
      runId: 'run:v3-int',
      agentId: 'agent:spark',
      characterId: impulsiveConfig.characterId,
      dimensions: impulsiveDims,
    })

    const failure = {
      kind: 'failure' as const,
      eventId: 'fail-1',
      tick: 6,
      source: 'self' as const,
      actionId: 'solve_puzzle',
      subjectId: 'object:puzzle',
      eventSequence: 1,
      magnitude: 0.9,
      reason: 'blocked',
    }
    steady = applyInternalStateEvent(steady, failure).runtime
    impulsive = applyInternalStateEvent(impulsive, failure).runtime

    expect(impulsive.values.frustration).toBeGreaterThan(steady.values.frustration)
    expect(impulsive.values.confidence).toBeLessThan(steady.values.confidence)
    expect(JSON.stringify(steadyConfig)).toBe(originalSteady)
    expect(JSON.stringify(impulsiveConfig)).toBe(originalImpulsive)

    // Schema projections validate against @traitverse/schema V3 contracts.
    const transient = toTransientState(impulsive.values, 0.85)
    expect(TransientStateSchema.parse(transient)).toEqual(transient)

    const personalitySnapshot = evaluateAgentPersonality(impulsiveConfig, toTemporaryState(impulsive.values, 0.85), {
      explicitContext: deriveInternalStateContextDeltas(impulsive.values),
    })
    const baselineDeltas = deriveStateContextDeltas(toTemporaryState(DEFAULT_INTERNAL_STATE_VALUES, 1))
    expect(Object.values(baselineDeltas).every((v) => v === 0)).toBe(true)
    expect(personalitySnapshot.effectiveDimensions.values.selfControl).toBeLessThan(impulsiveDims.selfControl)

    // Utility contribution adjusts scored action deterministically within bounds.
    const baseScore = scoreAction('replan', {
      kind: 'replan',
      dimensions: impulsiveDims,
      progress: 0.2,
      information: 0.1,
      confidence: 0.8,
      congestion: 0,
      experience: 0,
      failures: 1,
      energyCost: 0,
      durationTicks: 1,
      draw: 0.5,
    })
    const delta = computeInternalStateDecisionContribution(impulsive.values, {
      actionKind: 'replan',
      actionId: 'replan',
      consecutiveFailures: 1,
    })
    expect(delta.total).toBeGreaterThan(0)
    expect(Math.abs(delta.total)).toBeLessThanOrEqual(DEFAULT_INTERNAL_STATE_CONFIG.maxDecisionContribution)
    expect(baseScore.utility + delta.total).toBeGreaterThan(baseScore.utility)

    // Projected FeatureChange entries validate against FeatureChangeSchema & FeatureEventSchema.
    const report = buildInternalStateReport(impulsive)
    for (const change of report.featureChanges) {
      expect(FeatureChangeSchema.parse(change)).toEqual(change)
    }
    const mappedSignal = report.recentSignals.find((s) => toFeatureStateChange(s) !== null)
    expect(mappedSignal).toBeDefined()
    if (mappedSignal) {
      const change = toFeatureStateChange(mappedSignal)!
      const featureEvent = {
        runId: mappedSignal.runId,
        tick: mappedSignal.tick,
        sequence: mappedSignal.sequence,
        agentId: mappedSignal.agentId,
        change,
      }
      expect(FeatureEventSchema.parse(featureEvent)).toEqual(featureEvent)
    }
  })

  it('bounds all seven states across prolonged setbacks, permits recovery, resets cleanly, and round-trips JSON', () => {
    const dims = computeEffectiveDimensions(impulsiveConfig).values
    let rt = createInternalStateRuntime({
      runId: 'run:v3-loop',
      agentId: 'agent:spark',
      characterId: 'spark',
      dimensions: dims,
    })

    for (let i = 1; i <= 40; i += 1) {
      rt = applyInternalStateEvent(rt, {
        kind: 'failure',
        eventId: `f-${i}`,
        tick: i * 3,
        source: 'self',
        actionId: 'attempt',
        magnitude: 1,
      }).runtime
      for (const key of INTERNAL_STATE_KEYS) {
        expect(rt.values[key]).toBeGreaterThanOrEqual(0)
        expect(rt.values[key]).toBeLessThanOrEqual(1)
      }
    }

    expect(rt.values.goalCommitment).toBeGreaterThanOrEqual(DEFAULT_INTERNAL_STATE_CONFIG.softFloors.goalCommitment)
    expect(rt.values.frustration).toBeLessThanOrEqual(DEFAULT_INTERNAL_STATE_CONFIG.softFloors.maxOrganicFrustration)

    // Save mid-recovery with pending signals and active cooldowns.
    rt = applyInternalStateEvent(rt, {
      kind: 'deadline',
      eventId: 'dl-1',
      tick: 126,
      source: 'timer',
      subjectId: 'finish',
      remainingTicks: 30,
      totalWindowTicks: 60,
    }).runtime
    const serialized = JSON.parse(JSON.stringify(serializeInternalStates(rt)))
    let restored = restoreInternalStates(serialized)

    const steps = [
      { kind: 'recovery' as const, eventId: 'r-1', tick: 132, source: 'self' as const, recoveryKind: 'rest' as const, magnitude: 1 },
      { kind: 'recovery' as const, eventId: 'r-2', tick: 144, source: 'social' as const, recoveryKind: 'socialSupport' as const, magnitude: 1 },
      { kind: 'discovery' as const, eventId: 'd-1', tick: 156, source: 'observation' as const, magnitude: 0.9, novelty: 1 },
      { kind: 'success' as const, eventId: 's-1', tick: 168, source: 'objective' as const, magnitude: 1, isMilestone: true },
    ]
    for (const ev of steps) {
      const a = applyInternalStateEvent(rt, ev)
      const b = applyInternalStateEvent(restored, ev)
      expect(b.result).toEqual(a.result)
      rt = a.runtime
      restored = b.runtime
    }
    rt = stepInternalStateDecay(rt, 240).runtime
    restored = stepInternalStateDecay(restored, 240).runtime

    expect(drainInternalStateSignals(restored).signals).toEqual(drainInternalStateSignals(rt).signals)
    expect(snapshotInternalStates(restored)).toEqual(snapshotInternalStates(rt))
    expect(rt.values.frustration).toBeLessThan(0.4)
    expect(rt.values.mentalFatigue).toBeLessThan(0.45)

    const ranked = evaluateCandidateDecisionContributions(DEFAULT_INTERNAL_STATE_VALUES, [
      { actionId: 'b', context: { actionKind: 'wait' } },
      { actionId: 'a', context: { actionKind: 'navigate' } },
    ])
    expect(ranked.map((r) => r.actionId)).toEqual(['a', 'b'])

    const reset = resetInternalStateRuntime(rt, 'run:v3-loop-reset')
    expect(reset.values).toEqual(DEFAULT_INTERNAL_STATE_VALUES)
    expect(reset.signalSequence).toBe(0)
    expect(reset.pendingSignals).toEqual([])
  })
})
