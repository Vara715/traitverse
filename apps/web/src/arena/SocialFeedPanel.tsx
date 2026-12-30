import { memo, useMemo } from 'react'
import type { AgentId, Configuration } from '@traitverse/schema/index'
import type { SimulationTelemetry } from '@traitverse/core/simulation/subsystems'
import { formatSimTime } from '../app/courseCatalog'
import { formatSubjectLabel } from './deriveViewModel'

export interface SocialFeedPanelProps {
  readonly telemetry: SimulationTelemetry | null
  readonly config: Configuration
  readonly onSelectAgent: (agentId: AgentId) => void
}

function toneBadge(tone: string): string {
  switch (tone) {
    case 'cooperative':
      return 'border-emerald-300 bg-emerald-50 text-emerald-900'
    case 'urgent':
      return 'border-rose-300 bg-rose-50 text-rose-900'
    case 'firm':
      return 'border-amber-300 bg-amber-50 text-amber-900'
    case 'cautious':
      return 'border-sky-300 bg-sky-50 text-sky-900'
    default:
      return 'border-indigo-200 bg-indigo-50 text-indigo-900'
  }
}

export const SocialFeedPanel = memo(function SocialFeedPanel({ telemetry, config, onSelectAgent }: SocialFeedPanelProps) {
  const dialogueHistory = telemetry?.dialogueHistory
  const messages = useMemo(
    () => (dialogueHistory ? [...dialogueHistory].reverse() : []),
    [dialogueHistory],
  )
  if (!telemetry) {
    return (
      <div className="rounded-xl border border-dashed border-stone-300 bg-stone-50 p-5 text-xs text-stone-600">
        <p className="font-semibold text-stone-800">Waiting for worker telemetry</p>
        <p className="mt-1 text-stone-500">
          Real messages, alliances, synchronized commitments, and clue provenance appear here once the simulation worker emits telemetry.
        </p>
      </div>
    )
  }

  const { socialSummary, activeBubbles } = telemetry

  return (
    <div className="flex flex-col gap-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-stone-900">Messages & coordination</h3>
        <span
          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
            socialSummary.cooperationAllowed
              ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
              : 'border-stone-300 bg-stone-100 text-stone-700'
          }`}
        >
          {socialSummary.cooperationAllowed ? 'Cooperation allowed' : 'Independent rules'}
        </span>
      </div>

      <dl className="grid grid-cols-3 gap-2">
        <div className="rounded-lg border border-stone-200 bg-stone-50 p-2">
          <dt className="text-[10px] text-stone-500">Sent</dt>
          <dd className="font-mono text-sm font-bold text-stone-900 tabular-nums">{socialSummary.messagesSent}</dd>
        </div>
        <div className="rounded-lg border border-stone-200 bg-stone-50 p-2">
          <dt className="text-[10px] text-stone-500">Delivered</dt>
          <dd className="font-mono text-sm font-bold text-emerald-800 tabular-nums">{socialSummary.messagesDelivered}</dd>
        </div>
        <div className="rounded-lg border border-stone-200 bg-stone-50 p-2">
          <dt className="text-[10px] text-stone-500">Rejected</dt>
          <dd className="font-mono text-sm font-bold text-rose-800 tabular-nums">{socialSummary.messagesRejected}</dd>
        </div>
        <div className="rounded-lg border border-stone-200 bg-stone-50 p-2">
          <dt className="text-[10px] text-stone-500">Clues</dt>
          <dd className="font-mono text-sm font-bold text-indigo-800 tabular-nums">{socialSummary.clueProvenanceCount}</dd>
        </div>
        <div className="rounded-lg border border-stone-200 bg-stone-50 p-2">
          <dt className="text-[10px] text-stone-500">Alliances</dt>
          <dd className="font-mono text-sm font-bold text-teal-800 tabular-nums">{socialSummary.activeAlliances.length}</dd>
        </div>
        <div className="rounded-lg border border-stone-200 bg-stone-50 p-2">
          <dt className="text-[10px] text-stone-500">Active bubbles</dt>
          <dd className="font-mono text-sm font-bold text-stone-900 tabular-nums">{activeBubbles.length}</dd>
        </div>
      </dl>

      {socialSummary.activeCommitments.length > 0 && (
        <section aria-label="Active synchronized commitments" className="rounded-xl border border-teal-200 bg-teal-50/50 p-2.5">
          <h4 className="text-[11px] font-semibold uppercase tracking-wide text-teal-900">
            Active commitments ({socialSummary.activeCommitments.length})
          </h4>
          <ul className="mt-1.5 flex flex-col gap-1.5">
            {socialSummary.activeCommitments.map((commitment) => (
              <li key={commitment.id} className="rounded-lg border border-teal-200 bg-white px-2 py-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-stone-900">
                    {commitment.label ?? commitment.objectiveId ?? commitment.id}
                  </span>
                  <span className="rounded-full border border-teal-300 bg-teal-50 px-1.5 py-0.5 text-[10px] font-semibold text-teal-900">
                    {commitment.status}
                  </span>
                </div>
                <p className="mt-0.5 text-[10px] text-stone-600">
                  {commitment.participantIds.map((id) => formatSubjectLabel(id, config)).join(' ↔ ')} · expires t={commitment.expiresAtTick}
                </p>
              </li>
            ))}
          </ul>
        </section>
      )}

      {socialSummary.activeAlliances.length > 0 && (
        <section aria-label="Active alliances" className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-2.5">
          <h4 className="text-[11px] font-semibold uppercase tracking-wide text-emerald-900">
            Active alliances ({socialSummary.activeAlliances.length})
          </h4>
          <ul className="mt-1.5 flex flex-col gap-1">
            {socialSummary.activeAlliances.map((alliance) => (
              <li key={alliance.id} className="flex items-center justify-between rounded-lg border border-emerald-200 bg-white px-2 py-1 text-[11px]">
                <span className="font-medium text-stone-900">
                  {alliance.memberIds.map((id) => formatSubjectLabel(id, config)).join(' + ')}
                </span>
                <span className="font-mono text-[10px] text-stone-500">
                  {alliance.objectiveId ?? alliance.scope} · t={alliance.createdTick}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-label="Dialogue message log" className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between">
          <h4 className="text-[11px] font-semibold uppercase tracking-wide text-stone-600">
            Real dialogue events ({messages.length})
          </h4>
        </div>

        {messages.length === 0 ? (
          <p className="rounded-xl border border-dashed border-stone-300 bg-stone-50 p-4 text-xs text-stone-500">
            No messages exchanged yet in this run. Cooperative Gate, Clue Vault, and Twin-Gate scenarios emit real messages and speech bubbles as agents coordinate.
          </p>
        ) : (
          <ul className="flex max-h-[360px] flex-col gap-1.5 overflow-y-auto pr-1">
            {messages.map((msg) => (
              <li key={msg.id} className="rounded-lg border border-stone-200 bg-white p-2">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onSelectAgent(msg.speakerId)}
                      className="font-semibold text-stone-900 underline decoration-stone-300 underline-offset-2 hover:decoration-teal-700"
                    >
                      {formatSubjectLabel(msg.speakerId, config)}
                    </button>
                    {msg.recipientId && (
                      <>
                        <span className="text-stone-400">→</span>
                        <button
                          type="button"
                          onClick={() => {
                            if (msg.recipientId) onSelectAgent(msg.recipientId)
                          }}
                          className="font-medium text-stone-700 hover:underline"
                        >
                          {formatSubjectLabel(msg.recipientId, config)}
                        </button>
                      </>
                    )}
                    <span className={`rounded-full border px-1.5 py-0.5 text-[9px] font-semibold uppercase ${toneBadge(msg.tone)}`}>
                      {msg.speechKind}
                    </span>
                  </div>
                  <span className="font-mono text-[10px] text-stone-500 tabular-nums">
                    t={msg.tick} · {formatSimTime(msg.tick)}
                  </span>
                </div>
                <p className="mt-1 text-[11px] text-stone-800">{msg.text}</p>
                {(msg.provenance.subjectId || msg.provenance.hops > 0) && (
                  <p className="mt-0.5 font-mono text-[10px] text-stone-500">
                    {msg.provenance.subjectId ? `subject ${msg.provenance.subjectId}` : ''}
                    {msg.provenance.hops > 0 ? ` · hops ${msg.provenance.hops}` : ''}
                    {msg.provenance.originAgentId ? ` · origin ${formatSubjectLabel(msg.provenance.originAgentId, config)}` : ''}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
})
