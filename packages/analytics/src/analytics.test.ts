import { describe, expect, it } from 'vitest'
import { OBSTACLE_COURSE_CONFIGURATION } from '../../content/src/catalog/index'
import { RunIdSchema } from '../../schema/src/index'
import type { Event, Snapshot } from '../../schema/src/index'
import {
  agentAggregatesToCsv,
  agentMetricsToCsv,
  aggregateExperiment,
  applyStartRotation,
  buildExperimentJsonExport,
  buildExperimentPlan,
  createRunRecord,
  createStartAssignments,
  experimentToJson,
  generateSeedSequence,
  normalQuantile,
  parseSeedSet,
  resolveRotations,
  runsToCsv,
  summarize,
  wilsonInterval,
} from './index'

function makeSyntheticEvents(opts: {
  readonly runId: `run:${string}`
  readonly finishTicks: Readonly<Record<`agent:${string}`, number>>
  readonly endReason: 'completed' | 'tickLimit' | 'stopped'
  readonly endTick: number
  readonly reportFrom?: `agent:${string}`
  readonly reportTo?: `agent:${string}`
}): Event[] {
  const events: Event[] = []
  let seq = 1
  if (opts.reportFrom && opts.reportTo) {
    events.push({
      type: 'decision',
      runId: opts.runId,
      tick: 1,
      sequence: seq++,
      decision: {
        tick: 1,
        agentId: opts.reportTo,
        observations: [
          {
            subject: opts.reportFrom,
            position: { x: 10, y: 10 },
            tick: 1,
            confidence: 0.9,
            source: { type: 'report', from: opts.reportFrom },
          },
        ],
        selected: OBSTACLE_COURSE_CONFIGURATION.actions[0]?.id ?? null,
        alternatives: OBSTACLE_COURSE_CONFIGURATION.actions[0]
          ? [
              {
                feasible: true,
                actionId: OBSTACLE_COURSE_CONFIGURATION.actions[0].id,
                utility: 0.75,
                factors: {
                  progress: 0.4,
                  personality: 0.1,
                  learned: 0,
                  social: 0.25,
                  information: 0,
                  cost: 0,
                  uncertainty: 0,
                  repeatedFailure: 0,
                  noise: 0,
                },
              },
            ]
          : [],
      },
    })
  }
  const sorted = Object.entries(opts.finishTicks).sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))
  for (const [agentId, tick] of sorted) {
    events.push({
      type: 'goalCrossed',
      runId: opts.runId,
      tick,
      sequence: seq++,
      agentId: agentId as `agent:${string}`,
      objectiveId: OBSTACLE_COURSE_CONFIGURATION.scenario.objectives[0]!.id,
    })
  }
  events.push({
    type: 'ended',
    runId: opts.runId,
    tick: opts.endTick,
    sequence: seq++,
    reason: opts.endReason,
  })
  return events
}

function makeSyntheticSnapshot(opts: {
  readonly runId: `run:${string}`
  readonly tick: number
  readonly status: 'running' | 'ended'
  readonly finishTicks: Readonly<Record<`agent:${string}`, number>>
  readonly consumedResourceId?: string
}): Snapshot {
  return {
    runId: opts.runId,
    tick: opts.tick,
    status: opts.status,
    agents: OBSTACLE_COURSE_CONFIGURATION.characters.map((character, idx) => {
      const id = `agent:${character.id}` as const
      const finishTick = opts.finishTicks[id]
      return {
        id,
        position: { x: 20 + idx * 5, y: 20 + idx * 2 },
        radius: 2,
        energy: 0.8 - idx * 0.05,
        result:
          finishTick !== undefined
            ? { status: 'finished' as const, finishTick }
            : opts.status === 'ended'
              ? { status: 'dnf' as const }
              : { status: 'active' as const },
        lastDecision: null,
      }
    }),
    objects: OBSTACLE_COURSE_CONFIGURATION.scenario.objects.map(object => ({
      id: `object:${object.id}` as const,
      kind: object.kind,
      position: { x: object.position.x, y: object.position.y },
      width: object.width,
      height: object.height,
      active: opts.consumedResourceId === object.id ? false : object.active,
    })),
  }
}

