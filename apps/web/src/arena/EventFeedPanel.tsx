import type { AgentId } from '@traitverse/schema/index'
import type { EventFeedFilters, EventFeedItem } from './deriveViewModel'

export interface EventFeedPanelProps {
  readonly items: readonly EventFeedItem[]
  readonly filters: EventFeedFilters
  readonly truncated: boolean
  readonly droppedEventCount: number
  readonly outOfOrderDropped: number
  readonly onChangeFilters: (next: EventFeedFilters) => void
  readonly onSelectAgent: (agentId: AgentId) => void
}

function toneClasses(tone: EventFeedItem['tone']): string {
  switch (tone) {
    case 'emerald':
      return 'border-emerald-200 bg-emerald-50/70'
    case 'amber':
      return 'border-amber-200 bg-amber-50/70'
    case 'sky':
      return 'border-sky-200 bg-sky-50/70'
    case 'rose':
      return 'border-rose-200 bg-rose-50/70'
    default:
      return 'border-stone-200 bg-white'
  }
}

export function EventFeedPanel({
  items,
  filters,
  truncated,
  droppedEventCount,
  outOfOrderDropped,
  onChangeFilters,
  onSelectAgent,
}: EventFeedPanelProps) {
  return (
    <div className="flex flex-col gap-3 text-xs">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Event feed filters">
        <button
          type="button"
          aria-pressed={filters.showLifecycle}
          onClick={() => onChangeFilters({ ...filters, showLifecycle: !filters.showLifecycle })}
          className={`rounded-md border px-2 py-1 text-[11px] font-medium transition focus-visible:outline-2 focus-visible:outline-teal-700 ${
            filters.showLifecycle
              ? 'border-stone-800 bg-stone-800 text-white'
              : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-50'
          }`}
        >
          Objectives & Lifecycle
        </button>
        <button
          type="button"
          aria-pressed={filters.showDecisions}
          onClick={() => onChangeFilters({ ...filters, showDecisions: !filters.showDecisions })}
          className={`rounded-md border px-2 py-1 text-[11px] font-medium transition focus-visible:outline-2 focus-visible:outline-teal-700 ${
            filters.showDecisions
              ? 'border-stone-800 bg-stone-800 text-white'
              : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-50'
          }`}
        >
          Decisions
        </button>
        <button
          type="button"
          aria-pressed={filters.showErrors}
          onClick={() => onChangeFilters({ ...filters, showErrors: !filters.showErrors })}
          className={`rounded-md border px-2 py-1 text-[11px] font-medium transition focus-visible:outline-2 focus-visible:outline-teal-700 ${
            filters.showErrors
              ? 'border-stone-800 bg-stone-800 text-white'
              : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-50'
          }`}
        >
          Errors
        </button>
      </div>

      {(truncated || outOfOrderDropped > 0) && (
        <div
          role="status"
          className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] text-amber-900"
        >
          {truncated ? `Event history bounded: ${droppedEventCount} earlier event(s) evicted (goalCrossed & ended preserved first).` : ''}
          {truncated && outOfOrderDropped > 0 ? ' ' : ''}
          {outOfOrderDropped > 0 ? `${outOfOrderDropped} out-of-order event(s) dropped.` : ''}
        </div>
      )}

      <div
        role="log"
        aria-live="polite"
        aria-label="Simulation event feed"
        className="flex max-h-[420px] flex-col gap-1.5 overflow-y-auto pr-1"
      >
        {items.length === 0 ? (
          <p className="rounded-xl border border-dashed border-stone-300 bg-stone-50 p-4 text-xs text-stone-500">
            No matching events recorded yet.
            {!filters.showDecisions ? ' Enable "Decisions" to inspect periodic agent choices.' : ''}
          </p>
        ) : (
          items.map((item) => (
            <article
              key={item.id}
              className={`rounded-lg border px-2.5 py-2 ${toneClasses(item.tone)}`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  {item.agentId ? (
                    <button
                      type="button"
                      onClick={() => {
                        if (item.agentId) onSelectAgent(item.agentId)
                      }}
                      className="text-left font-semibold text-stone-900 underline decoration-stone-300 underline-offset-2 hover:decoration-teal-700 focus-visible:outline-2 focus-visible:outline-teal-700"
                    >
                      {item.title}
                    </button>
                  ) : (
                    <p className="font-semibold text-stone-900">{item.title}</p>
                  )}
                  <p className="mt-0.5 text-[11px] text-stone-600">{item.detail}</p>
                </div>
                <span className="shrink-0 font-mono text-[10px] text-stone-500 tabular-nums">
                  t={item.tick} · {item.time}
                </span>
              </div>
            </article>
          ))
        )}
      </div>
    </div>
  )
}
