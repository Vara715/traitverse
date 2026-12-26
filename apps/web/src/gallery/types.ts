import type { Configuration, TraitDefinition } from '@traitverse/schema/index'

export const GALLERY_PROTOCOL_VERSION = 1

export const GALLERY_KINDS = ['map', 'trait'] as const
export type GalleryKind = (typeof GALLERY_KINDS)[number]

export const GALLERY_STATUSES = ['pending', 'published', 'hidden', 'removed'] as const
export type GalleryStatus = (typeof GALLERY_STATUSES)[number]

export const GALLERY_LICENSES = [
  'MIT',
  'CC-BY-4.0',
  'CC-BY-SA-4.0',
  'CC0-1.0',
  'All-Rights-Reserved',
] as const
export type GalleryLicense = (typeof GALLERY_LICENSES)[number]

export const REPORT_REASONS = [
  'spam',
  'harassment',
  'copyright',
  'malicious-payload',
  'other',
] as const
export type GalleryReportReason = (typeof REPORT_REASONS)[number]

export const REPORT_STATUSES = ['open', 'dismissed', 'actioned'] as const
export type GalleryReportStatus = (typeof REPORT_STATUSES)[number]

export const MODERATION_ACTIONS = ['approve', 'hide', 'remove', 'restore'] as const
export type ModerationAction = (typeof MODERATION_ACTIONS)[number]

export const GALLERY_SORTS = ['newest', 'oldest', 'title'] as const
export type GallerySort = (typeof GALLERY_SORTS)[number]

export type GalleryRole = 'anonymous' | 'user' | 'moderator'
export type GallerySource = 'local' | 'curated' | 'remote'

export interface GalleryAttribution {
  readonly authorId: string
  readonly authorName: string
  readonly license: GalleryLicense
  readonly note?: string | undefined
  readonly sourceItemId?: string | undefined
}

export interface GalleryPublishAttributionInput {
  readonly authorName: string
  readonly license: GalleryLicense
  readonly note?: string | undefined
  readonly sourceItemId?: string | undefined
}

export interface GalleryItemSummary {
  readonly id: string
  readonly kind: GalleryKind
  readonly title: string
  readonly summary: string
  readonly tags: readonly string[]
  readonly attribution: GalleryAttribution
  readonly status: GalleryStatus
  readonly payloadBytes: number
  readonly contentHash: string
  readonly createdAt: string
  readonly updatedAt: string
  readonly openReportCount?: number | undefined
  readonly source?: GallerySource | undefined
}

export type GalleryPayload = Configuration | TraitDefinition

export interface GalleryItemRecord extends GalleryItemSummary {
  readonly payload: GalleryPayload
}

export interface GalleryReportRecord {
  readonly id: string
  readonly itemId: string
  readonly reporterId: string
  readonly reason: GalleryReportReason
  readonly details: string
  readonly status: GalleryReportStatus
  readonly createdAt: string
  readonly resolvedAt: string | null
  readonly resolvedBy: string | null
  readonly resolutionNote: string
}

export interface ModerationEventRecord {
  readonly id: string
  readonly actorId: string
  readonly actorRole: string
  readonly action: string
  readonly targetType: 'item' | 'report'
  readonly targetId: string
  readonly previousStatus: string | null
  readonly nextStatus: string | null
  readonly note: string
  readonly createdAt: string
}

export interface GalleryLimits {
  readonly maxMapPayloadBytes: number
  readonly maxTraitPayloadBytes: number
  readonly maxPublishRequestBytes: number
  readonly maxReportRequestBytes: number
  readonly maxModerationRequestBytes: number
  readonly maxResponseBytes: number
  readonly maxTitleLength: number
  readonly maxSummaryLength: number
  readonly maxAuthorNameLength: number
  readonly maxAttributionNoteLength: number
  readonly maxTags: number
  readonly maxTagLength: number
  readonly maxReportDetailsLength: number
  readonly maxModerationNoteLength: number
  readonly defaultPageLimit: number
  readonly maxPageLimit: number
  readonly maxItemsPerUser: number
  readonly maxTotalItems: number
  readonly autoQuarantineReports: number
}

