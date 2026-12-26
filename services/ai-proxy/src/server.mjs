import http from 'node:http'
import { pathToFileURL } from 'node:url'
import { validTaskOutput } from '../../../packages/ai-providers/src/wire.mjs'
import { ProxyUpstreamError, createHttpJsonProvider } from './providers.mjs'
import {
  PROXY_LIMITS,
  assertNoSecrets,
  createRateLimiter,
  inspectJsonBoundary,
  isLoopbackHost,
  loadSecretRegistry,
  redactSecrets,
  validateProxyRequest,
} from './security.mjs'

const DEFAULT_ENDPOINT_PATH = '/v1/generate'

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    ...extraHeaders,
  })
  res.end(body)
}

function sendText(res, status, text, extraHeaders = {}) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    ...extraHeaders,
  })
  res.end(text)
}

function readBoundedBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let total = 0
    let done = false
    req.on('data', (chunk) => {
      if (done) return
      total += chunk.byteLength
      if (total > maxBytes) {
        done = true
        req.pause()
        reject(new ProxyUpstreamError(413, `Request exceeds ${maxBytes} UTF-8 bytes`))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (done) return
      done = true
      resolve(Buffer.concat(chunks).toString('utf8'))
    })
    req.on('error', (error) => {
      if (done) return
      done = true
      reject(error)
    })
  })
}

export function createProxyServer(options = {}) {
  const {
    providers = {},
    endpointPath = DEFAULT_ENDPOINT_PATH,
    publicEndpointUrl = null,
    allowedOrigins = [],
    rateLimitMax = 30,
    rateLimitWindowMs = 60_000,
    now = Date.now,
    onLog = () => undefined,
  } = options
  const authVault = options.secretRegistry ?? loadSecretRegistry(process.env)
  const providerMap = new Map(Object.entries(providers))
  const originAllowlist = new Set(
    allowedOrigins
      .map((item) => (typeof item === 'string' ? item.trim() : ''))
      .filter((item) => item.length > 0 && item !== '*'),
  )
  const limiter = createRateLimiter({ maxRequests: rateLimitMax, windowMs: rateLimitWindowMs, now })

  const resolveCorsHeaders = (req) => {
    const origin = req.headers.origin
    if (typeof origin !== 'string') return {}
    if (!originAllowlist.has(origin)) return null
    return {
      'access-control-allow-origin': origin,
      vary: 'Origin',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'content-type',
    }
  }

  const server = http.createServer(async (req, res) => {
    const cors = resolveCorsHeaders(req)
    if (cors === null) {
      sendJson(res, 403, { ok: false, error: 'Origin is not permitted by proxy allowlist' })
      return
    }
    const path = req.url

    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
        ...cors,
      })
      res.end()
      return
    }

    if (req.method === 'GET' && path === '/health') {
      sendJson(
        res,
        200,
        {
          ok: true,
          service: 'traitverse-ai-proxy',
          endpointPath,
          configuredProviders: [...new Set([...providerMap.keys(), ...authVault.configuredProviders()])].sort(),
        },
        cors,
      )
      return
    }

    if (path !== endpointPath) {
      sendJson(res, 404, { ok: false, error: 'Not found' }, cors)
      return
    }

    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'Method not allowed' }, { ...cors, allow: 'POST, OPTIONS' })
      return
    }

    const clientAddress = req.socket.remoteAddress ?? 'unknown'
    if (!limiter.allow(clientAddress)) {
      sendJson(res, 429, { ok: false, error: 'Rate limit exceeded' }, cors)
      return
    }

    const contentType = String(req.headers['content-type'] ?? '').toLowerCase()
    if (contentType.split(';')[0].trim() !== 'application/json') {
      sendJson(res, 415, { ok: false, error: 'Expected content-type: application/json' }, cors)
      return
    }

    const declaredLength = req.headers['content-length']
    if (typeof declaredLength === 'string' && Number(declaredLength) > PROXY_LIMITS.maxRequestEnvelopeBytes) {
      sendJson(res, 413, { ok: false, error: 'Request exceeds configured byte limit' }, cors)
      return
    }

    let rawText
    try {
      rawText = await readBoundedBody(req, PROXY_LIMITS.maxRequestEnvelopeBytes)
    } catch (error) {
      const status = error instanceof ProxyUpstreamError ? error.status : 400
      sendJson(res, status, { ok: false, error: redactSecrets(error.message, authVault.values()) }, { ...cors, connection: 'close' })
      res.once('finish', () => req.destroy())
      return
    }

    let parsedJson
    try {
      parsedJson = JSON.parse(rawText)
    } catch {
      sendJson(res, 400, { ok: false, error: 'Invalid JSON request body' }, cors)
      return
    }

    const address = server.address()
    const boundPort = address && typeof address === 'object' ? address.port : 8787
    const expectedDestination = publicEndpointUrl ?? `http://127.0.0.1:${boundPort}${endpointPath}`

    const validated = validateProxyRequest(parsedJson, {
      expectedDestination,
      now: now(),
    })
    if (!validated.ok) {
      sendJson(res, validated.status, { ok: false, error: validated.message }, cors)
      return
    }

    const request = validated.value
    const provider = providerMap.get(request.providerId)
    if (!provider) {
      sendJson(res, 403, { ok: false, error: 'Requested provider is not configured on this proxy' }, cors)
      return
    }

    const authValue = provider.requiresSecret === false ? null : authVault.resolve(request.providerId, request.secretRef)
    if (provider.requiresSecret !== false && !authValue) {
      sendJson(res, 401, { ok: false, error: 'Provider credential reference is unavailable on this proxy' }, cors)
      return
    }

    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort(new Error('timeout'))
    }, request.timeoutMs)

    const onClose = () => {
      if (!res.writableEnded) controller.abort(new Error('client-closed'))
    }
    res.once('close', onClose)
    const aborted = new Promise((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true })
    })

    try {
      const output = await Promise.race([
        provider.generate(request, { authValue, signal: controller.signal }),
        aborted,
      ])
      if (typeof output !== 'string' || Buffer.byteLength(output, 'utf8') > request.maxOutputBytes) {
        sendJson(res, 413, { ok: false, error: 'Provider output exceeded configured byte limit' }, cors)
        return
      }
      let outputJson
      try {
        outputJson = JSON.parse(output)
      } catch {
        sendJson(res, 422, { ok: false, error: 'Upstream provider returned invalid JSON' }, cors)
        return
      }
      const boundaryError = inspectJsonBoundary(outputJson, request.maxOutputBytes)
      if (boundaryError !== null) {
        sendJson(res, 422, { ok: false, error: boundaryError }, cors)
        return
      }
      const encoded = JSON.stringify(outputJson)
      if (!assertNoSecrets(outputJson) || authVault.values().some(value =>
        encoded.includes(JSON.stringify(value).slice(1, -1)))) {
        sendJson(res, 422, { ok: false, error: 'Provider response contained restricted content' }, cors)
        return
      }
      if (!validTaskOutput(request.task, request.input, outputJson)) {
        sendJson(res, 422, { ok: false, error: 'Response does not match the generation request' }, cors)
        return
      }
      onLog({ event: 'generate', task: request.task, providerId: request.providerId, status: 200 })
      sendText(res, 200, encoded, cors)
    } catch (error) {
      const status = timedOut
        ? 504
        : error instanceof ProxyUpstreamError
          ? error.status
          : 502
      if (res.destroyed) return
      const safeMessage = timedOut ? 'Upstream provider request timed out' : 'Upstream provider error [REDACTED]'
      onLog({ event: 'generate-error', task: request.task, providerId: request.providerId, status })
      sendJson(res, status, { ok: false, error: safeMessage }, cors)
    } finally {
      clearTimeout(timer)
      res.removeListener('close', onClose)
    }
  })

  return server
}

