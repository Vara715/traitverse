import { useState } from 'react'
import { RunStory } from './RunStory'
import { deriveChronicle } from './chronicle'
import { CasualResults } from './CasualResults'
import { ChronicleView } from './ChronicleView'
import type { SimulationTelemetry } from '../worker/index'
import type { AgentId, Configuration, Event, RunId, Snapshot } from '@traitverse/schema/index'
import type { RunSummary } from '../arena/deriveViewModel'
import '../styles/results.css'

export interface ResultsPanelProps {
  readonly snapshot: Snapshot | null
  readonly config: Configuration
  readonly telemetry: SimulationTelemetry | null
  readonly onSaveReplay: () => Promise<void>
  readonly summary: RunSummary
  readonly runId: RunId | null
  readonly seed: number
  readonly currentTick: number
  readonly currentTime: string
  readonly tickLimit: number | null
  readonly selectedAgentId: AgentId | null
  readonly onSelectAgent: (agentId: AgentId) => void
  readonly onRequestRestart: () => void
  readonly onRematchNewSeed?: (() => void) | undefined
  readonly onRequestExit: () => void
  readonly events?: readonly Event[] | undefined
  readonly initialSnapshot?: Snapshot | null | undefined
  readonly onSeek?: ((tick: number) => boolean | void) | undefined
}

function bannerStyle(summary: RunSummary): {
  readonly container: string
  readonly heading: string
  readonly description: string
} {
  if (!summary.ended) {
    return {
      container: 'border-sky-200 bg-sky-50 text-sky-950',
      heading: 'Run in progress — partial results',
      description: 'Standings below reflect core objective events recorded so far. Final results are locked only after the worker emits an ended event.',
    }
  }
  if (summary.isIncomplete) {
    return {
      container: 'border-amber-300 bg-amber-50 text-amber-950',
      heading: 'Incomplete run',
      description: summary.incompleteHeadline ?? 'The run ended before every agent finished.',
    }
  }
  return {
    container: 'border-emerald-300 bg-emerald-50 text-emerald-950',
    heading: 'Run completed',
    description: 'Every agent recorded a finish event before the run terminated.',
  }
}

