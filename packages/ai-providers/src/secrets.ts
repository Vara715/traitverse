import { AI_LIMITS, inspectJsonBoundary, isPlainRecord, issue } from './limits'
import type { ValidationIssue, ValidationResult } from './limits'

import { SECRET_FIELD, detectSecrets, redactSecrets } from './wire.mjs'
export { SECRET_PATTERNS, detectSecrets, redactSecrets } from './wire.mjs'

export type ParsedUrl = Readonly<URL>

export interface BrowserAiConfig {
  readonly enabled: boolean
  readonly proxyUrl: string | null
  readonly providerId: string | null
  readonly model: string | null
  readonly useDesktopSecretStore: boolean
  readonly consentRequired: true
}

export const DEFAULT_BROWSER_AI_CONFIG: Readonly<BrowserAiConfig> = Object.freeze({
  enabled: false,
  proxyUrl: null,
  providerId: null,
  model: null,
  useDesktopSecretStore: false,
  consentRequired: true,
})

export function isLoopbackHost(hostname: string): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1'
}

export function parseHttpUrl(raw: string): ParsedUrl | null {
  if (typeof raw !== 'string' || raw.length > 512 || !/^https?:\/\/[^/]/i.test(raw) || /[\s\\]/.test(raw)) return null
  try {
    return new URL(raw)
  } catch {
    return null
  }
}

export function validateProxyEndpoint(raw: unknown, allowLoopbackHttp = false): ValidationResult<string> {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 512) {
    return { ok: false, issues: [issue(['proxyUrl'], 'Expected a configured proxy URL')] }
  }
  const parsed = parseHttpUrl(raw)
  if (parsed === null) return { ok: false, issues: [issue(['proxyUrl'], 'Invalid proxy URL')] }
  if (parsed.protocol !== 'https:' && !(allowLoopbackHttp && parsed.protocol === 'http:' && isLoopbackHost(parsed.hostname))) {
    return { ok: false, issues: [issue(['proxyUrl'], 'Proxy must use HTTPS (or explicit loopback HTTP)')] }
  }
  if (parsed.username || parsed.password) {
    return { ok: false, issues: [issue(['proxyUrl'], 'Embedded credentials in proxy URLs are forbidden')] }
  }
  if (/[?#%]/.test(raw) || parsed.href.includes('%')) {
    return { ok: false, issues: [issue(['proxyUrl'], 'Proxy URL must not contain query strings, fragments or encoded credentials')] }
  }
  if (detectSecrets(raw).length > 0) {
    return { ok: false, issues: [issue(['proxyUrl'], 'Proxy URL contains a credential pattern')] }
  }
  return { ok: true, value: raw }
}

export function validateSecretRef(raw: unknown): ValidationResult<string | null> {
  if (raw === undefined || raw === null) return { ok: true, value: null }
  if (typeof raw !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(raw) || raw.includes('..') || detectSecrets(raw).length > 0) {
    return { ok: false, issues: [issue(['secretRef'], 'Expected an opaque secret reference ID without raw credentials')] }
  }
  return { ok: true, value: raw }
}

function safeIdentifier(value: unknown, path: readonly (string | number)[], issues: ValidationIssue[]): string | null {
  if (typeof value !== 'string' || !/^[A-Za-z0-9._/-]{1,64}$/.test(value) || value.includes('..') || detectSecrets(value).length > 0) {
    issues.push(issue(path, 'Expected a safe provider/model identifier without secrets'))
    return null
  }
  return value
}

