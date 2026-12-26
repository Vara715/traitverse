import { z } from 'zod'
import { utf8ByteLength } from '../sharing/json'
import {
  DEFAULT_GALLERY_LIMITS,
  DEFAULT_REQUEST_TIMEOUT_MS,
  isBrowserOnline,
  normalizeGalleryServiceUrl,
} from './config'
import { GalleryError, mapHttpStatusToErrorCode } from './errors'
import {
  GALLERY_KINDS,
  GALLERY_LICENSES,
  GALLERY_STATUSES,
  REPORT_REASONS,
  REPORT_STATUSES,
} from './types'
import type {
  CreateReportRequest,
  GalleryAdapter,
  GalleryItemRecord,
  GalleryLimits,
  GalleryMeta,
  GallerySession,
  GalleryStatus,
  ListAuditResponse,
  ListItemsQuery,
  ListItemsResponse,
  ListReportsQuery,
  ListReportsResponse,
  ModerateItemRequest,
  ModerationEventRecord,
  PublishItemRequest,
  ResolveReportRequest,
} from './types'
import {
  assertGalleryItemId,
  validateGalleryPayload,
  validateModerationInput,
  validatePublishInput,
  validateReportInput,
  validateResolveReportInput,
} from './validation'

const AttributionSchema = z.object({
  authorId: z.string().min(1).max(96),
  authorName: z.string().min(1).max(80),
  license: z.enum(GALLERY_LICENSES),
  note: z.string().max(240).optional(),
  sourceItemId: z.string().max(64).optional(),
}).strict()

const ItemSummarySchema = z.object({
  id: z.string().min(1).max(64),
  kind: z.enum(GALLERY_KINDS),
  title: z.string().min(1).max(80),
  summary: z.string().max(280),
  tags: z.array(z.string().max(24)).max(6),
  attribution: AttributionSchema,
  status: z.enum(GALLERY_STATUSES),
  payloadBytes: z.number().int().nonnegative(),
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
  createdAt: z.string().min(1).max(64),
  updatedAt: z.string().min(1).max(64),
  openReportCount: z.number().int().nonnegative().optional(),
}).strict()

const ItemDetailSchema = ItemSummarySchema.extend({
  payload: z.unknown(),
}).strict()

const ListItemsSchema = z.object({
  items: z.array(ItemSummarySchema),
  nextCursor: z.string().nullable(),
  total: z.number().int().nonnegative(),
}).strict()

const ReportSchema = z.object({
  id: z.string().min(1).max(64),
  itemId: z.string().min(1).max(64),
  reporterId: z.string().min(1).max(96),
  reason: z.enum(REPORT_REASONS),
  details: z.string().max(500),
  status: z.enum(REPORT_STATUSES),
  createdAt: z.string().min(1).max(64),
  resolvedAt: z.string().nullable(),
  resolvedBy: z.string().nullable(),
  resolutionNote: z.string().max(500),
}).strict()

const AuditEventSchema = z.object({
  id: z.string().min(1).max(64),
  actorId: z.string().min(1).max(96),
  actorRole: z.string().min(1).max(32),
  action: z.string().min(1).max(64),
  targetType: z.enum(['item', 'report']),
  targetId: z.string().min(1).max(64),
  previousStatus: z.string().nullable(),
  nextStatus: z.string().nullable(),
  note: z.string().max(500),
  createdAt: z.string().min(1).max(64),
}).strict()

const MetaSchema = z.object({
  protocolVersion: z.number().int().positive(),
  kinds: z.array(z.enum(GALLERY_KINDS)),
  licenses: z.array(z.enum(GALLERY_LICENSES)),
  reportReasons: z.array(z.enum(REPORT_REASONS)),
  initialStatus: z.enum(['pending', 'published']),
  authRequiredForPublish: z.boolean(),
  allowAnonReports: z.boolean(),
  limits: z.object({
    maxMapPayloadBytes: z.number().int().positive(),
    maxTraitPayloadBytes: z.number().int().positive(),
    maxPublishRequestBytes: z.number().int().positive(),
    maxReportRequestBytes: z.number().int().positive(),
    maxModerationRequestBytes: z.number().int().positive(),
    maxTitleLength: z.number().int().positive(),
    maxSummaryLength: z.number().int().positive(),
    maxAuthorNameLength: z.number().int().positive(),
    maxAttributionNoteLength: z.number().int().positive(),
    maxTags: z.number().int().nonnegative(),
    maxTagLength: z.number().int().positive(),
    maxReportDetailsLength: z.number().int().positive(),
    maxModerationNoteLength: z.number().int().positive(),
    maxPageLimit: z.number().int().positive(),
    maxItemsPerUser: z.number().int().positive(),
    maxTotalItems: z.number().int().positive(),
    autoQuarantineReports: z.number().int().nonnegative(),
  }).strict(),
}).passthrough()

const ErrorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string().optional(),
    message: z.string().optional(),
    retryAfterMs: z.number().optional(),
  }).optional(),
}).passthrough()

async function readBoundedResponseText(response: Response, maxBytes: number): Promise<string> {
  const lengthHeader = response.headers.get('content-length')
  if (lengthHeader) {
    const declared = Number.parseInt(lengthHeader, 10)
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new GalleryError('too-large', 'Gallery service response exceeded size limit.')
    }
  }
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader()
    const chunks: Uint8Array[] = []
    let total = 0
    try {
      for (;;) {
        const result = await reader.read()
        if (result.done) break
        const chunk = result.value
        total += chunk.byteLength
        if (total > maxBytes) {
          await reader.cancel().catch(() => {})
          throw new GalleryError('too-large', 'Gallery service response exceeded size limit.')
        }
        chunks.push(chunk)
      }
    } finally {
      reader.releaseLock()
    }
    const merged = new Uint8Array(total)
    let offset = 0
    for (const chunk of chunks) {
      merged.set(chunk, offset)
      offset += chunk.byteLength
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(merged)
  }
  const text = await response.text()
  if (utf8ByteLength(text) > maxBytes) {
    throw new GalleryError('too-large', 'Gallery service response exceeded size limit.')
  }
  return text
}

export interface HttpGalleryAdapterOptions {
  readonly baseUrl: string
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
  readonly limits?: GalleryLimits | undefined
  readonly isOnline?: (() => boolean) | undefined
}

/**
 * Opt-in HTTP adapter for a configured Traitverse gallery service.
 * Enforces URL validation, timeouts, bounded reads, strict response parsing, and
 * validates returned map/trait payloads before exposing them to the app.
 */
export class HttpGalleryAdapter implements GalleryAdapter {
  readonly mode = 'remote' as const
  readonly baseUrl: string
  private readonly fetchImpl: typeof fetch
  private readonly timeoutMs: number
  private readonly limits: GalleryLimits
  private readonly onlineCheck: () => boolean

