import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { createProxyServer } from '../src/server.mjs'
import { createHttpJsonProvider } from '../src/providers.mjs'
import { canonicalJson, fnv1aHex, loadSecretRegistry, utf8Bytes } from '../src/security.mjs'

const destination = 'https://proxy.example/v1/generate'
const fixture = ['opaque', 'test', 'value'].join('-')
const payload = {
  task: 'dialogue-paraphrase', providerId: 'unit', model: '', prompt: 'Rephrase',
  input: { messageId: 'msg:1:1', text: 'Meet at the gate.' },
}
const now = Date.now()
function approve(content) {
  const encoded = canonicalJson(content)
  const scope = {
    version: 1, tasks: [content.task], destination,
    payloadFingerprint: fnv1aHex(encoded), payloadBytes: utf8Bytes(encoded),
    issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + 60_000).toISOString(),
  }
  return { ...scope, receiptId: fnv1aHex(canonicalJson(scope)) }
}
const consent = approve(payload)
const body = { version: 1, ...payload, consent, secretRef: null, maxOutputBytes: 512, timeoutMs: 100 }

// Exercise the real HTTP handler without opening a port.
function request(generate, changes = {}, headers = {}) {
  const server = createProxyServer({
    providers: { unit: { generate } }, publicEndpointUrl: destination, now: () => now,
    secretRegistry: loadSecretRegistry({ AI_PROXY_SECRETS_JSON: JSON.stringify({ unit: fixture }) }),
  })
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ ...body, ...changes }))]), {
    method: 'POST', url: '/v1/generate', socket: {}, headers: { 'content-type': 'application/json', ...headers },
  })
  return new Promise(resolve => {
    const res = Object.assign(new EventEmitter(), {
      writeHead(status) { this.status = status },
      end(text) { resolve({ status: this.status, text }) },
    })
    server.emit('request', req, res)
  })
}

test('consent covers only the validated task, destination and content', async () => {
  let calls = 0
  const generate = async (_, { authValue }) => {
    calls++
    assert.equal(authValue, fixture)
    return JSON.stringify({ text: 'See you at the gate.' })
  }
  assert.equal((await request(generate, { consent: null })).status, 403)
  assert.equal((await request(generate, { prompt: 'Different' })).status, 403)
  assert.equal((await request(generate, { consent: { ...consent, extra: true } })).status, 403)
  assert.equal((await request(generate, { input: { text: 'No message' } })).status, 400)
  assert.equal((await request(generate, {}, { origin: 'https://unlisted.example' })).status, 403)
  assert.equal(calls, 0)
  assert.equal((await request(generate)).status, 200)
  assert.equal(calls, 1)
})

test('rejects reflected credentials, invalid dialogue and oversized UTF-8 before returning output', async () => {
  for (const output of [{ text: fixture }, { text: 'Go', tick: 99 }, { text: '' }]) {
    const result = await request(async () => JSON.stringify(output))
    assert.equal(result.status, 422)
    assert.ok(!result.text.includes(fixture))
  }
  assert.equal((await request(async () => JSON.stringify({ text: '🌏'.repeat(150) }))).status, 413)
  const failure = await request(async () => { throw new Error(fixture) })
  assert.equal(failure.status, 502)
  assert.ok(!failure.text.includes(fixture))
})

test('rejects unrelated artifacts, unexpected fields and changed participant counts', async () => {
  for (const [task, output] of [
    ['traits', { text: 'Wrong task' }],
    ['traits', { traits: [{}], characters: [{}, {}], command: 'stop' }],
    ['map', { map: { defaultParticipantCount: 3 } }],
    ['scenario', { scenario: { starts: [{}, {}] }, characters: [{}, {}, {}] }],
  ]) {
    const content = { ...payload, task, input: { seed: 42, participantCount: 2 } }
    const result = await request(async () => JSON.stringify(output), { ...content, consent: approve(content) })
    assert.equal(result.status, 422)
  }
})

test('enforces deadline even if a provider ignores the signal', async () => {
  let observed
  const result = await request((_, { signal }) => {
    observed = signal
    return new Promise(() => {})
  })
  assert.equal(result.status, 504)
  assert.equal(observed.aborted, true)
})

test('only an explicitly configured upstream receives authorization', async () => {
  const upstreamUrl = 'https://upstream.example/v1'
  assert.throws(() => createHttpJsonProvider({ upstreamUrl }), /host/)
  const provider = createHttpJsonProvider({
    id: 'unit', upstreamUrl, allowedHosts: ['upstream.example'],
    fetchImpl: async (url, init) => {
      assert.equal(url, upstreamUrl)
      assert.equal(init.redirect, 'error')
      assert.ok(init.headers.authorization.endsWith(fixture))
      assert.ok(!init.body.includes(fixture))
      assert.ok(!init.body.includes('secretRef'))
      return new Response(JSON.stringify({ text: 'Meet at the gate.' }))
    },
  })
  assert.equal((await request(provider.generate)).status, 200)
})
