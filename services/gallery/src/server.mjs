import { createServer } from 'node:http'
import { authenticateHeader, hmacKey } from './auth.mjs'
import { GalleryServiceError, toErrorResponse } from './errors.mjs'
import {
  DEFAULT_GALLERY_LIMITS,
  GALLERY_KINDS,
  GALLERY_LICENSES,
  GALLERY_PROTOCOL_VERSION,
  REPORT_REASONS,
} from './limits.mjs'
import { GalleryRateLimiter } from './rateLimit.mjs'
import { GalleryRepository } from './repository.mjs'
import {
  expectItemId,
  parseCursor,
  parseListItemsQuery,
  parseListReportsQuery,
  parsePageLimit,
  validateModerationRequest,
  validatePublishRequest,
  validateReportRequest,
  validateResolveReportRequest,
} from './validation.mjs'

/**
 * Safely decode a URL path segment or fail cleanly with HTTP 400.
 * @param {string} raw
 * @returns {string}
 */
function decodePathSegment(raw) {
  try {
    return decodeURIComponent(raw)
  } catch {
    throw new GalleryServiceError('validation', 400, 'Request path parameter is malformed.')
  }
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {number} maxBytes
 * @param {number} timeoutMs
 * @returns {Promise<unknown>}
 */
async function readBoundedJsonBody(req, maxBytes, timeoutMs) {
  const contentType = req.headers['content-type']
  if (typeof contentType !== 'string' || !/^application\/json\b/i.test(contentType)) {
    throw new GalleryServiceError(
      'unsupported-media-type',
      415,
      'Content-Type must be application/json.',
    )
  }

  const contentLengthHeader = req.headers['content-length']
  if (typeof contentLengthHeader === 'string' && contentLengthHeader.trim() !== '') {
    const parsedLength = Number.parseInt(contentLengthHeader, 10)
    if (!Number.isFinite(parsedLength) || parsedLength < 0) {
      throw new GalleryServiceError('validation', 400, 'Invalid Content-Length header.')
    }
    if (parsedLength > maxBytes) {
      throw new GalleryServiceError(
        'too-large',
        413,
        `Request body exceeds the ${maxBytes}-byte limit.`,
      )
    }
  }

  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = []
    let received = 0
    let settled = false

    const finishError = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      req.removeAllListeners('data')
      req.removeAllListeners('end')
      req.removeAllListeners('error')
      req.resume()
      reject(error)
    }

    const timer = setTimeout(() => {
      finishError(new GalleryServiceError('timeout', 408, 'Request body timed out.'))
    }, timeoutMs)

    req.on('data', (chunk) => {
      if (settled) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      received += buf.byteLength
      if (received > maxBytes) {
        finishError(
          new GalleryServiceError(
            'too-large',
            413,
            `Request body exceeds the ${maxBytes}-byte limit.`,
          ),
        )
        return
      }
      chunks.push(buf)
    })

    req.on('error', () => {
      finishError(new GalleryServiceError('malformed', 400, 'Unable to read request body.'))
    })

    req.on('end', () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (received === 0) {
        reject(new GalleryServiceError('validation', 400, 'Request body must not be empty.'))
        return
      }
      const text = Buffer.concat(chunks, received).toString('utf8')
      try {
        resolve(JSON.parse(text))
      } catch {
        reject(new GalleryServiceError('malformed', 400, 'Request body is not valid JSON.'))
      }
    })
  })
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {boolean} trustProxy
 * @returns {string}
 */
function resolveClientIp(req, trustProxy) {
  if (trustProxy) {
    const forwarded = req.headers['x-forwarded-for']
    if (typeof forwarded === 'string' && forwarded.trim()) {
      const first = forwarded.split(',', 1)[0]?.trim()
      if (first) return first.slice(0, 64)
    }
  }
  return req.socket.remoteAddress ?? 'unknown'
}

