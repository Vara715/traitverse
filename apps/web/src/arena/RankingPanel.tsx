import { memo, useMemo, useState } from 'react'
import { loadCollection, medals } from '../progression/collection'
import { readable } from '../results/story'
import type { AgentId, Snapshot } from '@traitverse/schema/index'
import type { RunSummary } from './deriveViewModel'

export interface RankingPanelProps {
  readonly snapshot: Snapshot | null
  readonly actionNames: ReadonlyMap<string, string>
  readonly summary: RunSummary
  readonly selectedAgentId: AgentId | null
  readonly onSelectAgent: (agentId: AgentId) => void
}

function statusPillClass(status: 'active' | 'finished' | 'dnf'): string {
  if (status === 'finished') return 'border-emerald-200 bg-emerald-50 text-emerald-900'
  if (status === 'dnf') return 'border-amber-200 bg-amber-50 text-amber-900'
  return 'border-stone-200 bg-stone-100 text-stone-700'
}

export const RankingPanel = memo(function RankingPanel({
  snapshot,
  actionNames,
  summary,
  selectedAgentId,
  onSelectAgent,
}: RankingPanelProps) {
  const [collection] = useState(loadCollection)
  const badge = collection.enabled ? medals.find(medal => medal.id === collection.equipped) : null
  const agentsById = useMemo(
    () => new Map(snapshot?.agents.map(item => [item.id, item]) ?? []),
    [snapshot],
  )
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-stone-600">
        <span className="tabular-nums">
          {summary.finishedCount}/{summary.totalAgents} finished
          {summary.dnfCount > 0 ? ` · ${summary.dnfCount} DNF` : ''}
          {summary.tiedCount > 0 ? ` · ${summary.tiedCount} tied` : ''}
        </span>
        <span className="text-[11px] text-stone-500">Ordered by core objective tick</span>
      </div>

      {summary.rows.length === 0 ? (
        <p className="rounded-xl border border-dashed border-stone-300 bg-stone-50 p-4 text-sm text-stone-600">
          Waiting for initial snapshot from the simulation worker.
        </p>
      ) : (
        <ol aria-label="Agent rankings" className="flex flex-col gap-1.5">
          {summary.rows.map((row) => {
            const selected = row.agentId === selectedAgentId
            const actionId = agentsById.get(row.agentId)?.lastDecision?.selected
            const actionName = actionId ? actionNames.get(actionId) ?? readable(actionId) : null
            const rankLabel =
              row.rank === null
                ? '—'
                : row.tied
                  ? `=${row.rank}`
                  : `#${row.rank}`
            return (
              <li key={row.qualifiedKey}>
                <button
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onSelectAgent(row.agentId)}
                  className={`flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 ${
                    selected
                      ? 'border-teal-800 bg-teal-50/70'
                      : 'border-stone-200 bg-white hover:border-stone-300 hover:bg-stone-50'
                  }`}
                >
                  <span className="w-8 shrink-0 font-mono text-sm font-bold text-stone-700 tabular-nums">
                    {rankLabel}
                  </span>

                  <span
                    aria-hidden="true"
                    className="size-4 shrink-0 rounded-full border border-stone-900/60"
                    style={{ backgroundColor: row.color, boxShadow: selected && badge ? `0 0 0 3px white, 0 0 0 5px ${badge.color}, 0 0 13px 6px ${badge.color}55` : undefined }}
                  />

                  <span className="min-w-0 flex-1">
                    <span className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-semibold text-stone-900">
                        {row.name}
                        {selected && badge && <span className="ml-1 text-xs" style={{ color: badge.color }}>· {badge.title}</span>}
                      </span>
                      <span
                        className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-semibold uppercase ${statusPillClass(row.status)}`}
                      >
                        {row.status === 'dnf' ? 'DNF' : row.status === 'finished' ? 'Finished' : 'Active'}
                      </span>
                    </span>

                    <span className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-stone-600">
                      <span className="truncate tabular-nums">
                        {row.finishTick !== null
                          ? `t=${row.finishTick} · ${row.finishTime ?? ''}${row.objectiveId ? ` · ${row.objectiveId}` : ''}`
                          : row.status === 'active' && actionName ? actionName : (row.incompleteReason ?? 'No crossing recorded')}
                      </span>
                      <span className="shrink-0 font-mono tabular-nums text-stone-500">
                        {row.energy !== null ? `Energy ${Math.round(row.energy * 100)}%` : 'Energy —'}
                      </span>
                    </span>
                    {row.energy !== null && <span className="arena-energy mt-1.5" aria-hidden="true">
                      <span style={{ width: `${row.energy * 100}%`, backgroundColor: row.energy < 0.25 ? '#b45309' : '#0f8978' }} />
                    </span>}
                  </span>
                </button>
              </li>
            )
          })}
        </ol>
      )}

      <p className="text-[11px] leading-relaxed text-stone-500">
        Finish order follows objective crossing times. Select a character to see their latest action.
        {summary.nonFinalObjectiveCrossings > 0
          ? ' Note: core currently marks an agent finished on the first matched scenario objective.'
          : ''}
      </p>
    </div>
  )
})
