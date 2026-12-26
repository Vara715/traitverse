import { useCallback, useEffect, useMemo, useState } from 'react'
import type { Configuration, TraitDefinition } from '@traitverse/schema/index'
import { getStorage } from '../storage/index'
import { readConfiguredGalleryServiceUrl } from './config'
import { DeleteConfirmDialog } from './DeleteConfirmDialog'
import { toGalleryErrorInfo } from './errors'
import { GalleryItemDetail } from './GalleryItemDetail'
import { GallerySettingsPanel } from './GallerySettingsPanel'
import {
  createStorageGalleryPersistence,
  readGalleryOptInPreference,
  writeGalleryOptInPreference,
} from './localStore'
import { ModerationPanel } from './ModerationPanel'
import { PublishDialog } from './PublishDialog'
import { ReportDialog } from './ReportDialog'
import {
  createResilientGalleryController,
  isDisconnectedGalleryError,
} from './resilientAdapter'
import type { ResilientGalleryController } from './resilientAdapter'
import type {
  CreateReportRequest,
  GalleryAdapterStatus,
  GalleryItemRecord,
  GalleryItemSummary,
  GalleryKind,
  GalleryPayload,
  GalleryReportRecord,
  GallerySession,
  GallerySort,
  ModerationAction,
  ModerationEventRecord,
  PublishItemRequest,
} from './types'

type GalleryTab = 'browse' | 'mine' | 'moderation' | 'settings'

export interface GalleryViewProps {
  readonly controller?: ResilientGalleryController | undefined
  readonly initialServiceUrl?: string | null | undefined
  readonly onLaunchScenario?: ((payload: {
    readonly config: Configuration
    readonly templateSetLabel: string
    readonly autoResume: boolean
  }) => void) | undefined
  readonly onEditScenario?: ((config: Configuration, name: string) => void) | undefined
  readonly onImportTrait?: ((trait: TraitDefinition) => void) | undefined
  readonly publishDraft?: {
    readonly kind: GalleryKind
    readonly payload: GalleryPayload
    readonly title?: string | undefined
  } | null | undefined
}

const DEFAULT_SESSION: GallerySession = {
  userId: 'local_author',
  displayName: 'Local Author',
  role: 'user',
}

const CONNECTION_BADGE: Readonly<Record<GalleryAdapterStatus['connection'], { readonly label: string; readonly className: string }>> = {
  'local-only': { label: 'Local-only fallback', className: 'border-stone-300 bg-stone-100 text-stone-800' },
  'opt-in-disabled': { label: 'Remote disabled (local active)', className: 'border-stone-300 bg-stone-100 text-stone-800' },
  offline: { label: 'Offline · local fallback active', className: 'border-amber-300 bg-amber-50 text-amber-900' },
  connected: { label: 'Opt-in service connected', className: 'border-emerald-300 bg-emerald-50 text-emerald-900' },
  error: { label: 'Service error · local active', className: 'border-rose-300 bg-rose-50 text-rose-900' },
}

