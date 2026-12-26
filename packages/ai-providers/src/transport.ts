import { validTaskInput } from './wire.mjs'
import { AI_LIMITS, canonicalJson, clampInt, fnv1aHex, inspectJsonBoundary, issue, utf8Bytes } from './limits'
import type { ValidationResult } from './limits'
import { verifyConsent } from './consent'
import type { ConsentReceipt, GenerationTask } from './consent'
import { assertNoSecrets, redactSecrets, validateBrowserAiConfig, validateProxyEndpoint, validateSecretRef } from './secrets'

export type ProviderErrorCode =
  | 'consent-required'
  | 'consent-denied'
  | 'endpoint-rejected'
  | 'secret-unavailable'
  | 'secret-detected'
  | 'timeout'
  | 'network'
  | 'rate-limited'
  | 'server-error'
  | 'invalid-output'
  | 'limit-exceeded'
  | 'cancelled'

export class ProviderError extends Error {
  readonly code: ProviderErrorCode
  readonly retryable: boolean
  readonly status: number | null
  constructor(code: ProviderErrorCode, message: string, options: { retryable?: boolean; status?: number | null } = {}) {
    super(redactSecrets(message))
    this.name = 'ProviderError'
    this.code = code
    this.retryable = options.retryable ?? (code === 'timeout' || code === 'network' || code === 'rate-limited' || code === 'server-error')
    this.status = options.status ?? null
  }
}

export interface ProviderRequest {
  readonly task: GenerationTask
  readonly providerId: string
  readonly model: string
  readonly destination: string
  readonly prompt: string
  readonly input: unknown
  readonly secretRef: string | null
  readonly maxOutputBytes: number
  readonly timeoutMs: number
  readonly maxRetries: number
  readonly consent: ConsentReceipt | null
}

export interface ProviderAdapter {
  readonly id: string
  readonly destination: string
  send(request: ProviderRequest, signal: AbortSignal): Promise<string>
}

export interface FetchLike {
  (url: string, init: {
    readonly method: 'POST'
    readonly headers: Readonly<Record<string, string>>
    readonly body: string
    readonly signal: AbortSignal
    readonly credentials: 'omit'
    readonly referrerPolicy: 'no-referrer'
    readonly redirect?: 'error'
  }): Promise<{
    readonly ok: boolean
    readonly status: number
    readonly headers?: { get(name: string): string | null }
    readonly body?: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void>; releaseLock(): void } } | null
    text(): Promise<string>
  }>
}

export interface DesktopInvokeLike {
  (command: 'ai.generate', args: Readonly<Record<string, unknown>>, signal?: AbortSignal): Promise<unknown>
}

export interface ProxyAdapterOptions {
  readonly proxyUrl: string
  readonly secretRef?: string | null
  readonly fetchImpl?: FetchLike
  readonly allowLoopbackHttp?: boolean
  readonly now?: () => number
}

export interface DesktopAdapterOptions {
  readonly invoke: DesktopInvokeLike
  readonly secretRef?: string | null
  readonly now?: () => number
}

export function transmittedPayload(request: ProviderRequest): {
  readonly task: GenerationTask
  readonly providerId: string
  readonly model: string
  readonly prompt: string
  readonly input: unknown
} {
  return {
    task: request.task,
    providerId: request.providerId,
    model: request.model,
    prompt: request.prompt,
    input: request.input,
  }
}

export function assertConsented(request: ProviderRequest, now: number = Date.now()): void {
  if (request.consent === null) {
    throw new ProviderError('consent-required', 'Explicit user consent is required before transmitting content')
  }
  const payload = transmittedPayload(request)
  const issues = inspectJsonBoundary(payload, AI_LIMITS.maxInputBytes)
  if (issues.length || typeof request.prompt !== 'string' || !validTaskInput(request.task, request.input)) {
    throw new ProviderError('limit-exceeded', 'Invalid or oversized generation input')
  }
  const encoded = canonicalJson(payload)
  const verified = verifyConsent(request.consent, {
    task: request.task,
    destination: request.destination,
    payloadFingerprint: fnv1aHex(encoded),
    payloadBytes: utf8Bytes(encoded),
    now,
  })
  if (!verified.ok) {
    throw new ProviderError('consent-denied', verified.issues[0]?.message ?? 'Consent verification failed')
  }
}

export function validateRequestPrompt(request: ProviderRequest): ValidationResult<true> {
  const issues = [...inspectJsonBoundary(transmittedPayload(request), AI_LIMITS.maxInputBytes)]
  if (issues.length) return { ok: false, issues }
  if (typeof request.prompt !== 'string' || request.prompt.length > AI_LIMITS.maxPromptChars) {
    issues.push(issue(['prompt'], 'Prompt exceeds configured input limits'))
  }
  if (typeof request.providerId !== 'string' || typeof request.model !== 'string' ||
      !validateBrowserAiConfig({ providerId: request.providerId, model: request.model || null }).ok) {
    issues.push(issue(['providerId'], 'Invalid provider or model identifier'))
  }
  if (request.timeoutMs !== normalizeTimeout(request.timeoutMs)) {
    issues.push(issue(['timeoutMs'], 'Requested timeout is outside configured bounds'))
  }
  if (!Number.isInteger(request.maxOutputBytes) || request.maxOutputBytes < 32 || request.maxOutputBytes > AI_LIMITS.maxOutputBytes) {
    issues.push(issue(['maxOutputBytes'], 'Requested output limit is outside configured bounds'))
  }
  return issues.length === 0 ? { ok: true, value: true } : { ok: false, issues }
}

