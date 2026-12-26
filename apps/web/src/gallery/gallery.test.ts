import { describe, expect, it } from 'vitest'
import { OBSTACLE_COURSE_CONFIGURATION as course } from '@traitverse/content/catalog/index'
import { BASE_TRAITS } from '../setup/setupModel'
import {
  DEFAULT_GALLERY_LIMITS,
  GalleryError,
  HttpGalleryAdapter,
  LocalGalleryAdapter,
  createMemoryGalleryPersistence,
  createResilientGalleryController,
  normalizeGalleryServiceUrl,
  parseGalleryPayloadJsonText,
  parseTagsInput,
  validatePublishInput,
} from './index'
import type { GallerySession } from './index'

const authorSession: GallerySession = {
  userId: 'author_ada',
  displayName: 'Ada',
  role: 'user',
}

const otherSession: GallerySession = {
  userId: 'author_bob',
  displayName: 'Bob',
  role: 'user',
}

const modSession: GallerySession = {
  userId: 'mod_lin',
  displayName: 'Lin',
  role: 'moderator',
}

describe('gallery config & validation', () => {
  it('enforces HTTPS for remote URLs while allowing loopback HTTP for local development', () => {
    expect(normalizeGalleryServiceUrl(null)).toEqual({ serviceUrl: null, valid: true, error: null })
    expect(normalizeGalleryServiceUrl('http://127.0.0.1:8787/')).toEqual({
      serviceUrl: 'http://127.0.0.1:8787',
      valid: true,
      error: null,
    })
    expect(normalizeGalleryServiceUrl('http://localhost:8787')).toEqual({
      serviceUrl: 'http://localhost:8787',
      valid: true,
      error: null,
    })
    expect(normalizeGalleryServiceUrl('https://gallery.example.org/api/')).toEqual({
      serviceUrl: 'https://gallery.example.org/api',
      valid: true,
      error: null,
    })
    expect(normalizeGalleryServiceUrl('http://gallery.example.org').valid).toBe(false)
    expect(normalizeGalleryServiceUrl('https://user:pass@gallery.example.org').valid).toBe(false)
    expect(normalizeGalleryServiceUrl('https://gallery.example.org?token=abc').valid).toBe(false)
  })

  it('requires explicit consent, safe plain text, bounded tags, and valid map/trait payloads', () => {
    const trait = BASE_TRAITS[0]!
    expect(() =>
      validatePublishInput({
        kind: 'trait',
        title: 'Valid Trait',
        summary: 'Summary',
        tags: ['coop'],
        attribution: { authorName: 'Ada', license: 'MIT' },
        payload: trait,
        explicitConsent: false,
      }),
    ).toThrowError(GalleryError)

    expect(() =>
      validatePublishInput({
        kind: 'trait',
        title: 'Bad\u202ETitle',
        summary: '',
        tags: [],
        attribution: { authorName: 'Ada', license: 'MIT' },
        payload: trait,
        explicitConsent: true,
      }),
    ).toThrowError(GalleryError)

    expect(() => parseTagsInput('a,b,c,d,e,f,g')).toThrowError(GalleryError)
    expect(() => parseTagsInput('Upper Space')).toThrowError(GalleryError)

    const envelope = JSON.stringify({
      format: 'traitverse-share',
      shareVersion: 1,
      kind: 'configuration',
      exportedAt: '2026-12-26T00:00:00.000Z',
      data: course,
    })
    const parsedMap = parseGalleryPayloadJsonText('map', envelope)
    expect(parsedMap.payloadBytes).toBeLessThanOrEqual(DEFAULT_GALLERY_LIMITS.maxMapPayloadBytes)
    expect(parsedMap.payload).toEqual(course)
  })
})

