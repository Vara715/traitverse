import { curatedConfig } from './launch'
import { useEffect, useRef, useState } from 'react'
import { CURATED_SCENARIOS } from '@traitverse/content/catalog/index'
import type { CuratedScenarioId } from '@traitverse/content/catalog/index'
import { Run } from '@traitverse/core/simulation/run'
import type { Configuration, RunId } from '@traitverse/schema/index'
import { aggregateExperiment, buildExperimentPlan } from '@traitverse/analytics'
import type { ExperimentAggregate, ExperimentBatchProgress, ExperimentBatchResult } from '@traitverse/analytics/types'
import { startExperimentBatch } from '../batch-worker/index'
import type { ExperimentBatchController } from '../batch-worker/index'
import { ExperimentsDashboard } from '../experiments/ExperimentsDashboard'
import { formatNum, formatPct } from '../experiments/helpers'

export interface ExperimentsViewProps {
  readonly initialScenarioId?: CuratedScenarioId | null | undefined
  readonly onOpenSetup?: (() => void) | undefined
}

interface TelemetryProbeSummary {
  readonly seed: number
  readonly endTick: number
  readonly status: string
  readonly finishedCount: number
  readonly totalAgents: number
  readonly coopGateOpen: boolean | null
  readonly messagesSent: number
  readonly messagesDelivered: number
  readonly activeAlliances: number
  readonly clueProvenanceCount: number
  readonly puzzleSolved: boolean | null
  readonly collectedResources: readonly string[]
  readonly totalLearningEpisodes: number
}

interface PairComparisonState {
  readonly coopAggregate: ExperimentAggregate
  readonly soloAggregate: ExperimentAggregate
  readonly coopProbe: TelemetryProbeSummary
  readonly soloProbe: TelemetryProbeSummary
  readonly seedsLabel: string
  readonly rotations: number
}

function runTelemetryProbe(config: Configuration, seed: number): TelemetryProbeSummary {
  const probeConfig: Configuration = { ...config, seed }
  const run = new Run(probeConfig, `run:probe-${config.scenario.id}-${seed}` as RunId)
  const limit = probeConfig.scenario.tickLimit ?? 2000
  for (let i = 0; i < limit; i += 1) {
    if (run.ended) break
    run.step()
    run.drain()
  }
  const snap = run.snapshot()
  const telemetry = run.telemetry()
  const gate = snap.objects.find((obj) => obj.id === 'object:coop_gate')
  const northPuzzle = snap.objects.find((obj) => obj.id === 'object:puzzle_north')
  const collectedResources = snap.objects
    .filter((obj) => obj.kind === 'resource' && !obj.active)
    .map((obj) => obj.id)
    .sort()
  const totalLearningEpisodes = Object.values(telemetry.learningByAgent).reduce(
    (sum, item) => sum + item.episodicMemory.totalRecorded,
    0,
  )
  return {
    seed,
    endTick: snap.tick,
    status: snap.status,
    finishedCount: snap.agents.filter((agent) => agent.result.status === 'finished').length,
    totalAgents: snap.agents.length,
    coopGateOpen: gate ? !gate.active : null,
    messagesSent: telemetry.socialSummary.messagesSent,
    messagesDelivered: telemetry.socialSummary.messagesDelivered,
    activeAlliances: telemetry.socialSummary.activeAlliances.length,
    clueProvenanceCount: telemetry.socialSummary.clueProvenanceCount,
    puzzleSolved: northPuzzle ? !northPuzzle.active : null,
    collectedResources,
    totalLearningEpisodes,
  }
}

