import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { canDeleteItem, canReadItem, requireActor, requireModerator } from './auth.mjs'
import { GalleryServiceError } from './errors.mjs'
import { DEFAULT_GALLERY_LIMITS } from './limits.mjs'
import { encodeCursor } from './validation.mjs'

const ALLOWED_MODERATION_TRANSITIONS = Object.freeze({
  pending: Object.freeze({ approve: 'published', hide: 'hidden', remove: 'removed' }),
  published: Object.freeze({ hide: 'hidden', remove: 'removed' }),
  hidden: Object.freeze({ approve: 'published', restore: 'published', remove: 'removed' }),
  removed: Object.freeze({ restore: 'hidden' }),
})

/**
 * Strip sensitive internal fields before returning an item summary.
 * @param {Record<string, any>} item
 * @param {import('./auth.mjs').ActorContext | null} actor
 */
function toSummary(item, actor) {
  const isMod = actor?.role === 'moderator'
  return {
    id: item.id,
    kind: item.kind,
    title: item.title,
    summary: item.summary,
    tags: [...item.tags],
    attribution: {
      authorId: item.ownerId,
      authorName: item.attribution.authorName,
      license: item.attribution.license,
      ...(item.attribution.note ? { note: item.attribution.note } : {}),
      ...(item.attribution.sourceItemId ? { sourceItemId: item.attribution.sourceItemId } : {}),
    },
    status: item.status,
    payloadBytes: item.payloadBytes,
    contentHash: item.contentHash,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    ...(isMod || actor?.userId === item.ownerId ? { openReportCount: item.openReportCount } : {}),
  }
}

/**
 * @param {Record<string, any>} item
 * @param {import('./auth.mjs').ActorContext | null} actor
 */
function toDetail(item, actor) {
  return {
    ...toSummary(item, actor),
    payload: item.payload,
  }
}

/**
 * @param {Record<string, any>} report
 */
function toReportView(report) {
  return {
    id: report.id,
    itemId: report.itemId,
    reporterId: report.reporterId,
    reason: report.reason,
    details: report.details,
    status: report.status,
    createdAt: report.createdAt,
    resolvedAt: report.resolvedAt ?? null,
    resolvedBy: report.resolvedBy ?? null,
    resolutionNote: report.resolutionNote ?? '',
  }
}

/**
 * @param {Record<string, any>} event
 */
function toAuditView(event) {
  return {
    id: event.id,
    actorId: event.actorId,
    actorRole: event.actorRole,
    action: event.action,
    targetType: event.targetType,
    targetId: event.targetId,
    previousStatus: event.previousStatus ?? null,
    nextStatus: event.nextStatus ?? null,
    note: event.note,
    createdAt: event.createdAt,
  }
}

/**
 * Row-level authorized gallery repository backed by in-memory state and optional
 * atomic JSON file persistence (0600 permissions) for zero-dependency local setups.
 */
export class GalleryRepository {
  /**
   * @param {{
   *   storagePath?: string | undefined,
   *   initialStatus?: 'pending' | 'published' | undefined,
   *   limits?: Partial<typeof DEFAULT_GALLERY_LIMITS> | undefined,
   *   now?: (() => string) | undefined,
   *   createId?: ((prefix: string) => string) | undefined,
   * }} [options]
   */
  constructor(options = {}) {
    this.storagePath = options.storagePath ?? undefined
    this.initialStatus = options.initialStatus === 'published' ? 'published' : 'pending'
    this.limits = Object.freeze({ ...DEFAULT_GALLERY_LIMITS, ...(options.limits ?? {}) })
    this.now = options.now ?? (() => new Date().toISOString())
    this.createId = options.createId ?? ((prefix) => `${prefix}_${randomUUID().replaceAll('-', '').slice(0, 16)}`)

    /** @type {Map<string, Record<string, any>>} */
    this.items = new Map()
    /** @type {Map<string, Record<string, any>>} */
    this.reports = new Map()
    /** @type {Array<Record<string, any>>} */
    this.auditLog = []

    if (this.storagePath) {
      this.loadFromDisk(this.storagePath)
    }
  }

