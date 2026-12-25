import type { OfflineStatus } from './register'

export interface OfflineStatusBadgeProps {
  readonly status: OfflineStatus
  readonly onRefresh?: (() => void) | undefined
  readonly onClear?: (() => void) | undefined
}

export function OfflineStatusBadge({ status, onRefresh, onClear }: OfflineStatusBadgeProps) {
  const connectivityClass = status.online
    ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
    : 'border-amber-300 bg-amber-50 text-amber-900'

  const cacheLabel =
    status.phase === 'ready'
      ? (status.cachedCount > 0 ? `Offline ready (${status.cachedCount} assets)` : 'Offline cache active')
      : status.phase === 'registering' || status.phase === 'updating'
        ? 'Caching for offline…'
        : status.phase === 'unsupported'
          ? 'Offline cache unsupported'
          : status.phase === 'error'
            ? 'Offline cache error'
            : 'Offline cache idle'

  return (
    <div
      role="status"
      aria-label="Offline availability"
      className="flex flex-wrap items-center gap-2 rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs text-stone-700"
    >
      <span className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-semibold ${connectivityClass}`}>
        {status.online ? 'Online' : 'Offline'}
      </span>
      <span className="font-medium text-stone-800">{cacheLabel}</span>
      {status.updateAvailable && (
        <span className="rounded-full border border-sky-300 bg-sky-50 px-2 py-0.5 text-[11px] font-semibold text-sky-900">
          Update ready
        </span>
      )}
      {status.error && (
        <span className="text-[11px] text-rose-800">{status.error}</span>
      )}
      <div className="ml-auto flex items-center gap-1.5">
        {onRefresh && (
          <button
            type="button"
            onClick={onRefresh}
            className="rounded-md border border-stone-300 bg-white px-2 py-0.5 text-[11px] font-medium text-stone-700 hover:bg-stone-50"
          >
            Refresh
          </button>
        )}
        {onClear && status.cachedCount > 0 && (
          <button
            type="button"
            onClick={onClear}
            className="rounded-md border border-stone-300 bg-white px-2 py-0.5 text-[11px] font-medium text-stone-700 hover:bg-stone-50"
          >
            Clear cache
          </button>
        )}
      </div>
    </div>
  )
}
