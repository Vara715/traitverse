import { mintSessionToken } from '../src/auth.mjs'

/**
 * Local-only developer helper to mint a short-lived signed session token.
 * Requires GALLERY_TOKEN_SECRET (>= 32 bytes) in the environment; refuses default secrets.
 *
 * Example:
 *   GALLERY_TOKEN_SECRET=... node services/gallery/scripts/mint-dev-token.mjs user_demo user "Demo Author"
 */
const signingKey = process.env.GALLERY_TOKEN_SECRET
if (!signingKey || Buffer.byteLength(signingKey, 'utf8') < 32) {
  console.error('Error: Set GALLERY_TOKEN_SECRET to at least 32 random bytes in your environment.')
  process.exit(1)
}

const [, , userId = 'local_author', role = 'user', displayName = 'Local Author', ttlRaw = '1800'] = process.argv
if (role !== 'user' && role !== 'moderator') {
  console.error('Error: role must be "user" or "moderator".')
  process.exit(1)
}

const ttlSeconds = Number.parseInt(ttlRaw, 10)
if (!Number.isInteger(ttlSeconds) || ttlSeconds < 60 || ttlSeconds > 86_400) {
  console.error('Error: ttlSeconds must be an integer between 60 and 86400.')
  process.exit(1)
}

const minted = mintSessionToken({ userId, role, displayName, ttlSeconds }, signingKey)
console.log(minted)
