import { memo, useMemo } from 'react'
import type { AgentId, Configuration } from '@traitverse/schema/index'
import type { SimulationTelemetry } from '../worker/telemetry'
import { highlights, podium, readable } from '../results/story'
import { CharacterOrb } from './CharacterOrb'
import type { RunSummary } from './deriveViewModel'

export interface VictoryOverlayProps {
  readonly summary: RunSummary
  readonly telemetry: SimulationTelemetry | null
  readonly config: Configuration
  readonly reducedMotion: boolean
  readonly onSelectAgent: (agentId: AgentId) => void
  readonly onSwitchToAnalysis: () => void
  readonly onSaveReplay: () => void
  readonly onRestart: () => void
  readonly onRematch?: (() => void) | undefined
  readonly onDismiss: () => void
}

const CONFETTI_PIECES = [
  { left: '8%', delay: '0s', color: '#ffc750' },
  { left: '19%', delay: '0.2s', color: '#7af6cb' },
  { left: '31%', delay: '0.45s', color: '#ff9671' },
  { left: '44%', delay: '0.1s', color: '#a8f5da' },
  { left: '57%', delay: '0.35s', color: '#ffc750' },
  { left: '71%', delay: '0.18s', color: '#7af6cb' },
  { left: '83%', delay: '0.42s', color: '#ffd97d' },
  { left: '92%', delay: '0.28s', color: '#a8f5da' },
] as const

export const VictoryOverlay = memo(function VictoryOverlay({
  summary,
  telemetry,
  config,
  reducedMotion,
  onSelectAgent,
  onSwitchToAnalysis,
  onSaveReplay,
  onRestart,
  onRematch,
  onDismiss,
}: VictoryOverlayProps) {
  const places = useMemo(() => podium(summary, telemetry, config), [summary, telemetry, config])
  const moments = useMemo(
    () => (telemetry ? highlights(telemetry, config).slice(0, 3) : []),
    [telemetry, config],
  )
  const leaders = places.filter((p) => p.rank === 1)
  const isSweepComplete = summary.ended && !summary.isIncomplete && leaders.length > 0

  const headline = isSweepComplete
    ? leaders.length > 1
      ? `Tie for 1st: ${leaders.map((l) => l.name).join(' & ')}`
      : `${leaders[0]!.name} wins!`
    : summary.endReason === 'stopped'
      ? 'Run stopped early'
      : summary.isIncomplete
        ? 'Incomplete finish'
        : 'Run complete'

  const subline =
    summary.terminalTick !== null
      ? `${summary.finishedCount}/${summary.totalAgents} finished${summary.dnfCount > 0 ? ` · ${summary.dnfCount} DNF` : ''} · Tick ${summary.terminalTick} (${summary.terminalTime ?? ''})`
      : `${summary.finishedCount}/${summary.totalAgents} finished`

  // Arrange podium visually as 2nd | 1st | 3rd for game-show presentation.
  const orderedPlaces = useMemo(() => {
    if (places.length <= 1) return places
    const first = places.filter((p) => p.rank === 1)
    const second = places.filter((p) => p.rank === 2)
    const third = places.filter((p) => p.rank === 3)
    return [...second, ...first, ...third]
  }, [places])

  const modeLabel = telemetry?.rankings?.mode ? readable(telemetry.rankings.mode) : 'Course finish'

  return (
    <section
      className="tv-victory"
      data-motion={reducedMotion ? 'reduced' : 'full'}
      data-complete={isSweepComplete ? 'true' : 'false'}
      role="status"
      aria-live="polite"
      aria-label="Run outcome presentation"
    >
      {isSweepComplete && !reducedMotion && (
        <div className="tv-confetti" aria-hidden="true">
          {CONFETTI_PIECES.map((piece, idx) => (
            <span
              key={idx}
              style={{
                left: piece.left,
                animationDelay: piece.delay,
                backgroundColor: piece.color,
              }}
            />
          ))}
        </div>
      )}

      <div className="tv-victory__header">
        <div>
          <p className="tv-victory__eyebrow">
            {isSweepComplete ? `🏆 ${modeLabel}` : `● ${modeLabel}`}
          </p>
          <h2 className="tv-victory__title">{headline}</h2>
          <p className="tv-victory__meta">{subline}</p>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          className="rounded-lg border border-white/25 bg-white/10 px-2.5 py-1 text-xs font-semibold text-white hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-300"
        >
          Hide banner
        </button>
      </div>

      {orderedPlaces.length > 0 && (
        <ol className="tv-victory__podium" aria-label="Victory podium">
          {orderedPlaces.map((place) => {
            const isAgent = place.id.startsWith('agent:')
            return (
              <li key={place.id} data-rank={place.rank ?? 3}>
                <CharacterOrb
                  color={place.color}
                  name={place.name}
                  mood={place.rank === 1 ? 'victory' : 'happy'}
                  size={place.rank === 1 ? 'lg' : 'md'}
                />
                {isAgent ? (
                  <button
                    type="button"
                    onClick={() => onSelectAgent(place.id as AgentId)}
                    className="mt-1 font-extrabold text-[#123d39] underline decoration-current/30 underline-offset-2 hover:decoration-current"
                  >
                    {place.tied ? `=${place.rank}` : `#${place.rank}`} · {place.name}
                  </button>
                ) : (
                  <strong className="mt-1 text-[#123d39]">
                    {place.tied ? `=${place.rank}` : `#${place.rank}`} · {place.name}
                  </strong>
                )}
                <span className="text-[11px] font-medium text-[#245952]">{place.mark ?? ''}</span>
              </li>
            )
          })}
        </ol>
      )}

      {moments.length > 0 && (
        <ul className="tv-victory__moments" aria-label="Run highlights">
          {moments.map((moment, idx) => (
            <li key={idx}>
              <span className="font-mono text-[10px] text-teal-200 tabular-nums">t={moment.tick}</span>{' '}
              <span>{moment.text}</span>
            </li>
          ))}
        </ul>
      )}

      <div className="tv-victory__actions">
        <button type="button" onClick={onRestart} className="tv-victory__cta">
          Run Again
        </button>
        {onRematch && (
          <button type="button" onClick={onRematch} className="tv-victory__btn">
            Rematch (new seed)
          </button>
        )}
        <button type="button" onClick={onSwitchToAnalysis} className="tv-victory__btn">
          Open Analysis View
        </button>
        <button type="button" onClick={onSaveReplay} className="tv-victory__btn">
          Save to Library
        </button>
      </div>
    </section>
  )
})
