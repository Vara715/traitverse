import type { Configuration, TraitDefinition } from '@traitverse/schema/index'
import type { GalleryItemRecord, GalleryPayload, GallerySession, ModerationAction } from './types'

export interface GalleryItemDetailProps {
  readonly item: GalleryItemRecord
  readonly session: GallerySession
  readonly onClose: () => void
  readonly onLaunchMap?: ((config: Configuration, label: string) => void) | undefined
  readonly onEditMap?: ((config: Configuration, name: string) => void) | undefined
  readonly onImportTrait?: ((trait: TraitDefinition) => void) | undefined
  readonly onCopyJson: (item: GalleryItemRecord) => void
  readonly onReport: (item: GalleryItemRecord) => void
  readonly onDelete: (item: GalleryItemRecord) => void
  readonly onModerate?: ((item: GalleryItemRecord, action: ModerationAction) => void) | undefined
}

const STATUS_BADGE: Readonly<Record<GalleryItemRecord['status'], string>> = {
  published: 'border-emerald-300 bg-emerald-50 text-emerald-900',
  pending: 'border-amber-300 bg-amber-50 text-amber-900',
  hidden: 'border-orange-300 bg-orange-50 text-orange-900',
  removed: 'border-rose-300 bg-rose-50 text-rose-900',
}

function isConfigurationPayload(payload: GalleryPayload): payload is Configuration {
  return 'configVersion' in payload
}