describe('experiment planning and start rotation', () => {
  it('parses lists and inclusive seed ranges with deduplication', () => {
    expect(parseSeedSet('10, 12-14 12; 15')).toEqual([10, 12, 13, 14, 15])
    expect(() => parseSeedSet('-1')).toThrow(/whole number/)
    expect(() => parseSeedSet('20-10')).toThrow(/must not exceed/)
    expect(generateSeedSequence(20261220, 3)).toEqual([20261220, 20261221, 20261222])
  })

  it('physically rotates start coordinates across characters', () => {
    const baseStarts = OBSTACLE_COURSE_CONFIGURATION.scenario.starts
    const rot0 = createStartAssignments(OBSTACLE_COURSE_CONFIGURATION, 0)
    const rot1 = createStartAssignments(OBSTACLE_COURSE_CONFIGURATION, 1)

    expect(rot0).toHaveLength(baseStarts.length)
    expect(rot1).toHaveLength(baseStarts.length)

    // Character originally at slot 0 moves to slot 1 and takes slot 1's coordinates.
    const originalZero = baseStarts[0]!
    const originalOne = baseStarts[1]!
    const moved = rot1.find(item => item.templateId === originalZero.templateId)!
    expect(moved.startIndex).toBe(1)
    expect(moved.baselineStartIndex).toBe(0)
    expect(moved.baselineTemplateId).toBe(originalOne.templateId)
    expect(moved.position).toEqual(originalOne.position)

    // Rotated config maps each templateId to its new physical start position.
    const rotatedConfig = applyStartRotation(OBSTACLE_COURSE_CONFIGURATION, 1)
    const rotatedStart = rotatedConfig.scenario.starts.find(start => start.templateId === originalZero.templateId)!
    expect(rotatedStart.position).toEqual(originalOne.position)

    // Every original position appears exactly once after rotation.
    const posKey = (p: { readonly x: number; readonly y: number }) => `${p.x},${p.y}`
    expect(new Set(rotatedConfig.scenario.starts.map(s => posKey(s.position)))).toEqual(
      new Set(baseStarts.map(s => posKey(s.position))),
    )
  })

  it('builds a valid 100+ run plan with unique RunIdSchema IDs', () => {
    const plan = buildExperimentPlan({
      config: OBSTACLE_COURSE_CONFIGURATION,
      seeds: '20261220-20261236',
      rotations: resolveRotations(undefined, 6, 6),
    })
    expect(plan.seedSet).toHaveLength(17)
    expect(plan.rotations).toEqual([0, 1, 2, 3, 4, 5])
    expect(plan.runCount).toBe(102)
    expect(new Set(plan.runs.map(run => run.runId)).size).toBe(102)
    for (const run of plan.runs) {
      expect(RunIdSchema.safeParse(run.runId).success).toBe(true)
    }
  })
})

describe('uncertainty helpers', () => {
  it('computes accurate normal quantiles and Wilson score intervals', () => {
    expect(normalQuantile(0.975)).toBeCloseTo(1.959964, 5)
    expect(wilsonInterval(0, 0).value).toBeNull()
    expect(wilsonInterval(0, 0).lower).toBeNull()

    const half = wilsonInterval(50, 100, 0.95, 'completed runs')
    expect(half.value).toBeCloseTo(0.5, 6)
    expect(half.lower).toBeCloseTo(0.40383, 4)
    expect(half.upper).toBeCloseTo(0.59617, 4)

    const all = wilsonInterval(10, 10, 0.95)
    expect(all.value).toBe(1)
    expect(all.upper).toBe(1)
    expect(all.lower!).toBeGreaterThan(0.7)
    expect(all.lower!).toBeLessThan(1)
  })

  it('computes sample SD (n - 1) and normal CIs with null for n < 2', () => {
    expect(summarize([]).mean).toBeNull()
    const single = summarize([42])
    expect(single.mean).toBe(42)
    expect(single.sd).toBeNull()
    expect(single.lower).toBeNull()

    const stats = summarize([10, 20, 30], 0.95)
    expect(stats.n).toBe(3)
    expect(stats.mean).toBe(20)
    expect(stats.median).toBe(20)
    expect(stats.sd).toBeCloseTo(10, 6)
    expect(stats.stderr).toBeCloseTo(10 / Math.sqrt(3), 6)
    expect(stats.lower!).toBeLessThan(20)
    expect(stats.upper!).toBeGreaterThan(20)
  })
})

