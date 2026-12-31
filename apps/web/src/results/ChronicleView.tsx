import { useSyncExternalStore } from 'react'
import type { Chronicle, ChronicleClaim, StateFact, StateFactCategory } from './chronicle'
import { storyCategoryLabel } from './chronicle'
import { hasReplaySeekListener, requestReplaySeek, subscribeReplaySeek } from '../replays/seekBridge'

export interface ChronicleViewProps {
  readonly chronicle: Chronicle
  readonly onSeek?: ((tick: number) => boolean | void) | undefined
  readonly seekable?: boolean | undefined
  readonly compact?: boolean | undefined
  readonly title?: string | undefined
  readonly idPrefix?: string | undefined
}

const FACT_GROUP_LABELS: Readonly<Record<StateFactCategory, string>> = {
  'initial-configuration': 'Starting configuration',
  'temporary-state': 'Temporary state (volatile, not learned)',
  'learned-preference': 'Learned preferences, strategies & relationships',
  capability: 'Practiced capabilities',
  'emergent-trait': 'Emergent traits',
}

const FACT_GROUP_ORDER: readonly StateFactCategory[] = [
  'initial-configuration',
  'temporary-state',
  'learned-preference',
  'capability',
  'emergent-trait',
]

const SOURCE_KIND_LABELS: Readonly<Record<ChronicleClaim['sources'][number]['kind'], string>> = {
  event: 'Event',
  feature: 'Feature',
  snapshot: 'Snapshot',
  telemetry: 'Telemetry',
  config: 'Setup',
}

function seekLabel(tick: number): string {
  return `Watch t=${tick}`
}

function renderClaim(claim: ChronicleClaim, canSeek: boolean, onSeek: ChronicleViewProps['onSeek']) {
  const handleSeek = () => {
    if (!canSeek) return
    if (onSeek) onSeek(claim.seekTick)
    else requestReplaySeek(claim.seekTick)
  }
  return (
    <li key={claim.id} className="tv-claim" data-category={claim.category} data-certainty={claim.certainty}>
      <div className="tv-claim-top">
        <span className="tv-claim-tick">t={claim.seekTick}</span>
        <span className="tv-tag tv-tag-category">{storyCategoryLabel(claim.category)}</span>
        <span className={`tv-tag tv-tag-${claim.certainty}`}>
          {claim.certainty === 'observed' ? 'Observed' : 'Association'}
        </span>
        <button
          type="button"
          onClick={handleSeek}
          disabled={!canSeek}
          className="tv-claim-seek"
          aria-label={`${seekLabel(claim.seekTick)} for ${claim.title}`}
          title={canSeek ? 'Jump replay to this recorded moment' : 'Open a replay to seek to this moment'}
        >
          {seekLabel(claim.seekTick)}
        </button>
      </div>
      <h4>{claim.title}</h4>
      <p className="tv-claim-detail">{claim.detail}</p>
      {claim.certainty === 'associated' && (
        <p className="tv-claim-interpretation">{claim.interpretation}</p>
      )}
      <details className="tv-evidence">
        <summary>Evidence ({claim.sources.length})</summary>
        <ul>
          {claim.sources.map(source => (
            <li key={source.ref}>
              <span className="tv-evidence-kind">{SOURCE_KIND_LABELS[source.kind]}</span>{' '}
              <code>{source.ref}</code>
              {source.tick !== null && <span className="tv-evidence-tick"> · t={source.tick}</span>}
            </li>
          ))}
        </ul>
      </details>
    </li>
  )
}

function renderFact(fact: StateFact) {
  return (
    <li key={fact.id} className="tv-fact">
      <div className="tv-fact-head">
        <strong>{fact.label}</strong>
        <span className="tv-fact-value">{fact.value}</span>
      </div>
      <details className="tv-evidence">
        <summary>Evidence ({fact.sources.length})</summary>
        <ul>
          {fact.sources.map(source => (
            <li key={source.ref}>
              <span className="tv-evidence-kind">{SOURCE_KIND_LABELS[source.kind]}</span>{' '}
              <code>{source.ref}</code>
            </li>
          ))}
        </ul>
      </details>
    </li>
  )
}