export function GalleryItemDetail({
  item,
  session,
  onClose,
  onLaunchMap,
  onEditMap,
  onImportTrait,
  onCopyJson,
  onReport,
  onDelete,
  onModerate,
}: GalleryItemDetailProps) {
  const isCurated = item.source === 'curated'
  const isOwner = session.role !== 'anonymous' && session.userId === item.attribution.authorId
  const isModerator = session.role === 'moderator'
  const canDelete = !isCurated && (isOwner || isModerator)
  const canModerate = !isCurated && isModerator && Boolean(onModerate)

  return (
    <section
      aria-label={`Details for ${item.title}`}
      className="flex flex-col gap-4 rounded-2xl border border-stone-300 bg-white p-5 shadow-xs"
    >
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-stone-200 pb-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-full border border-stone-300 bg-stone-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-stone-700">
              {item.kind}
            </span>
            <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${STATUS_BADGE[item.status]}`}>
              {item.status}
            </span>
            {isCurated && (
              <span className="rounded-full border border-teal-300 bg-teal-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-teal-900">
                Curated local
              </span>
            )}
          </div>
          <h2 className="mt-1.5 text-xl font-bold text-stone-900">{item.title}</h2>
          {item.summary && <p className="mt-1 text-xs leading-relaxed text-stone-600">{item.summary}</p>}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg border border-stone-300 bg-white px-3 py-1 text-xs font-medium text-stone-700 hover:bg-stone-50"
        >
          Close
        </button>
      </div>

      <dl className="grid gap-3 rounded-xl border border-stone-200 bg-stone-50 p-3.5 text-xs sm:grid-cols-2">
        <div>
          <dt className="text-[10px] font-semibold uppercase tracking-wide text-stone-500">Attribution</dt>
          <dd className="mt-0.5 font-medium text-stone-900">
            {item.attribution.authorName}{' '}
            <span className="font-mono text-[10px] text-stone-500">({item.attribution.authorId})</span>
          </dd>
        </div>
        <div>
          <dt className="text-[10px] font-semibold uppercase tracking-wide text-stone-500">License</dt>
          <dd className="mt-0.5 font-medium text-stone-900">{item.attribution.license}</dd>
        </div>
        {item.attribution.note && (
          <div className="sm:col-span-2">
            <dt className="text-[10px] font-semibold uppercase tracking-wide text-stone-500">Attribution note</dt>
            <dd className="mt-0.5 text-stone-700">{item.attribution.note}</dd>
          </div>
        )}
        {item.attribution.sourceItemId && (
          <div>
            <dt className="text-[10px] font-semibold uppercase tracking-wide text-stone-500">Remix source</dt>
            <dd className="mt-0.5 font-mono text-[11px] text-stone-800">{item.attribution.sourceItemId}</dd>
          </div>
        )}
        <div>
          <dt className="text-[10px] font-semibold uppercase tracking-wide text-stone-500">Payload</dt>
          <dd className="mt-0.5 font-mono text-[11px] text-stone-800 tabular-nums">
            {item.payloadBytes.toLocaleString()} bytes · sha256:{item.contentHash.slice(0, 12)}…
          </dd>
        </div>
      </dl>

      {isConfigurationPayload(item.payload) ? (
        <div className="rounded-xl border border-teal-200 bg-teal-50/50 p-3.5 text-xs text-teal-950">
          <p className="font-semibold">Scenario summary</p>
          <p className="mt-1 font-mono text-[11px]">
            {item.payload.scenario.width}×{item.payload.scenario.height} · seed {item.payload.seed} ·{' '}
            {item.payload.characters.length} agents · {item.payload.scenario.objects.length} objects ·{' '}
            {item.payload.scenario.objectives.length} objectives
          </p>
        </div>
      ) : (
        <div className="rounded-xl border border-stone-200 bg-stone-50 p-3.5 text-xs">
          <div className="flex items-center gap-2">
            <span
              aria-hidden="true"
              className="size-3 rounded-full border border-stone-900/40"
              style={{ backgroundColor: item.payload.color }}
            />
            <span className="font-semibold text-stone-900">{item.payload.name}</span>
            <span className="font-mono text-[11px] text-stone-500">{item.payload.id}</span>
          </div>
          <ul className="mt-2 grid grid-cols-2 gap-1.5 sm:grid-cols-3">
            {item.payload.modifiers.map((mod) => (
              <li key={mod.dimension} className="flex items-center justify-between rounded bg-white px-2 py-1 text-[11px]">
                <span className="text-stone-600">{mod.dimension}</span>
                <span className="font-mono font-semibold text-stone-900 tabular-nums">
                  {mod.value >= 0 ? '+' : ''}{mod.value.toFixed(2)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {item.tags.length > 0 && (
        <ul className="flex flex-wrap gap-1.5" aria-label="Item tags">
          {item.tags.map((tag) => (
            <li key={tag} className="rounded-full border border-stone-200 bg-stone-50 px-2.5 py-0.5 text-[11px] font-medium text-stone-700">
              #{tag}
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-2 border-t border-stone-200 pt-3">
        {isConfigurationPayload(item.payload) && onLaunchMap && (
          <button
            type="button"
            onClick={() => onLaunchMap(item.payload as Configuration, `Gallery: ${item.title}`)}
            className="rounded-lg border border-teal-800 bg-teal-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-900"
          >
            Play Map
          </button>
        )}
        {isConfigurationPayload(item.payload) && onEditMap && (
          <button
            type="button"
            onClick={() => onEditMap(item.payload as Configuration, item.title)}
            className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-800 hover:bg-stone-50"
          >
            Open in Editor
          </button>
        )}
        {!isConfigurationPayload(item.payload) && onImportTrait && (
          <button
            type="button"
            onClick={() => onImportTrait(item.payload as TraitDefinition)}
            className="rounded-lg border border-teal-800 bg-teal-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-900"
          >
            Import Trait
          </button>
        )}
        <button
          type="button"
          onClick={() => onCopyJson(item)}
          className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-800 hover:bg-stone-50"
        >
          Copy JSON
        </button>
        {!isCurated && session.role !== 'anonymous' && (
          <button
            type="button"
            onClick={() => onReport(item)}
            className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-900 hover:bg-amber-100"
          >
            Report
          </button>
        )}
        {canDelete && (
          <button
            type="button"
            onClick={() => onDelete(item)}
            className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-900 hover:bg-rose-100"
          >
            Delete
          </button>
        )}
      </div>

      {canModerate && onModerate && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-indigo-200 bg-indigo-50/50 p-3">
          <span className="text-[11px] font-semibold uppercase tracking-wide text-indigo-900">
            Moderation controls
          </span>
          {(item.status === 'pending' || item.status === 'hidden') && (
            <button
              type="button"
              onClick={() => onModerate(item, item.status === 'hidden' ? 'restore' : 'approve')}
              className="rounded-md border border-emerald-400 bg-white px-2.5 py-1 text-[11px] font-semibold text-emerald-900 hover:bg-emerald-50"
            >
              {item.status === 'hidden' ? 'Restore' : 'Approve'}
            </button>
          )}
          {(item.status === 'pending' || item.status === 'published') && (
            <button
              type="button"
              onClick={() => onModerate(item, 'hide')}
              className="rounded-md border border-amber-400 bg-white px-2.5 py-1 text-[11px] font-semibold text-amber-900 hover:bg-amber-50"
            >
              Hide
            </button>
          )}
          {item.status !== 'removed' && (
            <button
              type="button"
              onClick={() => onModerate(item, 'remove')}
              className="rounded-md border border-rose-400 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-900 hover:bg-rose-50"
            >
              Remove
            </button>
          )}
        </div>
      )}
    </section>
  )
}
