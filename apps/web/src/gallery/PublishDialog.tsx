import { useMemo, useState } from 'react'
import { CURATED_SCENARIOS } from '@traitverse/content/catalog/index'
import { BASE_TRAITS } from '../setup/setupModel'
import { DEFAULT_GALLERY_LIMITS } from './config'
import { GALLERY_LICENSES } from './types'
import type {
  GalleryKind,
  GalleryLicense,
  GalleryPayload,
  PublishItemRequest,
} from './types'
import { parseGalleryPayloadJsonText, parseTagsInput, validateGalleryPayload } from './validation'

export interface PublishDialogProps {
  readonly mode: 'local' | 'remote'
  readonly defaultAuthorName: string
  readonly initialKind?: GalleryKind | undefined
  readonly initialPayload?: GalleryPayload | null | undefined
  readonly initialTitle?: string | undefined
  readonly sourceItemId?: string | undefined
  readonly onPublish: (request: PublishItemRequest) => Promise<void>
  readonly onCancel: () => void
}

export function PublishDialog({
  mode,
  defaultAuthorName,
  initialKind = 'map',
  initialPayload = null,
  initialTitle = '',
  sourceItemId = '',
  onPublish,
  onCancel,
}: PublishDialogProps) {
  const [kind, setKind] = useState<GalleryKind>(initialKind)
  const [title, setTitle] = useState(initialTitle)
  const [summary, setSummary] = useState('')
  const [tagsText, setTagsText] = useState('')
  const [authorName, setAuthorName] = useState(defaultAuthorName || 'Local Creator')
  const [license, setLicense] = useState<GalleryLicense>('MIT')
  const [attributionNote, setAttributionNote] = useState('')
  const [remixSourceId, setRemixSourceId] = useState(sourceItemId)
  const [payloadJson, setPayloadJson] = useState(() =>
    initialPayload ? JSON.stringify(initialPayload, null, 2) : '',
  )
  const [explicitConsent, setExplicitConsent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const maxBytes = kind === 'map'
    ? DEFAULT_GALLERY_LIMITS.maxMapPayloadBytes
    : DEFAULT_GALLERY_LIMITS.maxTraitPayloadBytes

  const payloadPreview = useMemo(() => {
    if (!payloadJson.trim()) return { ok: false as const, message: 'Load a preset or paste validated JSON below.' }
    try {
      const checked = parseGalleryPayloadJsonText(kind, payloadJson)
      return { ok: true as const, bytes: checked.payloadBytes, payload: checked.payload }
    } catch (err) {
      return { ok: false as const, message: err instanceof Error ? err.message : 'Invalid payload.' }
    }
  }, [kind, payloadJson])

  const loadCuratedSample = (index: number) => {
    setError(null)
    if (kind === 'map') {
      const entry = CURATED_SCENARIOS[index] ?? CURATED_SCENARIOS[0]
      if (!entry) return
      setPayloadJson(JSON.stringify(entry.configuration, null, 2))
      if (!title.trim()) setTitle(entry.name)
      if (!summary.trim()) setSummary(entry.description.slice(0, DEFAULT_GALLERY_LIMITS.maxSummaryLength))
    } else {
      const trait = BASE_TRAITS[index] ?? BASE_TRAITS[0]
      if (!trait) return
      setPayloadJson(JSON.stringify(trait, null, 2))
      if (!title.trim()) setTitle(trait.name)
      if (!summary.trim()) setSummary(trait.description.slice(0, DEFAULT_GALLERY_LIMITS.maxSummaryLength))
    }
  }

  const handleSubmit = async () => {
    setError(null)
    if (!explicitConsent) {
      setError('Check the explicit sharing confirmation box before publishing.')
      return
    }
    if (!payloadPreview.ok) {
      setError(payloadPreview.message)
      return
    }
    let tags: readonly string[]
    try {
      tags = parseTagsInput(tagsText)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Invalid tags.')
      return
    }
    const validated = validateGalleryPayload(kind, payloadPreview.payload)
    setBusy(true)
    try {
      await onPublish({
        kind,
        title,
        summary,
        tags,
        attribution: {
          authorName,
          license,
          ...(attributionNote.trim() ? { note: attributionNote.trim() } : {}),
          ...(remixSourceId.trim() ? { sourceItemId: remixSourceId.trim() } : {}),
        },
        payload: validated.payload,
        explicitConsent: true,
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Publishing failed.')
      setBusy(false)
    }
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="publish-gallery-item-title"
      className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-stone-900/50 p-4"
    >
      <div className="my-6 w-full max-w-2xl rounded-2xl border border-stone-300 bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-2 border-b border-stone-200 pb-3">
          <div>
            <h2 id="publish-gallery-item-title" className="text-lg font-bold text-stone-900">
              Publish to {mode === 'remote' ? 'opt-in gallery service' : 'local gallery'}
            </h2>
            <p className="mt-0.5 text-xs text-stone-600">
              {mode === 'remote'
                ? 'Validates locally and again on the server. Requires explicit confirmation before uploading.'
                : 'Saves locally only — nothing is sent over the network.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-stone-300 px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-50"
          >
            Close
          </button>
        </div>

        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-xs font-medium text-stone-700">
            Content type
            <select
              value={kind}
              onChange={(event) => {
                setKind(event.target.value as GalleryKind)
                setExplicitConsent(false)
              }}
              className="rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs text-stone-900"
            >
              <option value="map">Map / Scenario configuration</option>
              <option value="trait">Custom trait definition</option>
            </select>
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-stone-700">
            Title (max {DEFAULT_GALLERY_LIMITS.maxTitleLength} chars)
            <input
              type="text"
              maxLength={DEFAULT_GALLERY_LIMITS.maxTitleLength}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={kind === 'map' ? 'Twin Switch Relay' : 'Steady Planner'}
              className="rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs text-stone-900"
            />
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-stone-700 sm:col-span-2">
            Summary (max {DEFAULT_GALLERY_LIMITS.maxSummaryLength} chars)
            <textarea
              rows={2}
              maxLength={DEFAULT_GALLERY_LIMITS.maxSummaryLength}
              value={summary}
              onChange={(event) => setSummary(event.target.value)}
              placeholder="Briefly describe what this map or trait tests."
              className="rounded-lg border border-stone-300 bg-white p-2 text-xs text-stone-900"
            />
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-stone-700">
            Author attribution name
            <input
              type="text"
              maxLength={DEFAULT_GALLERY_LIMITS.maxAuthorNameLength}
              value={authorName}
              onChange={(event) => setAuthorName(event.target.value)}
              className="rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs text-stone-900"
            />
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-stone-700">
            License
            <select
              value={license}
              onChange={(event) => setLicense(event.target.value as GalleryLicense)}
              className="rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs text-stone-900"
            >
              {GALLERY_LICENSES.map((lic) => (
                <option key={lic} value={lic}>
                  {lic}
                </option>
              ))}
            </select>
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-stone-700">
            Tags (comma-separated, max {DEFAULT_GALLERY_LIMITS.maxTags})
            <input
              type="text"
              value={tagsText}
              onChange={(event) => setTagsText(event.target.value)}
              placeholder="coop, puzzle, beginner"
              className="rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs text-stone-900"
            />
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-stone-700">
            Source / remix item ID (optional)
            <input
              type="text"
              value={remixSourceId}
              onChange={(event) => setRemixSourceId(event.target.value)}
              placeholder="curated_map_coop-gate"
              className="rounded-lg border border-stone-300 bg-white px-3 py-2 font-mono text-xs text-stone-900"
            />
          </label>

          <label className="flex flex-col gap-1 text-xs font-medium text-stone-700 sm:col-span-2">
            Attribution note (optional, max {DEFAULT_GALLERY_LIMITS.maxAttributionNoteLength} chars)
            <input
              type="text"
              maxLength={DEFAULT_GALLERY_LIMITS.maxAttributionNoteLength}
              value={attributionNote}
              onChange={(event) => setAttributionNote(event.target.value)}
              placeholder="Credit original author or note changes made."
              className="rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs text-stone-900"
            />
          </label>
        </div>

        <div className="mt-4 flex flex-col gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-stone-700">
              Payload JSON (raw or <code className="font-mono">traitverse-share</code> envelope)
            </span>
            <button
              type="button"
              onClick={() => loadCuratedSample(0)}
              className="rounded border border-stone-300 bg-stone-50 px-2.5 py-1 text-[11px] font-medium text-stone-700 hover:bg-stone-100"
            >
              Load sample {kind}
            </button>
          </div>
          <textarea
            rows={6}
            value={payloadJson}
            onChange={(event) => setPayloadJson(event.target.value)}
            placeholder={kind === 'map' ? '{ "kind": "configuration", ... }' : '{ "id": "steady_focus", ... }'}
            className="rounded-lg border border-stone-300 bg-stone-50 p-2 font-mono text-[11px] text-stone-900"
          />
          <p className={`text-[11px] font-medium ${payloadPreview.ok ? 'text-emerald-800' : 'text-stone-600'}`}>
            {payloadPreview.ok
              ? `Valid ${kind} payload: ${payloadPreview.bytes.toLocaleString()} / ${maxBytes.toLocaleString()} bytes.`
              : payloadPreview.message}
          </p>
        </div>

        <label className="mt-4 flex items-start gap-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
          <input
            type="checkbox"
            checked={explicitConsent}
            onChange={(event) => setExplicitConsent(event.target.checked)}
            className="mt-0.5 accent-teal-800"
          />
          <span>
            I confirm I have rights to share this content under <strong>{license}</strong> with the attribution above, and I explicitly choose to publish it{' '}
            {mode === 'remote' ? 'to the configured gallery service (subject to moderation and rate limits).' : 'to my local gallery.'}
          </span>
        </label>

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
            className="rounded-lg border border-stone-300 bg-white px-4 py-2 text-xs font-medium text-stone-800 hover:bg-stone-50"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy || !explicitConsent || !payloadPreview.ok}
            onClick={() => void handleSubmit()}
            className="rounded-lg border border-teal-800 bg-teal-800 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-900 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busy ? 'Publishing…' : (mode === 'remote' ? 'Publish to Service' : 'Save to Local Gallery')}
          </button>
        </div>
      </div>
    </div>
  )
}
