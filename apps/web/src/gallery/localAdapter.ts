import { DEFAULT_GALLERY_LIMITS, MAX_LOCAL_ITEMS } from './config'
import { GalleryError } from './errors'
import {
  createMemoryGalleryPersistence,
} from './localStore'
import type { LocalGalleryPersistence } from './localStore'
import { buildCuratedGallerySeed } from './seed'
import {
  GALLERY_KINDS,
  GALLERY_LICENSES,
  GALLERY_PROTOCOL_VERSION,
  REPORT_REASONS,
} from './types'
import type {
  CreateReportRequest,
  GalleryAdapter,
  GalleryItemRecord,
  GalleryItemSummary,
  GalleryLimits,
  GalleryMeta,
  GalleryReportRecord,
  GallerySession,
  GalleryStatus,
  ListAuditResponse,
  ListItemsQuery,
  ListItemsResponse,
  ListReportsQuery,
  ListReportsResponse,
  ModerateItemRequest,
  ModerationAction,
  ModerationEventRecord,
  PublishItemRequest,
  ResolveReportRequest,
} from './types'
import {
  assertGalleryItemId,
  computeContentHash,
  validateModerationInput,
  validatePublishInput,
  validateReportInput,
  validateResolveReportInput,
} from './validation'

const MODERATION_TRANSITIONS: Readonly<Record<GalleryStatus, Readonly<Partial<Record<ModerationAction, GalleryStatus>>>>> = {
  pending: { approve: 'published', hide: 'hidden', remove: 'removed' },
  published: { hide: 'hidden', remove: 'removed' },
  hidden: { approve: 'published', restore: 'published', remove: 'removed' },
  removed: { restore: 'hidden' },
}

export interface LocalGalleryAdapterOptions {
  readonly persistence?: LocalGalleryPersistence | undefined
  readonly includeCuratedSeed?: boolean | undefined
  readonly initialStatus?: 'pending' | 'published' | undefined
  readonly limits?: GalleryLimits | undefined
  readonly now?: (() => string) | undefined
  readonly createId?: ((prefix: string) => string) | undefined
}

function defaultCreateId(prefix: string): string {
  const random = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().replaceAll('-', '').slice(0, 12)
    : `${Date.now().toString(36)}${Math.floor(Math.random() * 0xffff_ffff).toString(36)}`
  return `${prefix}_${random}`
}

function toSummary(item: GalleryItemRecord, session: GallerySession | null | undefined): GalleryItemSummary {
  const isMod = session?.role === 'moderator'
  const isOwner = Boolean(session && session.userId === item.attribution.authorId)
  return {
    id: item.id,
    kind: item.kind,
    title: item.title,
    summary: item.summary,
    tags: item.tags,
    attribution: item.attribution,
    status: item.status,
    payloadBytes: item.payloadBytes,
    contentHash: item.contentHash,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    source: item.source ?? 'local',
    ...(isMod || isOwner ? { openReportCount: item.openReportCount ?? 0 } : {}),
  }
}

function canRead(item: GalleryItemRecord, session: GallerySession | null | undefined): boolean {
  if (item.status === 'published') return true
  if (!session || session.role === 'anonymous') return false
  if (session.role === 'moderator') return true
  return item.attribution.authorId === session.userId && item.status !== 'removed'
}

/**
 * Local-only gallery fallback. Never performs network requests or WebSockets.
 * Supports offline browsing of curated + local items, explicit local publishing,
 * attribution, reporting, local moderation preview, and deletion.
 */
export class LocalGalleryAdapter implements GalleryAdapter {
  readonly mode = 'local' as const
  private readonly persistence: LocalGalleryPersistence
  private readonly curatedSeed: readonly GalleryItemRecord[]
  private readonly initialStatus: 'pending' | 'published'
  private readonly limits: GalleryLimits
  private readonly now: () => string
  private readonly createId: (prefix: string) => string
  private hydrated = false
  private items: GalleryItemRecord[] = []
  private reports: GalleryReportRecord[] = []
  private auditLog: ModerationEventRecord[] = []

