import type { Configuration } from '@traitverse/schema/index'
import { RunInsightsPanel } from './RunInsightsPanel'
import { useMemo, useState } from 'react'
import {
  agentAggregatesToCsv,
  agentMetricsToCsv,
  aggregateExperiment,
  buildExperimentPlan,
  experimentToJson,
  generateSeedSequence,
  runsToCsv,
} from '../../../../packages/analytics/src/index'
import type { ExperimentPlan } from '../../../../packages/analytics/src/types'
import {
  COURSE_TEMPLATE_SETS,
  DEFAULT_OBSTACLE_SEED,
  getQuickStartConfiguration,
} from '../app/courseCatalog'
import type { CourseTemplateSetId } from '../app/courseCatalog'
import { ExperimentCharts } from './charts'
import { buildExportFilename, triggerTextDownload } from './download'
import {
  confidenceLabel,
  formatNum,
  formatPct,
  formatRateCi,
  formatStartAssignments,
  formatStatsCi,
} from './helpers'
import { AgentSummaryTable, RunRecordsTable } from './RunTables'
import { useExperimentRunner } from './useExperimentRunner'

export interface ExperimentsDashboardProps {
  readonly onExit?: (() => void) | undefined
  readonly workshopConfig?: Configuration | null | undefined
  readonly initialSeedsText?: string
  readonly initialTemplateSetId?: CourseTemplateSetId
}

const DEFAULT_SEEDS_TEXT = `${DEFAULT_OBSTACLE_SEED}-${DEFAULT_OBSTACLE_SEED + 16}`
const CONFIDENCE_OPTIONS = [0.9, 0.95, 0.99] as const

function defaultWorkerCount(): number {
  if (typeof navigator === 'undefined' || typeof navigator.hardwareConcurrency !== 'number') return 2
  return Math.max(1, Math.min(4, Math.floor(navigator.hardwareConcurrency)))
}

