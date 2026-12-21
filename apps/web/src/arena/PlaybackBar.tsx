import { SPEED_MULTIPLIERS } from '../worker/index'
import type { SpeedMultiplier } from '../worker/index'
import type { LagState, SimulationStatus } from '../simulation-client/index'
import { formatSimTime, formatTickProgress } from '../app/courseCatalog'
import type { PlaybackAvailability } from './deriveViewModel'

export interface PlaybackBarProps {
  readonly status: SimulationStatus
  readonly isIncompleteRun: boolean
  readonly tick: number
  readonly tickLimit: number | null
  readonly paused: boolean
  readonly speed: SpeedMultiplier
  readonly lag: LagState
  readonly availability: PlaybackAvailability
  readonly busy: boolean
  readonly onPause: () => void
  readonly onResume: () => void
  readonly onStep: () => void
  readonly onStop: () => void
  readonly onRequestRestart: () => void
  readonly onSpeedChange: (speed: SpeedMultiplier) => void
}

function statusMeta(
  status: SimulationStatus,
  isIncompleteRun: boolean,
): { readonly label: string; readonly className: string } {
  if (status === 'ended') {
    return isIncompleteRun
      ? { label: 'Incomplete', className: 'border-amber-300 bg-amber-50 text-amber-900' }
      : { label: 'Completed', className: 'border-emerald-300 bg-emerald-50 text-emerald-900' }
  }
  switch (status) {
    case 'running':
      return { label: 'Running', className: 'border-teal-300 bg-teal-50 text-teal-900' }
    case 'paused':
      return { label: 'Paused', className: 'border-stone-300 bg-stone-100 text-stone-800' }
    case 'starting':
      return { label: 'Starting', className: 'border-sky-300 bg-sky-50 text-sky-900' }
    case 'error':
      return { label: 'Error', className: 'border-rose-300 bg-rose-50 text-rose-900' }
    case 'disposed':
      return { label: 'Disposed', className: 'border-stone-300 bg-stone-100 text-stone-500' }
    default:
      return { label: 'Idle', className: 'border-stone-300 bg-stone-100 text-stone-700' }
  }
}

export function PlaybackBar({
  status,
  isIncompleteRun,
  tick,
  tickLimit,
  paused,
  speed,
  lag,
  availability,
  busy,
  onPause,
  onResume,
  onStep,
  onStop,
  onRequestRestart,
  onSpeedChange,
}: PlaybackBarProps) {
  const badge = statusMeta(status, isIncompleteRun)

  return (
    <section
      aria-label="Simulation playback controls"
      className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-stone-300 bg-white px-4 py-3 shadow-xs"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span
          className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-semibold ${badge.className}`}
        >
          {badge.label}
        </span>

        <div className="flex items-center gap-3 rounded-lg border border-stone-200 bg-stone-50 px-3 py-1.5 text-xs">
          <div>
            <span className="sr-only">Simulated time</span>
            <span className="font-medium text-stone-500">Time </span>
            <span className="font-mono font-semibold text-stone-900 tabular-nums">
              {formatSimTime(tick)}
            </span>
          </div>
          <span aria-hidden="true" className="text-stone-300">|</span>
          <div>
            <span className="font-medium text-stone-500">Tick </span>
            <span className="font-mono font-semibold text-stone-900 tabular-nums">
              {formatTickProgress(tick, tickLimit)}
            </span>
          </div>
        </div>

        {(lag.isLagging || lag.totalDroppedTicks > 0) && (
          <span
            role="status"
            className="inline-flex items-center rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-900 tabular-nums"
            title={lag.lastMessage ?? 'Scheduler is behind target tick cadence'}
          >
            Lag · {lag.behindMs}ms behind
            {lag.totalDroppedTicks > 0 ? ` · ${lag.totalDroppedTicks} dropped` : ''}
          </span>
        )}
      </div>

      <div
        role="toolbar"
        aria-label="Playback actions"
        className="flex flex-wrap items-center gap-2"
      >
        {paused ? (
          <button
            type="button"
            disabled={!availability.canResume || busy}
            onClick={onResume}
            className="rounded-lg border border-teal-800 bg-teal-800 px-3.5 py-1.5 text-sm font-semibold text-white transition hover:bg-teal-900 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
          >
            Resume
          </button>
        ) : (
          <button
            type="button"
            disabled={!availability.canPause || busy}
            onClick={onPause}
            className="rounded-lg border border-stone-800 bg-stone-800 px-3.5 py-1.5 text-sm font-semibold text-white transition hover:bg-stone-900 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-stone-700"
          >
            Pause
          </button>
        )}

        <button
          type="button"
          disabled={!availability.canStep || busy}
          onClick={onStep}
          title={availability.stepDisabledReason ?? 'Advance exactly one simulation tick (1/30 s)'}
          className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm font-medium text-stone-800 transition hover:bg-stone-50 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
        >
          Step +1
        </button>

        <button
          type="button"
          disabled={!availability.canStop || busy}
          onClick={onStop}
          title={availability.stopDisabledReason ?? 'Send authoritative stop command (unfinished agents become DNF)'}
          className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-sm font-medium text-amber-900 transition hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-700"
        >
          Stop Run
        </button>

        <button
          type="button"
          disabled={!availability.canReset || busy}
          onClick={onRequestRestart}
          className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-sm font-medium text-stone-800 transition hover:bg-stone-50 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
        >
          Restart
        </button>

        <div className="ml-1 flex items-center gap-1 rounded-lg border border-stone-200 bg-stone-50 p-0.5" role="group" aria-label="Simulation speed">
          <span className="px-1.5 text-[11px] font-medium text-stone-500">Speed</span>
          {SPEED_MULTIPLIERS.map((multiplier) => {
            const active = speed === multiplier
            return (
              <button
                key={multiplier}
                type="button"
                aria-pressed={active}
                disabled={!availability.hasRun || busy}
                onClick={() => onSpeedChange(multiplier)}
                className={`rounded-md px-2 py-1 text-xs font-semibold tabular-nums transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 disabled:cursor-not-allowed disabled:opacity-45 ${
                  active
                    ? 'bg-teal-800 text-white'
                    : 'text-stone-700 hover:bg-stone-200/70'
                }`}
              >
                {multiplier}×
              </button>
            )
          })}
        </div>
      </div>
    </section>
  )
}