export function normalizeTimeout(timeoutMs: number | undefined): number {
  return clampInt(timeoutMs ?? AI_LIMITS.defaultTimeoutMs, 100, AI_LIMITS.maxTimeoutMs, AI_LIMITS.defaultTimeoutMs)
}

export function normalizeRetries(maxRetries: number | undefined): number {
  return clampInt(maxRetries ?? 1, 0, AI_LIMITS.maxRetries, 1)
}

async function readBoundedResponseText(
  response: Awaited<ReturnType<FetchLike>>,
  maxOutputBytes: number,
  signal: AbortSignal,
): Promise<string> {
  const reader = response.body?.getReader?.()
  if (reader !== undefined) {
    const decoder = new TextDecoder('utf-8', { fatal: false })
    const chunks: string[] = []
    let totalBytes = 0
    try {
      for (;;) {
        if (signal.aborted) {
          await reader.cancel().catch(() => undefined)
          throw new ProviderError('cancelled', 'Generation was cancelled')
        }
        const part = await reader.read()
        if (part.done) break
        const bytes = part.value
        if (bytes === undefined || bytes.byteLength === 0) continue
        totalBytes += bytes.byteLength
        if (totalBytes > maxOutputBytes) {
          await reader.cancel().catch(() => undefined)
          throw new ProviderError('limit-exceeded', 'Proxy response exceeds configured output limits')
        }
        chunks.push(decoder.decode(bytes, { stream: true }))
      }
      chunks.push(decoder.decode())
      return chunks.join('')
    } finally {
      reader.releaseLock()
    }
  }
  const text = await response.text()
  if (utf8Bytes(text) > maxOutputBytes) {
    throw new ProviderError('limit-exceeded', 'Proxy response exceeds configured output limits')
  }
  return text
}

export function createProxyAdapter(options: ProxyAdapterOptions): ProviderAdapter {
  const endpoint = validateProxyEndpoint(options.proxyUrl, options.allowLoopbackHttp === true)
  if (!endpoint.ok) {
    throw new ProviderError('endpoint-rejected', endpoint.issues[0]?.message ?? 'Invalid proxy endpoint')
  }
  const defaultSecretRef = validateSecretRef(options.secretRef)
  if (!defaultSecretRef.ok) {
    throw new ProviderError('secret-detected', defaultSecretRef.issues[0]?.message ?? 'Invalid secret reference')
  }
  const candidateFetch = options.fetchImpl ?? (globalThis as unknown as { fetch?: FetchLike }).fetch
  if (typeof candidateFetch !== 'function') {
    throw new ProviderError('endpoint-rejected', 'No fetch implementation is available for the configured proxy')
  }
  const fetchImpl: FetchLike = candidateFetch
  const nowFn = options.now ?? Date.now
  const proxyUrl = endpoint.value
  return {
    id: 'ai-proxy',
    destination: proxyUrl,
    async send(request: ProviderRequest, signal: AbortSignal): Promise<string> {
      if (request.destination !== proxyUrl) {
        throw new ProviderError('endpoint-rejected', 'Request destination differs from the configured proxy')
      }
      const checkedRef = validateSecretRef(request.secretRef ?? defaultSecretRef.value)
      if (!checkedRef.ok) {
        throw new ProviderError('secret-detected', checkedRef.issues[0]?.message ?? 'Invalid secret reference')
      }
      assertConsented(request, nowFn())
      if (!assertNoSecrets(transmittedPayload(request))) {
        throw new ProviderError('secret-detected', 'Refusing to transmit content that appears to contain credentials')
      }
      const limits = validateRequestPrompt(request)
      if (!limits.ok) throw new ProviderError('limit-exceeded', limits.issues[0]?.message ?? 'Input exceeds configured limits')
      if (signal.aborted) throw new ProviderError('cancelled', 'Generation was cancelled')
      const body = JSON.stringify({
        version: 1,
        task: request.task,
        providerId: request.providerId,
        model: request.model,
        prompt: request.prompt,
        input: request.input,
        secretRef: checkedRef.value,
        maxOutputBytes: request.maxOutputBytes,
        timeoutMs: request.timeoutMs,
        consent: request.consent,
      })
      if (utf8Bytes(body) > AI_LIMITS.maxInputBytes + 8 * 1024) {
        throw new ProviderError('limit-exceeded', 'Proxy request exceeds configured byte limits')
      }
      let response: Awaited<ReturnType<FetchLike>>
      try {
        response = await fetchImpl(proxyUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body,
          signal,
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          redirect: 'error',
        })
      } catch {
        if (signal.aborted) throw new ProviderError('cancelled', 'Generation was cancelled')
        throw new ProviderError('network', 'Proxy request failed')
      }
      const contentLength = response.headers?.get?.('content-length')
      if (contentLength !== undefined && contentLength !== null && contentLength.trim() !== '') {
        const parsedLength = Number(contentLength)
        if (Number.isFinite(parsedLength) && parsedLength > request.maxOutputBytes) {
          void response.body?.getReader().cancel().catch(() => undefined)
          throw new ProviderError('limit-exceeded', 'Proxy response exceeds configured output limits')
        }
      }
      let text: string
      try {
        text = await readBoundedResponseText(response, request.maxOutputBytes, signal)
      } catch (error) {
        if (error instanceof ProviderError) throw error
        if (signal.aborted) throw new ProviderError('cancelled', 'Generation was cancelled')
        throw new ProviderError('network', 'Proxy response failed')
      }
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          throw new ProviderError('secret-unavailable', 'Proxy rejected the provider secret reference or consent receipt', { status: response.status })
        }
        if (response.status === 408 || response.status === 504) {
          throw new ProviderError('timeout', `Proxy timed out (status ${String(response.status)})`, { status: response.status, retryable: true })
        }
        if (response.status === 413) {
          throw new ProviderError('limit-exceeded', 'Proxy rejected the payload as oversized', { status: response.status, retryable: false })
        }
        if (response.status === 429) {
          throw new ProviderError('rate-limited', 'Provider rate limit reached', { status: response.status })
        }
        if (response.status >= 500) {
          throw new ProviderError('server-error', `Proxy returned status ${String(response.status)}`, { status: response.status })
        }
        throw new ProviderError('invalid-output', `Proxy rejected the request (status ${String(response.status)})`, { status: response.status })
      }
      return text
    },
  }
}

