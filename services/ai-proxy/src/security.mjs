import { SECRET_FIELD, detectSecrets, validReceiptShape, validTaskInput } from '../../../packages/ai-providers/src/wire.mjs'
export { detectSecrets, redactSecrets } from '../../../packages/ai-providers/src/wire.mjs'

export const PROXY_LIMITS = Object.freeze({
  maxInputBytes: 32 * 1024,
  maxRequestEnvelopeBytes: 40 * 1024,
  maxOutputBytes: 48 * 1024,
  maxPromptChars: 12_000,
  maxJsonDepth: 24,
  maxJsonNodes: 4_000,
  maxJsonProperties: 48,
  maxJsonArrayItems: 128,
  minTimeoutMs: 100,
  maxTimeoutMs: 20_000,
  defaultTimeoutMs: 8_000,
  maxConsentTtlMs: 10 * 60 * 1000,
  maxRateLimitBuckets: 1024,
})

export const SUPPORTED_TASKS = Object.freeze([
  'traits',
  'scenario',
  'map',
  'dialogue-paraphrase',
])

const TASK_SET = new Set(SUPPORTED_TASKS)
const RESERVED_KEYS = new Set(['__proto__', 'prototype', 'constructor'])
export function utf8Bytes(text) {
  let bytes = 0
  for (const ch of text) {
    const point = ch.codePointAt(0) ?? 0xfffd
    bytes += point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4
  }
  return bytes
}

