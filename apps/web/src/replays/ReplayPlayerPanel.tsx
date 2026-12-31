import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { formatSimTime } from '../app/courseCatalog'
import { deriveRunSummaryFromParts } from '../arena/deriveViewModel'
import { CasualResults } from '../results/CasualResults'
import { ChronicleView } from '../results/ChronicleView'
import { deriveChronicle } from '../results/chronicle'
import { SPEED_MULTIPLIERS } from '../worker/index'
import {
  DEFAULT_REPLAY_EVENT_FILTERS,
  filterReplayEvents,
  summarizeReplayEvents,
} from './events'
import type { ReplayPlayer } from './player'
import { registerReplaySeek } from './seekBridge'
import type { ReplayEventFilters } from './types'
import '../styles/results.css'

export interface ReplayPlayerPanelProps {
  readonly player: ReplayPlayer
  readonly onClose?: (() => void) | undefined
}

export function ReplayPlayerPanel({ player, onClose }: ReplayPlayerPanelProps) {
  const state = useSyncExternalStore(player.subscribe, player.getState, player.getState)
  const [filters, setFilters] = useState<ReplayEventFilters>(DEFAULT_REPLAY_EVENT_FILTERS)
  const [storyOpen, setStoryOpen] = useState(false)
  const recording = useMemo(() => player.getFullRecording(), [player])

  useEffect(() => registerReplaySeek(tick => player.seek(tick)), [player])

  const runSummary = useMemo(
    () => recording?.config
      ? deriveRunSummaryFromParts(state.runId, recording.throughTick, recording.finalSnapshot, recording.events, recording.config)
      : null,
    [recording, state.runId],
  )
  const chronicle = useMemo(
    () => recording
      ? deriveChronicle({ ...recording, telemetry: null, summary: runSummary, legacyReason: recording.eventsUnavailableReason })
      : null,
    [recording, runSummary],
  )

  const summary = useMemo(() => summarizeReplayEvents(state.events), [state.events])
  const filteredEvents = useMemo(
    () => filterReplayEvents(state.events, filters, state.config),
    [state.events, filters, state.config],
  )

  const modeBadge =
    state.mode === 'exact'
      ? { label: 'Exact replay', className: 'border-emerald-300 bg-emerald-50 text-emerald-900' }
      : state.mode === 'snapshot-only'
        ? { label: 'Snapshot-only fallback', className: 'border-amber-300 bg-amber-50 text-amber-900' }
        : { label: 'Unsupported', className: 'border-rose-300 bg-rose-50 text-rose-900' }

  return (
    <section
      aria-label="Replay playback"
      className="flex flex-col gap-4 rounded-2xl border border-stone-300 bg-white p-4 shadow-xs"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 pb-3">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-base font-semibold text-stone-900">
            {state.scenarioName ?? 'Replay viewer'}
          </h2>
          <span className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-semibold ${modeBadge.className}`}>
            {modeBadge.label}
          </span>
          <span className="rounded-md border border-stone-200 bg-stone-50 px-2 py-0.5 font-mono text-[11px] text-stone-600 tabular-nums">
            seed {state.seed ?? '—'} · engine {state.engineVersion ?? 'unknown'}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {recording && chronicle && (
            <button
              type="button"
              onClick={() => setStoryOpen(true)}
              className="rounded-lg border border-teal-800 bg-white px-2.5 py-1 text-xs font-bold text-teal-900 hover:bg-teal-50"
            >
              Run story
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-50"
            >
              Close
            </button>
          )}
        </div>
      </header>

      {state.mode === 'snapshot-only' && (
        <div role="status" className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
          <p className="font-semibold">Version mismatch — snapshot playback only</p>
          <p className="mt-0.5">{state.compatibility.reason}</p>
        </div>
      )}

      {state.error && (
        <div role="alert" className="rounded-xl border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-900">
          {state.error}
        </div>
      )}

      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-mono font-semibold text-stone-900 tabular-nums">
            Tick {state.tick} / {state.throughTick} ({formatSimTime(state.tick)})
          </span>
          <span className="font-mono text-[11px] text-stone-500 tabular-nums">
            Checkpoints verified: {state.verifiedCheckpointTicks.length} / {state.checkpointTicks.length}
            {state.invalidCheckpointTicks.length > 0
              ? ` · checksum mismatch at ${state.invalidCheckpointTicks.join(', ')}`
              : ''}
          </span>
        </div>

        <input
          type="range"
          aria-label="Seek replay tick"
          min={0}
          max={Math.max(0, state.throughTick)}
          step={1}
          value={state.tick}
          disabled={state.mode === 'unsupported' || state.throughTick === 0}
          onChange={event => player.seek(Number(event.target.value))}
          className="w-full accent-teal-800"
        />

        <div className="flex flex-wrap items-center gap-1.5" role="toolbar" aria-label="Replay controls">
          <button
            type="button"
            disabled={state.mode === 'unsupported'}
            onClick={() => player.jumpToStart()}
            className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium text-stone-800 hover:bg-stone-50 disabled:opacity-45"
          >
            Start
          </button>
          <button
            type="button"
            disabled={state.mode === 'unsupported'}
            onClick={() => player.stepBackward()}
            className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium text-stone-800 hover:bg-stone-50 disabled:opacity-45"
          >
            Step −1
          </button>
          <button
            type="button"
            disabled={state.mode === 'unsupported'}
            onClick={() => player.togglePlay()}
            className="rounded-lg border border-teal-800 bg-teal-800 px-3 py-1 text-xs font-semibold text-white hover:bg-teal-900 disabled:opacity-45"
          >
            {state.playing ? 'Pause' : 'Play'}
          </button>
          <button
            type="button"
            disabled={state.mode === 'unsupported'}
            onClick={() => player.stepForward()}
            className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium text-stone-800 hover:bg-stone-50 disabled:opacity-45"
          >
            Step +1
          </button>
          <button
            type="button"
            disabled={state.mode === 'unsupported'}
            onClick={() => player.jumpToEnd()}
            className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium text-stone-800 hover:bg-stone-50 disabled:opacity-45"
          >
            End
          </button>

          {state.mode === 'exact' && (
            <>
              <button
                type="button"
                onClick={() => player.jumpToPrevEvent()}
                className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-50"
              >
                Prev Event
              </button>
              <button
                type="button"
                onClick={() => player.jumpToNextEvent()}
                className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-50"
              >
                Next Event
              </button>
            </>
          )}

          <div className="ml-auto flex items-center gap-1 rounded-lg border border-stone-200 bg-stone-50 p-0.5" role="group" aria-label="Replay speed">
            {SPEED_MULTIPLIERS.map(multiplier => (
              <button
                key={multiplier}
                type="button"
                aria-pressed={state.speed === multiplier}
                disabled={state.mode === 'unsupported'}
                onClick={() => player.setSpeed(multiplier)}
                className={`rounded-md px-2 py-0.5 text-[11px] font-semibold tabular-nums ${
                  state.speed === multiplier
                    ? 'bg-teal-800 text-white'
                    : 'text-stone-700 hover:bg-stone-200/70'
                }`}
              >
                {multiplier}×
              </button>
            ))}
          </div>
        </div>

        {state.checkpointTicks.length > 0 && (
          <div className="flex flex-wrap items-center gap-1 text-[11px]">
            <span className="font-medium text-stone-500">Checkpoints:</span>
            {state.checkpointTicks.map(tick => (
              <button
                key={tick}
                type="button"
                onClick={() => player.jumpToCheckpoint(tick)}
                className={`rounded border px-1.5 py-0.5 font-mono tabular-nums ${
                  state.currentCheckpointTick === tick
                    ? 'border-teal-700 bg-teal-700 text-white'
                    : state.invalidCheckpointTicks.includes(tick)
                      ? 'border-rose-300 bg-rose-50 text-rose-800'
                      : 'border-stone-200 bg-stone-50 text-stone-700 hover:bg-stone-100'
                }`}
              >
                t={tick}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="flex flex-col gap-2 rounded-xl border border-stone-200 bg-stone-50 p-3 text-xs">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold text-stone-900">World snapshot</h3>
            {state.currentCheckpointChecksumValid === false && (
              <span className="font-semibold text-rose-700">Checksum invalid</span>
            )}
          </div>
          {state.snapshot ? (
            <>
              <p className="font-mono text-[11px] text-stone-600">
                status={state.snapshot.status} · objects={state.snapshot.objects.length} · agents={state.snapshot.agents.length}
              </p>
              <ul className="max-h-44 space-y-1 overflow-y-auto pr-1">
                {state.snapshot.agents.map(agent => (
                  <li key={agent.id} className="flex items-center justify-between rounded border border-stone-200 bg-white px-2 py-1 font-mono text-[11px] tabular-nums">
                    <span>{agent.id}</span>
                    <span>
                      ({agent.position.x.toFixed(1)}, {agent.position.y.toFixed(1)}) · {agent.result.status}
                      {agent.result.status === 'finished' ? ` @${agent.result.finishTick}` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="text-stone-500">No readable snapshot available.</p>
          )}
        </div>

        <div className="flex flex-col gap-2 rounded-xl border border-stone-200 bg-stone-50 p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold text-stone-900">Events ({filteredEvents.length} / {summary.total})</h3>
            {state.mode === 'exact' && (
              <div className="flex flex-wrap gap-1" role="group" aria-label="Replay event filters">
                <button
                  type="button"
                  aria-pressed={filters.showLifecycle}
                  onClick={() => setFilters({ ...filters, showLifecycle: !filters.showLifecycle })}
                  className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                    filters.showLifecycle ? 'border-stone-800 bg-stone-800 text-white' : 'border-stone-300 bg-white text-stone-700'
                  }`}
                >
                  Lifecycle
                </button>
                <button
                  type="button"
                  aria-pressed={filters.showCommands}
                  onClick={() => setFilters({ ...filters, showCommands: !filters.showCommands })}
                  className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                    filters.showCommands ? 'border-stone-800 bg-stone-800 text-white' : 'border-stone-300 bg-white text-stone-700'
                  }`}
                >
                  Live Edits
                </button>
                <button
                  type="button"
                  aria-pressed={filters.showDecisions}
                  onClick={() => setFilters({ ...filters, showDecisions: !filters.showDecisions })}
                  className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                    filters.showDecisions ? 'border-stone-800 bg-stone-800 text-white' : 'border-stone-300 bg-white text-stone-700'
                  }`}
                >
                  Decisions
                </button>
              </div>
            )}
          </div>

          {state.eventsUnavailableReason ? (
            <p className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-[11px] text-amber-900">
              {state.eventsUnavailableReason}
            </p>
          ) : (
            <>
              <input
                type="search"
                value={filters.query}
                onChange={event => setFilters({ ...filters, query: event.target.value })}
                placeholder="Filter events…"
                aria-label="Filter replay events"
                className="rounded-md border border-stone-300 bg-white px-2 py-1 text-[11px]"
              />
              <div role="log" aria-label="Replay event history" className="flex max-h-44 flex-col gap-1 overflow-y-auto pr-1">
                {filteredEvents.length === 0 ? (
                  <p className="text-stone-500">No matching events through tick {state.tick}.</p>
                ) : (
                  filteredEvents.map(item => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => player.seek(item.tick)}
                      className="rounded border border-stone-200 bg-white px-2 py-1 text-left hover:border-teal-600"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-stone-900">{item.title}</span>
                        <span className="font-mono text-[10px] text-stone-500 tabular-nums">t={item.tick}</span>
                      </div>
                      <p className="text-[10px] text-stone-600">{item.detail}</p>
                    </button>
                  ))
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {recording && chronicle && (
        <details className="rounded-xl border border-stone-200 bg-stone-50 p-3 text-xs" open>
          <summary className="cursor-pointer font-semibold text-stone-900">Chronological run story</summary>
          <div className="mt-2">
            <ChronicleView
              chronicle={chronicle}
              onSeek={tick => player.seek(tick)}
              seekable={state.mode !== 'unsupported'}
              compact
            />
          </div>
        </details>
      )}

      {storyOpen && recording && chronicle && (
        <CasualResults
          chronicle={chronicle}
          summary={runSummary}
          telemetry={null}
          config={recording.config}
          scenarioName={state.scenarioName}
          onClose={() => setStoryOpen(false)}
          onSeek={tick => player.seek(tick)}
          seekable={state.mode !== 'unsupported'}
        />
      )}
    </section>
  )
}
