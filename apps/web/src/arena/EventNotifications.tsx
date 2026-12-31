import { memo } from 'react'
import type { AgentId } from '@traitverse/schema/index'
import type { SpectatorNotification } from './spectatorModel'

export interface EventNotificationsProps {
  readonly notifications: readonly SpectatorNotification[]
  readonly reducedMotion: boolean
  readonly onDismiss: (id: string) => void
  readonly onInspectAgent: (agentId: AgentId) => void
}

const KIND_GLYPH: Readonly<Record<SpectatorNotification['kind'], string>> = {
  goal: '🏁',
  evolution: '✦',
  alliance: '🤝',
  conflict: '!',
  discovery: '◆',
  setback: '▲',
  ended: '★',
}

export const EventNotifications = memo(function EventNotifications({
  notifications,
  reducedMotion,
  onDismiss,
  onInspectAgent,
}: EventNotificationsProps) {
  if (notifications.length === 0) return null

  return (
    <div
      className="tv-toast-stack"
      data-motion={reducedMotion ? 'reduced' : 'full'}
      role="status"
      aria-live="polite"
      aria-label="Live arena event notifications"
    >
      {notifications.map((item) => (
        <div
          key={item.id}
          className={`tv-toast tv-toast--${item.tone}`}
        >
          <span className="tv-toast__glyph" aria-hidden="true">{KIND_GLYPH[item.kind]}</span>
          <div className="min-w-0 flex-1">
            {item.agentId ? (
              <button
                type="button"
                onClick={() => {
                  if (item.agentId) onInspectAgent(item.agentId)
                }}
                className="block max-w-full truncate text-left font-bold underline decoration-current/30 underline-offset-2 hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
              >
                {item.title}
              </button>
            ) : (
              <p className="truncate font-bold">{item.title}</p>
            )}
            <p className="truncate text-[11px] opacity-85">{item.detail}</p>
          </div>
          <button
            type="button"
            aria-label={`Dismiss notification: ${item.title}`}
            onClick={() => onDismiss(item.id)}
            className="shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-bold opacity-75 hover:bg-black/10 hover:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
          >
            ×
          </button>
        </div>
      ))}
    </div>
  )
})
