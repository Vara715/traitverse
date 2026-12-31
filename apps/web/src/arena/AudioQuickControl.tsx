import { memo, useEffect, useRef, useState } from 'react'
import { isAudioEffectivelySilent, resolveCueGain, useAudioPreferences } from '../audio/index'

export interface AudioQuickControlProps {
  readonly onToggleEnabled: () => void
  readonly onTestChime: () => void
}

export const AudioQuickControl = memo(function AudioQuickControl({
  onToggleEnabled,
  onTestChime,
}: AudioQuickControlProps) {
  const [open, setOpen] = useState(false)
  const wrapperRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const audio = useAudioPreferences()
  const silent = isAudioEffectivelySilent(audio)

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (!wrapperRef.current?.contains(event.target as Node)) {
        setOpen(false)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setOpen(false)
        triggerRef.current?.focus()
      }
    }
    window.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  return (
    <div ref={wrapperRef} className="relative inline-flex items-center">
      <div className="inline-flex overflow-hidden rounded-lg border border-stone-300 bg-white">
        <button
          type="button"
          aria-pressed={!silent}
          aria-keyshortcuts="M"
          onClick={onToggleEnabled}
          title={silent ? 'Enable optional sound effects (M)' : 'Mute sound effects (M)'}
          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 font-medium transition focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-teal-700 ${
            silent ? 'text-stone-700 hover:bg-stone-50' : 'bg-teal-800 text-white hover:bg-teal-900'
          }`}
        >
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
            <path d="M3 7.5h3.5L11 4v12l-4.5-3.5H3Z" fill="currentColor" fillOpacity={silent ? '0' : '0.25'} />
            {silent ? (
              <>
                <line x1="14" y1="7" x2="18" y2="13" />
                <line x1="18" y1="7" x2="14" y2="13" />
              </>
            ) : (
              <>
                <path d="M14 7.5a3.5 3.5 0 0 1 0 5" />
                <path d="M16.2 5.2a6.6 6.6 0 0 1 0 9.6" />
              </>
            )}
          </svg>
          <span>{silent ? 'Silent' : 'Sound'}</span>
        </button>
        <button
          type="button"
          aria-label="Adjust sound levels"
          ref={triggerRef}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen((prev) => !prev)}
          className="border-l border-stone-200 px-1.5 py-1.5 text-stone-600 hover:bg-stone-100 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-teal-700"
        >
          ▾
        </button>
      </div>

      {open && (
        <div
          role="dialog"
          aria-label="Quick audio preferences"
          className="absolute right-0 top-full z-40 mt-1.5 w-60 rounded-xl border border-stone-300 bg-white p-3 text-xs text-stone-900 shadow-lg"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold">Audio mixer</span>
            <span className="text-[10px] font-medium text-stone-500">
              {silent ? 'Silent' : `${Math.round(audio.masterVolume * 100)}%`}
            </span>
          </div>

          <label className="mt-2.5 flex flex-col gap-1">
            <span className="flex justify-between text-[11px] font-medium text-stone-700">
              <span>Master</span>
              <span className="font-mono tabular-nums">{Math.round(audio.masterVolume * 100)}%</span>
            </span>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={Math.round(audio.masterVolume * 100)}
              onChange={(event) => audio.setMasterVolume(Number(event.target.value) / 100)}
              className="w-full accent-teal-800"
            />
          </label>

          <label className="mt-2 flex flex-col gap-1">
            <span className="flex justify-between text-[11px] font-medium text-stone-700">
              <span>Events</span>
              <span className="font-mono tabular-nums">{Math.round(audio.sfxVolume * 100)}%</span>
            </span>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={Math.round(audio.sfxVolume * 100)}
              onChange={(event) => audio.setSfxVolume(Number(event.target.value) / 100)}
              className="w-full accent-teal-800"
            />
          </label>

          <label className="mt-2 flex flex-col gap-1">
            <span className="flex justify-between text-[11px] font-medium text-stone-700">
              <span>Dialogue</span>
              <span className="font-mono tabular-nums">{Math.round(audio.dialogueVolume * 100)}%</span>
            </span>
            <input
              type="range"
              min={0}
              max={100}
              step={5}
              value={Math.round(audio.dialogueVolume * 100)}
              onChange={(event) => audio.setDialogueVolume(Number(event.target.value) / 100)}
              className="w-full accent-teal-800"
            />
          </label>

          <div className="mt-3 flex items-center justify-between gap-2 border-t border-stone-200 pt-2">
            <button
              type="button"
              disabled={resolveCueGain(audio, 'goalCrossed') <= 0.0001}
              onClick={onTestChime}
              className="rounded-md border border-teal-700 px-2 py-1 text-[11px] font-semibold text-teal-900 hover:bg-teal-50 disabled:opacity-45"
            >
              Test chime
            </button>
            <button
              type="button"
              onClick={() => audio.resetAudioPreferences()}
              className="text-[11px] font-medium text-stone-600 underline hover:text-stone-900"
            >
              Reset
            </button>
          </div>
        </div>
      )}
    </div>
  )
})
