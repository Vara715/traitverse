import { useRef, useSyncExternalStore } from 'react'
import type { ChangeEvent } from 'react'
import { formatSimTime } from '../app/courseCatalog'
import type { ReplayLibraryItem, ReplayPlayer } from '../replays/index'
import { SPEED_MULTIPLIERS } from '../worker/index'

export interface ReplayCaptureControlsProps {
  readonly items: readonly ReplayLibraryItem[]
  readonly selectedId: string | null
  readonly player: ReplayPlayer | null
  readonly loading: boolean
  readonly error: string | null
  readonly disabled: boolean
  readonly onSelectReplay: (id: string) => void
  readonly onRefresh: () => void
  readonly onImportJsonText: (jsonText: string) => void
}

const NOOP_SUBSCRIBE = () => () => {}

export function ReplayCaptureControls({
  items,
  selectedId,
  player,
  loading,
  error,
  disabled,
  onSelectReplay,
  onRefresh,
  onImportJsonText,
}: ReplayCaptureControlsProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const playerState = useSyncExternalStore(
    player ? player.subscribe : NOOP_SUBSCRIBE,
    player ? player.getState : () => null,
    () => null,
  )

  const handleFileChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    void file.text().then((text) => onImportJsonText(text))
  }

  return (
    <div className="flex flex-col gap-2 text-[11px]">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="shrink-0 font-medium text-stone-600">Replay</span>
          <select
            aria-label="Select saved replay for video capture"
            value={selectedId ?? ''}
            disabled={disabled || loading}
            onChange={(event) => {
              if (event.target.value) onSelectReplay(event.target.value)
            }}
            className="min-w-0 flex-1 rounded-md border border-stone-300 bg-white px-2 py-1 text-[11px] font-medium text-stone-800 disabled:opacity-50"
          >
            <option value="">
              {loading
                ? 'Loading replays…'
                : items.length === 0
                  ? 'No saved replays yet — save a run or import JSON'
                  : 'Choose a saved replay…'}
            </option>
            {items.map((item) => (
              <option key={item.id} value={item.id} disabled={!item.canPlayExact && !item.canPlaySnapshots}>
                {item.name} ({item.throughTick !== null ? `t=${item.throughTick}` : 'unknown'}
                {item.compatibilityStatus === 'snapshot-only' ? ' · snapshot-only' : ''})
              </option>
            ))}
          </select>
        </label>

        <button
          type="button"
          disabled={disabled || loading}
          onClick={onRefresh}
          className="rounded-md border border-stone-300 bg-white px-2 py-1 font-medium text-stone-700 hover:bg-stone-100 disabled:opacity-50"
        >
          Refresh
        </button>

        <button
          type="button"
          disabled={disabled}
          onClick={() => fileInputRef.current?.click()}
          className="rounded-md border border-stone-300 bg-white px-2 py-1 font-medium text-stone-700 hover:bg-stone-100 disabled:opacity-50"
        >
          Import JSON
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          onChange={handleFileChange}
          className="sr-only"
          aria-label="Import replay JSON file"
        />
      </div>

      {error && (
        <p role="alert" className="rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1 text-rose-900">
          {error}
        </p>
      )}

      {player && playerState && (
        <div className="flex flex-col gap-1.5 rounded-lg border border-stone-200 bg-stone-50 p-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-mono font-semibold text-stone-900 tabular-nums">
              Tick {playerState.tick} / {playerState.throughTick} ({formatSimTime(playerState.tick)})
            </span>
            <span className="text-stone-600">
              {playerState.mode === 'exact'
                ? 'Exact replay'
                : playerState.mode === 'snapshot-only'
                  ? 'Snapshot-only fallback'
                  : 'Unsupported'}
            </span>
          </div>

          <input
            type="range"
            aria-label="Scrub replay position"
            min={0}
            max={Math.max(0, playerState.throughTick)}
            step={1}
            value={playerState.tick}
            disabled={playerState.mode === 'unsupported' || playerState.throughTick === 0}
            onChange={(event) => player.seek(Number(event.target.value))}
            className="w-full accent-teal-800"
          />

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={playerState.mode === 'unsupported'}
              onClick={() => player.jumpToStart()}
              className="rounded border border-stone-300 bg-white px-2 py-0.5 font-medium text-stone-800 hover:bg-stone-100 disabled:opacity-45"
            >
              Start
            </button>
            <button
              type="button"
              disabled={playerState.mode === 'unsupported'}
              onClick={() => player.stepBackward()}
              className="rounded border border-stone-300 bg-white px-2 py-0.5 font-medium text-stone-800 hover:bg-stone-100 disabled:opacity-45"
            >
              −1
            </button>
            <button
              type="button"
              disabled={playerState.mode === 'unsupported'}
              onClick={() => player.togglePlay()}
              className="rounded border border-teal-800 bg-teal-800 px-2.5 py-0.5 font-semibold text-white hover:bg-teal-900 disabled:opacity-45"
            >
              {playerState.playing ? 'Pause Replay' : 'Play Replay'}
            </button>
            <button
              type="button"
              disabled={playerState.mode === 'unsupported'}
              onClick={() => player.stepForward()}
              className="rounded border border-stone-300 bg-white px-2 py-0.5 font-medium text-stone-800 hover:bg-stone-100 disabled:opacity-45"
            >
              +1
            </button>
            <button
              type="button"
              disabled={playerState.mode === 'unsupported'}
              onClick={() => player.jumpToEnd()}
              className="rounded border border-stone-300 bg-white px-2 py-0.5 font-medium text-stone-800 hover:bg-stone-100 disabled:opacity-45"
            >
              End
            </button>

            <div className="ml-auto flex items-center gap-0.5 rounded border border-stone-200 bg-white p-0.5">
              {SPEED_MULTIPLIERS.map((multiplier) => (
                <button
                  key={multiplier}
                  type="button"
                  aria-pressed={playerState.speed === multiplier}
                  disabled={playerState.mode === 'unsupported'}
                  onClick={() => player.setSpeed(multiplier)}
                  className={`rounded px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${
                    playerState.speed === multiplier
                      ? 'bg-teal-800 text-white'
                      : 'text-stone-700 hover:bg-stone-100'
                  }`}
                >
                  {multiplier}×
                </button>
              ))}
            </div>
          </div>

          {playerState.error && (
            <p role="alert" className="text-rose-800">{playerState.error}</p>
          )}
        </div>
      )}
    </div>
  )
}
