import { useState } from 'react'
import type { GalleryItemSummary } from './types'

export interface DeleteConfirmDialogProps {
  readonly item: GalleryItemSummary
  readonly isRemote: boolean
  readonly onConfirm: () => Promise<void>
  readonly onCancel: () => void
}

export function DeleteConfirmDialog({
  item,
  isRemote,
  onConfirm,
  onCancel,
}: DeleteConfirmDialogProps) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleConfirm = async () => {
    setBusy(true)
    setError(null)
    try {
      await onConfirm()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete gallery item.')
      setBusy(false)
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="delete-gallery-item-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/50 p-4"
    >
      <div className="w-full max-w-md rounded-2xl border border-rose-300 bg-white p-5 shadow-lg">
        <h2 id="delete-gallery-item-title" className="text-base font-bold text-stone-900">
          Delete &ldquo;{item.title}&rdquo;?
        </h2>
        <p className="mt-2 text-xs leading-relaxed text-stone-600">
          {isRemote
            ? 'This permanently removes the uploaded payload from the configured gallery service and records a redacted deletion audit event.'
            : 'This removes the item and its payload from your local gallery storage.'}
        </p>

        {error && (
          <p role="alert" className="mt-3 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-900">
            {error}
          </p>
        )}

        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-800 hover:bg-stone-50 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleConfirm()}
            className="rounded-lg border border-rose-700 bg-rose-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-800 disabled:opacity-50"
          >
            {busy ? 'Deleting…' : 'Confirm Delete'}
          </button>
        </div>
      </div>
    </div>
  )
}