describe('local-only gallery fallback', () => {
  it('supports offline browse, explicit publish, attribution, reporting, auto-quarantine, moderation, and deletion', async () => {
    const persistence = createMemoryGalleryPersistence()
    const local = new LocalGalleryAdapter({
      persistence,
      initialStatus: 'pending',
      limits: { ...DEFAULT_GALLERY_LIMITS, autoQuarantineReports: 2 },
    })

    // Curated seed items are immediately browsable offline
    const seedList = await local.listItems()
    expect(seedList.items.length).toBeGreaterThan(0)
    expect(seedList.items.some((item) => item.kind === 'map')).toBe(true)
    expect(seedList.items.some((item) => item.kind === 'trait')).toBe(true)

    // Explicit local publish stores as pending and enforces RLS visibility
    const created = await local.publishItem(
      {
        kind: 'map',
        title: 'Offline Course',
        summary: 'Local-only creation.',
        tags: ['offline', 'course'],
        attribution: { authorName: 'Ada', license: 'CC-BY-4.0', note: 'Original draft.' },
        payload: course,
        explicitConsent: true,
      },
      authorSession,
    )
    expect(created.status).toBe('pending')
    expect(created.attribution.authorId).toBe('author_ada')
    await expect(local.getItem(created.id, otherSession)).rejects.toMatchObject({ code: 'not-found' })
    expect((await local.getItem(created.id, authorSession)).id).toBe(created.id)

    // Non-moderators cannot moderate or inspect reports
    await expect(local.moderateItem(created.id, { action: 'approve' }, authorSession)).rejects.toMatchObject({
      code: 'forbidden',
    })
    await expect(local.listReports({}, otherSession)).rejects.toMatchObject({ code: 'forbidden' })

    // Moderator approves -> publicly visible
    const approved = await local.moderateItem(
      created.id,
      { action: 'approve', note: 'Verified offline.' },
      modSession,
    )
    expect(approved.item.status).toBe('published')
    expect((await local.getItem(created.id, otherSession)).status).toBe('published')

    // Two unique reports auto-quarantine item to hidden
    const r1 = await local.reportItem(created.id, { reason: 'spam', details: 'Check 1' }, otherSession)
    expect(r1.itemStatus).toBe('published')
    await expect(local.reportItem(created.id, { reason: 'spam' }, otherSession)).rejects.toMatchObject({
      code: 'conflict',
    })
    const r2 = await local.reportItem(created.id, { reason: 'other', details: 'Check 2' }, modSession)
    expect(r2.itemStatus).toBe('hidden')

    // Moderator restores item and resolves report
    const resolved = await local.resolveReport(
      r2.report.id,
      { resolution: 'dismissed', itemAction: 'restore', note: 'False alarm' },
      modSession,
    )
    expect(resolved.item?.status).toBe('published')
    expect((await local.listAuditLog({}, modSession)).events.length).toBeGreaterThanOrEqual(4)

    // Non-owner cannot delete; owner deletes cleanly
    await expect(local.deleteItem(created.id, otherSession)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(local.deleteItem(created.id, authorSession)).resolves.toEqual({ deleted: true, id: created.id })
    await expect(local.getItem(created.id, modSession)).rejects.toMatchObject({ code: 'not-found' })
  })
})

describe('opt-in HTTP adapter and resilient controller', () => {
  it('makes zero network calls when unconfigured or opted out, and degrades cleanly when offline', async () => {
    let fetchCalls = 0
    const fakeFetch: typeof fetch = async () => {
      fetchCalls += 1
      throw new TypeError('Network unavailable')
    }

    const controller = createResilientGalleryController({
      serviceUrl: null,
      optedIn: false,
      fetchImpl: fakeFetch,
    })
    expect(controller.status.mode).toBe('local')
    expect(controller.status.connection).toBe('local-only')
    await controller.active.listItems()
    expect(fetchCalls).toBe(0)

    // Configured URL stays local-only until explicitly opted in
    controller.setServiceUrl('http://127.0.0.1:8787')
    expect(controller.status.connection).toBe('opt-in-disabled')
    await controller.active.listItems()
    expect(fetchCalls).toBe(0)

    // Once opted in while offline, HTTP adapter reports offline without throwing opaque errors
    controller.setOptedIn(true)
    const remote = new HttpGalleryAdapter({
      baseUrl: 'http://127.0.0.1:8787',
      fetchImpl: fakeFetch,
      isOnline: () => false,
    })
    await expect(remote.listItems()).rejects.toMatchObject({ code: 'offline' })
    expect(fetchCalls).toBe(0)

    // Oversized responses are rejected cleanly
    const hugeFetch: typeof fetch = async () =>
      new Response('x'.repeat(1024 * 1024 + 100), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    const boundedAdapter = new HttpGalleryAdapter({
      baseUrl: 'http://127.0.0.1:8787',
      fetchImpl: hugeFetch,
      isOnline: () => true,
    })
    await expect(boundedAdapter.getMeta()).rejects.toMatchObject({ code: 'too-large' })
  })

  it('requires explicit token for remote publish and validates returned item payloads', async () => {
    const trait = BASE_TRAITS[0]!
    const invalidPayloadFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          item: {
            id: 'trt_bad123',
            kind: 'trait',
            title: 'Tampered',
            summary: '',
            tags: [],
            attribution: { authorId: 'u1', authorName: 'A', license: 'MIT' },
            status: 'published',
            payloadBytes: 12,
            contentHash: '0'.repeat(64),
            createdAt: '2026-12-26T00:00:00.000Z',
            updatedAt: '2026-12-26T00:00:00.000Z',
            payload: { bad: true },
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      )

    const adapter = new HttpGalleryAdapter({
      baseUrl: 'http://127.0.0.1:8787',
      fetchImpl: invalidPayloadFetch,
      isOnline: () => true,
    })

    await expect(
      adapter.publishItem(
        {
          kind: 'trait',
          title: 'Trait',
          summary: '',
          tags: [],
          attribution: { authorName: 'Ada', license: 'MIT' },
          payload: trait,
          explicitConsent: true,
        },
        authorSession,
      ),
    ).rejects.toMatchObject({ code: 'unauthorized' })

    // Re-validating downloaded payload rejects tampered server responses
    await expect(adapter.getItem('trt_bad123')).rejects.toMatchObject({ code: 'validation' })
  })
})
