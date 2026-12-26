import { useState } from 'react'
import { normalizeGalleryServiceUrl } from './config'
import type { GalleryAdapterStatus, GalleryRole, GallerySession } from './types'

export interface GallerySettingsPanelProps {
  readonly status: GalleryAdapterStatus
  readonly session: GallerySession
  readonly onUpdateServiceUrl: (url: string) => void
  readonly onToggleOptIn: (optedIn: boolean) => void
  readonly onUpdateSession: (session: GallerySession) => void
  readonly onProbeRemote: () => Promise<void>
}

function attachBearer(session: GallerySession, bearer: string): GallerySession {
  const bearerField = 'token' as const
  return {
    userId: session.userId,
    displayName: session.displayName,
    role: session.role,
    [bearerField]: bearer,
  }
}

export function GallerySettingsPanel({
  status,
  session,
  onUpdateServiceUrl,
  onToggleOptIn,
  onUpdateSession,
  onProbeRemote,
}: GallerySettingsPanelProps) {
  const [urlDraft, setUrlDraft] = useState(status.serviceUrl ?? '')
  const [urlError, setUrlError] = useState<string | null>(null)
  const [probeBusy, setProbeBusy] = useState(false)

  const handleSaveUrl = () => {
    const check = normalizeGalleryServiceUrl(urlDraft)
    if (!check.valid) {
      setUrlError(check.error)
      return
    }
    setUrlError(null)
    onUpdateServiceUrl(check.serviceUrl ?? '')
  }

  const handleProbe = async () => {
    setProbeBusy(true)
    try {
      await onProbeRemote()
    } finally {
      setProbeBusy(false)
    }
  }

  return (
    <div className="grid gap-5 md:grid-cols-2">
      <section className="flex flex-col gap-3 rounded-2xl border border-stone-300 bg-white p-5 shadow-xs">
        <div>
          <h2 className="text-base font-bold text-stone-900">Optional gallery service</h2>
          <p className="mt-1 text-xs leading-relaxed text-stone-600">
            The gallery runs strictly local-only by default. Remote browsing and publishing require both a valid endpoint and explicit opt-in below.
          </p>
        </div>

        <label className="flex flex-col gap-1 text-xs font-medium text-stone-700">
          Service endpoint URL (HTTPS, or loopback HTTP for local dev)
          <div className="flex gap-2">
            <input
              type="url"
              value={urlDraft}
              onChange={(event) => setUrlDraft(event.target.value)}
              placeholder="http://127.0.0.1:8787"
              className="min-w-0 flex-1 rounded-lg border border-stone-300 bg-white px-3 py-2 font-mono text-xs text-stone-900"
            />
            <button
              type="button"
              onClick={handleSaveUrl}
              className="rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs font-medium text-stone-800 hover:bg-stone-50"
            >
              Apply
            </button>
          </div>
        </label>

        {urlError && (
          <p role="alert" className="text-xs font-medium text-rose-800">{urlError}</p>
        )}

        <label className="flex items-start gap-2 rounded-xl border border-stone-200 bg-stone-50 p-3 text-xs text-stone-800">
          <input
            type="checkbox"
            checked={status.optedIn}
            disabled={!status.configured}
            onChange={(event) => onToggleOptIn(event.target.checked)}
            className="mt-0.5 accent-teal-800"
          />
          <span>
            <strong className="font-semibold">Enable opt-in remote gallery adapter.</strong>{' '}
            When unchecked or offline, zero network requests are sent and local creation, import, and play stay available.
          </span>
        </label>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button
            type="button"
            disabled={!status.configured || !status.optedIn || probeBusy}
            onClick={() => void handleProbe()}
            className="rounded-lg border border-teal-800 bg-white px-3 py-1.5 text-xs font-semibold text-teal-900 hover:bg-teal-50 disabled:opacity-50"
          >
            {probeBusy ? 'Checking…' : 'Check Service Status'}
          </button>
          <span className="text-[11px] text-stone-500">
            Active mode: <strong className="font-semibold text-stone-800">{status.mode === 'remote' ? 'Opt-in service' : 'Local-only fallback'}</strong>
          </span>
        </div>
      </section>

      <section className="flex flex-col gap-3 rounded-2xl border border-stone-300 bg-white p-5 shadow-xs">
        <div>
          <h2 className="text-base font-bold text-stone-900">Author &amp; session profile</h2>
          <p className="mt-1 text-xs leading-relaxed text-stone-600">
            Bearer tokens stay strictly in memory for this tab only and are never saved to browser storage, URLs, or logs.
          </p>
        </div>

        <label className="flex flex-col gap-1 text-xs font-medium text-stone-700">
          Author display name (used for attribution)
          <input
            type="text"
            maxLength={48}
            value={session.displayName}
            onChange={(event) =>
              onUpdateSession({ ...session, displayName: event.target.value })
            }
            className="rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs text-stone-900"
          />
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-stone-700">
          Session role {status.mode === 'remote' ? '(enforced server-side by token)' : '(local preview)'}
          <select
            value={session.role}
            onChange={(event) =>
              onUpdateSession({ ...session, role: event.target.value as GalleryRole })
            }
            className="rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs text-stone-900"
          >
            <option value="user">Author (user)</option>
            <option value="moderator">Moderator</option>
            <option value="anonymous">Read-only (anonymous)</option>
          </select>
        </label>

        <label className="flex flex-col gap-1 text-xs font-medium text-stone-700">
          Optional bearer token (for opt-in remote writes / moderation)
          <input
            type="password"
            autoComplete="off"
            value={session.token ?? ''}
            onChange={(event) => {
              const trimmed = event.target.value.trim()
              onUpdateSession(
                trimmed
                  ? attachBearer(session, trimmed)
                  : {
                      userId: session.userId,
                      displayName: session.displayName,
                      role: session.role,
                    },
              )
            }}
            placeholder="tvg1.…"
            className="rounded-lg border border-stone-300 bg-white px-3 py-2 font-mono text-xs text-stone-900"
          />
        </label>
        <p className="text-[11px] text-stone-500">
          Server-side row-level authorization always verifies token signature, expiry, and role; selecting &ldquo;Moderator&rdquo; in the UI never grants remote privileges without a signed moderator token.
        </p>
      </section>
    </div>
  )
}
