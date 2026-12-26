import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, it } from 'node:test'
import { mintSessionToken } from '../src/auth.mjs'
import { GalleryRepository } from '../src/repository.mjs'
import { createGalleryServer } from '../src/server.mjs'

const TEST_SIGNING_KEY = randomBytes(32).toString('base64url')

function sampleTrait(id = 'steady_focus') {
  return {
    id,
    name: 'Steady Focus',
    description: 'Maintains planning composure through obstacles.',
    color: '#0f766e',
    modifiers: [
      { dimension: 'planning', value: 0.4 },
      { dimension: 'selfControl', value: 0.35 },
    ],
  }
}

function sampleMap(id = 'mini_arena') {
  return {
    kind: 'configuration',
    configVersion: 1,
    seed: 20261226,
    scenario: {
      id,
      name: 'Mini Arena',
      width: 640,
      height: 480,
      tickLimit: 1800,
      objects: [
        {
          id: 'goal_east',
          kind: 'goal',
          position: { x: 560, y: 200 },
          width: 48,
          height: 80,
          active: true,
          actionIds: [],
        },
      ],
      starts: [
        { templateId: 'runner_a', position: { x: 64, y: 180 } },
        { templateId: 'runner_b', position: { x: 64, y: 260 } },
      ],
      objectives: [
        {
          id: 'reach_goal',
          name: 'Reach Goal',
          completeWhen: { op: 'atObject', objectId: 'goal_east' },
        },
      ],
    },
    characters: [
      { id: 'runner_a', name: 'Runner A', color: '#0284c7', traits: [{ traitId: 'steady_focus', intensity: 0.8 }] },
      { id: 'runner_b', name: 'Runner B', color: '#d97706', traits: [{ traitId: 'steady_focus', intensity: 0.5 }] },
    ],
    traits: [sampleTrait('steady_focus')],
    actions: [],
  }
}

function publishBody(overrides = {}) {
  return {
    kind: 'trait',
    title: 'Steady Focus Trait',
    summary: 'Calm planner modifier for cooperative maps.',
    tags: ['planning', 'coop'],
    attribution: {
      authorName: 'Ada Tester',
      license: 'MIT',
      note: 'Original fictional trait preset.',
    },
    payload: sampleTrait(),
    explicitConsent: true,
    ...overrides,
  }
}

async function startTestServer(options = {}) {
  const repository = options.repository ?? new GalleryRepository({
    initialStatus: options.initialStatus ?? 'pending',
    limits: options.limits,
    storagePath: options.storagePath,
  })
  const created = createGalleryServer({
    repository,
    tokenSecret: options.tokenSecret ?? TEST_SIGNING_KEY,
    allowedOrigins: options.allowedOrigins ?? ['http://127.0.0.1:5173'],
    allowAnonReports: options.allowAnonReports ?? false,
    limits: options.limits,
    rateLimits: options.rateLimits,
    now: options.now,
  })
  await new Promise((resolve) => created.server.listen(0, '127.0.0.1', resolve))
  const address = created.server.address()
  const baseUrl = `http://127.0.0.1:${address.port}`
  const close = () => new Promise((resolve, reject) => created.server.close((err) => (err ? reject(err) : resolve())))
  return { baseUrl, close, ...created }
}

async function reqJson(baseUrl, path, { method = 'GET', bearer, body, headers = {} } = {}) {
  const mergedHeaders = { ...headers }
  if (bearer) mergedHeaders.Authorization = `Bearer ${bearer}`
  if (body !== undefined && !mergedHeaders['Content-Type']) {
    mergedHeaders['Content-Type'] = 'application/json'
  }
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: mergedHeaders,
    body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
  })
  const json = res.status === 204 ? null : await res.json()
  return { status: res.status, headers: res.headers, json }
}

const cleanupDirs = []
afterEach(() => {
  while (cleanupDirs.length > 0) {
    rmSync(cleanupDirs.pop(), { recursive: true, force: true })
  }
})