export function isPlainRecord(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export function canonicalJson(value, ancestors = new WeakSet()) {
  if (value === null || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null'
  if (typeof value === 'string') return JSON.stringify(value)
  if (Array.isArray(value)) {
    if (ancestors.has(value)) throw new TypeError('Circular JSON reference')
    ancestors.add(value)
    const encoded = `[${value.map((item) => canonicalJson(item, ancestors)).join(',')}]`
    ancestors.delete(value)
    return encoded
  }
  if (isPlainRecord(value)) {
    if (ancestors.has(value)) throw new TypeError('Circular JSON reference')
    ancestors.add(value)
    const keys = Object.keys(value).sort()
    const encoded = `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key], ancestors)}`).join(',')}}`
    ancestors.delete(value)
    return encoded
  }
  return 'null'
}

export function fnv1aHex(text) {
  let value = 0x811c9dc5
  for (const character of text) {
    let codePoint = character.codePointAt(0) ?? 0xfffd
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) codePoint = 0xfffd
    if (codePoint <= 0x7f) {
      value = Math.imul(value ^ codePoint, 0x01000193)
    } else if (codePoint <= 0x7ff) {
      value = Math.imul(value ^ (0xc0 | (codePoint >> 6)), 0x01000193)
      value = Math.imul(value ^ (0x80 | (codePoint & 0x3f)), 0x01000193)
    } else if (codePoint <= 0xffff) {
      value = Math.imul(value ^ (0xe0 | (codePoint >> 12)), 0x01000193)
      value = Math.imul(value ^ (0x80 | ((codePoint >> 6) & 0x3f)), 0x01000193)
      value = Math.imul(value ^ (0x80 | (codePoint & 0x3f)), 0x01000193)
    } else {
      value = Math.imul(value ^ (0xf0 | (codePoint >> 18)), 0x01000193)
      value = Math.imul(value ^ (0x80 | ((codePoint >> 12) & 0x3f)), 0x01000193)
      value = Math.imul(value ^ (0x80 | ((codePoint >> 6) & 0x3f)), 0x01000193)
      value = Math.imul(value ^ (0x80 | (codePoint & 0x3f)), 0x01000193)
    }
  }
  return (value >>> 0).toString(16).padStart(8, '0')
}

export function assertNoSecrets(value) {
  const seen = new WeakSet()
  const visit = (item) => {
    if (item === null || typeof item === 'boolean' || typeof item === 'number') return true
    if (typeof item === 'string') return detectSecrets(item).length === 0
    if (typeof item !== 'object') return false
    if (seen.has(item)) return false
    seen.add(item)
    if (Array.isArray(item)) return item.every(visit)
    if (!isPlainRecord(item)) return false
    for (const [key, entry] of Object.entries(item)) {
      if (detectSecrets(key).length > 0) return false
      if (SECRET_FIELD.test(key) && entry !== null && entry !== undefined && entry !== '') return false
      if (!visit(entry)) return false
    }
    return true
  }
  if (!visit(value)) return false
  try {
    return detectSecrets(canonicalJson(value)).length === 0
  } catch {
    return false
  }
}

export function inspectJsonBoundary(value, maxBytes = PROXY_LIMITS.maxRequestEnvelopeBytes) {
  const ancestors = new Set()
  let bytes = 0
  let nodes = 0
  const charge = (amount) => {
    bytes += amount
    return bytes <= maxBytes
  }
  const visit = (item, depth) => {
    if (++nodes > PROXY_LIMITS.maxJsonNodes) return 'Payload exceeds maximum JSON node count'
    if (depth > PROXY_LIMITS.maxJsonDepth) return 'Payload exceeds maximum JSON nesting depth'
    if (item === null || typeof item === 'boolean') {
      return charge(item === null ? 4 : item ? 4 : 5) ? null : `Payload exceeds ${maxBytes} UTF-8 bytes`
    }
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) return 'Expected a finite JSON number'
      return charge(String(item).length) ? null : `Payload exceeds ${maxBytes} UTF-8 bytes`
    }
    if (typeof item === 'string') {
      if (item.length > maxBytes - bytes) return `Payload exceeds ${maxBytes} UTF-8 bytes`
      const len = utf8Bytes(JSON.stringify(item))
      return charge(len) ? null : `Payload exceeds ${maxBytes} UTF-8 bytes`
    }
    if (!isPlainRecord(item) && !Array.isArray(item)) return 'Expected plain JSON data'
    if (ancestors.has(item)) return 'Circular JSON reference'
    const isArray = Array.isArray(item)
    const keys = Reflect.ownKeys(item)
    if (isArray && item.length > PROXY_LIMITS.maxJsonArrayItems) return 'Array exceeds maximum item count'
    if (!isArray && keys.length > PROXY_LIMITS.maxJsonProperties) return 'Object exceeds maximum property count'
    if (!charge(2)) return `Payload exceeds ${maxBytes} UTF-8 bytes`
    ancestors.add(item)
    let index = 0
    for (const key of keys) {
      if (isArray && key === 'length') continue
      if (typeof key !== 'string') {
        ancestors.delete(item)
        return 'Symbol keys are not JSON'
      }
      if (RESERVED_KEYS.has(key)) {
        ancestors.delete(item)
        return `Reserved property name '${key}'`
      }
      const desc = Object.getOwnPropertyDescriptor(item, key)
      if (!desc || !desc.enumerable || !('value' in desc)) {
        ancestors.delete(item)
        return 'Expected enumerable data property'
      }
      if (isArray && key !== String(index)) {
        ancestors.delete(item)
        return 'Expected a dense JSON array'
      }
      if (index++ > 0 && !charge(1)) {
        ancestors.delete(item)
        return `Payload exceeds ${maxBytes} UTF-8 bytes`
      }
      if (!isArray) {
        const keyBytes = utf8Bytes(JSON.stringify(key)) + 1
        if (!charge(keyBytes)) {
          ancestors.delete(item)
          return `Payload exceeds ${maxBytes} UTF-8 bytes`
        }
      }
      const err = visit(desc.value, depth + 1)
      if (err !== null) {
        ancestors.delete(item)
        return err
      }
    }
    ancestors.delete(item)
    if (isArray && index !== item.length) return 'Expected a dense JSON array'
    return null
  }
  return visit(value, 0)
}

export function isLoopbackHost(hostname) {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1'
}

export function validateSecretRef(raw) {
  if (raw === undefined || raw === null) return { ok: true, value: null }
  if (typeof raw !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(raw) || raw.includes('..') || detectSecrets(raw).length > 0) {
    return { ok: false, message: 'Invalid secret reference identifier' }
  }
  return { ok: true, value: raw }
}

export function validateIdentifier(raw, label) {
  if (typeof raw !== 'string' || !/^[A-Za-z0-9._/-]{1,64}$/.test(raw) || raw.includes('..') || detectSecrets(raw).length > 0) {
    return { ok: false, message: `Invalid ${label} identifier` }
  }
  return { ok: true, value: raw }
}

export function verifyConsentReceipt(receipt, expected) {
  if (!isPlainRecord(receipt)) {
    return { ok: false, message: 'Consent receipt is required before processing content' }
  }
  if (receipt.version !== 1) return { ok: false, message: 'Unsupported consent version' }
  if (!validReceiptShape(receipt, expected.task)) {
    return { ok: false, message: 'Consent does not cover this generation task' }
  }
  if (receipt.destination !== expected.destination) {
    return { ok: false, message: 'Consent destination does not match this proxy endpoint' }
  }
  if (receipt.payloadFingerprint !== expected.payloadFingerprint) {
    return { ok: false, message: 'Payload changed after consent was granted' }
  }
  if (receipt.payloadBytes !== expected.payloadBytes || expected.payloadBytes > PROXY_LIMITS.maxInputBytes) {
    return { ok: false, message: 'Payload size does not match consent receipt' }
  }
  const issuedAt = Date.parse(String(receipt.issuedAt))
  const expiresAt = Date.parse(String(receipt.expiresAt))
  const now = expected.now ?? Date.now()
  if (!Number.isFinite(issuedAt) || !Number.isFinite(expiresAt) || expiresAt < issuedAt || expiresAt - issuedAt > PROXY_LIMITS.maxConsentTtlMs) {
    return { ok: false, message: 'Invalid consent lifetime' }
  }
  if (now < issuedAt || now >= expiresAt || receipt.issuedAt !== new Date(issuedAt).toISOString() || receipt.expiresAt !== new Date(expiresAt).toISOString()) {
    return { ok: false, message: 'Consent receipt has expired or is not yet valid' }
  }
  const scope = {
    version: 1,
    tasks: receipt.tasks,
    destination: receipt.destination,
    payloadFingerprint: expected.payloadFingerprint,
    payloadBytes: expected.payloadBytes,
    issuedAt: new Date(issuedAt).toISOString(),
    expiresAt: new Date(expiresAt).toISOString(),
  }
  if (receipt.receiptId !== fnv1aHex(canonicalJson(scope))) {
    return { ok: false, message: 'Consent receipt checksum mismatch' }
  }
  return { ok: true }
}

const REQUEST_KEYS = new Set([
  'version',
  'task',
  'providerId',
  'model',
  'prompt',
  'input',
  'secretRef',
  'maxOutputBytes',
  'timeoutMs',
  'consent',
])

export function validateProxyRequest(raw, options = {}) {
  const boundaryErr = inspectJsonBoundary(raw, PROXY_LIMITS.maxRequestEnvelopeBytes)
  if (boundaryErr !== null) return { ok: false, status: 400, message: boundaryErr }
  if (!isPlainRecord(raw)) return { ok: false, status: 400, message: 'Request body must be a JSON object' }
  for (const key of Object.keys(raw)) {
    if (!REQUEST_KEYS.has(key)) {
      return { ok: false, status: 400, message: 'Unexpected field (credentials must stay server-side)' }
    }
  }
  if (raw.version !== 1) return { ok: false, status: 400, message: 'Unsupported request version' }
  if (typeof raw.task !== 'string' || !TASK_SET.has(raw.task)) {
    return { ok: false, status: 400, message: 'Unsupported generation task' }
  }
  const providerCheck = validateIdentifier(raw.providerId, 'providerId')
  if (!providerCheck.ok) return { ok: false, status: 400, message: providerCheck.message }
  if (typeof raw.model !== 'string' || raw.model.length > 64 || (raw.model !== '' && !validateIdentifier(raw.model, 'model').ok)) {
    return { ok: false, status: 400, message: 'Invalid model identifier' }
  }
  if (typeof raw.prompt !== 'string' || raw.prompt.length > PROXY_LIMITS.maxPromptChars || utf8Bytes(raw.prompt) > PROXY_LIMITS.maxInputBytes) {
    return { ok: false, status: 413, message: 'Prompt exceeds configured input limits' }
  }
  if (!validTaskInput(raw.task, raw.input)) {
    return { ok: false, status: 400, message: 'Invalid input for this generation task' }
  }
  const secretRefCheck = validateSecretRef(raw.secretRef)
  if (!secretRefCheck.ok) return { ok: false, status: 400, message: secretRefCheck.message }
  const maxOutputBytes = raw.maxOutputBytes
  if (typeof maxOutputBytes !== 'number' || !Number.isInteger(maxOutputBytes) || maxOutputBytes < 32 || maxOutputBytes > PROXY_LIMITS.maxOutputBytes) {
    return { ok: false, status: 400, message: 'maxOutputBytes is outside configured bounds' }
  }
  const rawTimeout = raw.timeoutMs
  if (typeof rawTimeout !== 'number' || !Number.isFinite(rawTimeout)) {
    return { ok: false, status: 400, message: 'timeoutMs must be a finite number' }
  }
  const timeoutMs = Math.min(PROXY_LIMITS.maxTimeoutMs, Math.max(PROXY_LIMITS.minTimeoutMs, Math.floor(rawTimeout)))

  const transmittedPayload = {
    task: raw.task,
    providerId: providerCheck.value,
    model: raw.model,
    prompt: raw.prompt,
    input: raw.input,
  }
  const encodedPayload = canonicalJson(transmittedPayload)
  const payloadBytes = utf8Bytes(encodedPayload)
  if (payloadBytes > PROXY_LIMITS.maxInputBytes) {
    return { ok: false, status: 413, message: 'Transmission payload exceeds configured input limits' }
  }
  if (!assertNoSecrets(transmittedPayload)) {
    return { ok: false, status: 400, message: 'Payload appears to contain credentials and was rejected' }
  }

  const consentCheck = verifyConsentReceipt(raw.consent, {
    task: raw.task,
    destination: options.expectedDestination,
    payloadFingerprint: fnv1aHex(encodedPayload),
    payloadBytes,
    now: options.now,
  })
  if (!consentCheck.ok) {
    return { ok: false, status: 403, message: consentCheck.message }
  }

  return {
    ok: true,
    value: {
      task: raw.task,
      providerId: providerCheck.value,
      model: raw.model,
      prompt: raw.prompt,
      input: raw.input,
      secretRef: secretRefCheck.value,
      maxOutputBytes,
      timeoutMs,
      consent: raw.consent,
    },
  }
}

export function loadSecretRegistry(env = process.env) {
  const registry = new Map()
  const rawJson = env.AI_PROXY_SECRETS_JSON
  if (typeof rawJson === 'string' && rawJson.trim().length > 0) {
    const parsed = JSON.parse(rawJson)
    if (!isPlainRecord(parsed)) throw new Error('AI_PROXY_SECRETS_JSON must be a plain JSON object')
    for (const [providerId, refs] of Object.entries(parsed)) {
      if (!validateIdentifier(providerId, 'providerId').ok) continue
      if (typeof refs === 'string' && refs.trim().length > 0) {
        registry.set(`${providerId}:default`, refs)
      } else if (isPlainRecord(refs)) {
        for (const [refName, secretValue] of Object.entries(refs)) {
          if (validateSecretRef(refName).ok && typeof secretValue === 'string' && secretValue.trim().length > 0) {
            registry.set(`${providerId}:${refName}`, secretValue)
          }
        }
      }
    }
  }
  return Object.freeze({
    resolve(providerId, secretRef) {
      const ref = secretRef ?? 'default'
      return registry.get(`${providerId}:${ref}`) ?? null
    },
    values() {
      return [...registry.values()]
    },
    configuredProviders() {
      const providers = new Set()
      for (const key of registry.keys()) {
        const sep = key.indexOf(':')
        if (sep > 0) providers.add(key.slice(0, sep))
      }
      return [...providers].sort()
    },
  })
}

export function createRateLimiter({ maxRequests = 30, windowMs = 60_000, now = Date.now } = {}) {
  const buckets = new Map()
  return {
    allow(clientKey) {
      const current = now()
      const entry = buckets.get(clientKey)
      if (!entry || current >= entry.resetAt) {
        if (buckets.size >= PROXY_LIMITS.maxRateLimitBuckets) {
          for (const [k, v] of buckets) {
            if (current >= v.resetAt) buckets.delete(k)
          }
          if (buckets.size >= PROXY_LIMITS.maxRateLimitBuckets) {
            const oldest = buckets.keys().next()
            if (!oldest.done) buckets.delete(oldest.value)
          }
        }
        buckets.set(clientKey, { count: 1, resetAt: current + windowMs })
        return true
      }
      if (entry.count >= maxRequests) return false
      entry.count += 1
      return true
    },
  }
}