export function ChronicleView({
  chronicle,
  onSeek,
  seekable = true,
  compact = false,
  title = 'Chronological run story',
  idPrefix = 'tv-chronicle',
}: ChronicleViewProps) {
  const hasBridge = useSyncExternalStore(subscribeReplaySeek, hasReplaySeekListener, hasReplaySeekListener)
  const canSeek = seekable && (onSeek !== undefined || hasBridge)
  const highlights = compact ? chronicle.highlights.slice(0, 8) : chronicle.highlights
  const claims = compact ? highlights : chronicle.claims
  const setupFacts = chronicle.stateFacts.filter(fact => fact.category === 'initial-configuration')
  const finishFacts = chronicle.stateFacts.filter(fact => fact.category !== 'initial-configuration')

  return (
    <div className={`tv-chronicle${compact ? ' tv-chronicle-compact' : ''}`} aria-label={title}>
      <section id={`${idPrefix}-setup`} className="tv-chronicle-card">
        <h3 className="tv-chronicle-title">{title}</h3>
        <p className="tv-coverage">
          {chronicle.coverage.eventCount} event(s) · {chronicle.coverage.featureCount} feature(s) ·{' '}
          {chronicle.coverage.hasTelemetry ? 'telemetry included' : 'no telemetry'} ·{' '}
          {chronicle.coverage.hasInitialSnapshot ? 'start snapshot' : 'no start snapshot'} ·{' '}
          {chronicle.coverage.hasFinalSnapshot ? 'final snapshot' : 'no final snapshot'}
          {chronicle.coverage.fromTick !== null && chronicle.coverage.throughTick !== null
            ? ` · ticks ${chronicle.coverage.fromTick}–${chronicle.coverage.throughTick}`
            : ''}
        </p>
        <div className="tv-legend" aria-label="Certainty legend">
          {chronicle.legend.map(item => (
            <span key={item.certainty} className="tv-legend-item">
              <span className={`tv-tag tv-tag-${item.certainty}`}>
                {item.certainty === 'observed' ? 'Observed' : 'Association'}
              </span>{' '}
              {item.certainty === 'observed' ? 'directly recorded' : 'time order only; not proven cause'}
            </span>
          ))}
          {chronicle.coverage.isLegacy && <span className="tv-tag tv-tag-legacy">Legacy V1 record</span>}
          {chronicle.coverage.isIncomplete && <span className="tv-tag tv-tag-incomplete">Incomplete run</span>}
        </div>
        {chronicle.limitations.length > 0 && (
          <ul className="tv-limitations" role="status">
            {chronicle.limitations.map(limitation => <li key={limitation}>{limitation}</li>)}
          </ul>
        )}
        {setupFacts.length > 0 && (
          <details className="tv-state-group" open={!compact}>
            <summary>Starting configuration ({setupFacts.length})</summary>
            <ul className="tv-fact-list">{setupFacts.map(renderFact)}</ul>
          </details>
        )}
      </section>

      <section id={`${idPrefix}-highlights`} className="tv-chronicle-card">
        <div className="tv-section-head">
          <h3>{compact ? 'Key chronological moments' : 'Chronological highlights'}</h3>
          <span className="tv-section-count">{claims.length} of {chronicle.claims.length} claims</span>
        </div>
        {claims.length === 0 ? (
          <p className="tv-empty">No recorded story claims are available for this run.</p>
        ) : (
          <ol className="tv-timeline">{claims.map(claim => renderClaim(claim, canSeek, onSeek))}</ol>
        )}
      </section>

      {!compact && finishFacts.length > 0 && (
        <section id={`${idPrefix}-state`} className="tv-chronicle-card">
          <h3>Recorded state at the finish</h3>
          <p className="tv-coverage">Separate from momentary events: starting setup, volatile temporary state, learned preferences, practiced capabilities and emergent traits.</p>
          {FACT_GROUP_ORDER.filter(group => group !== 'initial-configuration').map(group => {
            const facts = finishFacts.filter(fact => fact.category === group)
            if (facts.length === 0) return null
            return (
              <details key={group} className="tv-state-group" open={group === 'temporary-state' || group === 'emergent-trait'}>
                <summary>{FACT_GROUP_LABELS[group]} ({facts.length})</summary>
                <ul className="tv-fact-list">{facts.map(renderFact)}</ul>
              </details>
            )
          })}
        </section>
      )}
    </div>
  )
}