/**
 * Apply strict security headers and exact-match CORS allowlist headers.
 * @param {import('node:http').ServerResponse} res
 * @param {string | undefined} origin
 * @param {Set<string>} allowedOrigins
 * @param {string} cacheControl
 */
function applySecurityHeaders(res, origin, allowedOrigins, cacheControl) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'")
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin')
  res.setHeader('Cache-Control', cacheControl)
  if (origin && allowedOrigins.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Vary', 'Origin')
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type')
    res.setHeader('Access-Control-Max-Age', '600')
  }
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} payload
 * @param {Record<string, string | number>} [extraHeaders]
 */
function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload)
  for (const [key, val] of Object.entries(extraHeaders)) {
    res.setHeader(key, String(val))
  }
  res.statusCode = status
  res.setHeader('Content-Length', String(Buffer.byteLength(body, 'utf8')))
  res.end(body)
}

/**
 * Create the local/self-hosted gallery HTTP server.
 * @param {{
 *   repository?: GalleryRepository,
 *   rateLimiter?: GalleryRateLimiter,
 *   tokenSecret?: string | undefined,
 *   allowedOrigins?: readonly string[],
 *   allowAnonReports?: boolean,
 *   trustProxy?: boolean,
 *   limits?: Partial<typeof DEFAULT_GALLERY_LIMITS>,
 *   rateLimits?: ConstructorParameters<typeof GalleryRateLimiter>[0],
 *   now?: () => number,
 * }} [options]
 */