export function ExperimentsDashboard({
  onExit,
  workshopConfig,
  initialSeedsText = DEFAULT_SEEDS_TEXT,
  initialTemplateSetId = 'course',
}: ExperimentsDashboardProps) {
  const [templateSetId, setTemplateSetId] = useState<CourseTemplateSetId | 'workshop'>(workshopConfig ? 'workshop' : initialTemplateSetId)
  const [seedsText, setSeedsText] = useState(workshopConfig ? String(workshopConfig.seed) : initialSeedsText)
  const [rotationCount, setRotationCount] = useState(workshopConfig ? 1 : 6)
  const [maxWorkers, setMaxWorkers] = useState(defaultWorkerCount)
  const [sampleInterval, setSampleInterval] = useState(30)
  const [confidence, setConfidence] = useState<number>(0.95)
  const [includeExcludedInCsv, setIncludeExcludedInCsv] = useState(false)
  const [exportNotice, setExportNotice] = useState<string | null>(null)

  const runner = useExperimentRunner()
  const isBusy = runner.status === 'running' || runner.status === 'cancelling'

  const baseConfigResult = useMemo(
    () => templateSetId === 'workshop' && workshopConfig
      ? { ok: true as const, config: workshopConfig }
      : getQuickStartConfiguration(templateSetId === 'presets' ? 'presets' : 'course', DEFAULT_OBSTACLE_SEED),
    [templateSetId, workshopConfig],
  )

  const slots = baseConfigResult.ok ? baseConfigResult.config.scenario.starts.length : 6
  const planState = useMemo((): { readonly plan: ExperimentPlan | null; readonly error: string | null } => {
    if (!baseConfigResult.ok) return { plan: null, error: baseConfigResult.message }
    if (baseConfigResult.config.scenario.tickLimit === null) {
      return { plan: null, error: 'Batch runs need a tick limit. Set one in setup and choose Test in lab again.' }
    }
    try {
      const boundedRotations = Math.max(1, Math.min(baseConfigResult.config.scenario.starts.length, rotationCount))
      const plan = buildExperimentPlan({
        config: baseConfigResult.config,
        seeds: seedsText,
        rotationCount: boundedRotations,
      })
      return { plan, error: null }
    } catch (err) {
      return { plan: null, error: err instanceof Error ? err.message : String(err) }
    }
  }, [baseConfigResult, rotationCount, seedsText])

  const result = runner.result
  const allRecords = useMemo(() => result?.orderedRecords ?? [], [result])
  const completedRecords = useMemo(
    () => allRecords.filter(record => record.status === 'completed'),
    [allRecords],
  )

  const fullAggregate = useMemo(() => {
    if (!result) return null
    return aggregateExperiment(allRecords, {
      planned: result.plan.runCount,
      confidence,
    })
  }, [allRecords, confidence, result])

  const completedAggregate = useMemo(() => {
    if (!result) return null
    return aggregateExperiment(completedRecords, {
      planned: result.plan.runCount,
      confidence,
    })
  }, [completedRecords, confidence, result])

  const progress = runner.progress
  const settledCount = progress ? progress.terminal + progress.failed + progress.cancelled : 0
  const progressPct = progress && progress.total > 0
    ? Math.min(100, Math.round((settledCount / progress.total) * 100))
    : 0
  const ciText = confidenceLabel(confidence)

  const applyPreset = (startSeed: number, seedCount: number, nextRotations: number) => {
    const seq = generateSeedSequence(startSeed, seedCount)
    const label = seq.length === 1 ? String(seq[0]) : `${seq[0]}-${seq[seq.length - 1]}`
    setSeedsText(label)
    setRotationCount(nextRotations)
    setExportNotice(null)
  }

  const handleRun = () => {
    if (!planState.plan || isBusy) return
    setExportNotice(null)
    runner.start(planState.plan, {
      maxWorkers,
      sampleInterval,
      confidence,
      mode: 'auto',
    })
  }

  const handleExportRunsCsv = () => {
    if (!result) return
    const csv = runsToCsv(allRecords, {
      includeIncomplete: includeExcludedInCsv,
      includePartial: includeExcludedInCsv,
      includeCancelled: includeExcludedInCsv,
      includeFailed: includeExcludedInCsv,
    })
    const suffix = includeExcludedInCsv ? 'runs-all-labelled' : 'runs-completed'
    const filename = buildExportFilename(result.plan.scenarioId, suffix, 'csv')
    triggerTextDownload(csv, filename, 'text/csv;charset=utf-8')
    setExportNotice(`Exported ${filename} (${includeExcludedInCsv ? allRecords.length : completedRecords.length} rows).`)
  }

  const handleExportAgentsCsv = () => {
    if (!result) return
    const csv = agentMetricsToCsv(allRecords, {
      includeIncomplete: includeExcludedInCsv,
      includePartial: includeExcludedInCsv,
      includeCancelled: includeExcludedInCsv,
      includeFailed: includeExcludedInCsv,
    })
    const suffix = includeExcludedInCsv ? 'agents-all-labelled' : 'agents-completed'
    const filename = buildExportFilename(result.plan.scenarioId, suffix, 'csv')
    triggerTextDownload(csv, filename, 'text/csv;charset=utf-8')
    const exportedRuns = includeExcludedInCsv ? allRecords.length : completedRecords.length
    setExportNotice(`Exported ${filename} (${exportedRuns} runs expanded per agent).`)
  }

  const handleExportSummaryCsv = () => {
    if (!result || !completedAggregate) return
    const csv = agentAggregatesToCsv(completedAggregate)
    const filename = buildExportFilename(result.plan.scenarioId, 'agent-summary-completed', 'csv')
    triggerTextDownload(csv, filename, 'text/csv;charset=utf-8')
    setExportNotice(`Exported ${filename} (${completedAggregate.agents.length} agents from ${completedRecords.length} completed runs).`)
  }

  const handleExportJson = () => {
    if (!result) return
    const json = experimentToJson(allRecords, { confidence })
    const filename = buildExportFilename(result.plan.scenarioId, 'experiment', 'json')
    triggerTextDownload(json, filename, 'application/json;charset=utf-8')
    setExportNotice(
      `Exported ${filename} (${completedRecords.length} completed records; excluded sections labelled separately).`,
    )
  }

  const hasNonCompleted = result
    ? result.aggregate.counts.incomplete > 0 ||
      result.aggregate.counts.partial > 0 ||
      result.aggregate.counts.cancelled > 0 ||
      result.aggregate.counts.failed > 0
    : false

  return (
    <div className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8">
      <header className="mb-6 flex flex-wrap items-start justify-between gap-4 border-b border-stone-300 pb-5">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-teal-800">
            Experiment Lab
          </p>
          <h1 className="mt-1 font-serif text-4xl tracking-tight text-stone-900">
            Seeded experiment dashboard
          </h1>
          <p className="mt-2 max-w-3xl text-sm text-stone-600">
            Compare simulated characters across seeds and starting slots. These results describe fictional game mechanics and say nothing about real human psychology. Use Test in lab from setup to bring your own roster.
          </p>
        </div>
        {onExit && (
          <button
            type="button"
            onClick={onExit}
            className="rounded-lg border border-stone-300 bg-white px-4 py-2 text-xs font-medium text-stone-800 hover:bg-stone-50"
          >
            Back to Setup
          </button>
        )}
      </header>

      <section
        aria-labelledby="experiment-config-heading"
        className="rounded-2xl border border-stone-200 bg-white p-5 shadow-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="experiment-config-heading" className="text-base font-semibold text-stone-900">
            Experiment plan
          </h2>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={isBusy}
              onClick={() => applyPreset(DEFAULT_OBSTACLE_SEED, 17, slots)}
              className="rounded-lg border border-stone-300 bg-stone-50 px-2.5 py-1 text-[11px] font-medium text-stone-700 hover:bg-stone-100 disabled:opacity-50"
            >
              {17 * slots} runs (17×{slots})
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => applyPreset(DEFAULT_OBSTACLE_SEED, 100, 1)}
              className="rounded-lg border border-stone-300 bg-stone-50 px-2.5 py-1 text-[11px] font-medium text-stone-700 hover:bg-stone-100 disabled:opacity-50"
            >
              100 runs (100×1)
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => applyPreset(DEFAULT_OBSTACLE_SEED, 2, slots)}
              className="rounded-lg border border-stone-300 bg-stone-50 px-2.5 py-1 text-[11px] font-medium text-stone-700 hover:bg-stone-100 disabled:opacity-50"
            >
              {2 * slots} runs (2×{slots} smoke)
            </button>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-5">
          <label className="flex flex-col gap-1 text-xs font-medium text-stone-700">
            Roster
            <select
              value={templateSetId}
              disabled={isBusy}
              onChange={event => {
                setTemplateSetId(event.target.value as CourseTemplateSetId | 'workshop')
                setRotationCount(1)
              }}
              className="rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs text-stone-900"
            >
              {workshopConfig && <option value="workshop">Workshop · {workshopConfig.scenario.name} · {workshopConfig.characters.length} agents</option>}
              {COURSE_TEMPLATE_SETS.map(set => (
                <option key={set.id} value={set.id}>
                  {set.label}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-stone-700 lg:col-span-2">
            Explicit seeds (list or inclusive range)
            <input
              type="text"
              value={seedsText}
              disabled={isBusy}
              onChange={event => setSeedsText(event.target.value)}
              placeholder="20261220-20261236 or 1, 2, 3"
              className="rounded-lg border border-stone-300 bg-white px-3 py-2 font-mono text-xs text-stone-900 tabular-nums"
            />
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-stone-700">
            Start rotations (1–{slots})
            <input
              type="number"
              min={1}
              max={slots}
              value={rotationCount}
              disabled={isBusy}
              onChange={event => setRotationCount(Number(event.target.value) || 1)}
              className="rounded-lg border border-stone-300 bg-white px-3 py-2 font-mono text-xs text-stone-900 tabular-nums"
            />
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-stone-700">
            Worker pool size (1–16)
            <input
              type="number"
              min={1}
              max={16}
              value={maxWorkers}
              disabled={isBusy}
              onChange={event => setMaxWorkers(Math.max(1, Math.min(16, Number(event.target.value) || 1)))}
              className="rounded-lg border border-stone-300 bg-white px-3 py-2 font-mono text-xs text-stone-900 tabular-nums"
            />
          </label>
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-4 border-t border-stone-100 pt-3">
          <div className="flex flex-wrap items-center gap-4 text-xs text-stone-600">
            <label className="flex items-center gap-2">
              <span className="font-medium text-stone-700">Sample interval (ticks)</span>
              <input
                type="number"
                min={1}
                max={300}
                value={sampleInterval}
                disabled={isBusy}
                onChange={event => setSampleInterval(Math.max(1, Math.min(300, Number(event.target.value) || 30)))}
                className="w-20 rounded-md border border-stone-300 bg-white px-2 py-1 font-mono text-xs tabular-nums"
              />
            </label>

            <label className="flex items-center gap-2">
              <span className="font-medium text-stone-700">Confidence</span>
              <select
                value={confidence}
                onChange={event => setConfidence(Number(event.target.value))}
                className="rounded-md border border-stone-300 bg-white px-2 py-1 font-mono text-xs tabular-nums"
              >
                {CONFIDENCE_OPTIONS.map(option => (
                  <option key={option} value={option}>
                    {confidenceLabel(option)}
                  </option>
                ))}
              </select>
            </label>

            {planState.plan && (
              <span className="inline-flex items-center gap-2">
                <span className="font-mono font-semibold text-stone-900 tabular-nums">
                  {planState.plan.runCount} runs
                </span>
                <span>
                  ({planState.plan.seedSet.length} seeds × {planState.plan.rotations.length} rotations: [{planState.plan.rotations.join(', ')}])
                </span>
                <span
                  className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                    planState.plan.runCount >= 100
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                      : 'border-amber-200 bg-amber-50 text-amber-900'
                  }`}
                >
                  {planState.plan.runCount >= 100 ? '100+ run batch' : 'Small batch'}
                </span>
              </span>
            )}
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={!planState.plan || isBusy}
              onClick={handleRun}
              className="rounded-xl border border-teal-800 bg-teal-800 px-5 py-2 text-xs font-semibold text-white hover:bg-teal-900 disabled:opacity-50"
            >
              {isBusy ? 'Running…' : `Run ${planState.plan?.runCount ?? 0} Simulations`}
            </button>
            <button
              type="button"
              disabled={!isBusy}
              onClick={runner.cancel}
              className="rounded-xl border border-rose-700 bg-white px-4 py-2 text-xs font-semibold text-rose-800 hover:bg-rose-50 disabled:opacity-40"
            >
              {runner.status === 'cancelling' ? 'Cancelling…' : 'Cancel Batch'}
            </button>
            <button
              type="button"
              disabled={runner.status === 'idle'}
              onClick={() => {
                setExportNotice(null)
                runner.reset()
              }}
              className="rounded-xl border border-stone-300 bg-white px-4 py-2 text-xs font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-40"
            >
              Reset
            </button>
          </div>
        </div>

        {planState.error && (
          <p role="alert" className="mt-3 text-xs font-medium text-rose-800">
            {planState.error}
          </p>
        )}
        {planState.plan && planState.plan.runs[0] && (
          <p className="mt-2 font-mono text-[10px] text-stone-500">
            First run preview ({planState.plan.runs[0].runId}): {formatStartAssignments(planState.plan.runs[0].startAssignments)}
          </p>
        )}
      </section>

      {runner.error && (
        <div role="alert" className="mt-4 rounded-xl border border-rose-300 bg-rose-50 p-4 text-xs text-rose-950">
          Batch execution error: {runner.error}
        </div>
      )}

      {progress && (
        <section
          aria-live="polite"
          className="mt-4 rounded-2xl border border-stone-200 bg-white p-4 shadow-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-semibold text-stone-900">
              {runner.status === 'running'
                ? 'Running bounded worker pool'
                : runner.status === 'cancelling'
                  ? 'Cancelling active workers and preserving completed records'
                  : runner.status === 'cancelled'
                    ? 'Batch cancelled — partial/cancelled results preserved separately'
                    : 'Batch finished'}
            </span>
            <span className="font-mono text-[11px] font-semibold text-stone-700 tabular-nums">
              {settledCount} / {progress.total} settled ({progressPct}%)
            </span>
          </div>
          <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-stone-100">
            <div
              className={`h-full transition-all ${
                runner.status === 'cancelled' || runner.status === 'cancelling'
                  ? 'bg-amber-600'
                  : 'bg-teal-700'
              }`}
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <dl className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4 lg:grid-cols-8">
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-2.5 py-1.5">
              <dt className="text-[10px] text-emerald-900">Completed</dt>
              <dd className="font-mono text-sm font-bold text-emerald-900 tabular-nums">{progress.completed}</dd>
            </div>
            <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-2.5 py-1.5">
              <dt className="text-[10px] text-amber-900">Incomplete</dt>
              <dd className="font-mono text-sm font-bold text-amber-900 tabular-nums">{Math.max(0, progress.terminal - progress.completed)}</dd>
            </div>
            <div className="rounded-lg border border-orange-200 bg-orange-50/70 px-2.5 py-1.5">
              <dt className="text-[10px] text-orange-900">Partial</dt>
              <dd className="font-mono text-sm font-bold text-orange-900 tabular-nums">{progress.partial}</dd>
            </div>
            <div className="rounded-lg border border-stone-200 bg-stone-100 px-2.5 py-1.5">
              <dt className="text-[10px] text-stone-700">Cancelled</dt>
              <dd className="font-mono text-sm font-bold text-stone-800 tabular-nums">{progress.cancelled}</dd>
            </div>
            <div className="rounded-lg border border-rose-200 bg-rose-50/70 px-2.5 py-1.5">
              <dt className="text-[10px] text-rose-900">Failed</dt>
              <dd className="font-mono text-sm font-bold text-rose-900 tabular-nums">{progress.failed}</dd>
            </div>
            <div className="rounded-lg border border-sky-200 bg-sky-50/70 px-2.5 py-1.5">
              <dt className="text-[10px] text-sky-900">Active</dt>
              <dd className="font-mono text-sm font-bold text-sky-900 tabular-nums">{progress.active}</dd>
            </div>
            <div className="rounded-lg border border-stone-200 bg-white px-2.5 py-1.5">
              <dt className="text-[10px] text-stone-600">Queued</dt>
              <dd className="font-mono text-sm font-bold text-stone-800 tabular-nums">{progress.queued}</dd>
            </div>
            <div className="rounded-lg border border-stone-200 bg-white px-2.5 py-1.5">
              <dt className="text-[10px] text-stone-600">Planned</dt>
              <dd className="font-mono text-sm font-bold text-stone-800 tabular-nums">{progress.total}</dd>
            </div>
          </dl>

          {progress.activeJobs.length > 0 && (
            <ul className="mt-3 flex flex-wrap gap-2 text-[10px]">
              {progress.activeJobs.map(job => (
                <li
                  key={job.runId}
                  className="rounded-full border border-sky-200 bg-sky-50 px-2.5 py-0.5 font-mono text-sky-950 tabular-nums"
                >
                  s{job.seed} r{job.rotation} · t={job.tick}/{job.tickLimit ?? '∞'}
                </li>
              ))}
            </ul>
          )}

          {result && (
            <p className="mt-3 font-mono text-[11px] text-stone-600 tabular-nums">
              Worker pool cleanup: created {result.cleanup.workersCreated} (max {result.cleanup.maxWorkers}) · released {result.cleanup.workersReleased} · active {result.cleanup.activeWorkers} · queued cancelled {result.cleanup.queuedCancelled} · disposed {result.cleanup.disposed ? 'yes' : 'no'}
            </p>
          )}
        </section>
      )}

      {result && fullAggregate && completedAggregate && (
        <div className="mt-6 flex flex-col gap-6">
          {!result.cancelled && result.orderedRecords.some(record => record.insights) && <RunInsightsPanel baseline={result} />}
          {(result.cancelled || hasNonCompleted) && (
            <section
              role="status"
              className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950"
            >
              <h2 className="text-sm font-bold">
                {result.cancelled
                  ? 'Cancelled batch — partial and excluded records labelled separately'
                  : 'Batch contains non-completed runs'}
              </h2>
              <p className="mt-1 leading-relaxed">
                Charts, the Agent Summary table, and default CSV/JSON analytics use{' '}
                <strong>{completedRecords.length} completed records</strong> out of{' '}
                <strong>{result.plan.runCount} planned runs</strong>. Excluded counts: incomplete{' '}
                {fullAggregate.counts.incomplete}, partial {fullAggregate.counts.partial}, cancelled{' '}
                {fullAggregate.counts.cancelled}, failed {fullAggregate.counts.failed}.
              </p>
            </section>
          )}

          <section className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <div className="rounded-xl border border-stone-200 bg-white p-3.5">
              <p className="text-[11px] text-stone-500">Completion rate (vs planned)</p>
              <p className="mt-1 font-mono text-lg font-bold text-stone-900 tabular-nums">
                {formatPct(fullAggregate.rates.completed.value)}
              </p>
              <p className="mt-0.5 font-mono text-[10px] text-stone-500 tabular-nums">
                {formatRateCi(fullAggregate.rates.completed)}
              </p>
            </div>
            <div className="rounded-xl border border-stone-200 bg-white p-3.5">
              <p className="text-[11px] text-stone-500">Top-tie rate (completed)</p>
              <p className="mt-1 font-mono text-lg font-bold text-stone-900 tabular-nums">
                {formatPct(completedAggregate.outcome.completedRunTopTieRate.value)}
              </p>
              <p className="mt-0.5 font-mono text-[10px] text-stone-500 tabular-nums">
                {formatRateCi(completedAggregate.outcome.completedRunTopTieRate)}
              </p>
            </div>
            <div className="rounded-xl border border-stone-200 bg-white p-3.5">
              <p className="text-[11px] text-stone-500">Completion time (completed)</p>
              <p className="mt-1 font-mono text-lg font-bold text-stone-900 tabular-nums">
                {formatNum(completedAggregate.outcome.completionTime.mean)} t
              </p>
              <p className="mt-0.5 font-mono text-[10px] text-stone-500 tabular-nums">
                {formatStatsCi(completedAggregate.outcome.completionTime)}
              </p>
            </div>
            <div className="rounded-xl border border-stone-200 bg-white p-3.5">
              <p className="text-[11px] text-stone-500">Decisions / actions (completed)</p>
              <p className="mt-1 font-mono text-lg font-bold text-stone-900 tabular-nums">
                {formatNum(completedAggregate.progress.actionsPerRun.mean)}
              </p>
              <p className="mt-0.5 font-mono text-[10px] text-stone-500 tabular-nums">
                {completedAggregate.actions.totalSelections} selected / {completedAggregate.actions.totalDecisions} dec.
              </p>
            </div>
            <div className="rounded-xl border border-stone-200 bg-white p-3.5">
              <p className="text-[11px] text-stone-500">Resources &amp; reports (completed)</p>
              <p className="mt-1 font-mono text-lg font-bold text-stone-900 tabular-nums">
                {completedAggregate.resources.consumed} res · {completedAggregate.alliances.totalReports} rep
              </p>
              <p className="mt-0.5 font-mono text-[10px] text-stone-500 tabular-nums">
                DNF in terminal runs: {fullAggregate.outcome.dnfAgents}
              </p>
            </div>
          </section>

          <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-stone-200 bg-white p-4">
            <div className="flex flex-col gap-1">
              <h2 className="text-sm font-semibold text-stone-900">Export data</h2>
              <label className="flex items-center gap-2 text-xs text-stone-600">
                <input
                  type="checkbox"
                  checked={includeExcludedInCsv}
                  onChange={event => setIncludeExcludedInCsv(event.target.checked)}
                  className="size-3.5 accent-teal-800"
                />
                Include incomplete, partial, cancelled, and failed rows in run/agent CSVs (explicitly labelled)
              </label>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={handleExportRunsCsv}
                className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-800 hover:bg-stone-50"
              >
                {includeExcludedInCsv ? 'Runs CSV (all)' : 'Runs CSV (completed)'}
              </button>
              <button
                type="button"
                onClick={handleExportAgentsCsv}
                className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-800 hover:bg-stone-50"
              >
                {includeExcludedInCsv ? 'Agent CSV (all)' : 'Agent CSV (completed)'}
              </button>
              <button
                type="button"
                onClick={handleExportSummaryCsv}
                className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-800 hover:bg-stone-50"
              >
                Summary CSV (completed)
              </button>
              <button
                type="button"
                onClick={handleExportJson}
                className="rounded-lg border border-teal-800 bg-teal-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-900"
              >
                Export JSON
              </button>
            </div>
            {exportNotice && (
              <p role="status" className="w-full text-[11px] font-medium text-teal-800">
                {exportNotice}
              </p>
            )}
          </section>

          <ExperimentCharts
            completedAggregate={completedAggregate}
            completedRuns={completedRecords}
            confidence={confidence}
          />

          <AgentSummaryTable aggregate={completedAggregate} confidence={confidence} />

          <RunRecordsTable records={allRecords} />

          <details className="rounded-xl border border-stone-200 bg-stone-50 p-4 text-xs text-stone-700">
            <summary className="cursor-pointer font-semibold text-stone-900">
              Denominators, uncertainty methods &amp; limitations ({ciText})
            </summary>
            <ul className="mt-3 list-disc space-y-1.5 pl-5 leading-relaxed">
              {completedAggregate.limitations.map(item => (
                <li key={item}>{item}</li>
              ))}
              <li>
                Completed denominator: {completedAggregate.denominators.completed} (n={completedRecords.length});
                planned denominator: {fullAggregate.denominators.planned} (n={result.plan.runCount});
                terminal denominator: {fullAggregate.denominators.terminal} (n={fullAggregate.counts.terminal}).
              </li>
            </ul>
          </details>
        </div>
      )}
    </div>
  )
}