describe('record creation, aggregation, and exports', () => {
  it('aggregates ties, incomplete, partial cancelled, queued cancelled, alliances, and resources', () => {
    const plan = buildExperimentPlan({
      config: OBSTACLE_COURSE_CONFIGURATION,
      seeds: [1, 2, 3, 4, 5],
      rotationCount: 1,
    })
    const [job0, job1, job2, job3, job4] = plan.runs
    const resourceObj = OBSTACLE_COURSE_CONFIGURATION.scenario.objects.find(obj => obj.kind === 'resource')

    // Run 0: completed with top tie (ada & sol at tick 100) and one report observation.
    const r0Finishes: Record<`agent:${string}`, number> = {
      'agent:ada': 100,
      'agent:sol': 100,
      'agent:mira': 120,
      'agent:koda': 130,
      'agent:lin': 140,
      'agent:vex': 150,
    }
    const r0 = createRunRecord({
      runId: job0!.runId,
      index: 0,
      seed: job0!.seed,
      rotation: job0!.rotation,
      startAssignments: job0!.startAssignments,
      config: job0!.config,
      events: makeSyntheticEvents({
        runId: job0!.runId as `run:${string}`,
        finishTicks: r0Finishes,
        endReason: 'completed',
        endTick: 150,
        reportFrom: 'agent:ada',
        reportTo: 'agent:sol',
      }),
      finalSnapshot: makeSyntheticSnapshot({
        runId: job0!.runId as `run:${string}`,
        tick: 150,
        status: 'ended',
        finishTicks: r0Finishes,
        consumedResourceId: resourceObj?.id,
      }),
      status: 'completed',
      started: true,
      endReason: 'completed',
      terminalTick: 150,
      ticksSimulated: 150,
    })

    // Run 1: completed with sole winner vex at tick 90.
    const r1Finishes: Record<`agent:${string}`, number> = {
      'agent:vex': 90,
      'agent:ada': 110,
      'agent:sol': 120,
      'agent:mira': 130,
      'agent:koda': 140,
      'agent:lin': 160,
    }
    const r1 = createRunRecord({
      runId: job1!.runId,
      index: 1,
      seed: job1!.seed,
      rotation: job1!.rotation,
      startAssignments: job1!.startAssignments,
      config: job1!.config,
      events: makeSyntheticEvents({
        runId: job1!.runId as `run:${string}`,
        finishTicks: r1Finishes,
        endReason: 'completed',
        endTick: 160,
      }),
      finalSnapshot: makeSyntheticSnapshot({
        runId: job1!.runId as `run:${string}`,
        tick: 160,
        status: 'ended',
        finishTicks: r1Finishes,
      }),
      status: 'completed',
      started: true,
      endReason: 'completed',
      terminalTick: 160,
      ticksSimulated: 160,
    })

    // Run 2: incomplete (tickLimit reached with 2 finished, 4 DNF).
    const r2Finishes: Record<`agent:${string}`, number> = {
      'agent:ada': 200,
      'agent:mira': 250,
    }
    const r2 = createRunRecord({
      runId: job2!.runId,
      index: 2,
      seed: job2!.seed,
      rotation: job2!.rotation,
      startAssignments: job2!.startAssignments,
      config: job2!.config,
      events: makeSyntheticEvents({
        runId: job2!.runId as `run:${string}`,
        finishTicks: r2Finishes,
        endReason: 'tickLimit',
        endTick: 300,
      }),
      finalSnapshot: makeSyntheticSnapshot({
        runId: job2!.runId as `run:${string}`,
        tick: 300,
        status: 'ended',
        finishTicks: r2Finishes,
      }),
      status: 'incomplete',
      started: true,
      endReason: 'tickLimit',
      terminalTick: 300,
      ticksSimulated: 300,
    })

    // Run 3: cancelled mid-run (partial = true).
    const r3 = createRunRecord({
      runId: job3!.runId,
      index: 3,
      seed: job3!.seed,
      rotation: job3!.rotation,
      startAssignments: job3!.startAssignments,
      config: job3!.config,
      status: 'cancelled',
      started: true,
      ticksSimulated: 45,
      cancelledAtTick: 45,
    })

    // Run 4: cancelled before start (partial = false).
    const r4 = createRunRecord({
      runId: job4!.runId,
      index: 4,
      seed: job4!.seed,
      rotation: job4!.rotation,
      startAssignments: job4!.startAssignments,
      config: job4!.config,
      status: 'cancelled',
      started: false,
      ticksSimulated: 0,
      cancelledAtTick: null,
    })

    expect(r0.topTie).toBe(true)
    expect(r0.winners).toEqual(['agent:ada', 'agent:sol'])
    expect(r0.rankByAgent['agent:mira']).toBe(3)
    expect(r0.alliances.reportObservations).toBe(1)
    expect(r0.alliances.uniquePairs).toBe(1)
    expect(r2.status).toBe('incomplete')
    expect(r2.dnfCount).toBe(4)
    expect(r3.partial).toBe(true)
    expect(r4.partial).toBe(false)

    const agg = aggregateExperiment([r0, r1, r2, r3, r4], { planned: 5, confidence: 0.9 })
    expect(agg.counts.planned).toBe(5)
    expect(agg.counts.completed).toBe(2)
    expect(agg.counts.incomplete).toBe(1)
    expect(agg.counts.cancelled).toBe(2)
    expect(agg.counts.partial).toBe(1)
    expect(agg.rates.completed.value).toBeCloseTo(0.4, 6)
    expect(agg.rates.completed.confidence).toBe(0.9)
    expect(agg.outcome.completedRunTopTieRate.value).toBeCloseTo(0.5, 6)
    expect(agg.outcome.completionTime.mean).toBe(155)
    expect(agg.outcome.completionTime.sd).toBeCloseTo(Math.sqrt(50), 6)
    expect(agg.outcome.dnfAgents).toBe(4)
    expect(agg.alliances.totalReports).toBe(1)
    expect(agg.startSlots).toHaveLength(6)
    expect(agg.denominators.completed).toContain('completed')
    expect(agg.limitations[0]).toContain('90%')
    if (resourceObj) {
      expect(agg.resources.consumed).toBeGreaterThanOrEqual(1)
    }

    // Default CSV exports contain ONLY completed records (2 rows + header).
    const completedCsvLines = runsToCsv([r0, r1, r2, r3, r4]).trim().split('\n')
    expect(completedCsvLines).toHaveLength(3)
    expect(completedCsvLines[0]).toContain('start_assignments')

    // Opt-in CSV exports include explicitly labelled excluded records (5 rows + header).
    const allCsvLines = runsToCsv([r0, r1, r2, r3, r4], {
      includeIncomplete: true,
      includeCancelled: true,
      includePartial: true,
    }).trim().split('\n')
    expect(allCsvLines).toHaveLength(6)

    const agentCsvLines = agentMetricsToCsv([r0, r1, r2, r3, r4]).trim().split('\n')
    expect(agentCsvLines).toHaveLength(1 + 2 * 6)

    const summaryCsvLines = agentAggregatesToCsv(agg).trim().split('\n')
    expect(summaryCsvLines).toHaveLength(1 + 6)

    // JSON export isolates completed records & separates excluded sections.
    const jsonExport = buildExperimentJsonExport([r0, r1, r2, r3, r4], { confidence: 0.9 })
    expect(jsonExport.metadata.plannedRuns).toBe(5)
    expect(jsonExport.metadata.completedRecords).toBe(2)
    expect(jsonExport.metadata.incompleteRecords).toBe(1)
    expect(jsonExport.metadata.partialRecords).toBe(1)
    expect(jsonExport.metadata.cancelledRecords).toBe(2)
    expect(jsonExport.metadata.uncertainty.confidence).toBe(0.9)
    expect(jsonExport.records).toHaveLength(2)
    expect(jsonExport.incompleteRuns).toHaveLength(1)
    expect(jsonExport.partialRuns).toHaveLength(1)
    expect(jsonExport.cancelledRuns).toHaveLength(2)
    expect(jsonExport.sections.completed.count).toBe(2)
    expect(() => JSON.parse(experimentToJson([r0, r1, r2, r3, r4]))).not.toThrow()
  })
})
