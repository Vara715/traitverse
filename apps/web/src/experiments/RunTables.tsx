import { useMemo, useState } from 'react'
import type { ExperimentAggregate, RunRecord } from '../../../../packages/analytics/src/types'
import {
  confidenceLabel,
  formatNum,
  formatPct,
  formatRateCi,
  formatStartAssignments,
  formatStatsCi,
  runStatusLabel,
  runStatusTone,
} from './helpers'

type RunFilter = 'all' | 'completed' | 'incomplete' | 'partial' | 'cancelled' | 'failed'

const PAGE_SIZE = 25

export interface AgentSummaryTableProps {
  readonly aggregate: ExperimentAggregate
  readonly confidence: number
}

export function AgentSummaryTable({ aggregate, confidence }: AgentSummaryTableProps) {
  const ciText = confidenceLabel(confidence)
  return (
    <section className="overflow-hidden rounded-xl border border-stone-200 bg-white">
      <div className="border-b border-stone-200 bg-stone-50 px-4 py-3">
        <h3 className="text-sm font-semibold text-stone-900">Agent summary (completed runs only)</h3>
        <p className="text-[11px] text-stone-500">
          Rates use {ciText} Wilson score intervals; continuous columns show mean ± sample SD [{ciText} normal CI] (n).
        </p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-stone-200 bg-stone-50/70 text-[11px] font-semibold text-stone-600">
              <th scope="col" className="px-3 py-2">Agent</th>
              <th scope="col" className="px-3 py-2">Win rate ({ciText} CI)</th>
              <th scope="col" className="px-3 py-2 text-right">Top ties / ties</th>
              <th scope="col" className="px-3 py-2">Finish tick ({ciText} CI)</th>
              <th scope="col" className="px-3 py-2 text-right">Progress</th>
              <th scope="col" className="px-3 py-2 text-right">Energy Δ</th>
              <th scope="col" className="px-3 py-2 text-right">Res. acts</th>
              <th scope="col" className="px-3 py-2 text-right">Decisions</th>
              <th scope="col" className="px-3 py-2 text-right">Reports G/R</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {aggregate.agents.length === 0 ? (
              <tr>
                <td colSpan={9} className="px-4 py-6 text-center text-stone-500">
                  No completed agent records available.
                </td>
              </tr>
            ) : (
              aggregate.agents.map(agent => (
                <tr key={agent.agentId} className="hover:bg-stone-50">
                  <td className="px-3 py-2 font-medium text-stone-900">
                    <span className="inline-flex items-center gap-2">
                      <span
                        aria-hidden="true"
                        className="size-2.5 rounded-full border border-stone-900/40"
                        style={{ backgroundColor: agent.color ?? '#0f766e' }}
                      />
                      <span>{agent.name ?? agent.agentId}</span>
                    </span>
                  </td>
                  <td className="px-3 py-2 font-mono text-[11px] tabular-nums">{formatRateCi(agent.winRate)}</td>
                  <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums">
                    {agent.topTieCount} / {agent.ties}
                  </td>
                  <td className="px-3 py-2 font-mono text-[11px] tabular-nums">{formatStatsCi(agent.finishTick)}</td>
                  <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums">
                    {formatPct(agent.progressFinal.mean)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums">
                    {formatNum(agent.energyDelta.mean, 3)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums">
                    {formatNum(agent.resourceActions.mean, 2)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums">
                    {agent.decisions}
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums">
                    {agent.reportsGiven} / {agent.reportsReceived}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  )
}

export interface RunRecordsTableProps {
  readonly records: readonly RunRecord[]
}

export function RunRecordsTable({ records }: RunRecordsTableProps) {
  const [filter, setFilter] = useState<RunFilter>('all')
  const [page, setPage] = useState(0)

  const counts = useMemo(() => ({
    all: records.length,
    completed: records.filter(r => r.status === 'completed').length,
    incomplete: records.filter(r => r.status === 'incomplete').length,
    partial: records.filter(r => r.partial).length,
    cancelled: records.filter(r => r.status === 'cancelled').length,
    failed: records.filter(r => r.status === 'failed').length,
  }), [records])

  const filtered = useMemo(() => {
    if (filter === 'all') return records
    if (filter === 'partial') return records.filter(r => r.partial)
    return records.filter(r => r.status === filter)
  }, [filter, records])

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const safePage = Math.min(page, pageCount - 1)
  const slice = filtered.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE)

  const filters: readonly { readonly id: RunFilter; readonly label: string }[] = [
    { id: 'all', label: `All (${counts.all})` },
    { id: 'completed', label: `Completed (${counts.completed})` },
    { id: 'incomplete', label: `Incomplete (${counts.incomplete})` },
    { id: 'partial', label: `Partial (${counts.partial})` },
    { id: 'cancelled', label: `Cancelled (${counts.cancelled})` },
    { id: 'failed', label: `Failed (${counts.failed})` },
  ]

  return (
    <section className="overflow-hidden rounded-xl border border-stone-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-200 bg-stone-50 px-4 py-3">
        <div>
          <h3 className="text-sm font-semibold text-stone-900">Run records &amp; start assignments</h3>
          <p className="text-[11px] text-stone-500">
            Every row traces directly to its seed, rotation, physical slot assignment, and completion status.
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter run records">
          {filters.map(item => (
            <button
              key={item.id}
              type="button"
              aria-pressed={filter === item.id}
              onClick={() => {
                setFilter(item.id)
                setPage(0)
              }}
              className={`rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                filter === item.id
                  ? 'border-teal-800 bg-teal-800 text-white'
                  : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-100'
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-stone-200 bg-stone-50/70 text-[11px] font-semibold text-stone-600">
              <th scope="col" className="px-3 py-2">#</th>
              <th scope="col" className="px-3 py-2">Run ID</th>
              <th scope="col" className="px-3 py-2">Seed</th>
              <th scope="col" className="px-3 py-2">Rot.</th>
              <th scope="col" className="px-3 py-2">Start assignments (slot:agent)</th>
              <th scope="col" className="px-3 py-2">Status</th>
              <th scope="col" className="px-3 py-2 text-right">Ticks</th>
              <th scope="col" className="px-3 py-2">Winners / ties</th>
              <th scope="col" className="px-3 py-2 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-stone-100">
            {slice.length === 0 ? (
              <tr>
                <td colSpan={9} className="px-4 py-6 text-center text-stone-500">
                  No runs match the selected filter.
                </td>
              </tr>
            ) : (
              slice.map(record => (
                <tr key={record.runId} className="hover:bg-stone-50">
                  <td className="px-3 py-2 font-mono text-[11px] text-stone-500 tabular-nums">
                    {record.index ?? '—'}
                  </td>
                  <td className="px-3 py-2 font-mono text-[11px] text-stone-800">{record.runId}</td>
                  <td className="px-3 py-2 font-mono text-[11px] tabular-nums">{record.seed}</td>
                  <td className="px-3 py-2 font-mono text-[11px] tabular-nums">r{record.rotation}</td>
                  <td className="max-w-xs px-3 py-2 font-mono text-[10px] text-stone-700">
                    {formatStartAssignments(record.startAssignments)}
                  </td>
                  <td className="px-3 py-2">
                    <span
                      className={`inline-block whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-semibold ${runStatusTone(record.status, record.partial)}`}
                    >
                      {runStatusLabel(record)}
                    </span>
                    {record.error && (
                      <p className="mt-0.5 max-w-48 truncate text-[10px] text-rose-700" title={record.error}>
                        {record.error}
                      </p>
                    )}
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums">
                    {record.terminalTick ?? record.ticksSimulated}
                    {record.cancelledAtTick !== null ? ` (c@${record.cancelledAtTick})` : ''}
                  </td>
                  <td className="px-3 py-2 text-[11px] text-stone-700">
                    {record.winners.length > 0 ? record.winners.map(id => id.replace(/^agent:/, '')).join(', ') : '—'}
                    {record.topTie ? ' (tie)' : ''}
                  </td>
                  <td className="px-3 py-2 text-right font-mono text-[11px] tabular-nums">
                    {record.actions.selections}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {pageCount > 1 && (
        <div className="flex items-center justify-between border-t border-stone-200 bg-stone-50 px-4 py-2 text-[11px] text-stone-600">
          <span>
            Showing {safePage * PAGE_SIZE + 1}–{Math.min((safePage + 1) * PAGE_SIZE, filtered.length)} of {filtered.length}
          </span>
          <div className="flex gap-1.5">
            <button
              type="button"
              disabled={safePage === 0}
              onClick={() => setPage(prev => Math.max(0, prev - 1))}
              className="rounded border border-stone-300 bg-white px-2.5 py-1 disabled:opacity-40"
            >
              Prev
            </button>
            <button
              type="button"
              disabled={safePage >= pageCount - 1}
              onClick={() => setPage(prev => Math.min(pageCount - 1, prev + 1))}
              className="rounded border border-stone-300 bg-white px-2.5 py-1 disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
