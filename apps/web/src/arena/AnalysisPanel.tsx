import { memo } from 'react'
import type { AgentId } from '@traitverse/schema/index'
import type { ArenaViewMode } from '@traitverse/renderer/index'
import type {
  ArenaConflictItem,
  DirectionalRelationshipRow,
  LearningOverviewRow,
} from './analysisModel'

export interface AnalysisPanelProps {
  readonly viewMode: ArenaViewMode
  readonly conflicts: readonly ArenaConflictItem[]
  readonly relationships: readonly DirectionalRelationshipRow[]
  readonly learningOverview: readonly LearningOverviewRow[]
  readonly showPaths: boolean
  readonly showConflicts: boolean
  readonly showRelationships: boolean
  readonly showFov: boolean
  readonly onTogglePaths: () => void
  readonly onToggleConflicts: () => void
  readonly onToggleRelationships: () => void
  readonly onToggleFov: () => void
  readonly onSelectAgent: (agentId: AgentId) => void
}

function severityStyle(severity: ArenaConflictItem['severity']): string {
  if (severity === 'high') return 'border-rose-300 bg-rose-50 text-rose-950'
  if (severity === 'medium') return 'border-amber-300 bg-amber-50 text-amber-950'
  return 'border-indigo-200 bg-indigo-50 text-indigo-950'
}

