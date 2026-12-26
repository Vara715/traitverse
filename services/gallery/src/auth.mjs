import { createHmac, timingSafeEqual } from 'node:crypto'
import { GalleryServiceError } from './errors.mjs'
import { DEFAULT_GALLERY_LIMITS, GALLERY_ROLES } from './limits.mjs'

const TOKEN_PREFIX = 'tvg1'
const TOKEN_ISSUER = 'traitverse-gallery'
const TOKEN_AUDIENCE = 'traitverse-gallery-api'
const USER_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{1,63}$/
const ROLE_SET = new Set(GALLERY_ROLES)

/**
 * @typedef {{ readonly userId: string, readonly role: 'user' | 'moderator', readonly displayName?: string }} ActorContext
 */

/**
 * Hash a raw secret/IP string for non-reversible rate-limit keys or minimal logs.
 * @param {string} secret
 * @param {string} value
 * @returns {string}
 */
export function hmacKey(secret, value) {
  return createHmac('sha256', secret).update(value, 'utf8').digest('hex').slice(0, 32)
}

/**
 * @param {string | undefined} tokenSecret
 * @param {number} [minBytes]
 */
function assertUsableSecret(tokenSecret, minBytes = DEFAULT_GALLERY_LIMITS.minSecretBytes) {
  if (typeof tokenSecret !== 'string' || Buffer.byteLength(tokenSecret, 'utf8') < minBytes) {
    throw new GalleryServiceError(
      'auth-unconfigured',
      503,
      'Gallery authentication secret is not configured.',
    )
  }
  return tokenSecret
}

/**
 * Mint a short-lived signed gallery session token (for local tests or server-side auth issuers).
 * Never call with a hardcoded or default secret.
 * @param {{ userId: string, role: 'user' | 'moderator', displayName?: string, ttlSeconds?: number }} claims
 * @param {string} tokenSecret
 * @param {{ nowMs?: number, issuer?: string, audience?: string }} [options]
 * @returns {string}
 */
export function mintSessionToken(claims, tokenSecret, options = {}) {
  const signingKey = assertUsableSecret(tokenSecret)
  if (typeof claims.userId !== 'string' || !USER_ID_RE.test(claims.userId)) {
    throw new Error('claims.userId must be 2-64 alphanumeric/._:- characters.')
  }
  if (!ROLE_SET.has(claims.role)) {
    throw new Error('claims.role must be "user" or "moderator".')
  }
  const nowSec = Math.floor((options.nowMs ?? Date.now()) / 1000)
  const ttl = Math.min(
    Math.max(Math.floor(claims.ttlSeconds ?? 3600), 1),
    DEFAULT_GALLERY_LIMITS.maxTokenLifetimeSeconds,
  )
  const payload = {
    iss: options.issuer ?? TOKEN_ISSUER,
    aud: options.audience ?? TOKEN_AUDIENCE,
    sub: claims.userId,
    role: claims.role,
    ...(typeof claims.displayName === 'string' && claims.displayName.trim()
      ? { name: claims.displayName.trim().slice(0, DEFAULT_GALLERY_LIMITS.maxAuthorNameLength) }
      : {}),
    iat: nowSec,
    exp: nowSec + ttl,
  }
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const signingInput = `${TOKEN_PREFIX}.${payloadB64}`
  const sigB64 = createHmac('sha256', signingKey).update(signingInput, 'utf8').digest('base64url')
  return `${signingInput}.${sigB64}`
}

/**
 * Verify a bearer token using HMAC-SHA256 with constant-time comparison.
 * Fails closed when secret is absent/weak, token is malformed, or claims are invalid.
 * @param {string} token
 * @param {string | undefined} tokenSecret
 * @param {{ nowMs?: number, issuer?: string, audience?: string, clockSkewSeconds?: number }} [options]
 * @returns {ActorContext}
 */
