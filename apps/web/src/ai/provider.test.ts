import { expect, it } from 'vitest'
import {
  AI_LIMITS, DEFAULT_BROWSER_AI_CONFIG, DESKTOP_SECRET_STORE_DESTINATION, buildGenerationPayload,
  createConsentGate, createConsentReceipt,
  createDesktopSecretStoreAdapter, createLocalTraitsArtifact, createProxyAdapter, runGeneration,
  type GenerationOptions, type ProviderAdapter,
} from '../../../../packages/ai-providers/src/index'

const destination = 'https://proxy.example/v1/generate'
const config = { ...DEFAULT_BROWSER_AI_CONFIG, enabled: true, proxyUrl: destination }
const payload = buildGenerationPayload('traits', config, 'Create a trait set', { seed: 57 })
const receipt = createConsentReceipt({ tasks: ['traits'], destination, payload })
if (!receipt.ok) throw new Error('Expected a valid review')

const request: GenerationOptions = { ...payload, config, consentReceipt: receipt.value }
function generate(send: ProviderAdapter['send'], options: Partial<GenerationOptions> = {}) {
  return runGeneration({ ...request, adapter: { id: 'test', destination, send }, ...options })
}

it('bounds transport retries and stops non-cooperating providers on timeout and cancel', async () => {
  const failure = await generate(async () => { throw new Error('offline') }, { maxRetries: 100 })
  expect(failure).toMatchObject({ source: 'local-template', attempts: 3, fallbackReason: 'network' })
  const hanging = () => new Promise<string>(() => {})
  const timeout = await generate(hanging, { timeoutMs: 100, maxRetries: 0 })
  expect(timeout).toMatchObject({ source: 'local-template', fallbackReason: 'timeout', attempts: 1 })
  const abort = new AbortController()
  const pending = generate(hanging, { signal: abort.signal })
  abort.abort()
  expect(await pending).toMatchObject({ ok: false, code: 'cancelled', attempts: 1 })
})

it('never sends malformed, unapproved or oversized input, even after receipt reuse', async () => {
  let count = 0
  const send = async () => { count++; return '{}' }
  for (const options of [
    { prompt: 'changed' }, { consentReceipt: null }, { input: { seed: -1 } },
    { input: { seed: 57, extra: true } }, { prompt: '🌏'.repeat(9000) },
  ]) {
    await generate(send, options)
  }
  expect(count).toBe(0)
})

it('does not retry invalid JSON, state fields, oversized bodies or credential-bearing outputs', async () => {
  const sensitive = ['sk', 'proj', 'x'.repeat(32)].join('-')
  const artifact = createLocalTraitsArtifact()
  for (const text of [
    'invalid', JSON.stringify({ ...artifact, command: 'stop' }),
    JSON.stringify({ ...artifact, traits: artifact.traits.map(trait => ({ ...trait, description: sensitive })) }),
    JSON.stringify({ ...artifact, traits: artifact.traits.map(trait => ({ ...trait, script: 'unexpected' })) }),
    'x'.repeat(AI_LIMITS.maxOutputBytes + 1), JSON.stringify({ text: sensitive }),
  ]) {
    const result = await generate(async () => text)
    expect(result).toMatchObject({ source: 'local-template', attempts: 1 })
    expect(JSON.stringify(result)).not.toContain(sensitive)
  }
})

it('rechecks approval before retrying an interrupted request', async () => {
  const gate = createConsentGate()
  expect(gate.grant(request.consentReceipt!)).toBe(true)
  let attempts = 0
  const result = await generate(async () => {
    attempts++
    gate.revoke()
    throw new Error('offline')
  }, { consentGate: gate, maxRetries: 2 })
  expect(attempts).toBe(1)
  expect(result).toMatchObject({ source: 'local-template', fallbackReason: 'consent-denied' })
})

it('only invokes an approved desktop bridge with an opaque reference', async () => {
  const config = { ...DEFAULT_BROWSER_AI_CONFIG, enabled: true, useDesktopSecretStore: true }
  const payload = buildGenerationPayload('traits', config, 'Create a duo', { participantCount: 2 })
  const receipt = createConsentReceipt({ tasks: ['traits'], destination: DESKTOP_SECRET_STORE_DESTINATION, payload })
  if (!receipt.ok) throw new Error('Expected desktop review')
  let calls = 0
  const profile = 'local-profile'
  const adapter = createDesktopSecretStoreAdapter({
    secretRef: profile,
    invoke: async (command, args, signal) => {
      calls++
      expect(command).toBe('ai.generate')
      expect(args).toMatchObject({ ...payload, secretRef: profile })
      expect(signal?.aborted).toBe(false)
      return JSON.stringify(createLocalTraitsArtifact({ participantCount: 2 }))
    },
  })
  const options = { ...payload, adapter, config }
  expect(await runGeneration(options)).toMatchObject({ source: 'local-template' })
  expect(calls).toBe(0)
  const result = await runGeneration({ ...options, consentReceipt: receipt.value })
  expect(result).toMatchObject({ source: 'provider' })
  expect(JSON.stringify(result)).not.toContain(profile)
  expect(calls).toBe(1)
})

it('uses the reviewed endpoint without cookies, redirects or referrer and rejects a mismatched desktop destination', async () => {
  const proxy = createProxyAdapter({
    proxyUrl: destination,
    fetchImpl: async (url, init) => {
      expect(url).toEqual(destination)
      expect(init).toMatchObject({ credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' })
      expect(JSON.parse(init.body)).toMatchObject(payload)
      return { ok: true, status: 200, text: async () => JSON.stringify(createLocalTraitsArtifact()) }
    },
  })
  expect(await runGeneration({ ...request, adapter: proxy })).toMatchObject({ source: 'provider' })
  const desktop = createDesktopSecretStoreAdapter({ invoke: async () => { throw new Error('Unexpected call') } })
  expect(await runGeneration({ ...request, adapter: desktop })).toMatchObject({ code: 'endpoint-rejected' })
})