  constructor(options: HttpGalleryAdapterOptions) {
    const normalized = normalizeGalleryServiceUrl(options.baseUrl)
    if (!normalized.valid || !normalized.serviceUrl) {
      throw new GalleryError('unconfigured', normalized.error ?? 'Gallery service URL is not configured.')
    }
    this.baseUrl = normalized.serviceUrl
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init))
    this.timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
    this.limits = options.limits ?? DEFAULT_GALLERY_LIMITS
    this.onlineCheck = options.isOnline ?? (() => isBrowserOnline())
  }

  private async requestJson<T>(
    path: string,
    options: {
      readonly method: 'GET' | 'POST' | 'DELETE'
      readonly body?: unknown
      readonly session?: GallerySession | null | undefined
      readonly schema: z.ZodType<T, z.ZodTypeDef, unknown>
    },
  ): Promise<T> {
    if (!this.onlineCheck()) {
      throw new GalleryError('offline', 'You appear to be offline. Local creation, import, and play remain available.')
    }
    const headers: Record<string, string> = {
      Accept: 'application/json',
    }
    if (options.session?.token) {
      headers.Authorization = `Bearer ${options.session.token}`
    }
    let bodyText: string | undefined
    if (options.body !== undefined) {
      bodyText = JSON.stringify(options.body)
      headers['Content-Type'] = 'application/json'
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    let response: Response
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: options.method,
        headers,
        ...(bodyText !== undefined ? { body: bodyText } : {}),
        signal: controller.signal,
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      })
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') {
        throw new GalleryError('timeout', 'Gallery service request timed out.', { cause: error })
      }
      throw new GalleryError(
        'offline',
        'Could not reach the gallery service. Local creation, import, and play remain available.',
        { cause: error },
      )
    } finally {
      clearTimeout(timer)
    }

    let rawText = ''
    try {
      rawText = await readBoundedResponseText(response, this.limits.maxResponseBytes)
    } catch (error) {
      if (error instanceof GalleryError) throw error
      throw new GalleryError('invalid-response', 'Gallery service returned unreadable data.', { cause: error })
    }

    let parsedJson: unknown
    try {
      parsedJson = rawText ? JSON.parse(rawText) : {}
    } catch (error) {
      throw new GalleryError('invalid-response', 'Gallery service returned invalid JSON.', {
        status: response.status,
        cause: error,
      })
    }

    if (!response.ok) {
      const env = ErrorEnvelopeSchema.safeParse(parsedJson)
      const serverCode = env.success ? env.data.error?.code : undefined
      const serverMsg = env.success ? env.data.error?.message : undefined
      const retryHeader = response.headers.get('retry-after')
      const retryAfterMs = env.success && typeof env.data.error?.retryAfterMs === 'number'
        ? env.data.error.retryAfterMs
        : (retryHeader ? Number.parseInt(retryHeader, 10) * 1000 : undefined)
      throw new GalleryError(
        mapHttpStatusToErrorCode(response.status, serverCode),
        serverMsg ?? `Gallery service returned HTTP ${response.status}.`,
        {
          status: response.status,
          retryAfterMs: Number.isFinite(retryAfterMs) ? retryAfterMs : undefined,
        },
      )
    }

    const validated = options.schema.safeParse(parsedJson)
    if (!validated.success) {
      throw new GalleryError('invalid-response', 'Gallery service response did not match the expected contract.')
    }
    return validated.data
  }

  private validateDetailRecord(raw: z.infer<typeof ItemDetailSchema>): GalleryItemRecord {
    // Re-validate downloaded map/trait payload client-side before trusting it in app state.
    const { payload } = validateGalleryPayload(raw.kind, raw.payload, this.limits)
    return {
      ...raw,
      source: 'remote',
      payload,
    }
  }

  async getMeta(): Promise<GalleryMeta> {
    return this.requestJson('/v1/meta', {
      method: 'GET',
      schema: MetaSchema,
    })
  }

  async listItems(query?: ListItemsQuery, session?: GallerySession | null): Promise<ListItemsResponse> {
    const params = new URLSearchParams()
    if (query?.kind) params.set('kind', query.kind)
    if (query?.status) params.set('status', query.status)
    if (query?.sort) params.set('sort', query.sort)
    if (query?.q) params.set('q', query.q)
    if (query?.tag) params.set('tag', query.tag)
    if (query?.owner) params.set('owner', query.owner)
    if (query?.limit) params.set('limit', String(query.limit))
    if (query?.cursor) params.set('cursor', query.cursor)
    const suffix = params.toString() ? `?${params.toString()}` : ''
    const data = await this.requestJson(`/v1/items${suffix}`, {
      method: 'GET',
      session,
      schema: ListItemsSchema,
    })
    return {
      ...data,
      items: data.items.map((item) => ({ ...item, source: 'remote' as const })),
    }
  }

  async getItem(id: string, session?: GallerySession | null): Promise<GalleryItemRecord> {
    const safeId = assertGalleryItemId(id)
    const res = await this.requestJson(`/v1/items/${encodeURIComponent(safeId)}`, {
      method: 'GET',
      session,
      schema: z.object({ item: ItemDetailSchema }).strict(),
    })
    return this.validateDetailRecord(res.item)
  }

  async publishItem(request: PublishItemRequest, session: GallerySession | null): Promise<GalleryItemRecord> {
    if (!session?.token) {
      throw new GalleryError('unauthorized', 'Provide a valid session token before publishing to the remote gallery.')
    }
    const validated = validatePublishInput(request, this.limits)
    const res = await this.requestJson('/v1/items', {
      method: 'POST',
      session,
      body: {
        kind: validated.kind,
        title: validated.title,
        summary: validated.summary,
        tags: validated.tags,
        attribution: validated.attribution,
        payload: validated.payload,
        explicitConsent: true,
      },
      schema: z.object({ item: ItemDetailSchema }).strict(),
    })
    return this.validateDetailRecord(res.item)
  }

  async deleteItem(id: string, session: GallerySession | null): Promise<{ readonly deleted: true; readonly id: string }> {
    const safeId = assertGalleryItemId(id)
    if (!session?.token) {
      throw new GalleryError('unauthorized', 'Provide a valid session token before deleting a remote item.')
    }
    return this.requestJson(`/v1/items/${encodeURIComponent(safeId)}`, {
      method: 'DELETE',
      session,
      schema: z.object({ deleted: z.literal(true), id: z.string() }).strict(),
    })
  }

  async reportItem(
    itemId: string,
    request: CreateReportRequest,
    session: GallerySession | null,
  ): Promise<{ readonly report: z.infer<typeof ReportSchema>; readonly itemStatus: GalleryStatus }> {
    const safeId = assertGalleryItemId(itemId)
    const validated = validateReportInput(request, this.limits)
    return this.requestJson(`/v1/items/${encodeURIComponent(safeId)}/reports`, {
      method: 'POST',
      session,
      body: validated,
      schema: z.object({
        report: ReportSchema,
        itemStatus: z.enum(GALLERY_STATUSES),
      }).strict(),
    })
  }

  async listReports(query?: ListReportsQuery, session?: GallerySession | null): Promise<ListReportsResponse> {
    if (!session?.token) {
      throw new GalleryError('unauthorized', 'Moderator session token is required.')
    }
    const params = new URLSearchParams()
    if (query?.status) params.set('status', query.status)
    if (query?.limit) params.set('limit', String(query.limit))
    if (query?.cursor) params.set('cursor', query.cursor)
    const suffix = params.toString() ? `?${params.toString()}` : ''
    return this.requestJson(`/v1/moderation/reports${suffix}`, {
      method: 'GET',
      session,
      schema: z.object({
        reports: z.array(ReportSchema),
        nextCursor: z.string().nullable(),
        total: z.number().int().nonnegative(),
      }).strict(),
    })
  }

  async moderateItem(
    itemId: string,
    request: ModerateItemRequest,
    session: GallerySession | null,
  ): Promise<{ readonly item: GalleryItemRecord; readonly event: ModerationEventRecord }> {
    const safeId = assertGalleryItemId(itemId)
    if (!session?.token) {
      throw new GalleryError('unauthorized', 'Moderator session token is required.')
    }
    const validated = validateModerationInput(request, this.limits)
    const res = await this.requestJson(`/v1/moderation/items/${encodeURIComponent(safeId)}`, {
      method: 'POST',
      session,
      body: validated,
      schema: z.object({
        item: ItemDetailSchema,
        event: AuditEventSchema,
      }).strict(),
    })
    return {
      item: this.validateDetailRecord(res.item),
      event: res.event,
    }
  }

  async resolveReport(
    reportId: string,
    request: ResolveReportRequest,
    session: GallerySession | null,
  ): Promise<{
    readonly report: z.infer<typeof ReportSchema>
    readonly item?: GalleryItemRecord | undefined
    readonly event: ModerationEventRecord
  }> {
    const safeId = assertGalleryItemId(reportId)
    if (!session?.token) {
      throw new GalleryError('unauthorized', 'Moderator session token is required.')
    }
    const validated = validateResolveReportInput(request, this.limits)
    const res = await this.requestJson(`/v1/moderation/reports/${encodeURIComponent(safeId)}/resolve`, {
      method: 'POST',
      session,
      body: validated,
      schema: z.object({
        report: ReportSchema,
        item: ItemDetailSchema.optional(),
        event: AuditEventSchema,
      }).strict(),
    })
    return {
      report: res.report,
      ...(res.item ? { item: this.validateDetailRecord(res.item) } : {}),
      event: res.event,
    }
  }

  async listAuditLog(
    query?: { readonly limit?: number | undefined; readonly cursor?: string | undefined },
    session?: GallerySession | null,
  ): Promise<ListAuditResponse> {
    if (!session?.token) {
      throw new GalleryError('unauthorized', 'Moderator session token is required.')
    }
    const params = new URLSearchParams()
    if (query?.limit) params.set('limit', String(query.limit))
    if (query?.cursor) params.set('cursor', query.cursor)
    const suffix = params.toString() ? `?${params.toString()}` : ''
    return this.requestJson(`/v1/moderation/audit${suffix}`, {
      method: 'GET',
      session,
      schema: z.object({
        events: z.array(AuditEventSchema),
        nextCursor: z.string().nullable(),
        total: z.number().int().nonnegative(),
      }).strict(),
    })
  }
}
