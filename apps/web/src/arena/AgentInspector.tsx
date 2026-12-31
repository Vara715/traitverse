import type { Configuration } from '@traitverse/schema/index'
import type { AgentLearningSnapshot } from '@traitverse/core/learning/types'
import type { PlanningDecision } from '@traitverse/core/planning/decision'
import type { ArenaViewMode } from '@traitverse/renderer/index'
import { formatSimTime } from '../app/courseCatalog'
import { deriveDecisionBreakdown } from './analysisModel'
import type { DirectionalRelationshipRow } from './analysisModel'
import { formatSubjectLabel } from './deriveViewModel'
import type { AgentCapabilityProfile, SelectedAgentView } from './deriveViewModel'

export interface AgentInspectorProps {
  readonly agent: SelectedAgentView | null
  readonly config: Configuration
  readonly actionNames: ReadonlyMap<string, string>
  readonly learningSnapshot?: AgentLearningSnapshot | null | undefined
  readonly planningDecision?: PlanningDecision | null | undefined
  readonly directionalEdges?: readonly DirectionalRelationshipRow[] | undefined
  readonly viewMode?: ArenaViewMode
  readonly onClearSelection: () => void
  readonly onCenterOnAgent: () => void
}

const FACTOR_LABELS: readonly (readonly [string, string])[] = [
  ['progress', 'Progress'],
  ['personality', 'Personality'],
  ['learned', 'Learned'],
  ['social', 'Social'],
  ['information', 'Information'],
  ['cost', 'Cost'],
  ['uncertainty', 'Uncertainty'],
  ['repeatedFailure', 'Repeated fail'],
  ['noise', 'Noise'],
] as const

function signed(value: number, digits = 2): string {
  return `${value >= 0 ? '+' : ''}${value.toFixed(digits)}`
}

function capabilityModeLabel(capabilities: AgentCapabilityProfile): string {
  if (capabilities.mode === 'configured') return 'Per-character overrides'
  const baselines = capabilities.rows.map((row) => row.baseline)
  const minBaseline = baselines.length > 0 ? Math.min(...baselines) : 0.5
  const maxBaseline = baselines.length > 0 ? Math.max(...baselines) : 0.5
  return Math.abs(maxBaseline - minBaseline) <= 1e-9
    ? `Equal baseline ${Math.round(minBaseline * 100)}%`
    : `Equal shared baseline ${Math.round(minBaseline * 100)}–${Math.round(maxBaseline * 100)}%`
}

