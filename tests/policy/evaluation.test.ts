import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseConfiguration } from '../../packages/schema/src/index'
import {
  HEURISTIC_POLICY_ID,
  HEURISTIC_POLICY_VERSION,
  TABULAR_Q_POLICY_ID,
  createTabularQHyperparameters,
  trainTabularQPolicy,
  verifyPolicyReplayEnvelope,
} from '../../packages/core/src/learning/policies/index'
import {
  buildPolicyEvaluationPlan,
  computeDistribution,
  computePairedComparison,
  policyComparisonToMarkdown,
  policyEvaluationRunsToCsv,
  policyEvaluationToJson,
  runPolicyEvaluation,
} from '../../packages/analytics/src/policy-evaluation/index'

const obstacleFixture = new URL('../../content/scenarios/obstacle-course.json', import.meta.url)
const course = parseConfiguration(readFileSync(obstacleFixture, 'utf8'))

describe('policy evaluation analytics', () => {
  it('computes distributions and paired differences accurately including small-n edge cases', () => {
    const emptyDist = computeDistribution([])
    expect(emptyDist).toMatchObject({ n: 0, mean: null, median: null, p10: null, p25: null, p75: null, p90: null, iqr: null })

    const oneDist = computeDistribution([42])
    expect(oneDist).toMatchObject({ n: 1, mean: 42, median: 42, sd: null, lower: null, upper: null, p25: 42, p75: 42, iqr: 0 })

    const dist = computeDistribution([10, 20, 30, 40, 50], 0.95)
    expect(dist.n).toBe(5)
    expect(dist.mean).toBe(30)
    expect(dist.median).toBe(30)
    expect(dist.p25).toBe(20)
    expect(dist.p75).toBe(40)
    expect(dist.iqr).toBe(20)
    expect(dist.lower).not.toBeNull()
    expect(dist.upper).not.toBeNull()
    expect(dist.lower!).toBeLessThan(dist.mean!)
    expect(dist.upper!).toBeGreaterThan(dist.mean!)

    const paired = computePairedComparison(
      [
        { seed: 1, rotation: 0, baseline: 100, policy: 90 },
        { seed: 1, rotation: 1, baseline: 100, policy: 95 },
        { seed: 2, rotation: 0, baseline: 100, policy: 100 },
        { seed: 2, rotation: 1, baseline: 100, policy: 110 },
      ],
      'terminalTick',
      'lowerIsBetter',
      0.95,
    )
    expect(paired.nPairs).toBe(4)
    expect(paired.policyWins).toBe(2)
    expect(paired.baselineWins).toBe(1)
    expect(paired.ties).toBe(1)
    expect(paired.meanDelta).toBeCloseTo(-1.25, 10)
    expect(paired.lower).not.toBeNull()
    expect(paired.upper).not.toBeNull()
  })

  it('rejects overlapping training and evaluation seeds in planning', () => {
    const artifact = trainTabularQPolicy({
      config: course,
      trainingSeeds: [1001, 1002],
      rotations: [0, 3],
      policyVersion: '1.0.0-eval-guard',
      maxEpisodes: 2,
      maxTicksPerEpisode: 24,
      maxDecisionUpdates: 60,
    })

    expect(() =>
      buildPolicyEvaluationPlan({
        config: course,
        artifact,
        evaluationSeeds: [1002, 2001],
        rotations: [0, 3],
        tickLimit: 24,
      }),
    ).toThrow(/disjoint/i)

    expect(() =>
      buildPolicyEvaluationPlan({
        config: course,
        artifact,
        trainingSeeds: [1001],
        evaluationSeeds: [2001, 2002],
        rotations: [0, 3],
        tickLimit: 24,
      }),
    ).toThrow(/missing/i)
  }, 60_000)

  it('runs a reproducible paired evaluation with rotated starts, equal budgets, replay metadata, and exports', () => {
    const trainingSeeds = [3001, 3002]
    const evaluationSeeds = [4001, 4002]
    const rotations = [0, 3]
    const tickLimit = 90

    const artifact = trainTabularQPolicy({
      config: course,
      trainingSeeds,
      reservedEvaluationSeeds: evaluationSeeds,
      rotations,
      policyVersion: '1.0.0-bench',
      maxEpisodes: 4,
      maxTicksPerEpisode: tickLimit,
      maxDecisionUpdates: 250,
      hyperparameters: createTabularQHyperparameters({
        maxStates: 128,
        epsilonStart: 0.4,
        epsilonEnd: 0.05,
        epsilonDecayEpisodes: 4,
      }),
    })

    const request = {
      config: course,
      artifact,
      evaluationSeeds,
      rotations,
      tickLimit,
      sampleInterval: 30,
      confidence: 0.95,
      captureReplays: true,
      includeFullReplayEnvelopes: true,
      verifyRepeatability: true,
      generatedAt: '2026-12-26T00:00:00.000Z',
    }
    const reportA = runPolicyEvaluation(request)
    const reportB = runPolicyEvaluation(request)

    // Seed sets recorded and disjoint.
    expect(reportA.seeds.disjoint).toBe(true)
    expect(reportA.seeds.overlap).toEqual([])
    expect(reportA.seeds.trainingSeeds).toEqual(trainingSeeds)
    expect(reportA.seeds.evaluationSeeds).toEqual(evaluationSeeds)

    // Comparable budgets verified.
    expect(reportA.budgets.parityChecks.allMatch).toBe(true)
    expect(reportA.budgets.baselineEvaluation.tickLimit).toBe(tickLimit)
    expect(reportA.budgets.policyEvaluation.tickLimit).toBe(tickLimit)
    expect(reportA.budgets.baselineEvaluation.runCount).toBe(4)
    expect(reportA.budgets.policyEvaluation.runCount).toBe(4)

    // Policy and baseline versions recorded in report and replay metadata.
    expect(reportA.policy).toMatchObject({
      id: TABULAR_Q_POLICY_ID,
      version: '1.0.0-bench',
      artifactChecksum: artifact.checksum,
    })
    expect(reportA.baseline).toMatchObject({
      id: HEURISTIC_POLICY_ID,
      version: HEURISTIC_POLICY_VERSION,
    })
    expect(reportA.replayRecords).toHaveLength(8)
    for (const entry of [...reportA.runs.baseline, ...reportA.runs.policy]) {
      expect(entry.replayEnvelope).not.toBeNull()
      const checked = verifyPolicyReplayEnvelope(entry.replayEnvelope)
      expect(checked.ok).toBe(true)
      expect(entry.metadata.baseline.id).toBe(HEURISTIC_POLICY_ID)
      expect(entry.metadata.policy.id).toBe(
        entry.condition === 'baseline' ? HEURISTIC_POLICY_ID : TABULAR_Q_POLICY_ID,
      )
    }

    // Reproducibility and deterministic inference.
    expect(reportA.comparison.repeatability).toMatchObject({
      checked: true,
      baselineMatch: true,
      policyMatch: true,
    })
    expect(policyEvaluationToJson(reportA)).toBe(policyEvaluationToJson(reportB))
    expect(reportA.policySummary.inference.rngDraws).toBe(0)
    expect(reportA.baselineSummary.startSlots.length).toBeGreaterThan(0)
    expect(reportA.policySummary.startSlots.length).toBeGreaterThan(0)

    // Limitations and fictional non-scientific disclaimer.
    expect(reportA.limitations.length).toBeGreaterThanOrEqual(5)
    expect(reportA.disclaimer.toLowerCase()).toContain('no scientific claims')

    // Exports include exact identifiers, disjoint seeds, and paired metrics.
    const csv = policyEvaluationRunsToCsv(reportA)
    const csvLines = csv.split('\n')
    expect(csvLines).toHaveLength(9)
    expect(csvLines[0]).toContain('policy_id,policy_version,policy_checksum,baseline_id,baseline_version')
    expect(csv).toContain(TABULAR_Q_POLICY_ID)
    expect(csv).toContain('1.0.0-bench')
    expect(csv).toContain(HEURISTIC_POLICY_ID)

    const markdown = policyComparisonToMarkdown(reportA)
    expect(markdown).toContain('tabular-q-learning@1.0.0-bench')
    expect(markdown).toContain('heuristic-utility@1.0.0')
    expect(markdown).toContain('Seed sets disjoint')
    expect(markdown).toContain('Paired Deltas')
    expect(markdown).toContain('no scientific claims')

    console.info(markdown)
  }, 120_000)
})