export function startProxyServer(env = process.env, options = {}) {
  const host = env.AI_PROXY_HOST ?? '127.0.0.1'
  const allowPublicBind = env.AI_PROXY_ALLOW_PUBLIC_BIND === 'true'
  if (!isLoopbackHost(host) && !allowPublicBind) {
    throw new Error(`Refusing to bind non-loopback host '${host}' without AI_PROXY_ALLOW_PUBLIC_BIND=true`)
  }
  const port = Number.parseInt(env.AI_PROXY_PORT ?? '8787', 10)
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid AI_PROXY_PORT '${String(env.AI_PROXY_PORT)}'`)
  }
  const allowedOrigins = (env.AI_PROXY_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
  const providers = {}
  if (env.AI_PROXY_UPSTREAM_URL && !options.providers) {
    const id = env.AI_PROXY_PROVIDER_ID || 'ai-proxy'
    const allowedHosts = (env.AI_PROXY_ALLOWED_UPSTREAM_HOSTS ?? '').split(',').map(host => host.trim()).filter(Boolean)
    providers[id] = createHttpJsonProvider({ id, upstreamUrl: env.AI_PROXY_UPSTREAM_URL, allowedHosts })
  }
  const server = createProxyServer({
    providers,
    secretRegistry: loadSecretRegistry(env),
    publicEndpointUrl: env.AI_PROXY_PUBLIC_URL || null,
    allowedOrigins,
    ...options,
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => resolve(server))
  })
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isEntrypoint) {
  startProxyServer().then((server) => {
    const addr = server.address()
    const display = addr && typeof addr === 'object' ? `${addr.address}:${addr.port}` : 'configured port'
    console.info(`traitverse-ai-proxy listening on ${display}`)
  }).catch(() => {
    console.error('Failed to start proxy. Check the bind address and provider settings.')
    process.exitCode = 1
  })
}