export function ExperimentsView({ initialScenarioId, onOpenSetup }: ExperimentsViewProps) {
  const [selectedId, setSelectedId] = useState<CuratedScenarioId>(initialScenarioId ?? 'coop-gate')
  const [seedsText, setSeedsText] = useState('20261220-20261221')
  const [rotationCount, setRotationCount] = useState(1)
  const [runningLabel, setRunningLabel] = useState<string | null>(null)
  const [progress, setProgress] = useState<ExperimentBatchProgress | null>(null)
  const [singleResult, setSingleResult] = useState<{
    readonly scenarioName: string
    readonly result: ExperimentBatchResult
    readonly aggregate: ExperimentAggregate
    readonly probe: TelemetryProbeSummary
  } | null>(null)
  const [pairResult, setPairResult] = useState<PairComparisonState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const activeControllerRef = useRef<ExperimentBatchController | null>(null)
  const runGenerationRef = useRef(0)

  useEffect(() => {
    return () => {
      runGenerationRef.current += 1
      activeControllerRef.current?.cancel()
      activeControllerRef.current = null
    }
  }, [])

  const selectedScenario = CURATED_SCENARIOS.find((entry) => entry.id === selectedId) ?? CURATED_SCENARIOS[0]!
  const isBusy = runningLabel !== null

  const handleCancel = () => {
    activeControllerRef.current?.cancel()
  }

  const handleRunCurated = async () => {
    setError(null)
    setSingleResult(null)
    const generation = runGenerationRef.current + 1
    runGenerationRef.current = generation
    try {
      const boundedRotations = Math.max(1, Math.min(selectedScenario.configuration.scenario.starts.length, rotationCount))
      const plan = buildExperimentPlan({
        config: curatedConfig(selectedScenario),
        seeds: seedsText,
        rotationCount: boundedRotations,
      })
      setRunningLabel(`Running ${selectedScenario.name} (${plan.runCount} runs)...`)
      setProgress({
        total: plan.runCount,
        completed: 0,
        queued: plan.runCount,
        active: 0,
        terminal: 0,
        failed: 0,
        cancelled: 0,
        partial: 0,
        activeJobs: [],
      })
      const started = startExperimentBatch(plan, {
        mode: 'auto',
        maxWorkers: 2,
        onProgress: (next) => {
          if (runGenerationRef.current === generation) setProgress(next)
        },
      })
      activeControllerRef.current = started.controller
      const result = await started.promise
      if (runGenerationRef.current !== generation) return
      activeControllerRef.current = null
      const aggregate = aggregateExperiment(result.orderedRecords, {
        planned: plan.runCount,
        confidence: 0.95,
      })
      const probeSeed = plan.seedSet[0] ?? selectedScenario.configuration.seed
      const probe = runTelemetryProbe(curatedConfig(selectedScenario), probeSeed)
      setSingleResult({
        scenarioName: selectedScenario.name,
        result,
        aggregate,
        probe,
      })
      setProgress(result.progress)
    } catch (err) {
      if (runGenerationRef.current === generation) {
        setError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      if (runGenerationRef.current === generation) {
        activeControllerRef.current = null
        setRunningLabel(null)
      }
    }
  }

  const handleComparePair = async () => {
    const coopScenario = CURATED_SCENARIOS.find((entry) => entry.id === 'incentive-coop')
    const soloScenario = CURATED_SCENARIOS.find((entry) => entry.id === 'incentive-solo')
    if (!coopScenario || !soloScenario) {
      setError('Twin-gate scenario pair is missing from the curated catalog.')
      return
    }
    setError(null)
    setPairResult(null)
    const generation = runGenerationRef.current + 1
    runGenerationRef.current = generation
    try {
      const boundedRotations = Math.max(1, Math.min(coopScenario.configuration.scenario.starts.length, rotationCount))
      const coopPlan = buildExperimentPlan({
        config: coopScenario.configuration,
        seeds: seedsText,
        rotationCount: boundedRotations,
      })
      const soloPlan = buildExperimentPlan({
        config: soloScenario.configuration,
        seeds: seedsText,
        rotationCount: boundedRotations,
      })

      setRunningLabel(`Comparing Twin-Gate Cooperation (${coopPlan.runCount} runs)...`)
      const coopStarted = startExperimentBatch(coopPlan, {
        mode: 'auto',
        maxWorkers: 2,
        onProgress: (next) => {
          if (runGenerationRef.current === generation) setProgress(next)
        },
      })
      activeControllerRef.current = coopStarted.controller
      const coopBatch = await coopStarted.promise
      if (runGenerationRef.current !== generation) return

      setRunningLabel(`Comparing Twin-Gate Exploration (${soloPlan.runCount} runs)...`)
      const soloStarted = startExperimentBatch(soloPlan, {
        mode: 'auto',
        maxWorkers: 2,
        onProgress: (next) => {
          if (runGenerationRef.current === generation) setProgress(next)
        },
      })
      activeControllerRef.current = soloStarted.controller
      const soloBatch = await soloStarted.promise
      if (runGenerationRef.current !== generation) return

      const probeSeed = coopPlan.seedSet[0] ?? coopScenario.configuration.seed
      setPairResult({
        coopAggregate: aggregateExperiment(coopBatch.orderedRecords, {
          planned: coopPlan.runCount,
          confidence: 0.95,
        }),
        soloAggregate: aggregateExperiment(soloBatch.orderedRecords, {
          planned: soloPlan.runCount,
          confidence: 0.95,
        }),
        coopProbe: runTelemetryProbe(coopScenario.configuration, probeSeed),
        soloProbe: runTelemetryProbe(soloScenario.configuration, probeSeed),
        seedsLabel: seedsText.trim(),
        rotations: boundedRotations,
      })
      setProgress(soloBatch.progress)
    } catch (err) {
      if (runGenerationRef.current === generation) {
        setError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      if (runGenerationRef.current === generation) {
        activeControllerRef.current = null
        setRunningLabel(null)
      }
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-8 px-4 py-6 sm:px-6">
      <section
        aria-labelledby="curated-batch-heading"
        className="rounded-2xl border border-stone-300 bg-white p-5 shadow-xs"
      >
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-stone-200 pb-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-teal-800">
              Curated maps & scenario pair
            </p>
            <h2 id="curated-batch-heading" className="mt-1 font-serif text-2xl tracking-tight text-stone-900">
              Batch runner & incentive comparison
            </h2>
            <p className="mt-1 max-w-2xl text-xs text-stone-600">
              Execute multi-seed batches on any curated scenario or compare the Twin-Gate scenario pair directly. No winner is assigned; outcomes reflect content and rule incentives.
            </p>
          </div>
          {onOpenSetup && (
            <button
              type="button"
              onClick={onOpenSetup}
              className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-800 hover:bg-stone-50"
            >
              Back to Setup
            </button>
          )}
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-4">
          <label className="flex flex-col gap-1 text-xs font-medium text-stone-700 sm:col-span-2">
            <span>Curated scenario</span>
            <select
              value={selectedId}
              disabled={isBusy}
              onChange={(event) => setSelectedId(event.target.value as CuratedScenarioId)}
              className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-stone-900"
            >
              {CURATED_SCENARIOS.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name} ({entry.id})
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-stone-700">
            <span>Seeds (range or list)</span>
            <input
              type="text"
              value={seedsText}
              disabled={isBusy}
              onChange={(event) => setSeedsText(event.target.value)}
              className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 font-mono text-xs text-stone-900"
            />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium text-stone-700">
            <span>Start rotations</span>
            <input
              type="number"
              min={1}
              max={6}
              value={rotationCount}
              disabled={isBusy}
              onChange={(event) => setRotationCount(Number(event.target.value) || 1)}
              className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 font-mono text-xs text-stone-900"
            />
          </label>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void handleRunCurated()}
            className="rounded-lg border border-teal-800 bg-teal-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-900 disabled:opacity-50"
          >
            Run Curated Batch
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void handleComparePair()}
            className="rounded-lg border border-indigo-700 bg-indigo-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-800 disabled:opacity-50"
          >
            Compare Twin-Gate Pair (Coop vs Solo)
          </button>
          {isBusy && (
            <button
              type="button"
              onClick={handleCancel}
              className="rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-medium text-rose-800 hover:bg-rose-50"
            >
              Cancel
            </button>
          )}
          {runningLabel && (
            <span className="text-xs text-stone-600 tabular-nums">
              {runningLabel} {progress ? `(${progress.terminal + progress.failed + progress.cancelled}/${progress.total})` : ''}
            </span>
          )}
        </div>

        {error && (
          <div className="mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-900">
            {error}
          </div>
        )}

        {singleResult && (
          <div className="mt-4 rounded-xl border border-stone-200 bg-stone-50 p-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-bold text-stone-900">{singleResult.scenarioName} batch summary</h3>
              <span className="font-mono text-[11px] text-stone-600 tabular-nums">
                {singleResult.aggregate.counts.completed}/{singleResult.aggregate.counts.planned} completed
              </span>
            </div>
            <div className="mt-3 grid gap-2 sm:grid-cols-4">
              <div className="rounded-lg border border-stone-200 bg-white p-2.5">
                <p className="text-[10px] uppercase tracking-wide text-stone-500">Completion rate</p>
                <p className="mt-0.5 font-mono text-sm font-bold text-stone-900 tabular-nums">
                  {formatPct(singleResult.aggregate.rates.completed.value)}
                </p>
              </div>
              <div className="rounded-lg border border-stone-200 bg-white p-2.5">
                <p className="text-[10px] uppercase tracking-wide text-stone-500">Mean finish tick</p>
                <p className="mt-0.5 font-mono text-sm font-bold text-stone-900 tabular-nums">
                  {formatNum(singleResult.aggregate.outcome.completionTime.mean)}
                </p>
              </div>
              <div className="rounded-lg border border-stone-200 bg-white p-2.5">
                <p className="text-[10px] uppercase tracking-wide text-stone-500">Sample messages</p>
                <p className="mt-0.5 font-mono text-sm font-bold text-stone-900 tabular-nums">
                  {singleResult.probe.messagesDelivered}/{singleResult.probe.messagesSent}
                </p>
              </div>
              <div className="rounded-lg border border-stone-200 bg-white p-2.5">
                <p className="text-[10px] uppercase tracking-wide text-stone-500">Sample episodes</p>
                <p className="mt-0.5 font-mono text-sm font-bold text-stone-900 tabular-nums">
                  {singleResult.probe.totalLearningEpisodes}
                </p>
              </div>
            </div>
          </div>
        )}

        {pairResult && (
          <div className="mt-4 rounded-xl border border-indigo-200 bg-indigo-50/40 p-4 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-bold text-indigo-950">Twin-Gate Scenario Pair Comparison</h3>
              <span className="font-mono text-[11px] text-indigo-900 tabular-nums">
                seeds {pairResult.seedsLabel} · {pairResult.rotations} rotation(s)
              </span>
            </div>
            <p className="mt-1 text-[11px] text-indigo-900/80">
              Identical geometry and spawns across both variants; no winner is assigned. Telemetry columns show the first seed ({pairResult.coopProbe.seed}).
            </p>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[520px] border-collapse overflow-hidden rounded-lg border border-stone-200 bg-white text-left">
                <thead>
                  <tr className="border-b border-stone-200 bg-stone-50 text-[11px] uppercase tracking-wide text-stone-600">
                    <th className="px-3 py-2 font-semibold">Metric</th>
                    <th className="px-3 py-2 font-semibold text-emerald-900">Twin-Gate: Cooperation</th>
                    <th className="px-3 py-2 font-semibold text-amber-900">Twin-Gate: Exploration & Persistence</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100 font-mono tabular-nums text-[11px]">
                  <tr>
                    <td className="px-3 py-1.5 font-sans text-stone-700">Batch runs completed</td>
                    <td className="px-3 py-1.5">{pairResult.coopAggregate.counts.completed}/{pairResult.coopAggregate.counts.planned}</td>
                    <td className="px-3 py-1.5">{pairResult.soloAggregate.counts.completed}/{pairResult.soloAggregate.counts.planned}</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-1.5 font-sans text-stone-700">Mean completion tick</td>
                    <td className="px-3 py-1.5">{formatNum(pairResult.coopAggregate.outcome.completionTime.mean)}</td>
                    <td className="px-3 py-1.5">{formatNum(pairResult.soloAggregate.outcome.completionTime.mean)}</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-1.5 font-sans text-stone-700">Sample end tick & finished</td>
                    <td className="px-3 py-1.5">t={pairResult.coopProbe.endTick} · {pairResult.coopProbe.finishedCount}/{pairResult.coopProbe.totalAgents}</td>
                    <td className="px-3 py-1.5">t={pairResult.soloProbe.endTick} · {pairResult.soloProbe.finishedCount}/{pairResult.soloProbe.totalAgents}</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-1.5 font-sans text-stone-700">Cooperative gate opened</td>
                    <td className="px-3 py-1.5">{pairResult.coopProbe.coopGateOpen === null ? '—' : pairResult.coopProbe.coopGateOpen ? 'Yes' : 'No'}</td>
                    <td className="px-3 py-1.5">{pairResult.soloProbe.coopGateOpen === null ? '—' : pairResult.soloProbe.coopGateOpen ? 'Yes' : 'No'}</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-1.5 font-sans text-stone-700">Messages delivered / sent</td>
                    <td className="px-3 py-1.5">{pairResult.coopProbe.messagesDelivered}/{pairResult.coopProbe.messagesSent}</td>
                    <td className="px-3 py-1.5">{pairResult.soloProbe.messagesDelivered}/{pairResult.soloProbe.messagesSent}</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-1.5 font-sans text-stone-700">Active alliances</td>
                    <td className="px-3 py-1.5">{pairResult.coopProbe.activeAlliances}</td>
                    <td className="px-3 py-1.5">{pairResult.soloProbe.activeAlliances}</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-1.5 font-sans text-stone-700">North puzzle solved</td>
                    <td className="px-3 py-1.5">{pairResult.coopProbe.puzzleSolved === null ? '—' : pairResult.coopProbe.puzzleSolved ? 'Yes' : 'No'}</td>
                    <td className="px-3 py-1.5">{pairResult.soloProbe.puzzleSolved === null ? '—' : pairResult.soloProbe.puzzleSolved ? 'Yes' : 'No'}</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-1.5 font-sans text-stone-700">Resources collected</td>
                    <td className="px-3 py-1.5 font-sans">{pairResult.coopProbe.collectedResources.join(', ') || 'None'}</td>
                    <td className="px-3 py-1.5 font-sans">{pairResult.soloProbe.collectedResources.join(', ') || 'None'}</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-1.5 font-sans text-stone-700">Learning episodes recorded</td>
                    <td className="px-3 py-1.5">{pairResult.coopProbe.totalLearningEpisodes}</td>
                    <td className="px-3 py-1.5">{pairResult.soloProbe.totalLearningEpisodes}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      <div className="rounded-2xl border border-stone-300 bg-white p-2 shadow-xs">
        {onOpenSetup ? <ExperimentsDashboard onExit={onOpenSetup} /> : <ExperimentsDashboard />}
      </div>
    </div>
  )
}