  /**
   * @param {string} filePath
   */
  loadFromDisk(filePath) {
    let stat
    try {
      stat = statSync(filePath)
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
        return
      }
      throw error
    }
    if (stat.size > this.limits.maxStorageBytes) {
      throw new Error(`Gallery store file exceeds maxStorageBytes (${this.limits.maxStorageBytes}).`)
    }
    const raw = JSON.parse(readFileSync(filePath, 'utf8'))
    if (raw === null || typeof raw !== 'object' || raw.storeVersion !== 1) {
      throw new Error('Gallery store file is incompatible or corrupt.')
    }
    if (Array.isArray(raw.items)) {
      for (const item of raw.items) {
        if (item && typeof item.id === 'string') {
          this.items.set(item.id, item)
        }
      }
    }
    if (Array.isArray(raw.reports)) {
      for (const report of raw.reports) {
        if (report && typeof report.id === 'string') {
          this.reports.set(report.id, report)
        }
      }
    }
    if (Array.isArray(raw.auditLog)) {
      this.auditLog = raw.auditLog.slice(-this.limits.maxAuditEvents)
    }
  }

  persist() {
    if (!this.storagePath) return
    const serialized = JSON.stringify({
      storeVersion: 1,
      items: [...this.items.values()],
      reports: [...this.reports.values()],
      auditLog: this.auditLog.slice(-this.limits.maxAuditEvents),
    })
    if (Buffer.byteLength(serialized, 'utf8') > this.limits.maxStorageBytes) {
      throw new GalleryServiceError(
        'quota-exceeded',
        507,
        'Gallery storage quota has been reached. Delete older items before publishing.',
      )
    }
    mkdirSync(dirname(this.storagePath), { recursive: true, mode: 0o700 })
    const tmpPath = `${this.storagePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`
    writeFileSync(tmpPath, serialized, { encoding: 'utf8', mode: 0o600 })
    renameSync(tmpPath, this.storagePath)
  }

  /**
   * Append an immutable moderation/deletion audit event.
   * @param {{ actorId: string, actorRole: string, action: string, targetType: string, targetId: string, previousStatus?: string | null, nextStatus?: string | null, note: string }} entry
   */
  recordAudit(entry) {
    const event = {
      id: this.createId('evt'),
      actorId: entry.actorId,
      actorRole: entry.actorRole,
      action: entry.action,
      targetType: entry.targetType,
      targetId: entry.targetId,
      previousStatus: entry.previousStatus ?? null,
      nextStatus: entry.nextStatus ?? null,
      note: entry.note,
      createdAt: this.now(),
    }
    this.auditLog.push(event)
    if (this.auditLog.length > this.limits.maxAuditEvents) {
      this.auditLog.splice(0, this.auditLog.length - this.limits.maxAuditEvents)
    }
    return event
  }

  /**
   * List items filtered by row-level visibility rules.
   * @param {import('./auth.mjs').ActorContext | null} actor
   * @param {{ kind?: string, status?: string, sort?: string, q?: string, tag?: string, owner?: string, limit?: number, offset?: number }} query
   */
  listItems(actor, query = {}) {
    const isMod = actor?.role === 'moderator'
    const ownerFilter = query.owner === 'me' ? actor?.userId : query.owner
    if (query.owner === 'me' && !actor) {
      throw new GalleryServiceError('unauthorized', 401, 'Sign in to view your submissions.')
    }

    const filtered = []
    for (const item of this.items.values()) {
      if (!canReadItem(item, actor)) continue
      if (query.kind && item.kind !== query.kind) continue
      if (query.status) {
        if (item.status !== query.status) continue
        if (query.status !== 'published' && !isMod && (!actor || item.ownerId !== actor.userId)) {
          continue
        }
      }
      if (ownerFilter && item.ownerId !== ownerFilter) continue
      if (query.tag && !item.tags.includes(query.tag)) continue
      if (query.q) {
        const haystack = `${item.title}\n${item.summary}\n${item.attribution.authorName}\n${item.tags.join(' ')}`.toLowerCase()
        if (!haystack.includes(query.q)) continue
      }
      filtered.push(item)
    }

    const sort = query.sort ?? 'newest'
    filtered.sort((a, b) => {
      if (sort === 'oldest') return a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
      if (sort === 'title') return a.title.localeCompare(b.title) || a.id.localeCompare(b.id)
      return b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)
    })

    const limit = Math.min(Math.max(query.limit ?? this.limits.defaultPageLimit, 1), this.limits.maxPageLimit)
    const offset = Math.max(query.offset ?? 0, 0)
    const page = filtered.slice(offset, offset + limit).map((item) => toSummary(item, actor))
    const nextCursor = offset + limit < filtered.length ? encodeCursor(offset + limit) : null

    return { items: page, nextCursor, total: filtered.length }
  }

  /**
   * Fetch a single item with row-level visibility check. Returns 404 for hidden/missing rows.
   * @param {import('./auth.mjs').ActorContext | null} actor
   * @param {string} id
   */
  getItem(actor, id) {
    const item = this.items.get(id)
    if (!item || !canReadItem(item, actor)) {
      throw new GalleryServiceError('not-found', 404, 'Gallery item was not found.')
    }
    return toDetail(item, actor)
  }

  /**
   * Publish a validated item owned strictly by `actor.userId`.
   * @param {import('./auth.mjs').ActorContext | null} actor
   * @param {{ kind: string, title: string, summary: string, tags: string[], attribution: { authorName: string, license: string, note?: string, sourceItemId?: string }, payload: unknown, payloadBytes: number, contentHash: string }} input
   */
  createItem(actor, input) {
    const authed = requireActor(actor)

    let totalActive = 0
    let ownedActive = 0
    for (const existing of this.items.values()) {
      if (existing.status === 'removed') continue
      totalActive += 1
      if (existing.ownerId === authed.userId) ownedActive += 1
    }
    if (totalActive >= this.limits.maxTotalItems) {
      throw new GalleryServiceError(
        'quota-exceeded',
        507,
        'The gallery service has reached its item capacity limit.',
      )
    }
    if (ownedActive >= this.limits.maxItemsPerUser) {
      throw new GalleryServiceError(
        'quota-exceeded',
        409,
        `You have reached the per-author quota of ${this.limits.maxItemsPerUser} published items.`,
      )
    }

    if (input.attribution.sourceItemId) {
      const source = this.items.get(input.attribution.sourceItemId)
      if (!source || !canReadItem(source, authed)) {
        throw new GalleryServiceError('validation', 400, 'Referenced source item does not exist or is unavailable.')
      }
    }

    const timestamp = this.now()
    const item = {
      id: this.createId(input.kind === 'map' ? 'map' : 'trt'),
      kind: input.kind,
      ownerId: authed.userId,
      title: input.title,
      summary: input.summary,
      tags: [...input.tags],
      attribution: {
        authorName: input.attribution.authorName,
        license: input.attribution.license,
        ...(input.attribution.note ? { note: input.attribution.note } : {}),
        ...(input.attribution.sourceItemId ? { sourceItemId: input.attribution.sourceItemId } : {}),
      },
      status: this.initialStatus,
      payload: input.payload,
      payloadBytes: input.payloadBytes,
      contentHash: input.contentHash,
      openReportCount: 0,
      createdAt: timestamp,
      updatedAt: timestamp,
    }
    this.items.set(item.id, item)
    this.recordAudit({
      actorId: authed.userId,
      actorRole: authed.role,
      action: 'publish',
      targetType: 'item',
      targetId: item.id,
      previousStatus: null,
      nextStatus: item.status,
      note: `Published ${item.kind} (${item.payloadBytes} bytes).`,
    })
    this.persist()
    return toDetail(item, authed)
  }

  /**
   * Delete an item if and only if actor is its owner or a moderator.
   * Removes the stored payload from the repository and records a redacted audit entry.
   * @param {import('./auth.mjs').ActorContext | null} actor
   * @param {string} id
   */
  deleteItem(actor, id) {
    const authed = requireActor(actor)
    const item = this.items.get(id)
    if (!item) {
      throw new GalleryServiceError('not-found', 404, 'Gallery item was not found.')
    }
    if (!canDeleteItem(item, authed)) {
      // Do not reveal hidden/pending items owned by others.
      if (!canReadItem(item, authed)) {
        throw new GalleryServiceError('not-found', 404, 'Gallery item was not found.')
      }
      throw new GalleryServiceError('forbidden', 403, 'You can only delete gallery items you published.')
    }
    const previousStatus = item.status
    this.items.delete(id)
    for (const report of this.reports.values()) {
      if (report.itemId === id && report.status === 'open') {
        report.status = 'actioned'
        report.resolvedAt = this.now()
        report.resolvedBy = authed.userId
        report.resolutionNote = 'Target item deleted.'
      }
    }
    this.recordAudit({
      actorId: authed.userId,
      actorRole: authed.role,
      action: authed.userId === item.ownerId ? 'owner-delete' : 'moderator-delete',
      targetType: 'item',
      targetId: id,
      previousStatus,
      nextStatus: 'deleted',
      note: 'Item payload deleted.',
    })
    this.persist()
    return { deleted: true, id }
  }

  /**
   * File a moderation report against a visible item. Deduplicates open reports per reporter.
   * @param {import('./auth.mjs').ActorContext | null} actor
   * @param {string} itemId
   * @param {{ reason: string, details: string }} input
   * @param {{ allowAnonReports?: boolean, anonKey?: string }} [options]
   */
  createReport(actor, itemId, input, options = {}) {
    if (!actor && !options.allowAnonReports) {
      throw new GalleryServiceError('unauthorized', 401, 'Sign in is required to report an item.')
    }
    const reporterId = actor ? actor.userId : `anon:${options.anonKey ?? 'unknown'}`
    const item = this.items.get(itemId)
    if (!item || !canReadItem(item, actor)) {
      throw new GalleryServiceError('not-found', 404, 'Gallery item was not found.')
    }
    if (this.reports.size >= this.limits.maxTotalReports) {
      throw new GalleryServiceError('quota-exceeded', 507, 'Report storage quota has been reached.')
    }
    let openForItem = 0
    for (const existing of this.reports.values()) {
      if (existing.itemId !== itemId || existing.status !== 'open') continue
      openForItem += 1
      if (existing.reporterId === reporterId) {
        throw new GalleryServiceError('conflict', 409, 'You already have an open report for this item.')
      }
    }
    if (openForItem >= this.limits.maxOpenReportsPerItem) {
      throw new GalleryServiceError('quota-exceeded', 429, 'This item has reached the maximum open report count.')
    }

    const report = {
      id: this.createId('rpt'),
      itemId,
      reporterId,
      reason: input.reason,
      details: input.details,
      status: 'open',
      createdAt: this.now(),
      resolvedAt: null,
      resolvedBy: null,
      resolutionNote: '',
    }
    this.reports.set(report.id, report)
    item.openReportCount = openForItem + 1
    item.updatedAt = this.now()

    if (
      item.status === 'published' &&
      this.limits.autoQuarantineReports > 0 &&
      item.openReportCount >= this.limits.autoQuarantineReports
    ) {
      const prev = item.status
      item.status = 'hidden'
      this.recordAudit({
        actorId: 'system:auto-quarantine',
        actorRole: 'system',
        action: 'auto-quarantine',
        targetType: 'item',
        targetId: item.id,
        previousStatus: prev,
        nextStatus: 'hidden',
        note: `Auto-hidden after ${item.openReportCount} unique open reports.`,
      })
    }

    this.persist()
    return { report: toReportView(report), itemStatus: item.status }
  }

  /**
   * Moderator-only report queue.
   * @param {import('./auth.mjs').ActorContext | null} actor
   * @param {{ status?: string, limit?: number, offset?: number }} [query]
   */
  listReports(actor, query = {}) {
    requireModerator(actor)
    const filtered = []
    for (const report of this.reports.values()) {
      if (query.status && report.status !== query.status) continue
      filtered.push(report)
    }
    filtered.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
    const limit = Math.min(Math.max(query.limit ?? this.limits.defaultPageLimit, 1), this.limits.maxPageLimit)
    const offset = Math.max(query.offset ?? 0, 0)
    const page = filtered.slice(offset, offset + limit).map(toReportView)
    const nextCursor = offset + limit < filtered.length ? encodeCursor(offset + limit) : null
    return { reports: page, nextCursor, total: filtered.length }
  }

  /**
   * Moderator-only item status transition.
   * @param {import('./auth.mjs').ActorContext | null} actor
   * @param {string} itemId
   * @param {{ action: 'approve' | 'hide' | 'remove' | 'restore', note: string }} input
   */
  moderateItem(actor, itemId, input) {
    const mod = requireModerator(actor)
    const item = this.items.get(itemId)
    if (!item) {
      throw new GalleryServiceError('not-found', 404, 'Gallery item was not found.')
    }
    const transitions = ALLOWED_MODERATION_TRANSITIONS[item.status]
    const nextStatus = transitions ? transitions[input.action] : undefined
    if (!nextStatus) {
      throw new GalleryServiceError(
        'invalid-transition',
        409,
        `Cannot apply "${input.action}" to an item in status "${item.status}".`,
      )
    }
    const previousStatus = item.status
    item.status = nextStatus
    item.updatedAt = this.now()
    const event = this.recordAudit({
      actorId: mod.userId,
      actorRole: mod.role,
      action: input.action,
      targetType: 'item',
      targetId: item.id,
      previousStatus,
      nextStatus,
      note: input.note,
    })
    this.persist()
    return { item: toDetail(item, mod), event: toAuditView(event) }
  }

  /**
   * Moderator-only report resolution with optional atomic item transition.
   * @param {import('./auth.mjs').ActorContext | null} actor
   * @param {string} reportId
   * @param {{ resolution: 'dismissed' | 'actioned', itemAction?: 'approve' | 'hide' | 'remove' | 'restore', note: string }} input
   */
  resolveReport(actor, reportId, input) {
    const mod = requireModerator(actor)
    const report = this.reports.get(reportId)
    if (!report) {
      throw new GalleryServiceError('not-found', 404, 'Report was not found.')
    }
    if (report.status !== 'open') {
      throw new GalleryServiceError('conflict', 409, 'Report has already been resolved.')
    }
    let updatedItem = null
    if (input.itemAction) {
      const target = this.items.get(report.itemId)
      if (!target) {
        throw new GalleryServiceError('not-found', 404, 'Reported item no longer exists.')
      }
      const transitions = ALLOWED_MODERATION_TRANSITIONS[target.status]
      const nextStatus = transitions ? transitions[input.itemAction] : undefined
      if (!nextStatus) {
        throw new GalleryServiceError(
          'invalid-transition',
          409,
          `Cannot apply "${input.itemAction}" to an item in status "${target.status}".`,
        )
      }
      const prev = target.status
      target.status = nextStatus
      target.updatedAt = this.now()
      this.recordAudit({
        actorId: mod.userId,
        actorRole: mod.role,
        action: input.itemAction,
        targetType: 'item',
        targetId: target.id,
        previousStatus: prev,
        nextStatus,
        note: input.note,
      })
      updatedItem = toDetail(target, mod)
    }

    report.status = input.resolution
    report.resolvedAt = this.now()
    report.resolvedBy = mod.userId
    report.resolutionNote = input.note

    const targetItem = this.items.get(report.itemId)
    if (targetItem) {
      let openCount = 0
      for (const r of this.reports.values()) {
        if (r.itemId === targetItem.id && r.status === 'open') openCount += 1
      }
      targetItem.openReportCount = openCount
    }

    const event = this.recordAudit({
      actorId: mod.userId,
      actorRole: mod.role,
      action: `report-${input.resolution}`,
      targetType: 'report',
      targetId: report.id,
      previousStatus: 'open',
      nextStatus: input.resolution,
      note: input.note,
    })
    this.persist()
    return {
      report: toReportView(report),
      ...(updatedItem ? { item: updatedItem } : {}),
      event: toAuditView(event),
    }
  }

  /**
   * Moderator-only audit log query.
   * @param {import('./auth.mjs').ActorContext | null} actor
   * @param {{ limit?: number, offset?: number }} [query]
   */
  listAuditLog(actor, query = {}) {
    requireModerator(actor)
    const reversed = [...this.auditLog].reverse()
    const limit = Math.min(Math.max(query.limit ?? this.limits.defaultPageLimit, 1), this.limits.maxPageLimit)
    const offset = Math.max(query.offset ?? 0, 0)
    const page = reversed.slice(offset, offset + limit).map(toAuditView)
    const nextCursor = offset + limit < reversed.length ? encodeCursor(offset + limit) : null
    return { events: page, nextCursor, total: reversed.length }
  }
}
