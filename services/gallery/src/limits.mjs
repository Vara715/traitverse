export const GALLERY_PROTOCOL_VERSION = 1
export const SUPPORTED_CONFIG_VERSION = 1

export const GALLERY_KINDS = Object.freeze(['map', 'trait'])
export const GALLERY_STATUSES = Object.freeze(['pending', 'published', 'hidden', 'removed'])
export const GALLERY_LICENSES = Object.freeze([
  'MIT',
  'CC-BY-4.0',
  'CC-BY-SA-4.0',
  'CC0-1.0',
  'All-Rights-Reserved',
])
export const REPORT_REASONS = Object.freeze([
  'spam',
  'harassment',
  'copyright',
  'malicious-payload',
  'other',
])
export const REPORT_STATUSES = Object.freeze(['open', 'dismissed', 'actioned'])
export const MODERATION_ACTIONS = Object.freeze(['approve', 'hide', 'remove', 'restore'])
export const GALLERY_ROLES = Object.freeze(['user', 'moderator'])

export const TRAIT_DIMENSIONS = Object.freeze([
  'persistence',
  'adaptability',
  'riskTolerance',
  'creativity',
  'planning',
  'cooperation',
  'competitiveness',
  'selfControl',
  'curiosity',
  'learningRate',
  'emotionalStability',
  'resourceEfficiency',
])

export const ACTION_HANDLERS = Object.freeze(['move', 'interact', 'rest', 'wait'])
export const OBJECT_KINDS = Object.freeze([
  'wall',
  'gate',
  'switch',
  'resource',
  'goal',
  'checkpoint',
  'rest',
  'puzzle',
])
export const STATS = Object.freeze(['energy', 'morale', 'focus', 'confidence'])
export const COMPARATORS = Object.freeze(['lt', 'lte', 'eq', 'gte', 'gt'])

/**
 * Core schema limits matching packages/schema/src/shared.ts.
 */
export const SCHEMA_LIMITS = Object.freeze({
  configBytes: 256 * 1024,
  jsonDepth: 40,
  jsonNodes: 250_000,
  jsonProperties: 64,
  jsonArrayItems: 8192,
  agents: 10,
  objects: 256,
  actions: 64,
  traits: 64,
  objectives: 16,
  ruleBytes: 16 * 1024,
  ruleDepth: 8,
  ruleNodes: 64,
  ruleReferences: 16,
  ruleChildren: 8,
  effects: 16,
  worldExtent: 16_384,
  tick: 2_147_483_647,
  durationTicks: 3600,
  maxSeed: 0xffff_ffff,
})

/**
 * Service payload, field, and free-tier quota defaults.
 */
export const DEFAULT_GALLERY_LIMITS = Object.freeze({
  maxMapPayloadBytes: 256 * 1024,
  maxTraitPayloadBytes: 8 * 1024,
  maxPublishRequestBytes: 272 * 1024,
  maxReportRequestBytes: 4 * 1024,
  maxModerationRequestBytes: 4 * 1024,
  maxTitleLength: 80,
  maxSummaryLength: 280,
  maxAuthorNameLength: 48,
  maxAttributionNoteLength: 240,
  maxTags: 6,
  maxTagLength: 24,
  maxReportDetailsLength: 500,
  maxModerationNoteLength: 500,
  defaultPageLimit: 20,
  maxPageLimit: 50,
  maxItemsPerUser: 25,
  maxTotalItems: 500,
  maxOpenReportsPerItem: 50,
  maxTotalReports: 2000,
  maxAuditEvents: 5000,
  maxStorageBytes: 32 * 1024 * 1024,
  autoQuarantineReports: 3,
  bodyTimeoutMs: 10_000,
  minSecretBytes: 32,
  maxTokenLifetimeSeconds: 24 * 60 * 60,
})

/**
 * Conservative default rate limits sized for zero-cost / free-tier hosting.
 */
export const DEFAULT_RATE_LIMITS = Object.freeze({
  maxBuckets: 10_000,
  read: Object.freeze({ windowMs: 60_000, maxPerIp: 120, maxPerActor: 180 }),
  publish: Object.freeze({ windowMs: 60_000, maxPerIp: 5, maxPerActor: 5 }),
  report: Object.freeze({ windowMs: 60_000, maxPerIp: 10, maxPerActor: 10 }),
  moderate: Object.freeze({ windowMs: 60_000, maxPerIp: 60, maxPerActor: 60 }),
  delete: Object.freeze({ windowMs: 60_000, maxPerIp: 20, maxPerActor: 20 }),
})

/**
 * Resolve rate limit overrides safely from plain config.
 * @param {Partial<Record<'read'|'publish'|'report'|'moderate'|'delete', { windowMs?: number, maxPerIp?: number, maxPerActor?: number }>> & { maxBuckets?: number }} [overrides]
 */
export function resolveRateLimits(overrides = {}) {
  const tiers = ['read', 'publish', 'report', 'moderate', 'delete']
  /** @type {Record<string, { windowMs: number, maxPerIp: number, maxPerActor: number }>} */
  const resolved = {}
  for (const tier of tiers) {
    const base = DEFAULT_RATE_LIMITS[tier]
    const raw = overrides[tier]
    resolved[tier] = Object.freeze({
      windowMs: clampPositiveInt(raw?.windowMs, base.windowMs, 1000, 86_400_000),
      maxPerIp: clampPositiveInt(raw?.maxPerIp, base.maxPerIp, 1, 100_000),
      maxPerActor: clampPositiveInt(raw?.maxPerActor, base.maxPerActor, 1, 100_000),
    })
  }
  return Object.freeze({
    maxBuckets: clampPositiveInt(overrides.maxBuckets, DEFAULT_RATE_LIMITS.maxBuckets, 64, 200_000),
    read: resolved.read,
    publish: resolved.publish,
    report: resolved.report,
    moderate: resolved.moderate,
    delete: resolved.delete,
  })
}

/**
 * @param {unknown} value
 * @param {number} fallback
 * @param {number} min
 * @param {number} max
 */
function clampPositiveInt(value, fallback, min, max) {
  if (typeof value !== 'number' || !Number.isInteger(value)) return fallback
  if (value < min) return min
  if (value > max) return max
  return value
}
