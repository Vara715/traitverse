import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { Configuration } from '@traitverse/schema/index'
import type { RunSummary } from '../arena/deriveViewModel'
import type { SimulationTelemetry } from '../worker/index'
import type { Chronicle } from './chronicle'
import { readable, podium } from './story'
import { ChronicleView } from './ChronicleView'
import '../styles/results.css'

export interface CasualResultsProps {
  readonly chronicle: Chronicle
  readonly summary: RunSummary | null
  readonly telemetry: SimulationTelemetry | null
  readonly config: Configuration | null
  readonly scenarioName?: string | null | undefined
  readonly onClose: () => void
  readonly onSeek?: ((tick: number) => boolean | void) | undefined
  readonly seekable?: boolean | undefined
  readonly children?: ReactNode | undefined
}

type StoryTab = 'story' | 'report'

const ACTS = [
  { label: 'Opening', suffix: 'setup' },
  { label: 'Turning points', suffix: 'highlights' },
  { label: 'State at the finish', suffix: 'state' },
] as const

export function CasualResults({
  chronicle,
  summary,
  telemetry,
  config,
  scenarioName,
  onClose,
  onSeek,
  seekable,
  children,
}: CasualResultsProps) {
  const [tab, setTab] = useState<StoryTab>('story')
  const [act, setAct] = useState<string>('setup')
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const closeRef = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    closeRef.current?.focus()
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleKey)
    return () => window.removeEventListener('keydown', handleKey)
  }, [onClose])

  const places = config && summary && summary.ended && !summary.isIncomplete && summary.endReason !== 'stopped'
    ? podium(summary, telemetry, config)
    : []
  const leaders = places.filter(place => place.rank === 1)
  const scene = !summary
    ? 'No final standings were recorded for this run.'
    : !summary.ended
      ? 'Run in progress — this story covers the recorded moments so far; no final standings are inferred.'
      : summary.isIncomplete
        ? (summary.incompleteHeadline ?? 'The run ended before every agent finished; no winner is inferred.')
        : leaders.length > 0
          ? `${leaders.map(leader => leader.name).join(' + ')} ${leaders.length > 1 ? 'shared first place' : 'took first place'}${leaders[0]?.mark ? ` · ${leaders[0].mark}` : ''}.`
          : summary.endReason === 'stopped'
            ? 'Play ended early. Here is the last recorded state.'
            : 'No first place was recorded from the available results.'

  const goToAct = (suffix: string) => {
    setTab('story')
    setAct(suffix)
    const target = scrollRef.current?.querySelector(`#tv-story-${suffix}`)
    target?.scrollIntoView?.({ block: 'start' })
  }

  return (
    <div className="tv-story-overlay" role="dialog" aria-modal="true" aria-label="Full-screen run story">
      <div className="tv-story-shell" ref={scrollRef}>
        <header className="tv-story-header">
          <div>
            <p className="tv-story-eyebrow">Run story · evidence-backed chronology</p>
            <h2>{config?.scenario.name ?? scenarioName ?? 'Recorded run'}</h2>
            <p className="tv-story-scene">{scene}</p>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            className="tv-story-close"
            aria-label="Close full-screen story"
          >
            Close ✕
          </button>
        </header>

        {children !== undefined && (
          <div className="tv-story-tabs" role="tablist" aria-label="Results views">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'story'}
              className={tab === 'story' ? 'tv-story-tab is-active' : 'tv-story-tab'}
              onClick={() => setTab('story')}
            >
              Story
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'report'}
              className={tab === 'report' ? 'tv-story-tab is-active' : 'tv-story-tab'}
              onClick={() => setTab('report')}
            >
              Detailed experiment report
            </button>
          </div>
        )}

        {tab === 'story' ? (
          <div role="tabpanel" className="tv-story-content">
            <nav className="tv-story-acts" aria-label="Story acts">
              {ACTS.map(item => (
                <button
                  key={item.suffix}
                  type="button"
                  onClick={() => goToAct(item.suffix)}
                  aria-current={act === item.suffix ? 'step' : undefined}
                  className={act === item.suffix ? 'tv-story-act is-active' : 'tv-story-act'}
                >
                  {item.label}
                </button>
              ))}
            </nav>

            {places.length > 0 && (
              <section className="tv-story-podium" aria-label="Recorded finish order">
                <h3>{telemetry?.rankings ? readable(telemetry.rankings.mode) : 'Finish order'}</h3>
                <ol>
                  {places.map(place => (
                    <li key={place.id} data-rank={place.rank}>
                      <span className="tv-story-orb" aria-hidden="true" style={{ background: place.color }} />
                      <strong>{place.tied ? '=' : '#'}{place.rank} · {place.name}</strong>
                      <span>{place.mark}</span>
                    </li>
                  ))}
                </ol>
              </section>
            )}

            <ChronicleView
              chronicle={chronicle}
              onSeek={onSeek}
              seekable={seekable}
              idPrefix="tv-story"
              title="What the record shows"
            />
          </div>
        ) : (
          <div role="tabpanel" className="tv-story-content tv-story-report">
            {children}
          </div>
        )}
      </div>
    </div>
  )
}
