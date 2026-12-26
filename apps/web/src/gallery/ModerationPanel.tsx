import { useState } from 'react'
import { DEFAULT_GALLERY_LIMITS } from './config'
import type {
  GalleryItemSummary,
  GalleryReportRecord,
  ModerationAction,
  ModerationEventRecord,
} from './types'

export interface ModerationPanelProps {
  readonly items: readonly GalleryItemSummary[]
  readonly reports: readonly GalleryReportRecord[]
  readonly auditEvents: readonly ModerationEventRecord[]
  readonly onRefresh: () => Promise<void>
  readonly onModerateItem: (itemId: string, action: ModerationAction, note: string) => Promise<void>
  readonly onResolveReport: (
    reportId: string,
    resolution: 'dismissed' | 'actioned',
    itemAction: ModerationAction | undefined,
    note: string,
  ) => Promise<void>
}

export function ModerationPanel({
  items,
  reports,
  auditEvents,
  onRefresh,
  onModerateItem,
  onResolveReport,
}: ModerationPanelProps) {
  const [note, setNote] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const reviewQueue = items.filter((item) => item.status === 'pending' || item.status === 'hidden')
  const openReports = reports.filter((r) => r.status === 'open')

  const runAction = async (id: string, fn: () => Promise<void>) => {
    setBusyId(id)
    setError(null)
    try {
      await fn()
      setNote('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Moderation action failed.')
    } finally {
      setBusyId(null)
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-indigo-200 bg-indigo-50/50 p-4">
        <div>
          <h2 className="text-base font-bold text-indigo-950">Moderation queue</h2>
          <p className="text-xs text-indigo-900/80">
            {reviewQueue.length} items pending/hidden · {openReports.length} open reports
          </p>
        </div>
        <button
          type="button"
          onClick={() => void runAction('refresh', onRefresh)}
          disabled={busyId !== null}
          className="rounded-lg border border-indigo-300 bg-white px-3 py-1.5 text-xs font-semibold text-indigo-900 hover:bg-indigo-100 disabled:opacity-50"
        >
          Refresh Queue
        </button>
      </div>

      <label className="flex flex-col gap-1 text-xs font-medium text-stone-700">
        Moderation note (attached to the next action &amp; audit event)
        <input
          type="text"
          maxLength={DEFAULT_GALLERY_LIMITS.maxModerationNoteLength}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder="Reviewed schema, attribution, and playability."
          className="rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs text-stone-900"
        />
      </label>

      {error && (
        <p role="alert" className="rounded-xl border border-rose-300 bg-rose-50 px-3 py-2 text-xs text-rose-900">
          {error}
        </p>
      )}

      <section className="rounded-2xl border border-stone-300 bg-white p-4">
        <h3 className="text-sm font-bold text-stone-900">Pending &amp; hidden items</h3>
        {reviewQueue.length === 0 ? (
          <p className="mt-2 text-xs text-stone-500">No items are waiting for review.</p>
        ) : (
          <ul className="mt-3 flex flex-col gap-2">
            {reviewQueue.map((item) => (
              <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-stone-200 bg-stone-50 p-3 text-xs">
                <div>
                  <span className="font-semibold text-stone-900">{item.title}</span>{' '}
                  <span className="font-mono text-[10px] text-stone-500">({item.kind} · {item.status})</span>
                  <p className="text-[11px] text-stone-600">
                    By {item.attribution.authorName} · {item.attribution.license} · {item.openReportCount ?? 0} open reports
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    disabled={busyId !== null}
                    onClick={() =>
                      void runAction(item.id, () =>
                        onModerateItem(item.id, item.status === 'hidden' ? 'restore' : 'approve', note),
                      )
                    }
                    className="rounded border border-emerald-400 bg-white px-2.5 py-1 text-[11px] font-semibold text-emerald-900 hover:bg-emerald-50"
                  >
                    {item.status === 'hidden' ? 'Restore' : 'Approve'}
                  </button>
                  {item.status === 'pending' && (
                    <button
                      type="button"
                      disabled={busyId !== null}
                      onClick={() => void runAction(item.id, () => onModerateItem(item.id, 'hide', note))}
                      className="rounded border border-amber-400 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-50"
                    >
                      Hide
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={busyId !== null}
                    onClick={() => void runAction(item.id, () => onModerateItem(item.id, 'remove', note))}
                    className="rounded border border-rose-400 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-900 hover:bg-rose-50"
                  >
                    Remove
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-2xl border border-stone-300 bg-white p-4">
        <h3 className="text-sm font-bold text-stone-900">Open reports</h3>
        {openReports.length === 0 ? (
          <p className="mt-2 text-xs text-stone-500">No open reports.</p>
        ) : (
          <ul className="mt-3 flex flex-col gap-2">
            {openReports.map((report) => (
              <li key={report.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/40 p-3 text-xs">
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-stone-900">
                    {report.reason} <span className="font-mono text-[10px] font-normal text-stone-500">on {report.itemId}</span>
                  </p>
                  {report.details && <p className="mt-0.5 text-[11px] text-stone-700">{report.details}</p>}
                  <p className="mt-0.5 font-mono text-[10px] text-stone-500">Reporter: {report.reporterId}</p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    disabled={busyId !== null}
                    onClick={() =>
                      void runAction(report.id, () => onResolveReport(report.id, 'dismissed', undefined, note))
                    }
                    className="rounded border border-stone-300 bg-white px-2.5 py-1 text-[11px] font-medium text-stone-800 hover:bg-stone-50"
                  >
                    Dismiss
                  </button>
                  <button
                    type="button"
                    disabled={busyId !== null}
                    onClick={() =>
                      void runAction(report.id, () => onResolveReport(report.id, 'actioned', 'hide', note))
                    }
                    className="rounded border border-amber-400 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-50"
                  >
                    Hide Item
                  </button>
                  <button
                    type="button"
                    disabled={busyId !== null}
                    onClick={() =>
                      void runAction(report.id, () => onResolveReport(report.id, 'actioned', 'remove', note))
                    }
                    className="rounded border border-rose-400 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-900 hover:bg-rose-50"
                  >
                    Remove Item
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-2xl border border-stone-300 bg-white p-4">
        <h3 className="text-sm font-bold text-stone-900">Recent audit log</h3>
        {auditEvents.length === 0 ? (
          <p className="mt-2 text-xs text-stone-500">No audit events recorded yet.</p>
        ) : (
          <ul className="mt-3 flex flex-col gap-1.5">
            {auditEvents.slice(0, 20).map((evt) => (
              <li key={evt.id} className="rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 text-[11px]">
                <span className="font-mono font-semibold text-stone-900">{evt.action}</span>{' '}
                <span className="text-stone-600">on {evt.targetType}</span>{' '}
                <span className="font-mono text-stone-500">{evt.targetId}</span>{' '}
                <span className="text-stone-500">by {evt.actorId}</span>
                {evt.nextStatus && (
                  <span className="ml-2 font-mono text-[10px] text-teal-800">
                    {evt.previousStatus ?? 'none'} → {evt.nextStatus}
                  </span>
                )}
                {evt.note && <p className="mt-0.5 text-stone-600">{evt.note}</p>}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