export function createDesktopSecretStoreAdapter(options: DesktopAdapterOptions): ProviderAdapter {
  if (typeof options.invoke !== 'function') {
    throw new ProviderError('secret-unavailable', 'Desktop secret store bridge is unavailable')
  }
  const defaultSecretRef = validateSecretRef(options.secretRef)
  if (!defaultSecretRef.ok) {
    throw new ProviderError('secret-detected', defaultSecretRef.issues[0]?.message ?? 'Invalid secret reference')
  }
  const nowFn = options.now ?? Date.now
  return {
    id: 'desktop-secret-store',
    destination: 'desktop-secret-store',
    async send(request: ProviderRequest, signal: AbortSignal): Promise<string> {
      if (request.destination !== 'desktop-secret-store') {
        throw new ProviderError('endpoint-rejected', 'Consent must target the desktop bridge')
      }
      const checkedRef = validateSecretRef(request.secretRef ?? defaultSecretRef.value)
      if (!checkedRef.ok) {
        throw new ProviderError('secret-detected', checkedRef.issues[0]?.message ?? 'Invalid secret reference')
      }
      assertConsented(request, nowFn())
      const payload = transmittedPayload(request)
      if (!assertNoSecrets(payload)) {
        throw new ProviderError('secret-detected', 'Refusing to transmit content that appears to contain credentials')
      }
      const limits = validateRequestPrompt(request)
      if (!limits.ok) throw new ProviderError('limit-exceeded', limits.issues[0]?.message ?? 'Input exceeds configured limits')
      if (signal.aborted) throw new ProviderError('cancelled', 'Generation was cancelled')
      let result: unknown
      try {
        result = await options.invoke('ai.generate', {
          ...payload,
          secretRef: checkedRef.value,
          maxOutputBytes: request.maxOutputBytes,
          timeoutMs: request.timeoutMs,
          consent: request.consent,
        }, signal)
      } catch {
        if (signal.aborted) throw new ProviderError('cancelled', 'Generation was cancelled')
        throw new ProviderError('network', 'Desktop secret store call failed')
      }
      if (signal.aborted) throw new ProviderError('cancelled', 'Generation was cancelled')
      if (typeof result !== 'string' || utf8Bytes(result) > request.maxOutputBytes) {
        throw new ProviderError('limit-exceeded', 'Desktop secret store returned an invalid or oversized payload')
      }
      return result
    },
  }
}

export function linkAbortSignal(
  parent: AbortSignal | undefined,
  timeoutMs: number,
): { readonly signal: AbortSignal; readonly cleanup: () => void; readonly reason: () => 'timeout' | 'cancelled' | null } {
  const controller = new AbortController()
  let timedOut = false
  const onParentAbort = () => {
    if (!controller.signal.aborted) controller.abort(parent?.reason ?? new Error('cancelled'))
  }
  if (parent !== undefined) {
    if (parent.aborted) onParentAbort()
    else parent.addEventListener('abort', onParentAbort, { once: true })
  }
  const timer = setTimeout(() => {
    timedOut = true
    if (!controller.signal.aborted) controller.abort(new Error('timeout'))
  }, timeoutMs)
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer)
      parent?.removeEventListener('abort', onParentAbort)
    },
    reason: () => timedOut ? 'timeout' : controller.signal.aborted ? 'cancelled' : null,
  }
}