export function createGalleryServer(options = {}) {
  const limits = Object.freeze({ ...DEFAULT_GALLERY_LIMITS, ...(options.limits ?? {}) })
  const repository = options.repository ?? new GalleryRepository({ limits })
  const nowFn = options.now ?? (() => Date.now())
  const rateLimiter = options.rateLimiter ?? new GalleryRateLimiter(options.rateLimits, nowFn)
  const tokenSecret = options.tokenSecret
  const allowedOrigins = new Set(options.allowedOrigins ?? [])
  const allowAnonReports = options.allowAnonReports === true
  const trustProxy = options.trustProxy === true
  const ipHashSalt = tokenSecret && tokenSecret.length >= 16 ? tokenSecret : 'traitverse-ephemeral-ip-salt'

  /** @param {import('node:http').ServerResponse} res @param {{ limit: number, remaining: number, resetAt: number }} info */
  const setRateHeaders = (res, info) => {
    res.setHeader('X-RateLimit-Limit', String(info.limit))
    res.setHeader('X-RateLimit-Remaining', String(info.remaining))
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(info.resetAt / 1000)))
  }

  const server = createServer(async (req, res) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined
    applySecurityHeaders(res, origin, allowedOrigins, 'no-store')

    const method = req.method ?? 'GET'
    if (method === 'OPTIONS') {
      if (origin && allowedOrigins.has(origin)) {
        res.statusCode = 204
        res.end()
        return
      }
      sendJson(res, 403, { error: { code: 'cors-denied', message: 'Origin is not permitted.' } })
      return
    }

    let url
    try {
      const rawUrl = req.url ?? '/'
      if (rawUrl.length > 2048 || rawUrl.includes('\0')) {
        throw new GalleryServiceError('validation', 400, 'Request URL is invalid.')
      }
      url = new URL(rawUrl, 'http://localhost')
    } catch (error) {
      const { status, body } = toErrorResponse(error)
      sendJson(res, status, body)
      return
    }

    const pathname = url.pathname
    if (pathname.includes('..') || pathname.includes('//')) {
      sendJson(res, 400, { error: { code: 'validation', message: 'Request path is invalid.' } })
      return
    }

    const ipKey = hmacKey(ipHashSalt, resolveClientIp(req, trustProxy))

    try {
      if (pathname === '/healthz') {
        if (method !== 'GET') throw new GalleryServiceError('method-not-allowed', 405, 'Use GET for /healthz.')
        sendJson(res, 200, {
          ok: true,
          service: 'traitverse-gallery',
          protocolVersion: GALLERY_PROTOCOL_VERSION,
        })
        return
      }

      const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : undefined
      const actor = authenticateHeader(authHeader, tokenSecret, { nowMs: nowFn() })
      const actorKey = actor ? hmacKey(ipHashSalt, actor.userId) : undefined

      if (pathname === '/v1/meta') {
        if (method !== 'GET') throw new GalleryServiceError('method-not-allowed', 405, 'Use GET for /v1/meta.')
        setRateHeaders(res, rateLimiter.consume('read', { ipKey, actorKey }))
        res.setHeader('Cache-Control', 'public, max-age=60')
        sendJson(res, 200, {
          protocolVersion: GALLERY_PROTOCOL_VERSION,
          kinds: GALLERY_KINDS,
          licenses: GALLERY_LICENSES,
          reportReasons: REPORT_REASONS,
          initialStatus: repository.initialStatus,
          authRequiredForPublish: true,
          allowAnonReports,
          limits: {
            maxMapPayloadBytes: limits.maxMapPayloadBytes,
            maxTraitPayloadBytes: limits.maxTraitPayloadBytes,
            maxPublishRequestBytes: limits.maxPublishRequestBytes,
            maxReportRequestBytes: limits.maxReportRequestBytes,
            maxModerationRequestBytes: limits.maxModerationRequestBytes,
            maxTitleLength: limits.maxTitleLength,
            maxSummaryLength: limits.maxSummaryLength,
            maxAuthorNameLength: limits.maxAuthorNameLength,
            maxAttributionNoteLength: limits.maxAttributionNoteLength,
            maxTags: limits.maxTags,
            maxTagLength: limits.maxTagLength,
            maxReportDetailsLength: limits.maxReportDetailsLength,
            maxModerationNoteLength: limits.maxModerationNoteLength,
            maxPageLimit: limits.maxPageLimit,
            maxItemsPerUser: limits.maxItemsPerUser,
            maxTotalItems: limits.maxTotalItems,
            autoQuarantineReports: limits.autoQuarantineReports,
          },
          rateLimits: rateLimiter.config,
        })
        return
      }

      if (pathname === '/v1/items') {
        if (method === 'GET') {
          setRateHeaders(res, rateLimiter.consume('read', { ipKey, actorKey }))
          const query = parseListItemsQuery(url.searchParams, limits)
          const result = repository.listItems(actor, query)
          if (!actor && !query.status) {
            res.setHeader('Cache-Control', 'public, max-age=15')
          }
          sendJson(res, 200, result)
          return
        }
        if (method === 'POST') {
          setRateHeaders(res, rateLimiter.consume('publish', { ipKey, actorKey }))
          const rawBody = await readBoundedJsonBody(req, limits.maxPublishRequestBytes, limits.bodyTimeoutMs)
          const validated = validatePublishRequest(rawBody, limits)
          const created = repository.createItem(actor, validated)
          sendJson(res, 201, { item: created })
          return
        }
        throw new GalleryServiceError('method-not-allowed', 405, 'Use GET or POST for /v1/items.')
      }

      const itemReportMatch = /^\/v1\/items\/([^/]+)\/reports$/.exec(pathname)
      if (itemReportMatch) {
        if (method !== 'POST') {
          throw new GalleryServiceError('method-not-allowed', 405, 'Use POST for item reports.')
        }
        setRateHeaders(res, rateLimiter.consume('report', { ipKey, actorKey }))
        const itemId = expectItemId(decodePathSegment(itemReportMatch[1]), 'itemId')
        const rawBody = await readBoundedJsonBody(req, limits.maxReportRequestBytes, limits.bodyTimeoutMs)
        const validated = validateReportRequest(rawBody, limits)
        const result = repository.createReport(actor, itemId, validated, {
          allowAnonReports,
          anonKey: ipKey,
        })
        sendJson(res, 201, result)
        return
      }

      const itemMatch = /^\/v1\/items\/([^/]+)$/.exec(pathname)
      if (itemMatch) {
        const itemId = expectItemId(decodePathSegment(itemMatch[1]), 'itemId')
        if (method === 'GET') {
          setRateHeaders(res, rateLimiter.consume('read', { ipKey, actorKey }))
          const item = repository.getItem(actor, itemId)
          sendJson(res, 200, { item })
          return
        }
        if (method === 'DELETE') {
          setRateHeaders(res, rateLimiter.consume('delete', { ipKey, actorKey }))
          const result = repository.deleteItem(actor, itemId)
          sendJson(res, 200, result)
          return
        }
        throw new GalleryServiceError('method-not-allowed', 405, 'Use GET or DELETE for /v1/items/:id.')
      }

      if (pathname === '/v1/moderation/reports') {
        if (method !== 'GET') {
          throw new GalleryServiceError('method-not-allowed', 405, 'Use GET for /v1/moderation/reports.')
        }
        setRateHeaders(res, rateLimiter.consume('moderate', { ipKey, actorKey }))
        const query = parseListReportsQuery(url.searchParams, limits)
        sendJson(res, 200, repository.listReports(actor, query))
        return
      }

      const modItemMatch = /^\/v1\/moderation\/items\/([^/]+)$/.exec(pathname)
      if (modItemMatch) {
        if (method !== 'POST') {
          throw new GalleryServiceError('method-not-allowed', 405, 'Use POST for /v1/moderation/items/:id.')
        }
        setRateHeaders(res, rateLimiter.consume('moderate', { ipKey, actorKey }))
        const itemId = expectItemId(decodePathSegment(modItemMatch[1]), 'itemId')
        const rawBody = await readBoundedJsonBody(req, limits.maxModerationRequestBytes, limits.bodyTimeoutMs)
        const validated = validateModerationRequest(rawBody, limits)
        sendJson(res, 200, repository.moderateItem(actor, itemId, validated))
        return
      }

      const resolveReportMatch = /^\/v1\/moderation\/reports\/([^/]+)\/resolve$/.exec(pathname)
      if (resolveReportMatch) {
        if (method !== 'POST') {
          throw new GalleryServiceError(
            'method-not-allowed',
            405,
            'Use POST for /v1/moderation/reports/:reportId/resolve.',
          )
        }
        setRateHeaders(res, rateLimiter.consume('moderate', { ipKey, actorKey }))
        const reportId = expectItemId(decodePathSegment(resolveReportMatch[1]), 'reportId')
        const rawBody = await readBoundedJsonBody(req, limits.maxModerationRequestBytes, limits.bodyTimeoutMs)
        const validated = validateResolveReportRequest(rawBody, limits)
        sendJson(res, 200, repository.resolveReport(actor, reportId, validated))
        return
      }

      if (pathname === '/v1/moderation/audit') {
        if (method !== 'GET') {
          throw new GalleryServiceError('method-not-allowed', 405, 'Use GET for /v1/moderation/audit.')
        }
        setRateHeaders(res, rateLimiter.consume('moderate', { ipKey, actorKey }))
        const limit = parsePageLimit(url.searchParams.get('limit'), limits)
        const offset = parseCursor(url.searchParams.get('cursor'))
        sendJson(res, 200, repository.listAuditLog(actor, { limit, offset }))
        return
      }

      throw new GalleryServiceError('not-found', 404, 'Route not found.')
    } catch (error) {
      const { status, body } = toErrorResponse(error)
      /** @type {Record<string, string | number>} */
      const extra = {}
      if (body.error.retryAfterMs !== undefined) {
        extra['Retry-After'] = Math.ceil(body.error.retryAfterMs / 1000)
      }
      sendJson(res, status, body, extra)
    }
  })

  server.headersTimeout = 10_000
  server.requestTimeout = 20_000
  server.keepAliveTimeout = 5_000

  return { server, repository, rateLimiter, limits }
}