export function AgentInspector({
  agent,
  config,
  actionNames,
  learningSnapshot = null,
  planningDecision = null,
  directionalEdges,
  viewMode = 'spectator',
  onClearSelection,
  onCenterOnAgent,
}: AgentInspectorProps) {
  if (!agent) {
    return (
      <div className="rounded-xl border border-dashed border-stone-300 bg-stone-50 p-5 text-sm text-stone-600">
        <p className="font-semibold text-stone-800">No agent selected</p>
        <p className="mt-1 text-xs leading-relaxed text-stone-500">
          {viewMode === 'knowledge'
            ? 'Agent knowledge view only reveals the selected agent and the objects and reports recorded in that agent\'s observations. Click an agent circle, or select a row in Ranking, to inspect their perspective.'
            : 'Click any named circle in the arena or select a row in the Ranking tab to inspect authoritative position, energy, configured traits, goals, actions, memory observations, capabilities, and the latest recorded decision.'}
        </p>
      </div>
    )
  }

  const decision = agent.lastDecision
  const breakdown = deriveDecisionBreakdown(decision, actionNames)
  const statusLabel =
    agent.result.status === 'finished'
      ? `Finished at t=${agent.result.finishTick} (${formatSimTime(agent.result.finishTick)})`
      : agent.result.status === 'dnf'
        ? 'DNF (unfinished)'
        : 'Active'

  const feasibleAlts = decision
    ? decision.alternatives
        .filter((alt) => alt.feasible)
        .sort((a, b) => b.utility - a.utility)
    : []
  const infeasibleAlts = decision
    ? decision.alternatives.filter((alt) => !alt.feasible)
    : []
  const currentActionName = decision?.selected
    ? (actionNames.get(decision.selected) ?? decision.selected)
    : null
  const completedGoals = agent.goals.filter((goal) => goal.completed).length
  const knowledgeEmphasis = viewMode === 'knowledge'

  return (
    <div className="flex flex-col gap-4 text-xs" data-view-mode={viewMode}>
      <div className="flex items-start justify-between gap-2 rounded-xl border border-stone-200 bg-stone-50 p-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span
            aria-hidden="true"
            className="size-8 shrink-0 rounded-full border-2 border-stone-900"
            style={{ backgroundColor: agent.color }}
          />
          <div className="min-w-0">
            <h3 className="truncate text-sm font-bold text-stone-900">{agent.name}</h3>
            <p className="truncate font-mono text-[11px] text-stone-500" title={agent.qualifiedKey}>
              {agent.agentId}
            </p>
            <span className={`mt-1 inline-block rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
              knowledgeEmphasis
                ? 'border-indigo-300 bg-indigo-50 text-indigo-900'
                : 'border-stone-300 bg-white text-stone-700'
            }`}>
              {knowledgeEmphasis ? 'Agent knowledge view' : 'Spectator view'}
            </span>
          </div>
        </div>
        <div className="flex shrink-0 gap-1.5">
          <button
            type="button"
            onClick={onCenterOnAgent}
            className="rounded-md border border-stone-300 bg-white px-2 py-1 text-[11px] font-medium text-stone-700 hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-teal-700"
          >
            Center
          </button>
          <button
            type="button"
            onClick={onClearSelection}
            className="rounded-md border border-stone-300 bg-white px-2 py-1 text-[11px] font-medium text-stone-700 hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-teal-700"
          >
            Clear
          </button>
        </div>
      </div>

      <section
        aria-labelledby="spectator-information-heading"
        className="flex flex-col gap-3 rounded-xl border border-stone-300 bg-stone-50/60 p-3"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 id="spectator-information-heading" className="font-semibold text-stone-900">
            Spectator information
          </h4>
          <span className="rounded-full border border-stone-300 bg-white px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-stone-600">
            Authoritative · not agent-visible state
          </span>
        </div>
        <p className="text-[11px] leading-relaxed text-stone-500">
          Snapshot and setup truth shown to spectators. The agent only knows what is recorded in Agent knowledge below.
        </p>

        <section aria-label="Snapshot state" className="grid grid-cols-2 gap-2">
          <div className="rounded-lg border border-stone-200 bg-white p-2.5">
            <p className="text-[11px] font-medium text-stone-500">Status</p>
            <p className="mt-0.5 font-semibold text-stone-900">{statusLabel}</p>
          </div>
          <div className="rounded-lg border border-stone-200 bg-white p-2.5">
            <p className="text-[11px] font-medium text-stone-500">Snapshot energy</p>
            <div className="mt-1 flex items-center gap-2">
              <div className="h-2 flex-1 overflow-hidden rounded-full bg-stone-200">
                <div
                  className="h-full rounded-full bg-teal-700"
                  style={{ width: `${Math.round(Math.max(0, Math.min(1, agent.energy)) * 100)}%` }}
                />
              </div>
              <span className="font-mono font-semibold text-stone-900 tabular-nums">
                {Math.round(agent.energy * 100)}%
              </span>
            </div>
          </div>
          <div className="rounded-lg border border-stone-200 bg-white p-2.5">
            <p className="text-[11px] font-medium text-stone-500">Exact position</p>
            <p className="mt-0.5 font-mono font-semibold text-stone-900 tabular-nums">
              ({agent.position.x.toFixed(2)}, {agent.position.y.toFixed(2)})
            </p>
          </div>
          <div className="rounded-lg border border-stone-200 bg-white p-2.5">
            <p className="text-[11px] font-medium text-stone-500">Radius</p>
            <p className="mt-0.5 font-mono font-semibold text-stone-900 tabular-nums">
              {agent.radius.toFixed(2)} units
            </p>
          </div>
        </section>

        {agent.firstGoalCrossing && (
          <section className="rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 text-emerald-950">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-800">
              First crossing recorded
            </p>
            <p className="mt-0.5 font-medium">
              {agent.firstGoalCrossing.objectiveName}{' '}
              <span className="font-mono text-[11px] text-emerald-800">
                ({agent.firstGoalCrossing.objectiveId})
              </span>
            </p>
            <p className="mt-0.5 font-mono text-[11px] tabular-nums text-emerald-900">
              Tick {agent.firstGoalCrossing.tick} · {agent.firstGoalCrossing.time}
            </p>
          </section>
        )}

        <section aria-label="Configured template traits" className="rounded-xl border border-stone-200 bg-white p-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="font-semibold text-stone-900">Configured template traits</h4>
            <span className="text-[10px] font-medium uppercase tracking-wide text-stone-400">
              Static
            </span>
          </div>
          {agent.configuredTraits.length === 0 ? (
            <p className="mt-2 text-stone-500">Trait metadata unavailable for this agent ID.</p>
          ) : (
            <ul className="mt-2 flex flex-col gap-1.5">
              {agent.configuredTraits.map((trait) => (
                <li key={trait.traitId} className="flex items-center gap-2">
                  <span className="w-24 truncate font-medium text-stone-700" title={trait.description}>
                    {trait.name}
                  </span>
                  <div className="h-2 flex-1 overflow-hidden rounded-full bg-stone-100">
                    <div
                      className="h-full rounded-full"
                      style={{
                        width: `${Math.round(Math.max(0, Math.min(1, trait.intensity)) * 100)}%`,
                        backgroundColor: trait.color,
                      }}
                    />
                  </div>
                  <span className="w-9 text-right font-mono text-[11px] text-stone-600 tabular-nums">
                    {trait.intensity.toFixed(2)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-label="Effective dimensions" className="rounded-xl border border-stone-200 bg-white p-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="font-semibold text-stone-900">Effective dimensions</h4>
            <span className="text-[10px] font-medium uppercase tracking-wide text-stone-400">
              Normalized trait formula
            </span>
          </div>
          <p className="mt-1 text-[10px] leading-relaxed text-stone-500">
            Computed from configured traits with the shared core formula; runtime drift and temporary state are not exposed.
          </p>
          {agent.effectiveDimensions.length === 0 ? (
            <p className="mt-2 text-stone-500">Effective dimensions unavailable for this trait catalog.</p>
          ) : (
            <ul className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1">
              {agent.effectiveDimensions.map((row) => (
                <li
                  key={row.key}
                  className="flex items-center justify-between gap-2 text-[11px]"
                  title={`Baseline ${row.baseline.toFixed(2)} · trait delta ${signed(row.traitDelta)}`}
                >
                  <span className="truncate text-stone-600">{row.label}</span>
                  <span className="shrink-0 font-mono font-semibold text-stone-900 tabular-nums">
                    {signed(row.value)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-label="Capabilities" className="rounded-xl border border-stone-200 bg-white p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-semibold text-stone-900">Capabilities</h4>
            <span className="rounded-full border border-stone-200 bg-stone-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-stone-600">
              {capabilityModeLabel(agent.capabilities)}
            </span>
          </div>
          <p className="mt-1 text-[10px] leading-relaxed text-stone-500">
            {agent.capabilities.source === 'setup'
              ? 'Starting abilities from this run’s configuration. Individual overrides are compared with the neutral 50% baseline.'
              : 'This character started with the default 50% in each ability. Practice gains appear in the learning report.'}
          </p>
          <ul className="mt-2 grid gap-1">
            {agent.capabilities.rows.map((row) => (
              <li key={row.key} className="flex items-center justify-between gap-2 text-[11px]">
                <span className="truncate text-stone-700">{row.label}</span>
                <span className="flex shrink-0 items-center gap-2 font-mono tabular-nums">
                  <span className="font-semibold text-stone-900">{Math.round(row.value * 100)}%</span>
                  <span className={row.delta === 0 ? 'text-stone-400' : 'text-amber-800'}>
                    {row.delta === 0
                      ? 'baseline'
                      : `${row.delta > 0 ? '+' : ''}${Math.round(row.delta * 100)} pts`}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </section>

        <section aria-label="Unavailable runtime data" className="rounded-xl border border-stone-200 bg-stone-50 p-3">
          <h4 className="text-[11px] font-semibold uppercase tracking-wide text-stone-600">
            Not exposed in Snapshot V1
          </h4>
          <ul className="mt-1.5 flex flex-col gap-1 text-[11px] text-stone-600">
            {agent.unavailableRuntimeFields.map((item) => (
              <li key={item.field}>
                <span className="font-medium text-stone-800">{item.field}:</span> {item.reason}
              </li>
            ))}
          </ul>
        </section>
      </section>

      <section
        aria-labelledby="agent-knowledge-heading"
        className={`flex flex-col gap-3 rounded-xl border p-3 ${
          knowledgeEmphasis
            ? 'border-indigo-400 bg-indigo-50/40 shadow-xs'
            : 'border-indigo-200 bg-white'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 id="agent-knowledge-heading" className="font-semibold text-stone-900">
            Agent knowledge
          </h4>
          <span className="rounded-full border border-indigo-300 bg-white px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-indigo-900">
            {knowledgeEmphasis ? 'Active perspective' : 'What the agent recorded'}
          </span>
        </div>
        <p className="text-[11px] leading-relaxed text-stone-600">
          Goals, action considerations, decision factors, remembered observations, and report relationships exposed for this agent.
        </p>

        <section aria-label="Agent goals" className="rounded-xl border border-stone-200 bg-white p-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="font-semibold text-stone-900">Agent goals</h4>
            <span className="font-mono text-[10px] text-stone-500 tabular-nums">
              {completedGoals}/{agent.goals.length} crossed
            </span>
          </div>
          <p className="mt-1 text-[10px] text-stone-500">
            Configured objective set; completion comes from recorded goal crosses for this agent.
          </p>
          <ol className="mt-2 flex flex-col gap-1.5">
            {agent.goals.map((goal) => (
              <li
                key={goal.id}
                className={`rounded-lg border px-2 py-1.5 ${
                  goal.completed
                    ? 'border-emerald-200 bg-emerald-50/60'
                    : 'border-stone-200 bg-stone-50'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-stone-900">
                    {goal.name}{' '}
                    <span className="font-mono text-[10px] text-stone-500">({goal.id})</span>
                    {goal.isFinal && (
                      <span className="ml-1 rounded border border-emerald-300 bg-white px-1 text-[9px] font-semibold uppercase tracking-wide text-emerald-800">
                        Final
                      </span>
                    )}
                  </span>
                  <span className="font-mono text-[10px] tabular-nums text-stone-600">
                    {goal.completed && goal.tick !== null
                      ? `Crossed t=${goal.tick} · ${goal.time}`
                      : 'Not yet crossed'}
                  </span>
                </div>
                <p className="mt-0.5 text-[10px] text-stone-500">{goal.condition}</p>
              </li>
            ))}
          </ol>
        </section>

        <section aria-label="Agent actions" className="rounded-xl border border-stone-200 bg-white p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-semibold text-stone-900">Agent action catalog</h4>
            <span className="rounded-full border border-stone-200 bg-stone-50 px-2 py-0.5 text-[10px] font-medium text-stone-600">
              {agent.actions.length} configured actions
            </span>
          </div>
          <p className="mt-1.5 text-[11px] text-stone-700">
            Current action consideration:{' '}
            <span className="font-semibold text-stone-900">
              {decision
                ? (currentActionName ?? 'None — no feasible action')
                : 'No decision recorded yet'}
            </span>
            {decision && (
              <span className="ml-1 font-mono text-[10px] text-stone-500">at t={decision.tick}</span>
            )}
          </p>
          <ul className="mt-2 flex flex-col gap-1.5">
            {agent.actions.map((action) => {
              const statusLabelForAction =
                action.status === 'selected'
                  ? 'Selected'
                  : action.status === 'feasible'
                    ? 'Feasible'
                    : action.status === 'infeasible'
                      ? `Infeasible: ${action.reason ?? 'unknown'}`
                      : 'Not evaluated in latest decision'
              const statusClass =
                action.status === 'selected'
                  ? 'border-teal-300 bg-teal-50 text-teal-950'
                  : action.status === 'feasible'
                    ? 'border-sky-200 bg-sky-50 text-sky-900'
                    : action.status === 'infeasible'
                      ? 'border-rose-200 bg-rose-50 text-rose-900'
                      : 'border-stone-200 bg-stone-50 text-stone-600'
              return (
                <li key={action.id} className="rounded-lg border border-stone-200 bg-white px-2 py-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-stone-900">
                      {action.name}{' '}
                      <span className="font-mono text-[10px] text-stone-500">({action.id})</span>
                    </span>
                    <span className={`rounded-full border px-1.5 py-0.5 text-[10px] font-semibold ${statusClass}`}>
                      {statusLabelForAction}
                    </span>
                  </div>
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[10px] text-stone-500 tabular-nums">
                    <span>handler {action.handler}</span>
                    <span>{action.durationTicks}t</span>
                    <span>energy {Math.round(action.energyCost * 100)}%</span>
                    <span>{action.interruptible ? 'interruptible' : 'non-interruptible'}</span>
                    {action.utility !== null && (
                      <span className="font-semibold text-stone-700">u={action.utility.toFixed(3)}</span>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        </section>

        <section aria-label="Latest recorded decision" className="rounded-xl border border-stone-200 bg-white p-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="font-semibold text-stone-900">Latest decision</h4>
            {decision && (
              <span className="font-mono text-[11px] text-stone-500 tabular-nums">
                t={decision.tick} · {formatSimTime(decision.tick)}
              </span>
            )}
          </div>

          {!decision ? (
            <p className="mt-2 text-stone-500">No decision recorded yet for this agent.</p>
          ) : (
            <div className="mt-2 flex flex-col gap-3">
              <p className="text-stone-700">
                Selected:{' '}
                <span className="font-semibold text-stone-900">
                  {decision.selected === null
                    ? 'None (no feasible action)'
                    : (actionNames.get(decision.selected) ?? decision.selected)}
                </span>
              </p>

              {feasibleAlts.length > 0 && (
                <div className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-stone-500">
                      Feasible alternatives
                    </p>
                    {breakdown?.margin !== null && breakdown?.margin !== undefined && (
                      <span className={`rounded-full border px-1.5 py-0.5 font-mono text-[10px] font-semibold tabular-nums ${
                        breakdown.isCloseConflict
                          ? 'border-amber-300 bg-amber-50 text-amber-900'
                          : 'border-stone-200 bg-stone-50 text-stone-600'
                      }`}>
                        {breakdown.isCloseConflict ? 'Close margin · ' : 'Margin '}Δu={breakdown.margin.toFixed(3)}
                      </span>
                    )}
                  </div>
                  {feasibleAlts.map((alt) => {
                    const isChosen = alt.actionId === decision.selected
                    const factorEntries = new Map<string, number>(Object.entries(alt.factors))
                    const altBreakdown = breakdown?.alternatives.find((item) => item.actionId === alt.actionId)
                    return (
                      <div
                        key={alt.actionId}
                        className={`rounded-lg border p-2 ${
                          isChosen ? 'border-teal-300 bg-teal-50/50' : 'border-stone-200 bg-stone-50'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-stone-900">
                            {actionNames.get(alt.actionId) ?? alt.actionId}
                            {isChosen ? ' (selected)' : ''}
                          </span>
                          <span className="font-mono font-semibold text-stone-800 tabular-nums">
                            u={alt.utility.toFixed(3)}
                          </span>
                        </div>
                        {altBreakdown ? (
                          <dl className="mt-1.5 flex flex-col gap-1 text-[10px]">
                            {altBreakdown.bars.map((bar) => (
                              <div key={bar.key} className="grid grid-cols-[5.5rem_1fr_3rem] items-center gap-1.5">
                                <dt className="truncate text-stone-600">{bar.label}</dt>
                                <div className="tv-factor-track" aria-hidden="true">
                                  <span
                                    className={`tv-factor-fill tv-factor-fill--${bar.direction}`}
                                    style={{ width: `${Math.round(bar.normalizedMagnitude * 50)}%` }}
                                  />
                                </div>
                                <dd className="text-right font-mono text-stone-800 tabular-nums">
                                  {bar.value >= 0 ? `+${bar.value.toFixed(2)}` : bar.value.toFixed(2)}
                                </dd>
                              </div>
                            ))}
                          </dl>
                        ) : (
                          <dl className="mt-1.5 grid grid-cols-3 gap-x-2 gap-y-1 text-[10px]">
                            {FACTOR_LABELS.map(([key, label]) => {
                              const val = factorEntries.get(key)
                              return (
                                <div key={key} className="flex justify-between gap-1">
                                  <dt className="text-stone-500">{label}</dt>
                                  <dd className="font-mono text-stone-800 tabular-nums">
                                    {val !== undefined ? (val >= 0 ? `+${val.toFixed(2)}` : val.toFixed(2)) : '—'}
                                  </dd>
                                </div>
                              )
                            })}
                          </dl>
                        )}
                      </div>
                    )
                  })}
                </div>
              )}

              {infeasibleAlts.length > 0 && (
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-stone-500">
                    Infeasible ({infeasibleAlts.length})
                  </p>
                  <ul className="mt-1 flex flex-wrap gap-1">
                    {infeasibleAlts.map((alt) => (
                      <li
                        key={alt.actionId}
                        className="rounded-md border border-stone-200 bg-stone-50 px-1.5 py-0.5 text-[10px] text-stone-600"
                      >
                        {actionNames.get(alt.actionId) ?? alt.actionId}:{' '}
                        <span className="font-mono font-medium text-stone-800">{alt.reason}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wide text-stone-500">
                  Observations used ({decision.observations.length})
                </p>
                {decision.observations.length === 0 ? (
                  <p className="mt-1 text-stone-500">No observations recorded.</p>
                ) : (
                  <ul className="mt-1 max-h-36 overflow-y-auto rounded-lg border border-stone-200 divide-y divide-stone-100">
                    {decision.observations.map((obs, idx) => (
                      <li
                        key={`${obs.subject}:${obs.tick}:${idx}`}
                        className="flex items-center justify-between gap-2 px-2 py-1 text-[11px]"
                      >
                        <span className="truncate font-medium text-stone-800">
                          {formatSubjectLabel(obs.subject, config)}
                        </span>
                        <span className="shrink-0 font-mono text-[10px] text-stone-500 tabular-nums">
                          ({obs.position.x.toFixed(1)}, {obs.position.y.toFixed(1)}) · t={obs.tick} ·{' '}
                          {obs.source.type === 'report'
                            ? `report from ${formatSubjectLabel(obs.source.from, config)}`
                            : 'sight'}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </section>

        <section aria-label="Agent memory" className="rounded-xl border border-stone-200 bg-white p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-semibold text-stone-900">Agent memory / observations</h4>
            <span className="font-mono text-[10px] text-stone-500 tabular-nums">
              {agent.memory.length} subjects · {agent.memoryDecisionCount} decisions
            </span>
          </div>
          <p className="mt-1 text-[10px] leading-relaxed text-stone-500">
            Aggregated from observations attached to this agent's recorded decisions (sight and trusted reports).
          </p>
          {agent.memory.length === 0 ? (
            <p className="mt-2 text-stone-500">No observations recorded yet.</p>
          ) : (
            <ul className="mt-2 max-h-56 overflow-y-auto rounded-lg border border-stone-200 divide-y divide-stone-100">
              {agent.memory.map((entry) => (
                <li key={entry.subject} className="px-2 py-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-stone-800">
                      {entry.label}{' '}
                      <span className="font-mono text-[10px] text-stone-400">{entry.subject}</span>
                    </span>
                    <span className={`rounded-full border px-1.5 py-0.5 text-[9px] font-semibold ${
                      entry.sourceType === 'report'
                        ? 'border-violet-300 bg-violet-50 text-violet-900'
                        : 'border-teal-300 bg-teal-50 text-teal-900'
                    }`}>
                      {entry.sourceLabel}
                    </span>
                  </div>
                  <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[10px] text-stone-500 tabular-nums">
                    <span>({entry.position.x.toFixed(1)}, {entry.position.y.toFixed(1)})</span>
                    <span>t={entry.tick} (age {entry.ageTicks})</span>
                    <span>confidence {Math.round(entry.confidence * 100)}%</span>
                    <span>sight {entry.sightings} · report {entry.reports}</span>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section aria-label="Agent relationships" className="rounded-xl border border-stone-200 bg-white p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-semibold text-stone-900">Relationships</h4>
            <span className="text-[10px] font-medium uppercase tracking-wide text-stone-400">
              From recorded observations
            </span>
          </div>
          <p className="mt-1 text-[10px] leading-relaxed text-stone-500">
            Report and sight counts per other agent. Private trust scores and alliances are not exposed.
          </p>
          <ul className="mt-2 flex flex-col gap-1">
            {agent.relationships.map((relationship) => {
              const hasActivity = relationship.reportsReceived > 0 ||
                relationship.reportsSent > 0 ||
                relationship.sightings > 0
              return (
                <li
                  key={relationship.agentId}
                  aria-label={`Relationship with ${relationship.name}`}
                  className={`rounded-lg border px-2 py-1.5 ${
                    hasActivity ? 'border-stone-200 bg-stone-50' : 'border-stone-100 bg-white'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 font-medium text-stone-800">
                      <span
                        aria-hidden="true"
                        className="size-2.5 rounded-full border border-stone-900/40"
                        style={{ backgroundColor: relationship.color }}
                      />
                      {relationship.name}
                    </span>
                    <span className="font-mono text-[10px] text-stone-600 tabular-nums">
                      reports in {relationship.reportsReceived} · out {relationship.reportsSent} · sight {relationship.sightings}
                    </span>
                  </div>
                  {hasActivity ? (
                    <p className="mt-0.5 font-mono text-[10px] text-stone-500">
                      latest t={relationship.latestTick ?? '—'}
                      {relationship.averageReportConfidence !== null
                        ? ` · avg report confidence ${Math.round(relationship.averageReportConfidence * 100)}%`
                        : ''}
                      {relationship.subjects.length > 0
                        ? ` · subjects ${relationship.subjects.join(', ')}`
                        : ''}
                    </p>
                  ) : (
                    <p className="mt-0.5 text-[10px] text-stone-400">No recorded observations yet.</p>
                  )}
                </li>
              )
            })}
          </ul>
          {directionalEdges && directionalEdges.length > 0 && (
            <div className="mt-2 border-t border-stone-200 pt-2">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-teal-900">
                Directional telemetry edges (outgoing{viewMode === 'knowledge' ? ' only' : ' & incoming'})
              </p>
              <ul className="mt-1 flex flex-col gap-1">
                {directionalEdges.map((edge) => (
                  <li key={edge.key} className="rounded border border-stone-200 bg-stone-50 px-2 py-1 font-mono text-[10px] text-stone-700 tabular-nums">
                    <span className="font-sans font-semibold text-stone-900">{edge.fromName} → {edge.toName}</span>
                    {' · '}trust {edge.trust.toFixed(2)} · rivalry {edge.rivalry.toFixed(2)} · fam {edge.familiarity.toFixed(2)} · +{edge.positiveCount}/−{edge.negativeCount}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>

        <section aria-label="Learning evidence and planner" className="rounded-xl border border-teal-200 bg-teal-50/40 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-semibold text-stone-900">Learning evidence & planner</h4>
            <span className="rounded-full border border-teal-300 bg-white px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-teal-900">
              Worker telemetry
            </span>
          </div>

          {planningDecision && (
            <div className="mt-2 rounded-lg border border-indigo-200 bg-white p-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-indigo-950">
                  Planner: {planningDecision.goalId ?? 'No active goal'}
                </span>
                <span className="font-mono text-[10px] text-indigo-800">
                  {planningDecision.status} · {planningDecision.nodes} nodes
                </span>
              </div>
              {planningDecision.steps.length > 0 && (
                <p className="mt-1 font-mono text-[10px] text-stone-600">
                  Plan: {planningDecision.steps.map((s) => (s.targetId ? `${s.actionId}(${s.targetId})` : s.actionId)).join(' → ')}
                </p>
              )}
            </div>
          )}

          {!learningSnapshot ? (
            <p className="mt-2 text-[11px] text-stone-500">
              No live learning snapshot received yet for this agent.
            </p>
          ) : (
            <div className="mt-2 flex flex-col gap-2">
              <dl className="grid grid-cols-3 gap-1.5 text-[10px]">
                <div className="rounded border border-stone-200 bg-white px-2 py-1">
                  <dt className="text-stone-500">Episodes</dt>
                  <dd className="font-mono text-xs font-bold text-stone-900 tabular-nums">
                    {learningSnapshot.episodicMemory.totalRecorded}
                  </dd>
                </div>
                <div className="rounded border border-stone-200 bg-white px-2 py-1">
                  <dt className="text-stone-500">Action stats</dt>
                  <dd className="font-mono text-xs font-bold text-stone-900 tabular-nums">
                    {learningSnapshot.actionStats.aggregates.length}
                  </dd>
                </div>
                <div className="rounded border border-stone-200 bg-white px-2 py-1">
                  <dt className="text-stone-500">Emergent</dt>
                  <dd className="font-mono text-xs font-bold text-teal-900 tabular-nums">
                    {learningSnapshot.emergence.activeTraitCount}
                  </dd>
                </div>
              </dl>

              {learningSnapshot.actionStats.aggregates.length > 0 && (
                <div className="rounded-lg border border-stone-200 bg-white p-2">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-stone-500">
                    Learned action values
                  </p>
                  <ul className="mt-1 flex flex-col gap-0.5 font-mono text-[10px]">
                    {learningSnapshot.actionStats.aggregates.slice(0, 6).map((stat) => (
                      <li key={stat.actionId} className="flex items-center justify-between gap-2 text-stone-700">
                        <span className="truncate">{actionNames.get(stat.actionId) ?? stat.actionId}</span>
                        <span className="shrink-0 tabular-nums">
                          n={stat.totalCount} · v={stat.estimatedValue.toFixed(2)} · σ={stat.uncertainty.toFixed(2)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {learningSnapshot.practice.capabilities.some((r) => r.practiceCount > 0) && (
                <div className="rounded-lg border border-stone-200 bg-white p-2">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-stone-500">
                    Practice gains
                  </p>
                  <ul className="mt-1 flex flex-col gap-0.5 font-mono text-[10px]">
                    {learningSnapshot.practice.capabilities
                      .filter((r) => r.practiceCount > 0)
                      .slice(0, 6)
                      .map((rec) => (
                        <li key={rec.capability} className="flex items-center justify-between gap-2 text-stone-700">
                          <span className="truncate">{rec.capability}</span>
                          <span className="shrink-0 tabular-nums">
                            +{(rec.cumulativeGain * 100).toFixed(1)}% ({rec.practiceCount}×)
                          </span>
                        </li>
                      ))}
                  </ul>
                </div>
              )}

              {learningSnapshot.emergence.rules.some((r) => r.score > 0 || r.status === 'active') && (
                <div className="rounded-lg border border-stone-200 bg-white p-2">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-stone-500">
                    Emergence evidence
                  </p>
                  <ul className="mt-1 flex flex-col gap-1 text-[10px]">
                    {learningSnapshot.emergence.rules
                      .filter((r) => r.score > 0 || r.status === 'active')
                      .slice(0, 4)
                      .map((rule) => (
                        <li key={rule.ruleId} className="flex items-center justify-between gap-2">
                          <span className="font-medium text-stone-800">{rule.traitId}</span>
                          <span className="font-mono text-stone-600 tabular-nums">
                            {rule.status} · {rule.score.toFixed(2)}/{rule.activationThreshold.toFixed(2)}
                          </span>
                        </li>
                      ))}
                  </ul>
                </div>
              )}

              {learningSnapshot.episodicMemory.episodes.length > 0 && (
                <div className="rounded-lg border border-stone-200 bg-white p-2">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-stone-500">
                    Recent evidence episodes
                  </p>
                  <ul className="mt-1 max-h-36 overflow-y-auto divide-y divide-stone-100 text-[10px]">
                    {learningSnapshot.episodicMemory.episodes.slice(-6).reverse().map((ep) => (
                      <li key={ep.id} className="py-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-stone-800">{ep.kind} · {ep.outcome}</span>
                          <span className="font-mono text-stone-500 tabular-nums">
                            t={ep.tick} · r={ep.reward >= 0 ? '+' : ''}{ep.reward.toFixed(2)}
                          </span>
                        </div>
                        <p className="text-stone-600">{ep.detail}</p>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </section>
      </section>
    </div>
  )
}