describe('gallery HTTP service security, validation, RLS, moderation, and rate limits', () => {
  it('enforces explicit consent, auth, strict validation, and server-side bounds on publish', async () => {
    const srv = await startTestServer({
      rateLimits: { publish: { maxPerIp: 25, maxPerActor: 25 } },
    })
    try {
      const userToken = mintSessionToken({ userId: 'author_1', role: 'user', displayName: 'Ada' }, TEST_SIGNING_KEY)

      // Unauthenticated publish fails closed
      const unauth = await reqJson(srv.baseUrl, '/v1/items', { method: 'POST', body: publishBody() })
      assert.equal(unauth.status, 401)

      // Missing explicitConsent rejected
      const noConsent = await reqJson(srv.baseUrl, '/v1/items', {
        method: 'POST',
        bearer: userToken,
        body: publishBody({ explicitConsent: false }),
      })
      assert.equal(noConsent.status, 400)
      assert.match(noConsent.json.error.message, /explicit user consent/i)

      // Attempting to spoof ownerId or status rejected (strict schema)
      const spoofOwner = await reqJson(srv.baseUrl, '/v1/items', {
        method: 'POST',
        bearer: userToken,
        body: { ...publishBody(), ownerId: 'other_user', status: 'published' },
      })
      assert.equal(spoofOwner.status, 400)

      // Reserved prototype-pollution key rejected
      const protoRes = await reqJson(srv.baseUrl, '/v1/items', {
        method: 'POST',
        bearer: userToken,
        body: '{"kind":"trait","title":"Bad","summary":"","tags":[],"attribution":{"authorName":"A","license":"MIT"},"explicitConsent":true,"payload":{"__proto__":{"polluted":true}}}',
      })
      assert.equal(protoRes.status, 400)

      // Control / bidi characters rejected in title
      const bidi = await reqJson(srv.baseUrl, '/v1/items', {
        method: 'POST',
        bearer: userToken,
        body: publishBody({ title: 'Hello\u202EWorld' }),
      })
      assert.equal(bidi.status, 400)

      // Invalid cross-reference in map payload rejected server-side
      const badMap = sampleMap()
      badMap.scenario.objectives[0].completeWhen = { op: 'atObject', objectId: 'missing_obj' }
      const badMapRes = await reqJson(srv.baseUrl, '/v1/items', {
        method: 'POST',
        bearer: userToken,
        body: publishBody({ kind: 'map', title: 'Broken Map', payload: badMap }),
      })
      assert.equal(badMapRes.status, 400)
      assert.match(badMapRes.json.error.message, /unknown object/i)

      // Oversized payload rejected with 413 during streaming read
      const huge = JSON.stringify(publishBody({ summary: 'a'.repeat(300_000) }))
      const tooLarge = await reqJson(srv.baseUrl, '/v1/items', {
        method: 'POST',
        bearer: userToken,
        body: huge,
      })
      assert.equal(tooLarge.status, 413)

      // Wrong Content-Type rejected with 415
      const wrongType = await reqJson(srv.baseUrl, '/v1/items', {
        method: 'POST',
        bearer: userToken,
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify(publishBody()),
      })
      assert.equal(wrongType.status, 415)

      // Valid trait and valid map publish succeed as pending with owner forced to token sub
      const traitOk = await reqJson(srv.baseUrl, '/v1/items', {
        method: 'POST',
        bearer: userToken,
        body: publishBody(),
      })
      assert.equal(traitOk.status, 201)
      assert.equal(traitOk.json.item.status, 'pending')
      assert.equal(traitOk.json.item.attribution.authorId, 'author_1')
      assert.equal(traitOk.headers.get('x-content-type-options'), 'nosniff')
      assert.equal(traitOk.headers.get('cache-control'), 'no-store')

      const mapOk = await reqJson(srv.baseUrl, '/v1/items', {
        method: 'POST',
        bearer: userToken,
        body: publishBody({
          kind: 'map',
          title: 'Mini Arena Map',
          tags: ['arena'],
          payload: sampleMap(),
        }),
      })
      assert.equal(mapOk.status, 201)
      assert.equal(mapOk.json.item.kind, 'map')
    } finally {
      await srv.close()
    }
  })

  it('enforces row-level visibility, least privilege, moderation workflow, auto-quarantine, and deletion', async () => {
    const srv = await startTestServer({
      limits: { autoQuarantineReports: 2, maxItemsPerUser: 10 },
      rateLimits: {
        publish: { maxPerIp: 20, maxPerActor: 20 },
        report: { maxPerIp: 20, maxPerActor: 20 },
      },
    })
    try {
      const alice = mintSessionToken({ userId: 'alice', role: 'user', displayName: 'Alice' }, TEST_SIGNING_KEY)
      const bob = mintSessionToken({ userId: 'bob', role: 'user', displayName: 'Bob' }, TEST_SIGNING_KEY)
      const carol = mintSessionToken({ userId: 'carol', role: 'user', displayName: 'Carol' }, TEST_SIGNING_KEY)
      const mod = mintSessionToken({ userId: 'mod_1', role: 'moderator', displayName: 'Mod' }, TEST_SIGNING_KEY)

      // Alice publishes a pending item
      const created = await reqJson(srv.baseUrl, '/v1/items', {
        method: 'POST',
        bearer: alice,
        body: publishBody({ title: 'Alice Pending Map', kind: 'map', payload: sampleMap() }),
      })
      assert.equal(created.status, 201)
      const itemId = created.json.item.id

      // Anonymous and Bob cannot list or fetch Alice's pending item (returns 404 to prevent oracle)
      const anonList = await reqJson(srv.baseUrl, '/v1/items')
      assert.equal(anonList.json.items.length, 0)
      const anonGet = await reqJson(srv.baseUrl, `/v1/items/${itemId}`)
      assert.equal(anonGet.status, 404)
      const bobGet = await reqJson(srv.baseUrl, `/v1/items/${itemId}`, { bearer: bob })
      assert.equal(bobGet.status, 404)

      // Alice can see her own pending submission
      const aliceOwn = await reqJson(srv.baseUrl, '/v1/items?owner=me', { bearer: alice })
      assert.equal(aliceOwn.json.items.length, 1)
      assert.equal(aliceOwn.json.items[0].id, itemId)

      // Bob cannot call moderator endpoints
      assert.equal((await reqJson(srv.baseUrl, '/v1/moderation/reports', { bearer: bob })).status, 403)
      assert.equal((await reqJson(srv.baseUrl, `/v1/moderation/items/${itemId}`, {
        method: 'POST',
        bearer: bob,
        body: { action: 'approve', note: 'self approve' },
      })).status, 403)
      assert.equal((await reqJson(srv.baseUrl, '/v1/moderation/audit', { bearer: bob })).status, 403)

      // Alice cannot self-approve either
      assert.equal((await reqJson(srv.baseUrl, `/v1/moderation/items/${itemId}`, {
        method: 'POST',
        bearer: alice,
        body: { action: 'approve', note: 'please' },
      })).status, 403)

      // Moderator approves -> now publicly visible (without internal openReportCount for anonymous)
      const approved = await reqJson(srv.baseUrl, `/v1/moderation/items/${itemId}`, {
        method: 'POST',
        bearer: mod,
        body: { action: 'approve', note: 'Looks clean and valid.' },
      })
      assert.equal(approved.status, 200)
      assert.equal(approved.json.item.status, 'published')

      const pubGet = await reqJson(srv.baseUrl, `/v1/items/${itemId}`)
      assert.equal(pubGet.status, 200)
      assert.equal(pubGet.json.item.openReportCount, undefined)

      // Bob cannot delete Alice's item
      const bobDel = await reqJson(srv.baseUrl, `/v1/items/${itemId}`, { method: 'DELETE', bearer: bob })
      assert.equal(bobDel.status, 403)

      // Reporting: anonymous rejected by default; duplicate report by Bob rejected; 2 unique reports auto-quarantine
      assert.equal((await reqJson(srv.baseUrl, `/v1/items/${itemId}/reports`, {
        method: 'POST',
        body: { reason: 'spam', details: 'anon' },
      })).status, 401)

      const r1 = await reqJson(srv.baseUrl, `/v1/items/${itemId}/reports`, {
        method: 'POST',
        bearer: bob,
        body: { reason: 'spam', details: 'Looks like duplicate spam.' },
      })
      assert.equal(r1.status, 201)
      assert.equal(r1.json.itemStatus, 'published')

      const rDup = await reqJson(srv.baseUrl, `/v1/items/${itemId}/reports`, {
        method: 'POST',
        bearer: bob,
        body: { reason: 'other', details: 'Second try.' },
      })
      assert.equal(rDup.status, 409)

      const r2 = await reqJson(srv.baseUrl, `/v1/items/${itemId}/reports`, {
        method: 'POST',
        bearer: carol,
        body: { reason: 'copyright', details: 'Flagging for review.' },
      })
      assert.equal(r2.status, 201)
      assert.equal(r2.json.itemStatus, 'hidden')

      // Hidden item disappears from public browse immediately
      assert.equal((await reqJson(srv.baseUrl, `/v1/items/${itemId}`)).status, 404)

      // Moderator reviews queue, dismisses report 1 and restores item via report 2
      const queue = await reqJson(srv.baseUrl, '/v1/moderation/reports?status=open', { bearer: mod })
      assert.equal(queue.status, 200)
      assert.equal(queue.json.total, 2)

      const resolved = await reqJson(srv.baseUrl, `/v1/moderation/reports/${r2.json.report.id}/resolve`, {
        method: 'POST',
        bearer: mod,
        body: { resolution: 'dismissed', itemAction: 'restore', note: 'Original author verified.' },
      })
      assert.equal(resolved.status, 200)
      assert.equal(resolved.json.item.status, 'published')

      // Owner deletes item -> payload gone, 404 even for moderator
      const deleted = await reqJson(srv.baseUrl, `/v1/items/${itemId}`, { method: 'DELETE', bearer: alice })
      assert.equal(deleted.status, 200)
      assert.equal(deleted.json.deleted, true)
      assert.equal((await reqJson(srv.baseUrl, `/v1/items/${itemId}`, { bearer: mod })).status, 404)

      // Audit log captures full chain without storing payload
      const audit = await reqJson(srv.baseUrl, '/v1/moderation/audit?limit=20', { bearer: mod })
      assert.equal(audit.status, 200)
      assert.ok(audit.json.events.some((e) => e.action === 'auto-quarantine'))
      assert.ok(audit.json.events.some((e) => e.action === 'owner-delete'))
      assert.equal(audit.json.events.some((e) => 'payload' in e), false)
    } finally {
      await srv.close()
    }
  })

  it('enforces rate limits, CORS allowlist, fail-closed missing secret, and atomic file persistence', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'tv-gallery-test-'))
    cleanupDirs.push(dir)
    const storePath = join(dir, 'gallery.json')

    const srv = await startTestServer({
      storagePath: storePath,
      initialStatus: 'published',
      rateLimits: {
        publish: { windowMs: 60_000, maxPerIp: 2, maxPerActor: 2 },
      },
      allowedOrigins: ['http://127.0.0.1:5173'],
    })
    try {
      assert.equal(srv.rateLimiter.config.maxBuckets, 10_000)
      const sessionBearer = mintSessionToken({ userId: 'u1', role: 'user' }, TEST_SIGNING_KEY)

      // Disallowed CORS origin rejected on preflight
      const badCors = await fetch(`${srv.baseUrl}/v1/items`, {
        method: 'OPTIONS',
        headers: { Origin: 'https://evil.example' },
      })
      assert.equal(badCors.status, 403)

      // Allowed CORS origin echoed explicitly (never wildcard *)
      const goodCors = await fetch(`${srv.baseUrl}/v1/items`, {
        method: 'OPTIONS',
        headers: { Origin: 'http://127.0.0.1:5173' },
      })
      assert.equal(goodCors.status, 204)
      assert.equal(goodCors.headers.get('access-control-allow-origin'), 'http://127.0.0.1:5173')

      // Two publishes allowed, third returns 429 with Retry-After
      const p1 = await reqJson(srv.baseUrl, '/v1/items', { method: 'POST', bearer: sessionBearer, body: publishBody({ title: 'Item 1' }) })
      const p2 = await reqJson(srv.baseUrl, '/v1/items', { method: 'POST', bearer: sessionBearer, body: publishBody({ title: 'Item 2' }) })
      const p3 = await reqJson(srv.baseUrl, '/v1/items', { method: 'POST', bearer: sessionBearer, body: publishBody({ title: 'Item 3' }) })
      assert.equal(p1.status, 201)
      assert.equal(p2.status, 201)
      assert.equal(p3.status, 429)
      assert.ok(Number(p3.headers.get('retry-after')) >= 1)

      // File persisted with owner-only permissions
      const mode = statSync(storePath).mode & 0o777
      assert.equal(mode, 0o600)
      const persisted = JSON.parse(readFileSync(storePath, 'utf8'))
      assert.equal(persisted.items.length, 2)
    } finally {
      await srv.close()
    }

    // Reopening from disk preserves items; unset secret fails token auth closed with 503
    const srvNoSecret = await startTestServer({
      storagePath: storePath,
      tokenSecret: '',
    })
    try {
      const list = await reqJson(srvNoSecret.baseUrl, '/v1/items')
      assert.equal(list.status, 200)
      assert.equal(list.json.items.length, 2)

      const fakeAuth = await reqJson(srvNoSecret.baseUrl, '/v1/items', {
        method: 'POST',
        bearer: ['tvg1', 'abc', 'def'].join('.'),
        body: publishBody(),
      })
      assert.equal(fakeAuth.status, 503)
      assert.equal(fakeAuth.json.error.code, 'auth-unconfigured')
    } finally {
      await srvNoSecret.close()
    }
  })

  it('rejects malformed URLs, bad percent encoding, and per-user quotas cleanly', async () => {
    const srv = await startTestServer({
      limits: { maxItemsPerUser: 1 },
      rateLimits: { publish: { maxPerIp: 10, maxPerActor: 10 } },
    })
    try {
      const sessionBearer = mintSessionToken({ userId: 'quota_user', role: 'user' }, TEST_SIGNING_KEY)
      assert.equal((await reqJson(srv.baseUrl, '/v1/items/%E0%A4%A')).status, 400)
      assert.equal((await reqJson(srv.baseUrl, '/v1/items', { method: 'POST', bearer: sessionBearer, body: publishBody() })).status, 201)
      const overQuota = await reqJson(srv.baseUrl, '/v1/items', {
        method: 'POST',
        bearer: sessionBearer,
        body: publishBody({ title: 'Over quota' }),
      })
      assert.equal(overQuota.status, 409)
      assert.equal(overQuota.json.error.code, 'quota-exceeded')

      // Tampered token signature and expired token both fail closed with 401
      const parts = sessionBearer.split('.')
      const tampered = `${parts[0]}.${parts[1]}.${parts[2].slice(0, -2)}AA`
      assert.equal((await reqJson(srv.baseUrl, '/v1/items?owner=me', { bearer: tampered })).status, 401)
      const expired = mintSessionToken({ userId: 'u_exp', role: 'user', ttlSeconds: 60 }, TEST_SIGNING_KEY, {
        nowMs: Date.now() - 180_000,
      })
      assert.equal((await reqJson(srv.baseUrl, '/v1/items?owner=me', { bearer: expired })).status, 401)
    } finally {
      await srv.close()
    }
  })
})
