import { useId } from 'react'
import {
  playSynthCue,
  resolveCueGain,
  useAudioPreferences,
} from '../audio/index'
import type { AudioCueToggles } from '../audio/index'

export interface AudioSettingsSectionProps {
  readonly compact?: boolean | undefined
  readonly onTestSound?: (() => void) | undefined
}

const CUE_TOGGLE_ITEMS: readonly {
  readonly key: keyof AudioCueToggles
  readonly label: string
}[] = [
  { key: 'objectives', label: 'Objectives & victory' },
  { key: 'evolution', label: 'Trait evolution' },
  { key: 'social', label: 'Messages & alliances' },
  { key: 'conflicts', label: 'Conflicts & setbacks' },
  { key: 'world', label: 'Discoveries & objects' },
  { key: 'ui', label: 'UI & view switches' },
] as const

function playStandalonePreview(gainScale: number): void {
  if (typeof window === 'undefined' || gainScale <= 0.0001) return
  const Ctor =
    window.AudioContext ??
    (window as unknown as { readonly webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (typeof Ctor !== 'function') return
  let ctx: AudioContext | undefined
  let unsubscribe: (() => void) | undefined
  const stop = () => {
    unsubscribe?.()
    void ctx?.close().catch(() => {})
    ctx = undefined
  }
  try {
    ctx = new Ctor()
    unsubscribe = useAudioPreferences.subscribe((prefs) => {
      if (resolveCueGain(prefs, 'goalCrossed') <= 0.0001) stop()
    })
    playSynthCue(ctx, ctx.destination, 'goalCrossed', gainScale, stop)
  } catch {
    stop()
  }
}

function pct(value: number): string {
  return `${Math.round(value * 100)}%`
}

export function AudioSettingsSection({ compact = false, onTestSound }: AudioSettingsSectionProps) {
  const sectionId = useId()
  const masterId = useId()
  const sfxId = useId()
  const dialogueId = useId()
  const uiId = useId()
  const ambientId = useId()
  const audio = useAudioPreferences()

  const previewGain = resolveCueGain(audio, 'goalCrossed')
  const statusLabel =
    audio.persistenceStatus === 'saving'
      ? 'Saving…'
      : audio.persistenceStatus === 'saved'
        ? 'Saved locally'
        : audio.persistenceStatus === 'unavailable'
          ? 'Storage unavailable (session only)'
          : 'Default (silent)'

  const handleTest = () => {
    if (onTestSound) {
      onTestSound()
      return
    }
    playStandalonePreview(previewGain)
  }

  return (
    <section
      aria-labelledby={sectionId}
      className={
        compact
          ? 'mt-3 border-t border-stone-200 pt-3 text-xs'
          : 'mt-5 border-t border-stone-200 pt-5 text-xs'
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 id={sectionId} className={compact ? 'text-xs font-bold text-stone-900' : 'text-base font-semibold text-stone-900'}>
            Sound effects
          </h3>
          <p className="mt-0.5 text-[11px] text-stone-500">
            Optional original synthesized chimes. Runs completely silent when turned off.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            aria-live="polite"
            data-audio-status={audio.persistenceStatus}
            className="rounded-full border border-stone-200 bg-stone-50 px-2 py-0.5 text-[10px] font-medium text-stone-600"
          >
            {statusLabel}
          </span>
          <button
            type="button"
            onClick={() => audio.resetAudioPreferences()}
            className="rounded-md border border-stone-300 bg-white px-2 py-1 text-[11px] font-medium text-stone-700 hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
          >
            Reset audio
          </button>
        </div>
      </div>

      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2">
        <label className="flex cursor-pointer items-center gap-2.5">
          <input
            type="checkbox"
            checked={audio.enabled}
            onChange={(event) => audio.setEnabled(event.target.checked)}
            className="size-4 shrink-0 accent-teal-800"
          />
          <span className="font-semibold text-stone-900">
            {audio.enabled ? 'Sound enabled' : 'Fully silent (off)'}
          </span>
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="Audio playback engine" className="inline-flex overflow-hidden rounded-md border border-stone-300 bg-white text-[11px]">
            {(['synth', 'samples'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                aria-pressed={audio.mode === mode}
                onClick={() => audio.setMode(mode)}
                className={`px-2 py-1 font-medium focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 ${
                  audio.mode === mode
                    ? 'bg-teal-800 text-white'
                    : 'text-stone-700 hover:bg-stone-100'
                }`}
              >
                {mode === 'synth' ? 'Web Synth' : 'WAV Assets'}
              </button>
            ))}
          </div>
          <button
            type="button"
            disabled={previewGain <= 0.0001}
            onClick={handleTest}
            title={previewGain <= 0.0001 ? 'Enable objective cues and raise master and event volumes to preview' : 'Play a short preview chime'}
            className="rounded-md border border-teal-700 bg-white px-2.5 py-1 text-[11px] font-semibold text-teal-900 hover:bg-teal-50 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
          >
            Test chime
          </button>
        </div>
      </div>

      <div className={compact ? 'mt-2.5 grid gap-2 sm:grid-cols-2' : 'mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3'}>
        <label htmlFor={masterId} className="flex flex-col gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-2">
          <span className="flex justify-between font-medium text-stone-800">
            <span>Master volume</span>
            <span className="font-mono tabular-nums text-stone-600">{pct(audio.masterVolume)}</span>
          </span>
          <input
            id={masterId}
            type="range"
            min={0}
            max={100}
            step={5}
            value={Math.round(audio.masterVolume * 100)}
            aria-valuetext={`${pct(audio.masterVolume)} master volume`}
            onChange={(event) => audio.setMasterVolume(Number(event.target.value) / 100)}
            className="w-full accent-teal-800"
          />
        </label>

        <label htmlFor={sfxId} className="flex flex-col gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-2">
          <span className="flex justify-between font-medium text-stone-800">
            <span>Event chimes</span>
            <span className="font-mono tabular-nums text-stone-600">{pct(audio.sfxVolume)}</span>
          </span>
          <input
            id={sfxId}
            type="range"
            min={0}
            max={100}
            step={5}
            value={Math.round(audio.sfxVolume * 100)}
            aria-valuetext={`${pct(audio.sfxVolume)} event chimes volume`}
            onChange={(event) => audio.setSfxVolume(Number(event.target.value) / 100)}
            className="w-full accent-teal-800"
          />
        </label>

        <label htmlFor={dialogueId} className="flex flex-col gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-2">
          <span className="flex justify-between font-medium text-stone-800">
            <span>Dialogue cues</span>
            <span className="font-mono tabular-nums text-stone-600">{pct(audio.dialogueVolume)}</span>
          </span>
          <input
            id={dialogueId}
            type="range"
            min={0}
            max={100}
            step={5}
            value={Math.round(audio.dialogueVolume * 100)}
            aria-valuetext={`${pct(audio.dialogueVolume)} dialogue volume`}
            onChange={(event) => audio.setDialogueVolume(Number(event.target.value) / 100)}
            className="w-full accent-teal-800"
          />
        </label>

        <label htmlFor={uiId} className="flex flex-col gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-2">
          <span className="flex justify-between font-medium text-stone-800">
            <span>UI feedback</span>
            <span className="font-mono tabular-nums text-stone-600">{pct(audio.uiVolume)}</span>
          </span>
          <input
            id={uiId}
            type="range"
            min={0}
            max={100}
            step={5}
            value={Math.round(audio.uiVolume * 100)}
            aria-valuetext={`${pct(audio.uiVolume)} UI volume`}
            onChange={(event) => audio.setUiVolume(Number(event.target.value) / 100)}
            className="w-full accent-teal-800"
          />
        </label>

        <label htmlFor={ambientId} className="flex flex-col gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-2">
          <span className="flex justify-between font-medium text-stone-800">
            <span>Ambient hum</span>
            <span className="font-mono tabular-nums text-stone-600">{pct(audio.ambientVolume)}</span>
          </span>
          <input
            id={ambientId}
            type="range"
            min={0}
            max={100}
            step={5}
            value={Math.round(audio.ambientVolume * 100)}
            aria-valuetext={`${pct(audio.ambientVolume)} ambient volume`}
            onChange={(event) => audio.setAmbientVolume(Number(event.target.value) / 100)}
            className="w-full accent-teal-800"
          />
        </label>
      </div>

      <fieldset className={compact ? 'mt-2.5' : 'mt-3'}>
        <legend className="mb-1.5 text-[11px] font-semibold text-stone-700">
          Cue categories
        </legend>
        <div className={compact ? 'grid grid-cols-2 gap-1.5' : 'grid grid-cols-2 gap-2 sm:grid-cols-3'}>
          {CUE_TOGGLE_ITEMS.map((item) => (
            <label
              key={item.key}
              className="flex cursor-pointer items-center gap-2 rounded-md border border-stone-200 bg-stone-50 px-2.5 py-1.5 text-[11px] text-stone-800 hover:bg-stone-100/70"
            >
              <input
                type="checkbox"
                checked={audio.cues[item.key]}
                onChange={(event) => audio.setCueToggle(item.key, event.target.checked)}
                className="size-3.5 shrink-0 accent-teal-800"
              />
              <span className="truncate">{item.label}</span>
            </label>
          ))}
        </div>
      </fieldset>
    </section>
  )
}
