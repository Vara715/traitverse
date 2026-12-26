import { PROXY_LIMITS, isLoopbackHost, utf8Bytes } from './security.mjs'

export class ProxyUpstreamError extends Error {
  constructor(status, message) {
    super(message)
    this.name = 'ProxyUpstreamError'
    this.status = status
  }
}

export async function readBoundedFetchBody(response, maxBytes, signal) {
  const reader = response.body?.getReader?.()
  if (reader) {
    const decoder = new TextDecoder('utf-8', { fatal: false })
    const parts = []
    let total = 0
    try {
      for (;;) {
        if (signal.aborted) {
          await reader.cancel().catch(() => undefined)
          throw new ProxyUpstreamError(504, 'Upstream request timed out')
        }
        const chunk = await reader.read()
        if (chunk.done) break
        if (!chunk.value || chunk.value.byteLength === 0) continue
        total += chunk.value.byteLength
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined)
          throw new ProxyUpstreamError(413, 'Upstream response exceeded configured output byte limit')
        }
        parts.push(decoder.decode(chunk.value, { stream: true }))
      }
      parts.push(decoder.decode())
      return parts.join('')
    } finally {
      reader.releaseLock()
    }
  }
  const text = await response.text()
  if (utf8Bytes(text) > maxBytes) {
    throw new ProxyUpstreamError(413, 'Upstream response exceeded configured output byte limit')
  }
  return text
}

/**
 * Create a generic HTTPS JSON-forwarding provider handler for an explicitly
 * allowlisted upstream host. Credentials are injected strictly from the
 * server-side secret registry and are never read from client requests.
 */
export function createHttpJsonProvider({
  id,
  upstreamUrl,
  allowedHosts = [],
  allowLoopbackHttp = false,
  buildHeaders,
  buildBody,
  extractText,
  fetchImpl = globalThis.fetch,
}) {
  const parsed = new URL(upstreamUrl)
  const isHttps = parsed.protocol === 'https:'
  const isAllowedLoopback = allowLoopbackHttp && parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname)
  if (!isHttps && !isAllowedLoopback) {
    throw new Error(`Provider '${id}' upstream URL must use HTTPS (or explicit loopback HTTP)`)
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new Error(`Provider '${id}' upstream URL must not contain embedded credentials`)
  }
  const hostAllowlist = new Set(allowedHosts.map((host) => host.toLowerCase()))
  if (!hostAllowlist.has(parsed.hostname.toLowerCase())) {
    throw new Error(`Provider '${id}' upstream host '${parsed.hostname}' is not in AI_PROXY_ALLOWED_UPSTREAM_HOSTS`)
  }
  if (typeof fetchImpl !== 'function') {
    throw new Error(`Provider '${id}' requires a fetch implementation`)
  }

  return Object.freeze({
    id,
    requiresSecret: true,
    async generate(request, { authValue, signal }) {
      if (!authValue) {
        throw new ProxyUpstreamError(401, 'Configured provider credential is unavailable')
      }
      const maxBytes = Math.min(PROXY_LIMITS.maxOutputBytes, request.maxOutputBytes)
      const headers = {
        'content-type': 'application/json',
        ...(buildHeaders ? buildHeaders(authValue, request) : { authorization: `Bearer ${authValue}` }),
      }
      const body = JSON.stringify(
        buildBody
          ? buildBody(request)
          : {
              task: request.task,
              model: request.model,
              prompt: request.prompt,
              input: request.input,
              maxOutputBytes: maxBytes,
            },
      )
      const response = await fetchImpl(parsed.toString(), {
        method: 'POST',
        headers,
        body,
        signal,
        redirect: 'error',
      })
      if (!response.ok) {
        void response.body?.cancel?.().catch(() => undefined)
        if (response.status === 401 || response.status === 403) {
          throw new ProxyUpstreamError(401, 'Upstream provider rejected server-side credentials')
        }
        if (response.status === 429) {
          throw new ProxyUpstreamError(429, 'Upstream provider rate limit reached')
        }
        if (response.status === 408 || response.status === 504) {
          throw new ProxyUpstreamError(504, 'Upstream provider timed out')
        }
        throw new ProxyUpstreamError(502, `Upstream provider returned status ${String(response.status)}`)
      }
      const raw = await readBoundedFetchBody(response, maxBytes, signal)
      const extracted = extractText ? extractText(raw, request) : raw
      if (typeof extracted !== 'string' || utf8Bytes(extracted) > maxBytes) {
        throw new ProxyUpstreamError(413, 'Provider output exceeded configured byte limit')
      }
      return extracted
    },
  })
}
