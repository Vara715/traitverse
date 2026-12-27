import { computeEffectiveDimensionsFromTraits } from '@traitverse/core/personality/index'
import type { AgentId, Configuration, Snapshot } from '@traitverse/schema/index'
import type { RunSummary } from '../arena/deriveViewModel'
import type { SimulationTelemetry } from '../worker/index'
import { characterName, decisionNote, dimensionDeltas, highlights, podium, readable, resourceSummary, traitName, traitTimeline } from './story'

interface StoryProps {
  readonly summary: RunSummary
  readonly telemetry: SimulationTelemetry | null
  readonly config: Configuration
  readonly snapshot: Snapshot | null
  readonly selected: AgentId | null
  readonly onSelect: (id: AgentId) => void
}

function percent(value: number) {
  return `${(value * 100).toFixed(1)}%`
}

export function RunStory({ summary, telemetry, config, snapshot, selected, onSelect }: StoryProps) {
  const places = podium(summary, telemetry, config)
  const leaders = places.filter(item => item.rank === 1)
  const moments = telemetry ? highlights(telemetry, config) : []
  const agentId = selected ?? summary.rows[0]?.agentId
  const learning = agentId ? telemetry?.learningByAgent[agentId] : null
  const agent = snapshot?.agents.find(item => item.id === agentId)
  const metric = telemetry?.rankings?.rankings.find(entry => entry.agentId === agentId)
  const decision = decisionNote(agent?.lastDecision ?? null, config)
  const activeLinks = telemetry?.socialSummary.relationships.filter(edge => edge.from === agentId && edge.interactionCount > 0) ?? []
  const gains = learning?.practice.capabilities.filter(capability => capability.cumulativeGain > 0) ?? []
  const timeline = telemetry ? traitTimeline(telemetry, config) : []
  const resources = agent
    ? resourceSummary(agent.energy, config, learning?.actionStats.aggregates ?? [])
    : null
  const dimShifts = (() => {
    if (!learning) return []
    const catalogIds = new Set(config.traits.map(t => t.id))
    const initial = learning.effectiveTraits
      .filter(t => catalogIds.has(t.traitId) && t.configuredIntensity > 0)
      .map(t => ({ traitId: t.traitId, intensity: t.configuredIntensity }))
    const final = learning.effectiveTraits
      .filter(t => catalogIds.has(t.traitId) && t.effectiveIntensity > 0)
      .map(t => ({ traitId: t.traitId, intensity: t.effectiveIntensity }))
    try {
      const before = computeEffectiveDimensionsFromTraits({ assignments: initial, catalog: config.traits }).values
      const after = computeEffectiveDimensionsFromTraits({ assignments: final, catalog: config.traits }).values
      return dimensionDeltas(before, after)
    } catch {
      return []
    }
  })()
  const mode = telemetry?.rankings?.mode
  const scene = leaders.length
    ? `${leaders.map(leader => leader.name).join(' + ')} ${leaders.length > 1 ? 'shared first place' : 'took first place'}${leaders[0]?.mark ? ' · ' + leaders[0].mark : ''}.`
    : summary.endReason === 'stopped' ? 'Play ended early. Here’s the last recorded state.'
      : config.runtime?.ruleset && !telemetry?.rankings?.ended ? 'Waiting for final standings.' : 'No first place was recorded.'
  const lastMoment = moments[0]

  return (
    <>
      <section className="story-podium" aria-label="Final podium">
        <h3 className="text-xs font-extrabold uppercase tracking-wider text-teal-200">
          {mode ? readable(mode) : 'Finish order'} · Run story
        </h3>
        <p className="mt-1 text-base font-bold">{scene}</p>
        {lastMoment && <p className="mt-1 text-teal-50">At tick {lastMoment.tick}, {lastMoment.text}</p>}
        {places.length > 0 && <ol className="mt-3 grid grid-cols-3 items-end gap-1.5">
          {places.map(place => <li key={place.id} data-rank={place.rank}>
            <span className="story-orb" aria-hidden="true" style={{ background: place.color }} />
            <b>{place.tied ? '=' : '#'}{place.rank} · {place.name}</b>
            <small>{place.mark}</small>
          </li>)}
        </ol>}
      </section>
      <section className="rounded-2xl border border-teal-900/15 bg-teal-50/60 p-3 leading-relaxed text-teal-950" aria-label="Character performance">
        <label className="flex flex-wrap items-center justify-between gap-2 font-bold">
          Character report
          <select className="max-w-full rounded-lg border border-teal-900/20 bg-white p-1.5" value={agentId ?? ''}
            onChange={event => {
              const row = summary.rows.find(item => item.agentId === event.target.value)
              if (row) onSelect(row.agentId)
            }}>
            {summary.rows.map(row => <option key={row.agentId} value={row.agentId}>{row.name}</option>)}
          </select>
        </label>
        {metric && <p className="mt-2">{metric.score} points · {percent(metric.progress)} progress · {metric.recoveryCount} recoveries</p>}
        {resources && (
          <p className="mt-2">
            Energy remaining · {resources.energyRemainingPct}% (spent {resources.energySpentPct}%)
            {resources.resourceAttempts > 0 && ` · Supplies: ${resources.resourceSuccesses}/${resources.resourceAttempts} succeeded`}
          </p>
        )}
        {decision && <p className="mt-2">{decision}</p>}
        {learning && <>
          <details className="mt-3 border-t border-teal-900/15 pt-2" open>
            <summary className="cursor-pointer font-bold">Traits and practice · start → finish</summary>
            <ul className="mt-1">
              {learning.effectiveTraits.map(t => <li key={t.traitId} className="flex flex-wrap justify-between gap-1">
                <span>{traitName(config, t.traitId)}</span>
                <span className="font-mono">{percent(t.configuredIntensity)} → {percent(t.effectiveIntensity)}</span>
              </li>)}
              {gains.map(g => <li key={g.capability} className="flex flex-wrap justify-between gap-1 font-semibold">
                <span>{readable(g.capability)}</span>
                <span className="font-mono">{percent(g.baseValue)} → {percent(g.effectiveValue)}</span>
              </li>)}
            </ul>
            {dimShifts.length > 0 && (
              <div className="mt-2 border-t border-teal-900/10 pt-1.5">
                <p className="font-bold">Dimension shifts (start → finish)</p>
                <ul className="mt-0.5">
                  {dimShifts.map(row => <li key={row.dimension} className="flex flex-wrap justify-between gap-1 font-mono text-[11px]">
                    <span className="font-sans">{readable(row.dimension)}</span>
                    <span>{row.before.toFixed(2)} → {row.after.toFixed(2)} ({row.delta > 0 ? '+' : ''}{row.delta.toFixed(2)})</span>
                  </li>)}
                </ul>
              </div>
            )}
            {!gains.length && <p>No recorded practice gains.</p>}
            {learning.emergence.provenance.map((item, index) => (
              <p className="mt-1" key={index}>Tick {item.tick} · {traitName(config, item.traitId)} {readable(item.transition)} → {percent(item.nextIntensity)}</p>
            ))}
          </details>
          <details className="mt-2 border-t border-teal-900/15 pt-2">
            <summary className="cursor-pointer font-bold">Strategy and relationships</summary>
            <p className="my-1">Retained experience · {learning.episodicMemory.count} of {learning.episodicMemory.totalRecorded} episodes</p>
            {learning.actionStats.aggregates.map(action => <p className="mb-1" key={action.actionId}>
              <b>{config.actions.find(a => a.id === action.actionId)?.name ?? readable(action.actionId)}</b> · {action.successCount} successes, {action.failureCount} failures across {action.totalCount} outcomes
            </p>)}
            {activeLinks.map(edge => <p key={edge.to}>
              Toward {characterName(config, edge.to)} · trust {edge.trust.toFixed(2)} · {edge.positiveCount} positive, {edge.negativeCount} negative interactions
            </p>)}
            {!activeLinks.length && <p>No social interactions on record.</p>}
          </details>
        </>}
      </section>
      {timeline.length > 0 && <details className="rounded-xl border border-teal-200 bg-teal-50/40 p-3">
        <summary className="cursor-pointer font-bold">Trait evolution timeline ({timeline.length})</summary>
        <ol className="mt-2 space-y-1">
          {timeline.map((item, index) => (
            <li key={index} className="flex flex-wrap justify-between gap-2 font-mono text-[11px]">
              <span className="font-sans">Tick {item.tick} · <b>{item.agentName}</b> · {item.traitName} {item.transition}</span>
              <span>{percent(item.nextIntensity)}</span>
            </li>
          ))}
        </ol>
      </details>}
      {moments.length > 0 && <details className="rounded-xl border border-stone-200 p-3">
        <summary className="cursor-pointer font-bold">Recent discoveries, setbacks and changes</summary>
        <ol className="mt-2 space-y-1">
          {moments.slice(0, 10).reverse().map((moment, index) => <li key={index}>Tick {moment.tick} · {moment.text}</li>)}
        </ol>
      </details>}
    </>
  )
}
