import { resolve } from 'node:path'
import { DEFAULT_GALLERY_LIMITS } from './limits.mjs'
import { GalleryRepository } from './repository.mjs'
import { createGalleryServer } from './server.mjs'

function readIntEnv(name, fallback, min, max) {
  const raw = process.env[name]
  if (!raw) return fallback
  const num = Number.parseInt(raw, 10)
  if (!Number.isInteger(num) || num < min || num > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}.`)
  }
  return num
}

const host = process.env.GALLERY_HOST ?? '127.0.0.1'
const port = readIntEnv('GALLERY_PORT', 8787, 0, 65535)
const tokenSecret = process.env.GALLERY_TOKEN_SECRET
const storagePath = process.env.GALLERY_DATA_FILE
  ? resolve(process.env.GALLERY_DATA_FILE)
  : undefined
const initialStatus = process.env.GALLERY_INITIAL_STATUS === 'published' ? 'published' : 'pending'
const allowAnonReports = process.env.GALLERY_ALLOW_ANON_REPORTS === 'true'
const trustProxy = process.env.GALLERY_TRUST_PROXY === 'true'
const allowedOrigins = (process.env.GALLERY_ALLOWED_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173')
  .split(',')
  .map((entry) => entry.trim())
  .filter(Boolean)

const limits = {
  maxItemsPerUser: readIntEnv('GALLERY_MAX_ITEMS_PER_USER', DEFAULT_GALLERY_LIMITS.maxItemsPerUser, 1, 1000),
  maxTotalItems: readIntEnv('GALLERY_MAX_TOTAL_ITEMS', DEFAULT_GALLERY_LIMITS.maxTotalItems, 1, 10_000),
  autoQuarantineReports: readIntEnv(
    'GALLERY_AUTO_QUARANTINE_REPORTS',
    DEFAULT_GALLERY_LIMITS.autoQuarantineReports,
    0,
    50,
  ),
}

if (!tokenSecret || Buffer.byteLength(tokenSecret, 'utf8') < DEFAULT_GALLERY_LIMITS.minSecretBytes) {
  console.warn(
    '[traitverse-gallery] GALLERY_TOKEN_SECRET is unset or shorter than 32 bytes. ' +
    'Public reads of published items still work, and authenticated writes fail closed with HTTP 503.',
  )
}

const repository = new GalleryRepository({ storagePath, initialStatus, limits })
const { server } = createGalleryServer({
  repository,
  tokenSecret,
  allowedOrigins,
  allowAnonReports,
  trustProxy,
  limits,
  rateLimits: {
    publish: {
      maxPerIp: readIntEnv('GALLERY_RATE_PUBLISH_PER_MIN', 5, 1, 1000),
      maxPerActor: readIntEnv('GALLERY_RATE_PUBLISH_PER_MIN', 5, 1, 1000),
    },
    report: {
      maxPerIp: readIntEnv('GALLERY_RATE_REPORT_PER_MIN', 10, 1, 1000),
      maxPerActor: readIntEnv('GALLERY_RATE_REPORT_PER_MIN', 10, 1, 1000),
    },
    read: {
      maxPerIp: readIntEnv('GALLERY_RATE_READ_PER_MIN', 120, 1, 10_000),
      maxPerActor: readIntEnv('GALLERY_RATE_READ_PER_MIN', 180, 1, 10_000),
    },
  },
})

server.listen(port, host, () => {
  const addr = server.address()
  const label = typeof addr === 'object' && addr ? `${addr.address}:${addr.port}` : `${host}:${port}`
  console.log(
    `[traitverse-gallery] listening on http://${label} ` +
    `(initialStatus=${initialStatus}, storage=${storagePath ?? 'memory'}, allowAnonReports=${allowAnonReports})`,
  )
})