export function GalleryView({
  controller: injectedController,
  initialServiceUrl,
  onLaunchScenario,
  onEditScenario,
  onImportTrait,
  publishDraft = null,
}: GalleryViewProps) {
  const controller = useMemo(() => {
    if (injectedController) return injectedController
    const configured = readConfiguredGalleryServiceUrl(initialServiceUrl)
    return createResilientGalleryController({
      serviceUrl: configured.serviceUrl,
      optedIn: configured.valid && Boolean(configured.serviceUrl) && readGalleryOptInPreference(),
      localOptions: {
        persistence: createStorageGalleryPersistence(getStorage()),
      },
    })
  }, [injectedController, initialServiceUrl])

  const [adapterStatus, setAdapterStatus] = useState<GalleryAdapterStatus>(() => controller.status)
  const [session, setSession] = useState<GallerySession>(DEFAULT_SESSION)
  const [tab, setTab] = useState<GalleryTab>('browse')
  const [kindFilter, setKindFilter] = useState<GalleryKind | ''>('')
  const [searchQuery, setSearchQuery] = useState('')
  const [sortOrder, setSortOrder] = useState<GallerySort>('newest')
  const [items, setItems] = useState<readonly GalleryItemSummary[]>([])
  const [totalItems, setTotalItems] = useState(0)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [selectedItem, setSelectedItem] = useState<GalleryItemRecord | null>(null)
  const [showPublish, setShowPublish] = useState(false)
  const [reportTarget, setReportTarget] = useState<GalleryItemSummary | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<GalleryItemSummary | null>(null)
  const [reports, setReports] = useState<readonly GalleryReportRecord[]>([])
  const [modItems, setModItems] = useState<readonly GalleryItemSummary[]>([])
  const [auditEvents, setAuditEvents] = useState<readonly ModerationEventRecord[]>([])
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)
  const [activeMode, setActiveMode] = useState<'local' | 'remote'>(() => controller.active.mode)

  const syncStatus = useCallback(() => {
    setActiveMode(controller.active.mode)
    setAdapterStatus(controller.status)
  }, [controller])

  const loadItems = useCallback(
    async (opts?: { readonly appendCursor?: string | null | undefined; readonly forceLocal?: boolean | undefined }) => {
      setLoading(true)
      setErrorMessage(null)
      const adapter = opts?.forceLocal ? controller.local : controller.active
      const query = {
        ...(kindFilter ? { kind: kindFilter } : {}),
        ...(searchQuery.trim() ? { q: searchQuery.trim() } : {}),
        sort: sortOrder,
        ...(tab === 'mine' ? { owner: 'me' } : {}),
        limit: 20,
        ...(opts?.appendCursor ? { cursor: opts.appendCursor } : {}),
      }
      try {
        const res = await adapter.listItems(query, session)
        setActiveMode(adapter.mode)
        setItems((prev) => (opts?.appendCursor ? [...prev, ...res.items] : res.items))
        setTotalItems(res.total)
        setNextCursor(res.nextCursor)
      } catch (err) {
        if (adapter.mode === 'remote' && isDisconnectedGalleryError(err)) {
          controller.markConnection('offline', toGalleryErrorInfo(err).message)
          syncStatus()
          const fallback = await controller.local.listItems(query, session)
          setActiveMode('local')
          setItems((prev) => (opts?.appendCursor ? [...prev, ...fallback.items] : fallback.items))
          setTotalItems(fallback.total)
          setNextCursor(fallback.nextCursor)
          setStatusMessage('Service unreachable — showing local gallery so creation, import, and play continue offline.')
        } else {
          setErrorMessage(toGalleryErrorInfo(err).message)
        }
      } finally {
        setLoading(false)
      }
    },
    [controller, kindFilter, searchQuery, session, sortOrder, syncStatus, tab],
  )

  const loadModeration = useCallback(async () => {
    if (session.role !== 'moderator') return
    setErrorMessage(null)
    const adapter = controller.active
    try {
      const [itemsRes, reportsRes, auditRes] = await Promise.all([
        adapter.listItems({ limit: 50 }, session),
        adapter.listReports({ limit: 50 }, session),
        adapter.listAuditLog({ limit: 50 }, session),
      ])
      setModItems(itemsRes.items)
      setReports(reportsRes.reports)
      setAuditEvents(auditRes.events)
    } catch (err) {
      if (adapter.mode === 'remote' && isDisconnectedGalleryError(err)) {
        controller.markConnection('offline', toGalleryErrorInfo(err).message)
        syncStatus()
      }
      setErrorMessage(toGalleryErrorInfo(err).message)
    }
  }, [controller, session, syncStatus])

  useEffect(() => {
    let active = true
    queueMicrotask(() => {
      if (!active) return
      if (tab === 'browse' || tab === 'mine') {
        void loadItems()
      } else if (tab === 'moderation' && session.role === 'moderator') {
        void loadModeration()
      }
    })
    return () => {
      active = false
    }
  }, [loadItems, loadModeration, session.role, tab])

  useEffect(() => {
    if (typeof window === 'undefined') return
    const onOffline = () => {
      if (controller.status.optedIn) {
        controller.markConnection('offline', 'Browser went offline.')
        syncStatus()
      }
    }
    const onOnline = () => {
      if (controller.status.optedIn && controller.status.configured) {
        controller.markConnection('connected', null)
        syncStatus()
      }
    }
    window.addEventListener('offline', onOffline)
    window.addEventListener('online', onOnline)
    return () => {
      window.removeEventListener('offline', onOffline)
      window.removeEventListener('online', onOnline)
    }
  }, [controller, syncStatus])

  const handleOpenItem = async (summary: GalleryItemSummary) => {
    setErrorMessage(null)
    const adapter = summary.source === 'remote' ? (controller.remote ?? controller.local) : controller.local
    try {
      const detail = await adapter.getItem(summary.id, session)
      setSelectedItem(detail)
    } catch (err) {
      setErrorMessage(toGalleryErrorInfo(err).message)
    }
  }

  const handlePublish = async (request: PublishItemRequest) => {
    setErrorMessage(null)
    const targetAdapter = controller.active
    const created = await targetAdapter.publishItem(request, session)
    setShowPublish(false)
    setSelectedItem(created)
    setStatusMessage(
      targetAdapter.mode === 'remote'
        ? `Published "${created.title}" (${created.status}) to the opt-in gallery service.`
        : `Saved "${created.title}" to your local gallery (not uploaded externally).`,
    )
    await loadItems()
  }

  const handleDelete = async () => {
    if (!deleteTarget) return
    const adapter = deleteTarget.source === 'remote' ? (controller.remote ?? controller.local) : controller.local
    await adapter.deleteItem(deleteTarget.id, session)
    const removedTitle = deleteTarget.title
    if (selectedItem?.id === deleteTarget.id) setSelectedItem(null)
    setDeleteTarget(null)
    setStatusMessage(`Deleted "${removedTitle}".`)
    await loadItems()
    if (tab === 'moderation' && session.role === 'moderator') {
      await loadModeration()
    }
  }

  const handleReport = async (request: CreateReportRequest) => {
    if (!reportTarget) return
    const adapter = reportTarget.source === 'remote' ? (controller.remote ?? controller.local) : controller.local
    const res = await adapter.reportItem(reportTarget.id, request, session)
    setReportTarget(null)
    setStatusMessage(
      res.itemStatus === 'hidden'
        ? 'Report submitted. Item was automatically hidden pending moderator review.'
        : 'Report submitted for moderator review.',
    )
    await loadItems()
  }

  const handleModerate = async (itemId: string, action: ModerationAction, note: string) => {
    const res = await controller.active.moderateItem(itemId, { action, note }, session)
    setStatusMessage(`Applied "${action}" to "${res.item.title}" (${res.item.status}).`)
    if (selectedItem?.id === itemId) setSelectedItem(res.item)
    await loadModeration()
    await loadItems()
  }

  const handleResolveReport = async (
    reportId: string,
    resolution: 'dismissed' | 'actioned',
    itemAction: ModerationAction | undefined,
    note: string,
  ) => {
    await controller.active.resolveReport(
      reportId,
      { resolution, ...(itemAction ? { itemAction } : {}), note },
      session,
    )
    setStatusMessage(`Report marked ${resolution}.`)
    await loadModeration()
    await loadItems()
  }

  const handleCopyJson = (item: GalleryItemRecord) => {
    const json = JSON.stringify(item.payload, null, 2)
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(json).then(
        () => setStatusMessage(`Copied JSON payload for "${item.title}".`),
        () => setStatusMessage(`Prepared JSON for "${item.title}" (clipboard unavailable).`),
      )
    } else {
      setStatusMessage(`Clipboard API unavailable; export "${item.title}" from the Sharing view.`)
    }
  }

  const handleProbeRemote = async () => {
    if (!controller.remote) return
    setErrorMessage(null)
    try {
      const meta = await controller.remote.getMeta()
      controller.markConnection('connected', null)
      syncStatus()
      setStatusMessage(
        `Connected to gallery service (protocol v${meta.protocolVersion}, initialStatus=${meta.initialStatus}, quota=${meta.limits.maxItemsPerUser}/author).`,
      )
    } catch (err) {
      const info = toGalleryErrorInfo(err)
      controller.markConnection(isDisconnectedGalleryError(err) ? 'offline' : 'error', info.message)
      syncStatus()
      setErrorMessage(info.message)
    }
  }

  const badge = CONNECTION_BADGE[adapterStatus.connection]

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-5 px-6 py-8">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-stone-300 pb-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-teal-800">
            Opt-in community sharing · Local-first
          </p>
          <h1 className="mt-1 font-serif text-4xl tracking-tight text-stone-900">Gallery</h1>
          <p className="mt-1 text-sm text-stone-600">
            Browse attributed maps and custom traits, save locally offline, or explicitly publish through the optional service adapter.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className={`rounded-full border px-3 py-1 text-[11px] font-semibold ${badge.className}`}>
            {badge.label}
          </span>
          <button
            type="button"
            onClick={() => setShowPublish(true)}
            className="rounded-lg border border-teal-800 bg-teal-800 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
          >
            Publish Map or Trait
          </button>
        </div>
      </div>

      {statusMessage && (
        <div role="status" className="flex items-center justify-between gap-2 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-950">
          <span>{statusMessage}</span>
          <button
            type="button"
            onClick={() => setStatusMessage(null)}
            className="rounded border border-emerald-400 bg-white px-2 py-0.5 text-[11px] text-emerald-900"
          >
            Dismiss
          </button>
        </div>
      )}

      {errorMessage && (
        <div role="alert" className="flex items-center justify-between gap-2 rounded-xl border border-rose-300 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-900">
          <span>{errorMessage}</span>
          <button
            type="button"
            onClick={() => setErrorMessage(null)}
            className="rounded border border-rose-400 bg-white px-2 py-0.5 text-[11px] text-rose-900"
          >
            Dismiss
          </button>
        </div>
      )}

      <nav aria-label="Gallery sections" className="flex flex-wrap gap-1.5">
        {([
          { id: 'browse', label: 'Browse' },
          { id: 'mine', label: 'My Submissions' },
          ...(session.role === 'moderator' ? [{ id: 'moderation' as const, label: 'Moderation' }] : []),
          { id: 'settings', label: 'Service & Offline' },
        ] as const).map((entry) => {
          const active = tab === entry.id
          return (
            <button
              key={entry.id}
              type="button"
              aria-current={active ? 'page' : undefined}
              onClick={() => setTab(entry.id)}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold ${
                active
                  ? 'bg-teal-800 text-white'
                  : 'border border-stone-300 bg-white text-stone-700 hover:bg-stone-50'
              }`}
            >
              {entry.label}
            </button>
          )
        })}
      </nav>

      {selectedItem && (
        <GalleryItemDetail
          item={selectedItem}
          session={session}
          onClose={() => setSelectedItem(null)}
          onLaunchMap={
            onLaunchScenario
              ? (config, label) => onLaunchScenario({ config, templateSetLabel: label, autoResume: true })
              : undefined
          }
          onEditMap={onEditScenario}
          onImportTrait={onImportTrait}
          onCopyJson={handleCopyJson}
          onReport={(item) => setReportTarget(item)}
          onDelete={(item) => setDeleteTarget(item)}
          onModerate={
            session.role === 'moderator'
              ? (item, action) => void handleModerate(item.id, action, '')
              : undefined
          }
        />
      )}

      {(tab === 'browse' || tab === 'mine') && (
        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-stone-300 bg-white p-3">
            <input
              type="search"
              aria-label="Search gallery"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Search title, author, or tag…"
              className="min-w-48 flex-1 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs text-stone-900"
            />
            <select
              aria-label="Filter by content type"
              value={kindFilter}
              onChange={(event) => setKindFilter(event.target.value as GalleryKind | '')}
              className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-stone-900"
            >
              <option value="">All types</option>
              <option value="map">Maps</option>
              <option value="trait">Traits</option>
            </select>
            <select
              aria-label="Sort gallery items"
              value={sortOrder}
              onChange={(event) => setSortOrder(event.target.value as GallerySort)}
              className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs text-stone-900"
            >
              <option value="newest">Newest</option>
              <option value="oldest">Oldest</option>
              <option value="title">Title (A–Z)</option>
            </select>
            <button
              type="button"
              onClick={() => void loadItems()}
              className="rounded-lg border border-stone-300 bg-stone-50 px-3 py-1.5 text-xs font-medium text-stone-800 hover:bg-stone-100"
            >
              Refresh
            </button>
          </div>

          <p className="text-xs text-stone-600 tabular-nums">
            Showing {items.length} of {totalItems} items ({activeMode === 'remote' ? 'opt-in service' : 'local fallback'}).
          </p>

          {loading && items.length === 0 ? (
            <p className="rounded-xl border border-stone-200 bg-white p-6 text-center text-xs text-stone-500">
              Loading gallery items…
            </p>
          ) : items.length === 0 ? (
            <p className="rounded-xl border border-stone-200 bg-white p-6 text-center text-xs text-stone-500">
              {tab === 'mine'
                ? 'You have not published any items yet.'
                : 'No gallery items matched your filters.'}
            </p>
          ) : (
            <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
              {items.map((item) => (
                <article
                  key={item.id}
                  className="flex flex-col justify-between rounded-xl border border-stone-300 bg-white p-4 shadow-xs"
                >
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="rounded-full border border-stone-200 bg-stone-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-stone-700">
                        {item.kind}
                      </span>
                      <span className="font-mono text-[10px] text-stone-500">
                        {item.status} · {item.attribution.license}
                      </span>
                    </div>
                    <h2 className="mt-2 text-sm font-bold text-stone-900">{item.title}</h2>
                    {item.summary && (
                      <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-stone-600">
                        {item.summary}
                      </p>
                    )}
                    <p className="mt-2 text-[11px] text-stone-500">
                      By <span className="font-medium text-stone-800">{item.attribution.authorName}</span>
                      {item.source === 'curated' ? ' · Curated local' : ''}
                    </p>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-stone-200 pt-2.5">
                    <button
                      type="button"
                      onClick={() => void handleOpenItem(item)}
                      className="rounded-md border border-teal-800 bg-white px-2.5 py-1 text-[11px] font-semibold text-teal-900 hover:bg-teal-50"
                    >
                      Inspect
                    </button>
                    {item.source !== 'curated' && session.role !== 'anonymous' && (
                      <button
                        type="button"
                        onClick={() => setReportTarget(item)}
                        className="rounded-md border border-stone-300 bg-white px-2.5 py-1 text-[11px] font-medium text-stone-700 hover:bg-stone-50"
                      >
                        Report
                      </button>
                    )}
                    {item.source !== 'curated' &&
                      (session.role === 'moderator' || session.userId === item.attribution.authorId) && (
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(item)}
                          className="rounded-md border border-rose-300 bg-white px-2.5 py-1 text-[11px] font-medium text-rose-800 hover:bg-rose-50"
                        >
                          Delete
                        </button>
                      )}
                  </div>
                </article>
              ))}
            </div>
          )}

          {nextCursor && (
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadItems({ appendCursor: nextCursor })}
              className="self-center rounded-lg border border-stone-300 bg-white px-4 py-2 text-xs font-semibold text-stone-800 hover:bg-stone-50 disabled:opacity-50"
            >
              {loading ? 'Loading…' : 'Load More'}
            </button>
          )}
        </div>
      )}

      {tab === 'moderation' && session.role === 'moderator' && (
        <ModerationPanel
          items={modItems}
          reports={reports}
          auditEvents={auditEvents}
          onRefresh={loadModeration}
          onModerateItem={handleModerate}
          onResolveReport={handleResolveReport}
        />
      )}

      {tab === 'settings' && (
        <GallerySettingsPanel
          status={adapterStatus}
          session={session}
          onUpdateServiceUrl={(url) => {
            controller.setServiceUrl(url)
            syncStatus()
          }}
          onToggleOptIn={(optedIn) => {
            writeGalleryOptInPreference(optedIn)
            controller.setOptedIn(optedIn)
            syncStatus()
          }}
          onUpdateSession={setSession}
          onProbeRemote={handleProbeRemote}
        />
      )}

      {showPublish && (
        <PublishDialog
          mode={controller.active.mode}
          defaultAuthorName={session.displayName}
          initialKind={publishDraft?.kind}
          initialPayload={publishDraft?.payload}
          initialTitle={publishDraft?.title}
          onPublish={handlePublish}
          onCancel={() => setShowPublish(false)}
        />
      )}

      {reportTarget && (
        <ReportDialog
          item={reportTarget}
          onSubmit={handleReport}
          onCancel={() => setReportTarget(null)}
        />
      )}

      {deleteTarget && (
        <DeleteConfirmDialog
          item={deleteTarget}
          isRemote={deleteTarget.source === 'remote'}
          onConfirm={handleDelete}
          onCancel={() => setDeleteTarget(null)}
        />
      )}
    </main>
  )
}
