import type { Configuration } from '@traitverse/schema/index'
import { formatSimTime } from '../app/courseCatalog'
import { formatSubjectLabel } from './deriveViewModel'
import type { SelectedAgentView } from './deriveViewModel'

export interface AgentInspectorProps {
  readonly agent: SelectedAgentView | null
  readonly config: Configuration
  readonly actionNames: ReadonlyMap<string, string>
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

export function AgentInspector({
  agent,
  config,
  actionNames,
  onClearSelection,
  onCenterOnAgent,
}: AgentInspectorProps) {
  if (!agent) {
    return (
      <div className="rounded-xl border border-dashed border-stone-300 bg-stone-50 p-5 text-sm text-stone-600">
        <p className="font-semibold text-stone-800">No agent selected</p>
        <p className="mt-1 text-xs leading-relaxed text-stone-500">
          Click any named circle in the arena or select a row in the Ranking tab to inspect authoritative position, energy, template traits, and the latest recorded decision.
        </p>
      </div>
    )
  }

  const decision = agent.lastDecision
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

  return (
    <div className="flex flex-col gap-4 text-xs">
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
                <p className="text-[11px] font-semibold uppercase tracking-wide text-stone-500">
                  Feasible alternatives
                </p>
                {feasibleAlts.map((alt) => {
                  const isChosen = alt.actionId === decision.selected
                  const factorEntries = new Map<string, number>(Object.entries(alt.factors))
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
                        ({obs.position.x.toFixed(1)}, {obs.position.y.toFixed(1)}) · t={obs.tick} · {obs.source.type}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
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
    </div>
  )
}