export function ResultsPanel({
  snapshot,
  config,
  telemetry,
  onSaveReplay,
  summary,
  runId,
  seed,
  currentTick,
  currentTime,
  tickLimit,
  selectedAgentId,
  onSelectAgent,
  onRequestRestart,
  onRematchNewSeed,
  onRequestExit,
  events = [],
  initialSnapshot = null,
  onSeek,
}: ResultsPanelProps) {
  const [storyOpen, setStoryOpen] = useState(false)
  const banner = bannerStyle(summary)
  const displayTick = summary.terminalTick ?? currentTick
  const displayTime = summary.terminalTime ?? currentTime
  const maxFinishTick = summary.rows.reduce(
    (max, row) => (row.finishTick !== null && row.finishTick > max ? row.finishTick : max),
    1,
  )
  const chronicle = deriveChronicle({
    config,
    events,
    initialSnapshot,
    finalSnapshot: snapshot,
    telemetry,
    summary,
    featureEvents: snapshot?.v3?.history ?? null,
    legacyReason: events.length === 0 && !snapshot?.v3 && !telemetry
      ? 'Live results carry no recorded event history; highlights use only recorded snapshots and telemetry.'
      : null,
  })

  const technicalReport = (
    <>
      <section aria-live="polite" className={`rounded-xl border p-3.5 ${banner.container}`}>
        <h3 className="text-sm font-bold">{banner.heading}</h3>
        <p className="mt-1 leading-relaxed">{banner.description}</p>
        <p className="mt-2 font-mono text-[11px] tabular-nums opacity-90">
          {summary.ended ? 'Ended at' : 'Current'} tick {displayTick} ({displayTime})
          {tickLimit !== null ? ` · limit ${tickLimit}` : ' · unlimited'}
          {summary.endReason ? ` · reason: ${summary.endReason}` : ''}
        </p>
      </section>

      {summary.ended && (
        <RunStory snapshot={snapshot} config={config} telemetry={telemetry} summary={summary}
          selected={selectedAgentId} onSelect={onSelectAgent} />
      )}
      <dl className="grid grid-cols-3 gap-2">
        <div className="rounded-lg border border-stone-200 bg-white p-2.5">
          <dt className="text-[11px] text-stone-500">Finished</dt>
          <dd className="mt-0.5 text-base font-bold text-emerald-800 tabular-nums">
            {summary.finishedCount}
          </dd>
        </div>
        <div className="rounded-lg border border-stone-200 bg-white p-2.5">
          <dt className="text-[11px] text-stone-500">DNF</dt>
          <dd className="mt-0.5 text-base font-bold text-amber-800 tabular-nums">
            {summary.dnfCount}
          </dd>
        </div>
        <div className="rounded-lg border border-stone-200 bg-white p-2.5">
          <dt className="text-[11px] text-stone-500">Active</dt>
          <dd className="mt-0.5 text-base font-bold text-stone-800 tabular-nums">
            {summary.activeCount}
          </dd>
        </div>
        <div className="rounded-lg border border-stone-200 bg-white p-2.5">
          <dt className="text-[11px] text-stone-500">Tied</dt>
          <dd className="mt-0.5 font-mono text-sm font-semibold text-stone-900 tabular-nums">
            {summary.tiedCount}
          </dd>
        </div>
        <div className="col-span-2 rounded-lg border border-stone-200 bg-white p-2.5">
          <dt className="text-[11px] text-stone-500">Seed / Run ID</dt>
          <dd className="mt-0.5 truncate font-mono text-[11px] font-medium text-stone-800" title={runId ?? 'None'}>
            {seed} · {runId ?? 'none'}
          </dd>
        </div>
      </dl>

      {config.runtime?.ruleset && <h3 className="font-bold">Individual finish order</h3>}
      <div className="overflow-x-auto rounded-xl border border-stone-200 bg-white">
        <table className="w-full border-collapse text-left">
          <caption className="sr-only">Simulation objective standings</caption>
          <thead>
            <tr className="border-b border-stone-200 bg-stone-50 text-[11px] font-semibold text-stone-600">
              <th scope="col" className="px-2.5 py-2">Rank</th>
              <th scope="col" className="px-2.5 py-2">Agent</th>
              <th scope="col" className="px-2.5 py-2">Status</th>
              <th scope="col" className="px-2.5 py-2">Finish</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {summary.rows.map((row) => {
              const selected = row.agentId === selectedAgentId
              const rankText = row.rank === null ? '—' : row.tied ? `=${row.rank}` : `#${row.rank}`
              const widthPct = row.finishTick !== null
                ? Math.max(8, Math.round((row.finishTick / Math.max(1, maxFinishTick)) * 100))
                : 0
              return (
                <tr
                  key={row.qualifiedKey}
                  className={selected ? 'bg-teal-50/70' : 'hover:bg-stone-50'}
                >
                  <td className="px-2.5 py-2 font-mono font-bold text-stone-700 tabular-nums">
                    {rankText}
                  </td>
                  <td className="px-2.5 py-2">
                    <button
                      type="button"
                      onClick={() => onSelectAgent(row.agentId)}
                      className="flex items-center gap-2 text-left font-semibold text-stone-900 underline decoration-stone-300 underline-offset-2 hover:decoration-teal-700 focus-visible:outline-2 focus-visible:outline-teal-700"
                    >
                      <span
                        aria-hidden="true"
                        className="size-3 shrink-0 rounded-full border border-stone-900/60"
                        style={{ backgroundColor: row.color }}
                      />
                      <span>{row.name}</span>
                    </button>
                    {row.objectiveName && (
                      <p className="mt-0.5 text-[10px] text-stone-500">
                        {row.objectiveName}
                      </p>
                    )}
                    {row.objectiveNote && !row.objectiveName && (
                      <p className="mt-0.5 text-[10px] text-stone-500">{row.objectiveNote}</p>
                    )}
                  </td>
                  <td className="px-2.5 py-2">
                    <span
                      className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase ${
                        row.status === 'finished'
                          ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                          : row.status === 'dnf'
                            ? 'border-amber-200 bg-amber-50 text-amber-900'
                            : 'border-stone-200 bg-stone-100 text-stone-700'
                      }`}
                    >
                      {row.status === 'dnf' ? 'DNF' : row.status === 'finished' ? 'Finished' : 'Active'}
                    </span>
                    {row.tied && (
                      <span className="ml-1 text-[10px] font-medium text-stone-500">Tie</span>
                    )}
                  </td>
                  <td className="px-2.5 py-2">
                    {row.finishTick !== null ? (
                      <div className="min-w-20">
                        <p className="font-mono text-[11px] font-semibold text-stone-900 tabular-nums">
                          t={row.finishTick} · {row.finishTime ?? ''}
                        </p>
                        <div aria-hidden="true" className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-stone-100">
                          <div
                            className="h-full rounded-full bg-emerald-600"
                            style={{ width: `${widthPct}%` }}
                          />
                        </div>
                      </div>
                    ) : (
                      <span className="text-[11px] text-stone-500">
                        {row.incompleteReason ?? 'Unfinished'}
                      </span>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {summary.nonFinalObjectiveCrossings > 0 && (
        <p className="rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 text-[11px] leading-relaxed text-stone-600">
          Objective note: {summary.nonFinalObjectiveCrossings} agent(s) finished on an earlier scenario objective rather than the final goal objective because the current core marks completion on the first matched objective in <code className="font-mono">scenario.objectives</code>.
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        {summary.ended && <button type="button" onClick={() => void onSaveReplay()}
          className="rounded-lg border border-teal-700 px-3 py-2 font-bold text-teal-900 hover:bg-teal-50">
          Keep replay
        </button>}
        <button
          type="button"
          onClick={onRequestRestart}
          className="flex-1 rounded-lg border border-teal-800 bg-teal-800 px-3 py-2 text-xs font-semibold text-white hover:bg-teal-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
        >
          {summary.ended ? 'Run Again' : 'Restart Run'}
        </button>
        {summary.ended && onRematchNewSeed && (
          <button
            type="button"
            onClick={onRematchNewSeed}
            className="rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs font-semibold text-stone-800 hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
          >
            Rematch (new seed)
          </button>
        )}
        <button
          type="button"
          onClick={onRequestExit}
          className="rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs font-medium text-stone-800 hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
        >
          Back to Setup
        </button>
      </div>
    </>
  )

  return (
    <>
      <div className="flex flex-col gap-4 text-xs">
        {technicalReport}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setStoryOpen(true)}
            className="rounded-lg border border-teal-800 bg-white px-3 py-2 font-bold text-teal-900 hover:bg-teal-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
          >
            Full-screen story
          </button>
        </div>
        <details className="rounded-xl border border-stone-200 bg-white p-3">
          <summary className="cursor-pointer font-bold text-stone-900">
            Chronological story highlights (recorded evidence)
          </summary>
          <div className="mt-2">
            <ChronicleView chronicle={chronicle} compact title="What the record shows" onSeek={onSeek} />
          </div>
        </details>
      </div>
      {storyOpen && (
        <CasualResults
          chronicle={chronicle}
          summary={summary}
          telemetry={telemetry}
          config={config}
          onClose={() => setStoryOpen(false)}
          onSeek={onSeek}
        >
          {technicalReport}
        </CasualResults>
      )}
    </>
  )
}
