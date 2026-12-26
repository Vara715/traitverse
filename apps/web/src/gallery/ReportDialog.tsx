import { useState } from 'react'
import { DEFAULT_GALLERY_LIMITS } from './config'
import { REPORT_REASONS } from './types'
import type { CreateReportRequest, GalleryItemSummary, GalleryReportReason } from './types'

const REASON_LABELS: Readonly<Record<GalleryReportReason, string>> = {
  spam: 'Spam or duplicate listing',
  harassment: 'Harassment or abusive text',
  copyright: 'Attribution or copyright issue',
  'malicious-payload': 'Suspicious or broken payload',
  other: 'Other moderation concern',
}

export interface ReportDialogProps {
  readonly item: GalleryItemSummary
  readonly onSubmit: (request: CreateReportRequest) => Promise<void>
  readonly onCancel: () => void
}

export function ReportDialog({ item, onSubmit, onCancel }: ReportDialogProps) {
  const [reason, setReason] = useState<GalleryReportReason>('spam')
  const [details, setDetails] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleSubmit = async () => {
    setBusy(true)
    setError(null)
    try {
      await onSubmit({ reason, details })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit report.')
      setBusy(false)
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="report-gallery-item-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-stone-900/50 p-4"
    >
      <div className="w-full max-w-md rounded-2xl border border-stone-300 bg-white p-5 shadow-lg">
        <h2 id="report-gallery-item-title" className="text-base font-bold text-stone-900">
          Report &ldquo;{item.title}&rdquo;
        </h2>
        <p className="mt-1 text-xs text-stone-600">
          Reports are queued for moderator review. Reaching the unique-report threshold automatically hides the item pending review.
        </p>

        <div className="mt-4 flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-xs font-medium text-stone-700">
            Reason
            <select
              value={reason}
              onChange={(event) => setReason(event.target.value as GalleryReportReason)}
              className="rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs text-stone-900"
            >
              {REPORT_REASONS.map((entry) => (
                <option key={entry} value={entry}>
                  {REASON_LABELS[entry]}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-stone-700">
            Details (optional, max {DEFAULT_GALLERY_LIMITS.maxReportDetailsLength} chars)
            <textarea
              rows={4}
              maxLength={DEFAULT_GALLERY_LIMITS.maxReportDetailsLength}
              value={details}
              onChange={(event) => setDetails(event.target.value)}
              placeholder="Explain what should be reviewed."
              className="rounded-lg border border-stone-300 bg-white p-2 text-xs text-stone-900"
            />
          </label>
        </div>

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
            className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-800 hover:bg-stone-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSubmit()}
            className="rounded-lg border border-amber-700 bg-amber-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-800 disabled:opacity-50"
          >
            {busy ? 'Submitting…' : 'Submit Report'}
          </button>
        </div>
      </div>
    </div>
  )
}