  constructor(options?: LocalGalleryAdapterOptions) {
    this.persistence = options?.persistence ?? createMemoryGalleryPersistence()
    this.curatedSeed = options?.includeCuratedSeed === false ? [] : buildCuratedGallerySeed()
    this.initialStatus = options?.initialStatus ?? 'published'
    this.limits = options?.limits ?? DEFAULT_GALLERY_LIMITS
    this.now = options?.now ?? (() => new Date().toISOString())
    this.createId = options?.createId ?? defaultCreateId
  }

  private async ensureHydrated(): Promise<void> {
    if (this.hydrated) return
    const snapshot = await this.persistence.load()
    this.items = [...snapshot.items]
    this.reports = [...snapshot.reports]
    this.auditLog = [...snapshot.auditLog]
    this.hydrated = true
  }

  private async persist(): Promise<void> {
    await this.persistence.save({
      version: 1,
      items: this.items,
      reports: this.reports,
      auditLog: this.auditLog.slice(-500),
    })
  }

  private allItems(): readonly GalleryItemRecord[] {
    return [...this.items, ...this.curatedSeed]
  }

  private pushAudit(entry: Omit<ModerationEventRecord, 'id' | 'createdAt'>): ModerationEventRecord {
    const event: ModerationEventRecord = {
      ...entry,
      id: this.createId('evt'),
      createdAt: this.now(),
    }
    this.auditLog = [...this.auditLog.slice(-499), event]
    return event
  }

  async getMeta(): Promise<GalleryMeta> {
    return {
      protocolVersion: GALLERY_PROTOCOL_VERSION,
      kinds: GALLERY_KINDS,
      licenses: GALLERY_LICENSES,
      reportReasons: REPORT_REASONS,
      initialStatus: this.initialStatus,
      authRequiredForPublish: false,
      allowAnonReports: false,
      limits: {
        maxMapPayloadBytes: this.limits.maxMapPayloadBytes,
        maxTraitPayloadBytes: this.limits.maxTraitPayloadBytes,
        maxPublishRequestBytes: this.limits.maxPublishRequestBytes,
        maxReportRequestBytes: this.limits.maxReportRequestBytes,
        maxModerationRequestBytes: this.limits.maxModerationRequestBytes,
        maxTitleLength: this.limits.maxTitleLength,
        maxSummaryLength: this.limits.maxSummaryLength,
        maxAuthorNameLength: this.limits.maxAuthorNameLength,
        maxAttributionNoteLength: this.limits.maxAttributionNoteLength,
        maxTags: this.limits.maxTags,
        maxTagLength: this.limits.maxTagLength,
        maxReportDetailsLength: this.limits.maxReportDetailsLength,
        maxModerationNoteLength: this.limits.maxModerationNoteLength,
        maxPageLimit: this.limits.maxPageLimit,
        maxItemsPerUser: Math.min(this.limits.maxItemsPerUser, MAX_LOCAL_ITEMS),
        maxTotalItems: MAX_LOCAL_ITEMS,
        autoQuarantineReports: this.limits.autoQuarantineReports,
      },
    }
  }

  async listItems(query?: ListItemsQuery, session?: GallerySession | null): Promise<ListItemsResponse> {
    await this.ensureHydrated()
    const isMod = session?.role === 'moderator'
    const ownerFilter = query?.owner === 'me' ? session?.userId : query?.owner
    if (query?.owner === 'me' && (!session || session.role === 'anonymous')) {
      return { items: [], nextCursor: null, total: 0 }
    }
    const q = query?.q?.trim().toLowerCase() ?? ''
    const tag = query?.tag?.trim().toLowerCase()
    const filtered = this.allItems().filter((item) => {
      if (!canRead(item, session)) return false
      if (query?.kind && item.kind !== query.kind) return false
      if (query?.status) {
        if (item.status !== query.status) return false
        if (query.status !== 'published' && !isMod && item.attribution.authorId !== session?.userId) return false
      }
      if (ownerFilter && item.attribution.authorId !== ownerFilter) return false
      if (tag && !item.tags.includes(tag)) return false
      if (q) {
        const text = `${item.title}\n${item.summary}\n${item.attribution.authorName}\n${item.tags.join(' ')}`.toLowerCase()
        if (!text.includes(q)) return false
      }
      return true
    })

    const sort = query?.sort ?? 'newest'
    filtered.sort((a, b) => {
      if (sort === 'oldest') return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
      if (sort === 'title') return a.title.localeCompare(b.title) || a.id.localeCompare(b.id)
      return b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)
    })