export const AnalysisPanel = memo(function AnalysisPanel({
  viewMode,
  conflicts,
  relationships,
  learningOverview,
  showPaths,
  showConflicts,
  showRelationships,
  showFov,
  onTogglePaths,
  onToggleConflicts,
  onToggleRelationships,
  onToggleFov,
  onSelectAgent,
}: AnalysisPanelProps) {
  return (
    <div className="flex flex-col gap-4 text-xs">
      <section aria-label="Analysis canvas overlays" className="rounded-xl border border-stone-200 bg-stone-50 p-3">
        <h3 className="text-[11px] font-bold uppercase tracking-wide text-stone-700">
          Canvas overlays
        </h3>
        <div className="mt-2 grid grid-cols-2 gap-1.5">
          <button
            type="button"
            aria-pressed={showPaths}
            onClick={onTogglePaths}
            className={`rounded-md border px-2 py-1.5 text-[11px] font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 ${
              showPaths
                ? 'border-indigo-700 bg-indigo-700 text-white'
                : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-100'
            }`}
          >
            Paths & plans
          </button>
          <button
            type="button"
            aria-pressed={showFov}
            onClick={onToggleFov}
            className={`rounded-md border px-2 py-1.5 text-[11px] font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 ${
              showFov
                ? 'border-teal-800 bg-teal-800 text-white'
                : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-100'
            }`}
          >
            Perception range
          </button>
          <button
            type="button"
            aria-pressed={showConflicts}
            onClick={onToggleConflicts}
            className={`rounded-md border px-2 py-1.5 text-[11px] font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 ${
              showConflicts
                ? 'border-rose-700 bg-rose-700 text-white'
                : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-100'
            }`}
          >
            Conflict markers
          </button>
          <button
            type="button"
            aria-pressed={showRelationships}
            onClick={onToggleRelationships}
            className={`rounded-md border px-2 py-1.5 text-[11px] font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 ${
              showRelationships
                ? 'border-emerald-800 bg-emerald-800 text-white'
                : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-100'
            }`}
          >
            Relation arrows
          </button>
        </div>
        {viewMode === 'knowledge' && (
          <p className="mt-2 text-[10px] text-indigo-900">
            Agent knowledge mode active: paths, conflicts, and relationships are restricted to the selected agent.
          </p>
        )}
      </section>

      <section aria-label="Detected conflicts and tensions" className="rounded-xl border border-stone-200 bg-white p-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="font-bold text-stone-900">Conflicts & tensions</h3>
          <span className="font-mono text-[10px] text-stone-500 tabular-nums">{conflicts.length} active</span>
        </div>
        <p className="mt-0.5 text-[10px] text-stone-500">
          Close utility margins, sight-vs-report discrepancies, contested targets, broken commitments, rivalry, rejected messages, and setbacks.
        </p>
        {conflicts.length === 0 ? (
          <p className="mt-2 rounded-lg border border-dashed border-stone-200 bg-stone-50 p-3 text-[11px] text-stone-500">
            No conflicts detected in the current tick snapshot.
          </p>
        ) : (
          <ul className="mt-2 flex max-h-56 flex-col gap-1.5 overflow-y-auto pr-1">
            {conflicts.map((conflict) => (
              <li
                key={conflict.id}
                className={`rounded-lg border px-2.5 py-2 ${severityStyle(conflict.severity)}`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-semibold leading-snug">{conflict.title}</p>
                    <p className="mt-0.5 text-[10px] opacity-85">{conflict.detail}</p>
                  </div>
                  <span className="shrink-0 font-mono text-[10px] opacity-75 tabular-nums">
                    t={conflict.tick}
                  </span>
                </div>
                {conflict.agentIds.length > 0 && (
                  <div className="mt-1 flex flex-wrap gap-1">
                    {conflict.agentIds.slice(0, 3).map((agentId) => (
                      <button
                        key={agentId}
                        type="button"
                        onClick={() => onSelectAgent(agentId)}
                        className="rounded border border-current/25 bg-white/70 px-1.5 py-0.5 text-[10px] font-medium hover:bg-white"
                      >
                        Inspect {agentId.replace(/^agent:/, '')}
                      </button>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label="Directional relationships" className="rounded-xl border border-stone-200 bg-white p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-bold text-stone-900">Directional relationships (A → B)</h3>
          <span className="rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[9px] font-semibold uppercase text-teal-900">
            Live social telemetry
          </span>
        </div>
        <p className="mt-0.5 text-[10px] text-stone-500">
          Asymmetric trust, rivalry, familiarity, respect, and commitments from directed social edges.
        </p>

        {relationships.length === 0 ? (
          <p className="mt-2 rounded-lg border border-dashed border-stone-200 bg-stone-50 p-3 text-[11px] text-stone-500">
            No active social relationship edges recorded yet.
          </p>
        ) : (
          <ul className="mt-2 flex max-h-60 flex-col gap-1.5 overflow-y-auto pr-1">
            {relationships.map((edge) => {
              const trustWidth = Math.round(Math.max(0, Math.min(1, (edge.trust + 1) / 2)) * 100)
              const rivalryWidth = Math.round(Math.max(0, Math.min(1, edge.rivalry)) * 100)
              return (
                <li key={edge.key} className="rounded-lg border border-stone-200 bg-stone-50/70 p-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 font-semibold text-stone-900">
                      <button
                        type="button"
                        onClick={() => onSelectAgent(edge.from)}
                        className="inline-flex items-center gap-1 underline decoration-stone-300 underline-offset-2 hover:decoration-teal-700"
                      >
                        <span className="size-2 rounded-full" style={{ backgroundColor: edge.fromColor }} aria-hidden="true" />
                        {edge.fromName}
                      </button>
                      <span aria-hidden="true" className="text-stone-700">→</span>
                      <span className="sr-only">to</span>
                      <button
                        type="button"
                        onClick={() => onSelectAgent(edge.to)}
                        className="inline-flex items-center gap-1 underline decoration-stone-300 underline-offset-2 hover:decoration-teal-700"
                      >
                        <span className="size-2 rounded-full" style={{ backgroundColor: edge.toColor }} aria-hidden="true" />
                        {edge.toName}
                      </button>
                    </div>
                    <span className="font-mono text-[10px] text-stone-500 tabular-nums">
                      +{edge.positiveCount} / −{edge.negativeCount} · n={edge.interactionCount}
                    </span>
                  </div>
                  <div className="mt-1.5 grid grid-cols-2 gap-2 text-[10px]">
                    <div>
                      <div className="flex justify-between">
                        <span className="text-stone-600">Trust</span>
                        <span className="font-mono font-semibold tabular-nums">{edge.trust.toFixed(2)}</span>
                      </div>
                      <div className="tv-mini-bar mt-0.5">
                        <span style={{ width: `${trustWidth}%`, backgroundColor: edge.trust >= 0 ? '#0f766e' : '#b45309' }} />
                      </div>
                    </div>
                    <div>
                      <div className="flex justify-between">
                        <span className="text-stone-600">Rivalry</span>
                        <span className="font-mono font-semibold tabular-nums">{edge.rivalry.toFixed(2)}</span>
                      </div>
                      <div className="tv-mini-bar mt-0.5">
                        <span style={{ width: `${rivalryWidth}%`, backgroundColor: '#be123c' }} />
                      </div>
                    </div>
                  </div>
                  <p className="mt-1 font-mono text-[9.5px] text-stone-500 tabular-nums">
                    fam {edge.familiarity.toFixed(2)} · resp {edge.respect.toFixed(2)} · coop {edge.cooperationPropensity.toFixed(2)}
                    {(edge.keptCommitments > 0 || edge.brokenCommitments > 0)
                      ? ` · kept ${edge.keptCommitments} / broken ${edge.brokenCommitments}`
                      : ''}
                  </p>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <section aria-label="Team learning overview" className="rounded-xl border border-stone-200 bg-white p-3">
        <h3 className="font-bold text-stone-900">Learning & emergence overview</h3>
        {learningOverview.length === 0 ? (
          <p className="mt-2 text-[11px] text-stone-500">Waiting for worker learning telemetry.</p>
        ) : (
          <div className="mt-2 overflow-x-auto">
            <table className="w-full border-collapse text-left text-[10.5px]">
              <thead>
                <tr className="border-b border-stone-200 text-stone-500">
                  <th scope="col" className="py-1 pr-2 font-semibold">Agent</th>
                  <th scope="col" className="py-1 px-1 font-semibold text-right">Ep.</th>
                  <th scope="col" className="py-1 px-1 font-semibold text-right">Practice</th>
                  <th scope="col" className="py-1 pl-2 font-semibold">Top trait</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {learningOverview.map((row) => (
                  <tr key={row.agentId}>
                    <td className="py-1.5 pr-2">
                      <button
                        type="button"
                        onClick={() => onSelectAgent(row.agentId)}
                        className="inline-flex items-center gap-1.5 font-semibold text-stone-900 hover:underline"
                      >
                        <span className="size-2 rounded-full" style={{ backgroundColor: row.color }} aria-hidden="true" />
                        <span className="truncate">{row.name}</span>
                      </button>
                    </td>
                    <td className="py-1.5 px-1 text-right font-mono tabular-nums text-stone-700">
                      {row.totalRecorded}
                    </td>
                    <td className="py-1.5 px-1 text-right font-mono tabular-nums text-teal-900">
                      +{row.totalPracticeGainPct.toFixed(1)}%
                    </td>
                    <td className="py-1.5 pl-2">
                      {row.topEmergent ? (
                        <div>
                          <span className="font-semibold text-stone-900">{row.topEmergent.traitName}</span>
                          <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-[10px]">
                            <span className="font-medium text-stone-700">
                              {row.topEmergent.status === 'active' ? 'Active' : 'Inactive'}
                            </span>
                            <span className="font-mono text-stone-600 tabular-nums">
                              {row.topEmergent.score.toFixed(2)}/{row.topEmergent.threshold.toFixed(2)}
                            </span>
                          </div>
                          <div className="tv-mini-bar mt-0.5">
                            <span
                              style={{
                                width: `${Math.min(100, Math.round((row.topEmergent.score / Math.max(0.01, row.topEmergent.threshold)) * 100))}%`,
                                backgroundColor: row.topEmergent.status === 'active' ? '#15803d' : '#6366f1',
                              }}
                            />
                          </div>
                        </div>
                      ) : (
                        <span className="text-stone-600">None</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
})
