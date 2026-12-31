import { memo } from 'react'
import type { AgentId } from '@traitverse/schema/index'
import { CharacterOrb } from './CharacterOrb'
import { WorldObjectIcon } from './WorldObjectIcon'
import type {
  AgentExpressiveState,
  RunProgressView,
  WorldObjectSummaryRow,
} from './spectatorModel'

export interface GameHudProps {
  readonly progress: RunProgressView
  readonly characters: readonly AgentExpressiveState[]
  readonly objects: readonly WorldObjectSummaryRow[]
  readonly selectedAgentId: AgentId | null
  readonly knowledgeMode: boolean
  readonly onSelectAgent: (agentId: AgentId) => void
}

export const GameHud = memo(function GameHud({
  progress,
  characters,
  objects,
  selectedAgentId,
  knowledgeMode,
  onSelectAgent,
}: GameHudProps) {
  const timePct = progress.timeProgressRatio === null ? null : Math.round(progress.timeProgressRatio * 100)
  const donePct = Math.round(progress.completionRatio * 100)

  return (
    <div className="tv-game-hud" aria-label="Game status overview">
      <div className="tv-game-hud__progress-row">
        <div className="tv-game-hud__progress-group">
          <div className="flex items-center justify-between gap-2 text-[11px] font-bold">
            <span>Course progress</span>
            <span className="font-mono tabular-nums text-teal-200">
              {progress.finishedCount}/{progress.totalAgents} finished
              {progress.dnfCount > 0 ? ` · ${progress.dnfCount} DNF` : ''}
            </span>
          </div>
          <div className="tv-progress-track" role="progressbar" aria-label="Agents finished" aria-valuemin={0} aria-valuemax={100} aria-valuenow={donePct}>
            <span className="tv-progress-fill tv-progress-fill--mint" style={{ width: `${donePct}%` }} />
          </div>
        </div>

        {timePct !== null && (
          <div className="tv-game-hud__progress-group tv-game-hud__progress-group--compact">
            <div className="flex items-center justify-between gap-2 text-[11px] font-bold">
              <span>Clock</span>
              <span className="font-mono tabular-nums text-amber-200">
                {progress.tick}/{progress.tickLimit}
              </span>
            </div>
            <div className="tv-progress-track" role="progressbar" aria-label="Tick limit progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={timePct}>
              <span className="tv-progress-fill tv-progress-fill--gold" style={{ width: `${timePct}%` }} />
            </div>
          </div>
        )}

        <div className="tv-game-hud__objectives" aria-label="Objectives crossed">
          <span className="text-[10px] uppercase tracking-wider text-teal-200">Objectives</span>
          <strong className="font-mono tabular-nums">
            {progress.objectivesCrossed}/{progress.totalObjectives}
          </strong>
        </div>
      </div>

      {objects.length > 0 && (
        <ul className="tv-object-strip" aria-label="World object states">
          {objects.map((row) => (
            <li key={row.kind} className="tv-object-chip">
              <WorldObjectIcon kind={row.kind} active={row.activeCount > 0} size={14} />
              <span className="font-bold">{row.label}</span>
              <span className="font-mono text-[10px] opacity-85 tabular-nums">
                {row.activeCount > 0 ? `${row.activeCount} ${row.activeLabel}` : ''}
                {row.activeCount > 0 && row.inactiveCount > 0 ? ' · ' : ''}
                {row.inactiveCount > 0 ? `${row.inactiveCount} ${row.inactiveLabel}` : ''}
              </span>
            </li>
          ))}
        </ul>
      )}

      {characters.length > 0 ? (
        <ul className="tv-roster-strip" aria-label="Live character status cards">
          {characters.map((character) => {
            const selected = character.agentId === selectedAgentId
            const energyPct = Math.round(character.energy * 100)
            const progPct = Math.round(character.progressRatio * 100)
            return (
              <li key={character.agentId}>
                <button
                  type="button"
                  aria-pressed={selected}
                  onClick={() => onSelectAgent(character.agentId)}
                  className="tv-roster-card"
                  data-selected={selected ? 'true' : 'false'}
                  data-mood={character.mood}
                >
                  <CharacterOrb
                    color={character.color}
                    name={character.name}
                    mood={character.mood}
                    size="sm"
                    energy={character.energy}
                    evolving={Boolean(character.evolution?.recent)}
                    selected={selected}
                  />
                  <span className="min-w-0 flex-1 text-left">
                    <span className="flex items-center justify-between gap-1.5">
                      <span className="truncate font-extrabold text-stone-900" title={character.name}>{character.name}</span>
                      <span className="shrink-0 font-mono text-[10px] font-bold tabular-nums text-stone-600">
                        {character.finishTick !== null ? `t=${character.finishTick}` : `${progPct}%`}
                      </span>
                    </span>
                    <span className="mt-0.5 flex items-center gap-1 truncate text-[10px] font-semibold text-teal-900">
                      {character.evolution?.recent && (
                        <span className="tv-evo-pill" title={`Trait evolved at tick ${character.evolution.tick}`}>
                          ✦ {character.evolution.traitName}
                        </span>
                      )}
                      {!character.evolution?.recent && (
                        <span className="truncate">{character.stateLabel}</span>
                      )}
                    </span>
                    <span className="sr-only">Energy {energyPct}%. Progress {progPct}% based on {character.progressSource}.</span>
                    <span className="mt-1 grid grid-cols-2 gap-1" aria-hidden="true">
                      <span className="arena-energy" title={`Energy ${energyPct}%`}>
                        <span
                          style={{
                            width: `${energyPct}%`,
                            backgroundColor: character.isLowEnergy ? '#d97706' : '#0f8978',
                          }}
                        />
                      </span>
                      <span className="arena-energy" title={`Progress ${progPct}% (${character.progressSource})`}>
                        <span style={{ width: `${progPct}%`, backgroundColor: '#6366f1' }} />
                      </span>
                    </span>
                  </span>
                </button>
              </li>
            )
          })}
        </ul>
      ) : (
        knowledgeMode && (
          <p className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-[11px] font-medium text-indigo-950">
            Select a character in Ranking to see their live perspective card.
          </p>
        )
      )}
    </div>
  )
})
