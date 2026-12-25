import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { OBSTACLE_COURSE_CONFIGURATION } from '@traitverse/content/catalog/index'
import {
  aggregateExperiment,
  buildExperimentPlan,
  createRunRecord,
} from '../../../../packages/analytics/src/index'
import {
  ExperimentsDashboard,
  buildCompletionHistogram,
  buildExportFilename,
  buildStartSlotData,
  buildWinRateData,
  formatRateCi,
  formatStartAssignments,
  runStatusLabel,
} from './index'

describe('experiments dashboard helpers and SSR', () => {
  it('derives traceable chart datasets from completed run summaries', () => {
    const plan = buildExperimentPlan({
      config: OBSTACLE_COURSE_CONFIGURATION,
      seeds: [1, 2],
      rotationCount: 2,
    })
    const records = plan.runs.map((job, idx) =>
      createRunRecord({
        runId: job.runId,
        index: idx,
        seed: job.seed,
        rotation: job.rotation,
        startAssignments: job.startAssignments,
        config: job.config,
        status: idx < 3 ? 'completed' : 'cancelled',
        started: idx <= 3,
        endReason: idx < 3 ? 'completed' : null,
        terminalTick: idx < 3 ? 100 + idx * 10 : null,
        ticksSimulated: idx < 3 ? 100 + idx * 10 : 12,
        cancelledAtTick: idx === 3 ? 12 : null,
      }),
    )

    const completed = records.filter(r => r.status === 'completed')
    const agg = aggregateExperiment(completed, { planned: plan.runCount, confidence: 0.95 })
    const wins = buildWinRateData(agg)
    const histogram = buildCompletionHistogram(completed)
    const slots = buildStartSlotData(agg)

    expect(wins).toHaveLength(6)
    expect(histogram.reduce((sum, bin) => sum + bin.count, 0)).toBe(3)
    expect(slots).toHaveLength(6)
    expect(formatStartAssignments(plan.runs[0]!.startAssignments)).toContain('L0:')
    expect(runStatusLabel(records[3]!)).toBe('Cancelled (partial)')
    expect(formatRateCi(agg.rates.completed)).toContain('(3/4)')
  })

  it('builds safe CSV/JSON export filenames', () => {
    const name = buildExportFilename('Tri-Lane Course!', 'runs completed', 'csv', new Date('2026-12-25T10:20:30Z'))
    expect(name).toBe('traitverse-tri-lane-course-runs-completed-2026-12-25T10-20-30.csv')
  })

  it('renders the ExperimentsDashboard cleanly in SSR with 102 planned runs by default', () => {
    const html = renderToStaticMarkup(createElement(ExperimentsDashboard))
    expect(html).toContain('Seeded experiment dashboard')
    expect(html).toContain('102 runs')
    expect(html).toContain('100+ run batch')
    expect(html).toContain('Cancel Batch')
  })
})