export function verifySessionToken(token, tokenSecret, options = {}) {
  const signingKey = assertUsableSecret(tokenSecret)
  if (typeof token !== 'string' || token.length === 0 || token.length > 2048) {
    throw new GalleryServiceError('unauthorized', 401, 'Authentication token is invalid.')
  }
  const parts = token.split('.')
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX || !parts[1] || !parts[2]) {
    throw new GalleryServiceError('unauthorized', 401, 'Authentication token is invalid.')
  }
  const signingInput = `${parts[0]}.${parts[1]}`
  const expectedSig = createHmac('sha256', signingKey).update(signingInput, 'utf8').digest()
  let providedSig
  try {
    providedSig = Buffer.from(parts[2], 'base64url')
  } catch {
    throw new GalleryServiceError('unauthorized', 401, 'Authentication token is invalid.')
  }
  if (providedSig.length !== expectedSig.length || !timingSafeEqual(providedSig, expectedSig)) {
    throw new GalleryServiceError('unauthorized', 401, 'Authentication token signature is invalid.')
  }

  /** @type {unknown} */
  let parsed
  try {
    parsed = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
  } catch {
    throw new GalleryServiceError('unauthorized', 401, 'Authentication token payload is invalid.')
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new GalleryServiceError('unauthorized', 401, 'Authentication token payload is invalid.')
  }

  const claims = /** @type {Record<string, unknown>} */ (parsed)
  const issuer = options.issuer ?? TOKEN_ISSUER
  const audience = options.audience ?? TOKEN_AUDIENCE
  const nowSec = Math.floor((options.nowMs ?? Date.now()) / 1000)
  const skew = options.clockSkewSeconds ?? 30

  if (claims.iss !== issuer || claims.aud !== audience) {
    throw new GalleryServiceError('unauthorized', 401, 'Authentication token scope is invalid.')
  }
  if (typeof claims.sub !== 'string' || !USER_ID_RE.test(claims.sub)) {
    throw new GalleryServiceError('unauthorized', 401, 'Authentication token subject is invalid.')
  }
  if (typeof claims.role !== 'string' || !ROLE_SET.has(claims.role)) {
    throw new GalleryServiceError('unauthorized', 401, 'Authentication token role is invalid.')
  }
  if (typeof claims.iat !== 'number' || !Number.isInteger(claims.iat) || claims.iat > nowSec + skew) {
    throw new GalleryServiceError('unauthorized', 401, 'Authentication token issued-at time is invalid.')
  }
  if (typeof claims.exp !== 'number' || !Number.isInteger(claims.exp) || claims.exp <= nowSec - skew) {
    throw new GalleryServiceError('unauthorized', 401, 'Authentication token has expired.')
  }
  if (claims.exp - claims.iat > DEFAULT_GALLERY_LIMITS.maxTokenLifetimeSeconds) {
    throw new GalleryServiceError('unauthorized', 401, 'Authentication token lifetime exceeds limit.')
  }

  /** @type {ActorContext} */
  const actor = {
    userId: claims.sub,
    role: /** @type {'user' | 'moderator'} */ (claims.role),
    ...(typeof claims.name === 'string' && claims.name.trim()
      ? { displayName: claims.name.trim().slice(0, DEFAULT_GALLERY_LIMITS.maxAuthorNameLength) }
      : {}),
  }
  return Object.freeze(actor)
}

/**
 * Parse an HTTP Authorization header into an ActorContext or null when absent.
 * Rejects malformed or invalid Authorization headers (never downgrades invalid tokens to anonymous).
 * @param {string | undefined} authHeader
 * @param {string | undefined} tokenSecret
 * @param {{ nowMs?: number, issuer?: string, audience?: string }} [options]
 * @returns {ActorContext | null}
 */
export function authenticateHeader(authHeader, tokenSecret, options = {}) {
  if (authHeader === undefined || authHeader === '') return null
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) {
    throw new GalleryServiceError('unauthorized', 401, 'Expected Authorization: Bearer <token>.')
  }
  const bearer = authHeader.slice('Bearer '.length).trim()
  if (!bearer) {
    throw new GalleryServiceError('unauthorized', 401, 'Bearer token must not be empty.')
  }
  return verifySessionToken(bearer, tokenSecret, options)
}

/**
 * @param {ActorContext | null} actor
 * @returns {ActorContext}
 */
export function requireActor(actor) {
  if (!actor) {
    throw new GalleryServiceError('unauthorized', 401, 'Sign in is required for this gallery action.')
  }
  return actor
}

/**
 * @param {ActorContext | null} actor
 * @returns {ActorContext}
 */
export function requireModerator(actor) {
  const authed = requireActor(actor)
  if (authed.role !== 'moderator') {
    throw new GalleryServiceError('forbidden', 403, 'Moderator privileges are required for this action.')
  }
  return authed
}

/**
 * Check row-level visibility for a gallery item.
 * @param {{ status: string, ownerId: string }} item
 * @param {ActorContext | null} actor
 * @returns {boolean}
 */
export function canReadItem(item, actor) {
  if (item.status === 'published') return true
  if (!actor) return false
  if (actor.role === 'moderator') return true
  return item.ownerId === actor.userId && item.status !== 'removed'
}

/**
 * Check row-level deletion authorization for a gallery item.
 * @param {{ ownerId: string }} item
 * @param {ActorContext | null} actor
 * @returns {boolean}
 */
export function canDeleteItem(item, actor) {
  if (!actor) return false
  return actor.role === 'moderator' || item.ownerId === actor.userId
}