export interface GalleryMeta {
  readonly protocolVersion: number
  readonly kinds: readonly GalleryKind[]
  readonly licenses: readonly GalleryLicense[]
  readonly reportReasons: readonly GalleryReportReason[]
  readonly initialStatus: 'pending' | 'published'
  readonly authRequiredForPublish: boolean
  readonly allowAnonReports: boolean
  readonly limits: Pick<
    GalleryLimits,
    | 'maxMapPayloadBytes'
    | 'maxTraitPayloadBytes'
    | 'maxPublishRequestBytes'
    | 'maxReportRequestBytes'
    | 'maxModerationRequestBytes'
    | 'maxTitleLength'
    | 'maxSummaryLength'
    | 'maxAuthorNameLength'
    | 'maxAttributionNoteLength'
    | 'maxTags'
    | 'maxTagLength'
    | 'maxReportDetailsLength'
    | 'maxModerationNoteLength'
    | 'maxPageLimit'
    | 'maxItemsPerUser'
    | 'maxTotalItems'
    | 'autoQuarantineReports'
  >
}

export interface GallerySession {
  readonly userId: string
  readonly displayName: string
  readonly role: GalleryRole
  /** Optional in-memory bearer token for the opt-in remote service adapter. Never persisted. */
  readonly token?: string | undefined
}

export interface ListItemsQuery {
  readonly kind?: GalleryKind | undefined
  readonly status?: GalleryStatus | undefined
  readonly sort?: GallerySort | undefined
  readonly q?: string | undefined
  readonly tag?: string | undefined
  readonly owner?: string | undefined
  readonly limit?: number | undefined
  readonly cursor?: string | undefined
}

export interface ListItemsResponse {
  readonly items: readonly GalleryItemSummary[]
  readonly nextCursor: string | null
  readonly total: number
}

export interface ListReportsQuery {
  readonly status?: GalleryReportStatus | undefined
  readonly limit?: number | undefined
  readonly cursor?: string | undefined
}

export interface ListReportsResponse {
  readonly reports: readonly GalleryReportRecord[]
  readonly nextCursor: string | null
  readonly total: number
}

export interface ListAuditResponse {
  readonly events: readonly ModerationEventRecord[]
  readonly nextCursor: string | null
  readonly total: number
}

export interface PublishItemRequest {
  readonly kind: GalleryKind
  readonly title: string
  readonly summary: string
  readonly tags: readonly string[]
  readonly attribution: GalleryPublishAttributionInput
  readonly payload: GalleryPayload
  /** Must be literally true; enforces explicit user confirmation prior to upload. */
  readonly explicitConsent: boolean
}

export interface CreateReportRequest {
  readonly reason: GalleryReportReason
  readonly details?: string | undefined
}

export interface ModerateItemRequest {
  readonly action: ModerationAction
  readonly note?: string | undefined
}

export interface ResolveReportRequest {
  readonly resolution: 'dismissed' | 'actioned'
  readonly itemAction?: ModerationAction | undefined
  readonly note?: string | undefined
}

export type GalleryConnectionState =
  | 'local-only'
  | 'opt-in-disabled'
  | 'offline'
  | 'connected'
  | 'error'

export interface GalleryAdapterStatus {
  readonly mode: 'local' | 'remote'
  readonly connection: GalleryConnectionState
  readonly serviceUrl: string | null
  readonly configured: boolean
  readonly optedIn: boolean
  readonly lastError: string | null
}

export interface GalleryAdapter {
  readonly mode: 'local' | 'remote'
  getMeta(): Promise<GalleryMeta>
  listItems(query?: ListItemsQuery, session?: GallerySession | null): Promise<ListItemsResponse>
  getItem(id: string, session?: GallerySession | null): Promise<GalleryItemRecord>
  publishItem(request: PublishItemRequest, session: GallerySession | null): Promise<GalleryItemRecord>
  deleteItem(id: string, session: GallerySession | null): Promise<{ readonly deleted: true; readonly id: string }>
  reportItem(
    itemId: string,
    request: CreateReportRequest,
    session: GallerySession | null,
  ): Promise<{ readonly report: GalleryReportRecord; readonly itemStatus: GalleryStatus }>
  listReports(query?: ListReportsQuery, session?: GallerySession | null): Promise<ListReportsResponse>
  moderateItem(
    itemId: string,
    request: ModerateItemRequest,
    session: GallerySession | null,
  ): Promise<{ readonly item: GalleryItemRecord; readonly event: ModerationEventRecord }>
  resolveReport(
    reportId: string,
    request: ResolveReportRequest,
    session: GallerySession | null,
  ): Promise<{
    readonly report: GalleryReportRecord
    readonly item?: GalleryItemRecord | undefined
    readonly event: ModerationEventRecord
  }>
  listAuditLog(
    query?: { readonly limit?: number | undefined; readonly cursor?: string | undefined },
    session?: GallerySession | null,
  ): Promise<ListAuditResponse>
}
