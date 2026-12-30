import { useEffect, useRef } from 'react'
import { formatSimTime } from '../app/courseCatalog'

export interface ConfirmRestartDialogProps {
  readonly open: boolean
  readonly intent: 'restart' | 'exit'
  readonly runId: string | null
  readonly tick: number
  readonly finishedCount: number
  readonly activeCount: number
  readonly onCancel: () => void
  readonly onConfirm: () => void
}

export function ConfirmRestartDialog({
  open,
  intent,
  runId,
  tick,
  finishedCount,
  activeCount,
  onCancel,
  onConfirm,
}: ConfirmRestartDialogProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null)
  const onCancelRef = useRef(onCancel)

  useEffect(() => {
    onCancelRef.current = onCancel
  }, [onCancel])

  useEffect(() => {
    if (!open) return
    const previouslyFocused = document.activeElement instanceof HTMLElement ? document.activeElement : null
    cancelButtonRef.current?.focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onCancelRef.current()
        return
      }
      if (event.key !== 'Tab') return
      const dialog = dialogRef.current
      if (!dialog) return
      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => !element.hasAttribute('hidden') && element.getAttribute('aria-hidden') !== 'true')
      if (focusable.length === 0) {
        event.preventDefault()
        return
      }
      const first = focusable[0]!
      const last = focusable[focusable.length - 1]!
      const active = document.activeElement
      if (event.shiftKey) {
        if (active === first || !dialog.contains(active)) {
          event.preventDefault()
          last.focus()
        }
      } else if (active === last || !dialog.contains(active)) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      if (previouslyFocused && document.contains(previouslyFocused)) {
        previouslyFocused.focus()
      }
    }
  }, [open])

  if (!open) return null

  const title = intent === 'restart' ? 'Restart simulation?' : 'Leave active simulation?'
  const confirmLabel = intent === 'restart' ? 'Discard & Restart' : 'Discard & Leave'
  const description = intent === 'restart'
    ? 'Restarting discards active progress from this run and creates a fresh run ID from the original configuration.'
    : 'Returning to setup discards active progress from this worker-backed run.'

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-950/50 p-4 backdrop-blur-[1px]"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) onCancel()
      }}
    >
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-restart-title"
        aria-describedby="confirm-restart-desc"
        className="w-full max-w-md rounded-2xl border border-stone-300 bg-white p-6 shadow-xl"
      >
        <h2 id="confirm-restart-title" className="text-lg font-bold text-stone-900">
          {title}
        </h2>
        <p id="confirm-restart-desc" className="mt-2 text-sm leading-relaxed text-stone-600">
          {description}
        </p>

        <dl className="mt-4 grid grid-cols-2 gap-3 rounded-xl border border-stone-200 bg-stone-50 p-3 text-xs">
          <div>
            <dt className="font-medium text-stone-500">Current tick</dt>
            <dd className="mt-0.5 font-mono font-semibold text-stone-900 tabular-nums">
              {tick} ({formatSimTime(tick)})
            </dd>
          </div>
          <div>
            <dt className="font-medium text-stone-500">Agents</dt>
            <dd className="mt-0.5 font-semibold text-stone-900 tabular-nums">
              {finishedCount} finished · {activeCount} active
            </dd>
          </div>
          <div className="col-span-2">
            <dt className="font-medium text-stone-500">Active run ID</dt>
            <dd className="mt-0.5 truncate font-mono text-stone-700" title={runId ?? 'None'}>
              {runId ?? 'None'}
            </dd>
          </div>
        </dl>

        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button
            ref={cancelButtonRef}
            type="button"
            className="rounded-lg border border-stone-300 bg-white px-4 py-2 text-sm font-medium text-stone-800 hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
            onClick={onCancel}
          >
            Cancel
          </button>
          <button
            type="button"
            className="rounded-lg border border-amber-700 bg-amber-700 px-4 py-2 text-sm font-semibold text-white hover:bg-amber-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-700"
            onClick={onConfirm}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  )
}
