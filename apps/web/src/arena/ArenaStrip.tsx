import { memo, useMemo } from 'react'
import type { AgentId, Configuration, Snapshot } from '@traitverse/schema/index'
import type { SimulationTelemetry } from '../worker/index'
import { characterName, highlights, readable } from '../results/story'

interface StripProps {
  readonly config: Configuration
  readonly telemetry: SimulationTelemetry | null
  readonly selected: AgentId | null
  readonly snapshot: Snapshot | null
  readonly knowledge: boolean
}

export const ArenaStrip = memo(function ArenaStrip({ config, telemetry, selected, snapshot, knowledge }: StripProps) {
  const allHighlights = useMemo(() => {
    if (!telemetry || knowledge) return []
    return highlights(telemetry, config)
  }, [telemetry, config, knowledge])
  const recentItems = useMemo(() => {
    if (!snapshot || allHighlights.length === 0) return []
    return allHighlights
      .filter(item => snapshot.tick - item.tick <= 150 && snapshot.tick >= item.tick)
      .slice(0, 2)
  }, [allHighlights, snapshot])
  const agent = selected ? snapshot?.agents.find(entry => entry.id === selected) : null
  const planning = selected ? telemetry?.planningByAgent[selected] : null
  const action = agent?.lastDecision?.selected
  const objective = config.scenario.objectives.find(item => item.id === planning?.goalId)
  const goal = objective?.name ?? (planning?.goalId ? readable(planning.goalId) : null)
  const actionName = action ? config.actions.find(item => item.id === action)?.name ?? readable(action) : null
  return (
    <div className="arena-strip">
      {agent ? <>
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <b>{characterName(config, agent.id)}</b>
          {agent.result.status === 'active' ? actionName ?? 'Awaiting a decision' : agent.result.status}
          {goal && agent.result.status === 'active' && <span>→ {goal}</span>}
        </span>
        <span className="flex items-center gap-2">
          <span className="arena-energy" aria-hidden="true"><span style={{ width: `${agent.energy * 100}%` }} /></span>
          {Math.round(agent.energy * 100)}% energy
        </span>
      </> : <span>{knowledge ? 'Select a character to see their observations.' : config.scenario.objectives.map(item => item.name).join(' · ')}</span>}
      {recentItems.length > 0 && (
        <span className="arena-news" role="status" aria-live="polite">
          {recentItems.map(item => `T${item.tick} · ${item.text}`).join('  |  ')}
        </span>
      )}
    </div>
  )
})