    const limit = Math.min(Math.max(query?.limit ?? this.limits.defaultPageLimit, 1), this.limits.maxPageLimit)
    const offset = query?.cursor ? Number.parseInt(query.cursor, 10) || 0 : 0
    const page = filtered.slice(offset, offset + limit).map((item) => toSummary(item, session))
    const nextCursor = offset + limit < filtered.length ? String(offset + limit) : null
    return { items: page, nextCursor, total: filtered.length }
  }

  async getItem(id: string, session?: GallerySession | null): Promise<GalleryItemRecord> {
    await this.ensureHydrated()
    assertGalleryItemId(id)
    const found = this.allItems().find((item) => item.id === id)
    if (!found || !canRead(found, session)) {
      throw new GalleryError('not-found', 'Gallery item was not found.')
    }
    return found
  }

  async publishItem(request: PublishItemRequest, session: GallerySession | null): Promise<GalleryItemRecord> {
    await this.ensureHydrated()
    if (!session || session.role === 'anonymous') {
      throw new GalleryError('unauthorized', 'Set a local author profile before saving to the local gallery.')
    }
    const validated = validatePublishInput(request, this.limits)
    if (this.items.length >= MAX_LOCAL_ITEMS) {
      throw new GalleryError(
        'quota-exceeded',
        `Local gallery is limited to ${MAX_LOCAL_ITEMS} items. Delete an older item first.`,
      )
    }
    if (validated.attribution.sourceItemId) {
      const source = this.allItems().find((item) => item.id === validated.attribution.sourceItemId)
      if (!source || !canRead(source, session)) {
        throw new GalleryError('validation', 'Referenced remix source item was not found.')
      }
    }
    const timestamp = this.now()
    const contentHash = await computeContentHash(validated.canonicalJson)
    const record: GalleryItemRecord = {
      id: this.createId(validated.kind === 'map' ? 'lmap' : 'ltrt'),
      kind: validated.kind,
      title: validated.title,
      summary: validated.summary,
      tags: validated.tags,
      attribution: {
        authorId: session.userId,
        authorName: validated.attribution.authorName,
        license: validated.attribution.license,
        ...(validated.attribution.note ? { note: validated.attribution.note } : {}),
        ...(validated.attribution.sourceItemId ? { sourceItemId: validated.attribution.sourceItemId } : {}),
      },
      status: this.initialStatus,
      payload: validated.payload,
      payloadBytes: validated.payloadBytes,
      contentHash,
      createdAt: timestamp,
      updatedAt: timestamp,
      openReportCount: 0,
      source: 'local',
    }
    this.items = [record, ...this.items]
    this.pushAudit({
      actorId: session.userId,
      actorRole: session.role,
      action: 'local-publish',
      targetType: 'item',
      targetId: record.id,
      previousStatus: null,
      nextStatus: record.status,
      note: `Saved locally (${record.payloadBytes} bytes); not uploaded externally.`,
    })
    await this.persist()
    return record
  }

  async deleteItem(id: string, session: GallerySession | null): Promise<{ readonly deleted: true; readonly id: string }> {
    await this.ensureHydrated()
    assertGalleryItemId(id)
    if (!session || session.role === 'anonymous') {
      throw new GalleryError('unauthorized', 'Sign in with a local author profile to delete items.')
    }
    if (this.curatedSeed.some((item) => item.id === id)) {
      throw new GalleryError('forbidden', 'Built-in curated scenarios cannot be deleted.')
    }
    const idx = this.items.findIndex((item) => item.id === id)
    const target = idx >= 0 ? this.items[idx] : undefined
    if (!target) {
      throw new GalleryError('not-found', 'Gallery item was not found.')
    }
    if (session.role !== 'moderator' && target.attribution.authorId !== session.userId) {
      throw new GalleryError('forbidden', 'You can only delete items you authored.')
    }
    this.items = this.items.filter((item) => item.id !== id)
    const timestamp = this.now()
    this.reports = this.reports.map((report) =>
      report.itemId === id && report.status === 'open'
        ? {
          ...report,
          status: 'actioned',
          resolvedAt: timestamp,
          resolvedBy: session.userId,
          resolutionNote: 'Target item deleted.',
        }
        : report,
    )
    this.pushAudit({
      actorId: session.userId,
      actorRole: session.role,
      action: target.attribution.authorId === session.userId ? 'owner-delete' : 'moderator-delete',
      targetType: 'item',
      targetId: id,
      previousStatus: target.status,
      nextStatus: 'deleted',
      note: 'Local item deleted.',
    })
    await this.persist()
    return { deleted: true, id }
  }

  async reportItem(
    itemId: string,
    request: CreateReportRequest,
    session: GallerySession | null,
  ): Promise<{ readonly report: GalleryReportRecord; readonly itemStatus: GalleryStatus }> {
    await this.ensureHydrated()
    assertGalleryItemId(itemId)
    if (!session || session.role === 'anonymous') {
      throw new GalleryError('unauthorized', 'Set a local profile before filing a report.')
    }
    const validated = validateReportInput(request, this.limits)
    const item = this.allItems().find((entry) => entry.id === itemId)
    if (!item || !canRead(item, session)) {
      throw new GalleryError('not-found', 'Gallery item was not found.')
    }
    const existingOpen = this.reports.filter((r) => r.itemId === itemId && r.status === 'open')
    if (existingOpen.some((r) => r.reporterId === session.userId)) {
      throw new GalleryError('conflict', 'You already have an open report for this item.')
    }

    const report: GalleryReportRecord = {
      id: this.createId('lrpt'),
      itemId,
      reporterId: session.userId,
      reason: validated.reason,
      details: validated.details,
      status: 'open',
      createdAt: this.now(),
      resolvedAt: null,
      resolvedBy: null,
      resolutionNote: '',
    }
    this.reports = [report, ...this.reports]

    let nextStatus: GalleryStatus = item.status
    const localIdx = this.items.findIndex((entry) => entry.id === itemId)
    if (localIdx >= 0) {
      const openCount = existingOpen.length + 1
      const shouldQuarantine = item.status === 'published' && openCount >= this.limits.autoQuarantineReports
      nextStatus = shouldQuarantine ? 'hidden' : item.status
      const updated: GalleryItemRecord = {
        ...item,
        status: nextStatus,
        openReportCount: openCount,
        updatedAt: this.now(),
      }
      this.items = this.items.map((entry, idx) => (idx === localIdx ? updated : entry))
      if (shouldQuarantine) {
        this.pushAudit({
          actorId: 'system:auto-quarantine',
          actorRole: 'system',
          action: 'auto-quarantine',
          targetType: 'item',
          targetId: itemId,
          previousStatus: item.status,
          nextStatus: 'hidden',
          note: `Auto-hidden locally after ${openCount} open reports.`,
        })
      }
    }
    await this.persist()
    return { report, itemStatus: nextStatus }
  }

  async listReports(query?: ListReportsQuery, session?: GallerySession | null): Promise<ListReportsResponse> {
    await this.ensureHydrated()
    if (!session || session.role !== 'moderator') {
      throw new GalleryError('forbidden', 'Moderator privileges are required to view reports.')
    }
    const filtered = this.reports.filter((r) => !query?.status || r.status === query.status)
    const limit = Math.min(Math.max(query?.limit ?? this.limits.defaultPageLimit, 1), this.limits.maxPageLimit)
    const offset = query?.cursor ? Number.parseInt(query.cursor, 10) || 0 : 0
    const page = filtered.slice(offset, offset + limit)
    const nextCursor = offset + limit < filtered.length ? String(offset + limit) : null
    return { reports: page, nextCursor, total: filtered.length }
  }

  async moderateItem(
    itemId: string,
    request: ModerateItemRequest,
    session: GallerySession | null,
  ): Promise<{ readonly item: GalleryItemRecord; readonly event: ModerationEventRecord }> {
    await this.ensureHydrated()
    assertGalleryItemId(itemId)
    if (!session || session.role !== 'moderator') {
      throw new GalleryError('forbidden', 'Moderator privileges are required to moderate items.')
    }
    if (this.curatedSeed.some((entry) => entry.id === itemId)) {
      throw new GalleryError('forbidden', 'Built-in curated scenarios cannot be moderated.')
    }
    const validated = validateModerationInput(request, this.limits)
    const item = this.items.find((entry) => entry.id === itemId)
    if (!item) {
      throw new GalleryError('not-found', 'Gallery item was not found.')
    }
    const nextStatus = MODERATION_TRANSITIONS[item.status][validated.action]
    if (!nextStatus) {
      throw new GalleryError('conflict', `Cannot "${validated.action}" an item in status "${item.status}".`)
    }
    const updated: GalleryItemRecord = {
      ...item,
      status: nextStatus,
      updatedAt: this.now(),
    }
    this.items = this.items.map((entry) => (entry.id === itemId ? updated : entry))
    const event = this.pushAudit({
      actorId: session.userId,
      actorRole: session.role,
      action: validated.action,
      targetType: 'item',
      targetId: itemId,
      previousStatus: item.status,
      nextStatus,
      note: validated.note,
    })
    await this.persist()
    return { item: updated, event }
  }

  async resolveReport(
    reportId: string,
    request: ResolveReportRequest,
    session: GallerySession | null,
  ): Promise<{
    readonly report: GalleryReportRecord
    readonly item?: GalleryItemRecord | undefined
    readonly event: ModerationEventRecord
  }> {
    await this.ensureHydrated()
    assertGalleryItemId(reportId)
    if (!session || session.role !== 'moderator') {
      throw new GalleryError('forbidden', 'Moderator privileges are required to resolve reports.')
    }
    const validated = validateResolveReportInput(request, this.limits)
    const existing = this.reports.find((r) => r.id === reportId)
    if (!existing) throw new GalleryError('not-found', 'Report was not found.')
    if (existing.status !== 'open') throw new GalleryError('conflict', 'Report has already been resolved.')

    let updatedItem: GalleryItemRecord | undefined
    if (validated.itemAction) {
      const moderated = await this.moderateItem(
        existing.itemId,
        { action: validated.itemAction, note: validated.note },
        session,
      )
      updatedItem = moderated.item
    }

    const updatedReport: GalleryReportRecord = {
      ...existing,
      status: validated.resolution,
      resolvedAt: this.now(),
      resolvedBy: session.userId,
      resolutionNote: validated.note,
    }
    this.reports = this.reports.map((r) => (r.id === reportId ? updatedReport : r))
    const openCount = this.reports.filter((r) => r.itemId === existing.itemId && r.status === 'open').length
    this.items = this.items.map((entry) =>
      entry.id === existing.itemId ? { ...entry, openReportCount: openCount } : entry,
    )
    const event = this.pushAudit({
      actorId: session.userId,
      actorRole: session.role,
      action: `report-${validated.resolution}`,
      targetType: 'report',
      targetId: reportId,
      previousStatus: 'open',
      nextStatus: validated.resolution,
      note: validated.note,
    })
    await this.persist()
    return {
      report: updatedReport,
      ...(updatedItem ? { item: updatedItem } : {}),
      event,
    }
  }

  async listAuditLog(
    query?: { readonly limit?: number | undefined; readonly cursor?: string | undefined },
    session?: GallerySession | null,
  ): Promise<ListAuditResponse> {
    await this.ensureHydrated()
    if (!session || session.role !== 'moderator') {
      throw new GalleryError('forbidden', 'Moderator privileges are required to view the audit log.')
    }
    const reversed = [...this.auditLog].reverse()
    const limit = Math.min(Math.max(query?.limit ?? this.limits.defaultPageLimit, 1), this.limits.maxPageLimit)
    const offset = query?.cursor ? Number.parseInt(query.cursor, 10) || 0 : 0
    const page = reversed.slice(offset, offset + limit)
    const nextCursor = offset + limit < reversed.length ? String(offset + limit) : null
    return { events: page, nextCursor, total: reversed.length }
  }
}