export function validateBrowserAiConfig(value: unknown): ValidationResult<BrowserAiConfig> {
  const boundary = inspectJsonBoundary(value, 8 * 1024)
  if (boundary.length > 0) return { ok: false, issues: boundary }
  if (!isPlainRecord(value)) return { ok: false, issues: [issue([], 'AI settings must be a plain object')] }
  const issues: ValidationIssue[] = []
  const allowed = Object.keys(DEFAULT_BROWSER_AI_CONFIG)
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      issues.push(issue([key], `Field '${key}' is not permitted in browser AI settings (credentials must stay in the proxy or desktop secret store)`))
    }
  }
  const enabled = value['enabled'] === undefined ? false : value['enabled']
  if (typeof enabled !== 'boolean') issues.push(issue(['enabled'], 'Expected a boolean'))
  const proxyUrl = value['proxyUrl'] === undefined || value['proxyUrl'] === null
    ? null
    : validateProxyEndpoint(value['proxyUrl'], true)
  if (proxyUrl !== null && !proxyUrl.ok) issues.push(...proxyUrl.issues.map(i => ({ path: ['proxyUrl', ...i.path], message: i.message })))
  const providerId = value['providerId'] === undefined || value['providerId'] === null
    ? null
    : safeIdentifier(value['providerId'], ['providerId'], issues)
  const model = value['model'] === undefined || value['model'] === null
    ? null
    : safeIdentifier(value['model'], ['model'], issues)
  const useDesktopSecretStore = value['useDesktopSecretStore'] === undefined ? false : value['useDesktopSecretStore']
  if (typeof useDesktopSecretStore !== 'boolean') issues.push(issue(['useDesktopSecretStore'], 'Expected a boolean'))
  const consentRequired = value['consentRequired'] === undefined ? true : value['consentRequired']
  if (consentRequired !== true) issues.push(issue(['consentRequired'], 'Consent is mandatory before transmitting content'))
  if (enabled === true && useDesktopSecretStore !== true && (proxyUrl === null || !proxyUrl.ok)) {
    issues.push(issue(['proxyUrl'], 'An explicitly configured proxy URL or desktop secret store is required when providers are enabled'))
  }
  if (issues.length > 0) return { ok: false, issues }
  return {
    ok: true,
    value: {
      enabled: enabled as boolean,
      proxyUrl: proxyUrl !== null && proxyUrl.ok ? proxyUrl.value : null,
      providerId,
      model,
      useDesktopSecretStore: useDesktopSecretStore as boolean,
      consentRequired: true,
    },
  }
}

export function sanitizeForPersistence<T>(value: T, maxBytes: number = AI_LIMITS.maxJsonBytes): T {
  if (inspectJsonBoundary(value, maxBytes).length > 0) throw new Error('Expected bounded JSON data')
  const scrub = (item: unknown): unknown => {
    if (typeof item === 'string') return redactSecrets(item)
    if (Array.isArray(item)) return item.map(scrub)
    if (!isPlainRecord(item)) return item
    const out: Record<string, unknown> = {}
    for (const [key, entry] of Object.entries(item)) {
      if (!SECRET_FIELD.test(key) && !detectSecrets(key).length) out[key] = scrub(entry)
    }
    return out
  }
  const result = scrub(value)
  const issues = inspectJsonBoundary(result, maxBytes)
  if (issues.length > 0) throw new Error(`Sanitized payload exceeds bounds: ${issues[0]?.message ?? 'unknown'}`)
  return result as T
}

export function assertNoSecrets(value: unknown): boolean {
  // The same object may appear in both a validated catalog and its lineup.
  // Check descriptors before walking it, including on replay/share boundaries.
  const issues = inspectJsonBoundary(value, 4 * 1024 * 1024, {
    ...AI_LIMITS, maxJsonNodes: 250_000, maxJsonDepth: 40, maxJsonProperties: 64, maxJsonArrayItems: 8192,
  })
  if (issues.length) return false
  const visit = (item: unknown): boolean => {
    if (typeof item === 'string') return detectSecrets(item).length === 0
    if (Array.isArray(item)) return item.every(visit)
    if (!isPlainRecord(item)) return true
    return Object.entries(item).every(([key, entry]) =>
      !SECRET_FIELD.test(key) && detectSecrets(key).length === 0 && visit(entry))
  }
  return visit(value)
}
