import assert from 'node:assert/strict'
import { once } from 'node:events'
import { after, before, describe, it } from 'node:test'
import { createProxyServer } from '../src/server.mjs'
import { canonicalJson, fnv1aHex, loadSecretRegistry, utf8Bytes } from '../src/security.mjs'

function makeReceipt({ task, destination, payload, now = Date.now(), ttlMs = 120_000 }) {
  const encoded = canonicalJson(payload)
  const scope = {
    version: 1,
    tasks: [task],
    destination,
    payloadFingerprint: fnv1aHex(encoded),
    payloadBytes: utf8Bytes(encoded),
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ttlMs).toISOString(),
  }
  return { ...scope, receiptId: fnv1aHex(canonicalJson(scope)) }
}

describe('services/ai-proxy', () => {
  const fixtureValue = ['fixture', 'proxy', 'unit', 'test', 'value', '9999'].join('-')
  const fixturePattern = ['sk', 'proj', 'x'.repeat(24)].join('-')
  let server
  let baseUrl
  let endpointUrl
  let receivedValues = []
  const nowRef = { value: Date.now() }

  before(async () => {
    const authVault = loadSecretRegistry({
      AI_PROXY_SECRETS_JSON: JSON.stringify({
        'mock-provider': { default: fixtureValue },
      }),
    })
    server = createProxyServer({
      secretRegistry: authVault,
      allowedOrigins: ['http://127.0.0.1:5173'],
      now: () => nowRef.value,
      rateLimitMax: 50,
      providers: {
        'mock-provider': {
          id: 'mock-provider',
          requiresSecret: true,
          async generate(request, { authValue, signal }) {
            receivedValues.push(authValue)
            if (request.input.text === 'leak-error') {
              throw new Error(`upstream failed with ${authValue}`)
            }
            if (request.input.text === 'oversize') {
              return JSON.stringify({ text: 'a'.repeat(request.maxOutputBytes + 100) })
            }
            if (request.input.text === 'slow') {
              await new Promise((resolve, reject) => {
                const timer = setTimeout(resolve, 2000)
                signal.addEventListener('abort', () => {
                  clearTimeout(timer)
                  reject(new Error('aborted'))
                }, { once: true })
              })
            }
            return JSON.stringify({ text: 'Paraphrased cleanly.' })
          },
        },
      },
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const addr = server.address()
    baseUrl = `http://127.0.0.1:${addr.port}`
    endpointUrl = `${baseUrl}/v1/generate`
  })

  after(async () => {
    server.close()
    await once(server, 'close')
  })

  it('reports health without exposing credentials or secret refs', async () => {
    const res = await fetch(`${baseUrl}/health`)
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.ok, true)
    assert.deepEqual(body.configuredProviders, ['mock-provider'])
    assert.equal(JSON.stringify(body).includes(fixtureValue), false)
  })

  it('rejects requests without consent receipt', async () => {
    const res = await fetch(endpointUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        version: 1,
        task: 'dialogue-paraphrase',
        providerId: 'mock-provider',
        model: 'demo-1',
        prompt: 'Paraphrase',
        input: { messageId: 'msg:1', text: 'Hello' },
        secretRef: null,
        maxOutputBytes: 4096,
        timeoutMs: 2000,
        consent: null,
      }),
    })
    assert.equal(res.status, 403)
  })

  it('rejects unexpected credential fields and secret patterns in prompt', async () => {
    const unexpectedField = ['api', 'Key'].join('')
    const extraRes = await fetch(endpointUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        version: 1,
        task: 'dialogue-paraphrase',
        providerId: 'mock-provider',
        model: 'demo-1',
        prompt: 'Paraphrase',
        input: {},
        secretRef: null,
        maxOutputBytes: 4096,
        timeoutMs: 2000,
        consent: null,
        [unexpectedField]: fixturePattern,
      }),
    })
    assert.equal(extraRes.status, 400)

    const payload = {
      task: 'dialogue-paraphrase',
      providerId: 'mock-provider',
      model: 'demo-1',
      prompt: `Do not send ${fixturePattern}`,
      input: { messageId: 'msg:1', text: 'Hello' },
    }
    const secretRes = await fetch(endpointUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        version: 1,
        ...payload,
        secretRef: null,
        maxOutputBytes: 4096,
        timeoutMs: 2000,
        consent: makeReceipt({ task: payload.task, destination: endpointUrl, payload, now: nowRef.value }),
      }),
    })
    assert.equal(secretRes.status, 400)
  })

  it('forwards valid consented requests with server-only credentials', async () => {
    receivedValues = []
    const payload = {
      task: 'dialogue-paraphrase',
      providerId: 'mock-provider',
      model: 'demo-1',
      prompt: 'Paraphrase this line.',
      input: { messageId: 'msg:1', text: 'Need help with the lock.' },
    }
    const res = await fetch(endpointUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:5173' },
      body: JSON.stringify({
        version: 1,
        ...payload,
        secretRef: 'default',
        maxOutputBytes: 4096,
        timeoutMs: 2000,
        consent: makeReceipt({ task: payload.task, destination: endpointUrl, payload, now: nowRef.value }),
      }),
    })
    assert.equal(res.status, 200)
    assert.equal(res.headers.get('access-control-allow-origin'), 'http://127.0.0.1:5173')
    assert.equal(res.headers.get('cache-control'), 'no-store')
    assert.deepEqual(await res.json(), { text: 'Paraphrased cleanly.' })
    assert.deepEqual(receivedValues, [fixtureValue])
  })

  it('rejects tampered payloads, wrong secret refs, and unauthorized origins', async () => {
    const payload = {
      task: 'dialogue-paraphrase',
      providerId: 'mock-provider',
      model: 'demo-1',
      prompt: 'Original prompt',
      input: { messageId: 'msg:1', text: 'Hello' },
    }
    const receipt = makeReceipt({ task: payload.task, destination: endpointUrl, payload, now: nowRef.value })

    const tampered = await fetch(endpointUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        version: 1,
        ...payload,
        prompt: 'Changed after consent',
        secretRef: 'default',
        maxOutputBytes: 4096,
        timeoutMs: 2000,
        consent: receipt,
      }),
    })
    assert.equal(tampered.status, 403)

    const badRef = await fetch(endpointUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        version: 1,
        ...payload,
        secretRef: 'nonexistent',
        maxOutputBytes: 4096,
        timeoutMs: 2000,
        consent: receipt,
      }),
    })
    assert.equal(badRef.status, 401)

    const badOrigin = await fetch(endpointUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({
        version: 1,
        ...payload,
        secretRef: 'default',
        maxOutputBytes: 4096,
        timeoutMs: 2000,
        consent: receipt,
      }),
    })
    assert.equal(badOrigin.status, 403)
  })

  it('redacts secrets in errors, enforces output limits, and enforces timeouts', async () => {
    const leakPayload = {
      task: 'dialogue-paraphrase',
      providerId: 'mock-provider',
      model: 'demo-1',
      prompt: 'Test leak',
      input: { messageId: 'msg:1', text: 'leak-error' },
    }
    const leakRes = await fetch(endpointUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        version: 1,
        ...leakPayload,
        secretRef: 'default',
        maxOutputBytes: 4096,
        timeoutMs: 2000,
        consent: makeReceipt({ task: leakPayload.task, destination: endpointUrl, payload: leakPayload, now: nowRef.value }),
      }),
    })
    assert.equal(leakRes.status, 502)
    const leakText = await leakRes.text()
    assert.equal(leakText.includes(fixtureValue), false)
    assert.equal(leakText.includes('[REDACTED]'), true)

    const bigPayload = {
      task: 'dialogue-paraphrase',
      providerId: 'mock-provider',
      model: 'demo-1',
      prompt: 'Test oversize',
      input: { messageId: 'msg:1', text: 'oversize' },
    }
    const bigRes = await fetch(endpointUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        version: 1,
        ...bigPayload,
        secretRef: 'default',
        maxOutputBytes: 512,
        timeoutMs: 2000,
        consent: makeReceipt({ task: bigPayload.task, destination: endpointUrl, payload: bigPayload, now: nowRef.value }),
      }),
    })
    assert.equal(bigRes.status, 413)

    const slowPayload = {
      task: 'dialogue-paraphrase',
      providerId: 'mock-provider',
      model: 'demo-1',
      prompt: 'Test timeout',
      input: { messageId: 'msg:1', text: 'slow' },
    }
    const slowRes = await fetch(endpointUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        version: 1,
        ...slowPayload,
        secretRef: 'default',
        maxOutputBytes: 4096,
        timeoutMs: 120,
        consent: makeReceipt({ task: slowPayload.task, destination: endpointUrl, payload: slowPayload, now: nowRef.value }),
      }),
    })
    assert.equal(slowRes.status, 504)
  })
})
