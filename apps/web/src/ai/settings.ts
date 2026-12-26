import { parseConfiguration, type Configuration } from '@traitverse/schema/index'
import { createScenarioShareUrl, exportConfiguration } from '../sharing/index'
import type { StorageResult } from '../storage/errors'
import {
  DEFAULT_BROWSER_AI_CONFIG,
  assertNoSecrets,
  createDesktopSecretStoreAdapter,
  createProxyAdapter,
  deepFreeze,
  detectSecrets,
  issue,
  sanitizeForPersistence,
  validateBrowserAiConfig,
  validateSecretRef,
  type BrowserAiConfig,
  type DesktopInvokeLike,
  type FetchLike,
  type ProviderAdapter,
  type ValidationIssue,
  type ValidationResult,
} from '../../../../packages/ai-providers/src/index'

export const AI_SETTINGS_STORAGE_KEY = 'ai-provider-settings'

export interface DesktopAiBridge {
  readonly invoke: DesktopInvokeLike
  readonly hasSecretStore: boolean
}

export interface TraitverseSettingsStoreLike {
  getSetting<T = unknown>(key: string): Promise<StorageResult<T | null>>
  setSetting<T = unknown>(key: string, value: T): Promise<StorageResult<unknown>>
  deleteSetting?(key: string): Promise<StorageResult<boolean>>
}

export interface BrowserKeyValueStorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem?(key: string): void
}

export function detectDesktopSecretStoreBridge(
  host: unknown = globalThis,
): DesktopAiBridge | null {
  if (host === null || typeof host !== 'object') return null
  const candidate = (host as { readonly __TRAITVERSE_DESKTOP_AI__?: unknown }).__TRAITVERSE_DESKTOP_AI__
  if (candidate === null || typeof candidate !== 'object') return null
  const record = candidate as { readonly invoke?: unknown; readonly hasSecretStore?: unknown }
  if (typeof record.invoke !== 'function' || record.hasSecretStore !== true) return null
  return {
    invoke: record.invoke as DesktopInvokeLike,
    hasSecretStore: true,
  }
}

export function parseAndSanitizeBrowserAiSettings(raw: unknown): ValidationResult<BrowserAiConfig> {
  if (raw === null || raw === undefined) {
    return { ok: true, value: DEFAULT_BROWSER_AI_CONFIG }
  }
  if (!assertNoSecrets(raw)) {
    return {
      ok: false,
      issues: [
        issue(
          [],
          'Credentials are forbidden in browser AI settings. Configure keys only inside your proxy or desktop secret store.',
        ),
      ],
    }
  }
  const validated = validateBrowserAiConfig(raw)
  if (!validated.ok) return validated
  const sanitized = sanitizeForPersistence(validated.value, 8 * 1024)
  if (!assertNoSecrets(sanitized)) {
    return {
      ok: false,
      issues: [issue([], 'Sanitized AI settings unexpectedly contained a credential pattern')],
    }
  }
  return { ok: true, value: deepFreeze(sanitized) }
}

/**
 * Load opt-in browser AI settings from `TraitverseStorage`, failing closed to
 * `DEFAULT_BROWSER_AI_CONFIG` (all providers disabled) on missing, invalid, or
 * credential-bearing entries.
 */
export async function loadBrowserAiSettings(
  storage: TraitverseSettingsStoreLike | null | undefined,
): Promise<{ readonly config: BrowserAiConfig; readonly issues: readonly ValidationIssue[] }> {
  if (!storage) {
    return { config: DEFAULT_BROWSER_AI_CONFIG, issues: [] }
  }
  const stored = await storage.getSetting<unknown>(AI_SETTINGS_STORAGE_KEY)
  if (!stored.ok || stored.value === null) {
    return { config: DEFAULT_BROWSER_AI_CONFIG, issues: [] }
  }
  const parsed = parseAndSanitizeBrowserAiSettings(stored.value)
  if (!parsed.ok) {
    return { config: DEFAULT_BROWSER_AI_CONFIG, issues: parsed.issues }
  }
  return { config: parsed.value, issues: [] }
}

/**
 * Validate and persist non-secret browser AI settings. Rejects API keys,
 * tokens, passwords, embedded URL credentials, and non-consent configurations
 * before touching browser persistence.
 */
export async function saveBrowserAiSettings(
  storage: TraitverseSettingsStoreLike,
  raw: unknown,
): Promise<ValidationResult<BrowserAiConfig>> {
  const parsed = parseAndSanitizeBrowserAiSettings(raw)
  if (!parsed.ok) return parsed
  const saved = await storage.setSetting(AI_SETTINGS_STORAGE_KEY, parsed.value)
  if (!saved.ok) {
    return { ok: false, issues: [issue(['storage'], saved.error.message)] }
  }
  return parsed
}

export async function resetBrowserAiSettings(
  storage: TraitverseSettingsStoreLike,
): Promise<ValidationResult<BrowserAiConfig>> {
  if (typeof storage.deleteSetting === 'function') {
    const deleted = await storage.deleteSetting(AI_SETTINGS_STORAGE_KEY)
    if (!deleted.ok) {
      return { ok: false, issues: [issue(['storage'], deleted.error.message)] }
    }
    return { ok: true, value: DEFAULT_BROWSER_AI_CONFIG }
  }
  return saveBrowserAiSettings(storage, DEFAULT_BROWSER_AI_CONFIG)
}

export function loadBrowserAiSettingsFromStorage(
  storage: BrowserKeyValueStorageLike | null | undefined,
): { readonly config: BrowserAiConfig; readonly issues: readonly ValidationIssue[] } {
  if (!storage) return { config: DEFAULT_BROWSER_AI_CONFIG, issues: [] }
  const text = storage.getItem(AI_SETTINGS_STORAGE_KEY)
  if (text === null || text.trim().length === 0) {
    return { config: DEFAULT_BROWSER_AI_CONFIG, issues: [] }
  }
  if (text.length > 8192 || detectSecrets(text).length > 0) {
    return {
      config: DEFAULT_BROWSER_AI_CONFIG,
      issues: [issue([], 'Stored AI settings contained a credential pattern and were ignored')],
    }
  }
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(text) as unknown
  } catch {
    return {
      config: DEFAULT_BROWSER_AI_CONFIG,
      issues: [issue([], 'Stored AI settings are not valid JSON')],
    }
  }
  const parsed = parseAndSanitizeBrowserAiSettings(parsedJson)
  if (!parsed.ok) return { config: DEFAULT_BROWSER_AI_CONFIG, issues: parsed.issues }
  return { config: parsed.value, issues: [] }
}

export function saveBrowserAiSettingsToStorage(
  storage: BrowserKeyValueStorageLike,
  raw: unknown,
): ValidationResult<BrowserAiConfig> {
  const parsed = parseAndSanitizeBrowserAiSettings(raw)
  if (!parsed.ok) return parsed
  storage.setItem(AI_SETTINGS_STORAGE_KEY, JSON.stringify(parsed.value))
  return parsed
}

export function resolveConfiguredAdapter(
  config: BrowserAiConfig,
  options: {
    readonly secretRef?: string | null | undefined
    readonly fetchImpl?: FetchLike | undefined
    readonly desktopBridge?: DesktopAiBridge | null | undefined
    readonly now?: (() => number) | undefined
  } = {},
): ValidationResult<ProviderAdapter | null> {
  const validated = validateBrowserAiConfig(config)
  if (!validated.ok) return validated
  const safeConfig = validated.value
  if (!safeConfig.enabled) {
    return { ok: true, value: null }
  }
  const refCheck = validateSecretRef(options.secretRef)
  if (!refCheck.ok) return refCheck

  if (safeConfig.useDesktopSecretStore) {
    const bridge = options.desktopBridge !== undefined
      ? options.desktopBridge
      : detectDesktopSecretStoreBridge()
    if (!bridge || !bridge.hasSecretStore) {
      return {
        ok: false,
        issues: [issue(['useDesktopSecretStore'], 'Desktop secret store bridge is unavailable in this environment')],
      }
    }
    const adapter = createDesktopSecretStoreAdapter({
      invoke: bridge.invoke,
      secretRef: refCheck.value,
      ...(options.now !== undefined ? { now: options.now } : {}),
    })
    return { ok: true, value: adapter }
  }

  if (safeConfig.proxyUrl === null) {
    return {
      ok: false,
      issues: [issue(['proxyUrl'], 'Configure an explicit HTTPS or loopback proxy URL before enabling external providers')],
    }
  }
  const adapter = createProxyAdapter({
    proxyUrl: safeConfig.proxyUrl,
    secretRef: refCheck.value,
    allowLoopbackHttp: true,
    ...(options.fetchImpl !== undefined ? { fetchImpl: options.fetchImpl } : {}),
    ...(options.now !== undefined ? { now: options.now } : {}),
  })
  return { ok: true, value: adapter }
}

export function scanUrlForSecrets(url: string): readonly string[] {
  const findings = new Set<string>(detectSecrets(url))
  try {
    const parsed = new URL(url)
    if (parsed.username !== '' || parsed.password !== '') {
      findings.add('url-credentials')
    }
    for (const [key, value] of parsed.searchParams.entries()) {
      if (/(?:api[-_]?key|token|secret|password|bearer|credential|authorization)/i.test(key)) {
        findings.add('credential-query')
      }
      for (const hit of detectSecrets(value)) findings.add(hit)
    }
    for (const hit of detectSecrets(decodeURIComponent(parsed.pathname))) findings.add(hit)
  } catch {
    if (!url.startsWith('#')) findings.add('invalid-url')
  }
  return [...findings]
}

function shareableConfiguration(raw: unknown): ValidationResult<Configuration> {
  // Inspect the decoded fields before compression, including escaped JSON input.
  try {
    const config = parseConfiguration(raw)
    if (assertNoSecrets(config)) return { ok: true, value: config }
  } catch {
    // Do not reflect untrusted input or parser diagnostics into the UI.
  }
  return { ok: false, issues: [issue(['configuration'], 'Sharing requires a valid, credential-free configuration')] }
}

export async function buildSecretFreeShareUrl(
  config: unknown,
  baseUrl?: string | URL,
): Promise<ValidationResult<string>> {
  const checked = shareableConfiguration(config)
  if (!checked.ok) return checked
  if (baseUrl !== undefined && scanUrlForSecrets(String(baseUrl)).length > 0) {
    return {
      ok: false,
      issues: [issue(['baseUrl'], 'Cannot create a share link with credentials in the base URL')],
    }
  }
  let url: string
  try {
    url = await createScenarioShareUrl(checked.value, baseUrl)
  } catch {
    return { ok: false, issues: [issue(['url'], 'Cannot create this link. Try exporting the configuration as JSON.')] }
  }
  if (scanUrlForSecrets(url).length > 0) {
    return {
      ok: false,
      issues: [issue(['url'], 'Generated share link unexpectedly triggered credential scanning')],
    }
  }
  return { ok: true, value: url }
}

export function exportSecretFreeConfiguration(config: unknown): ValidationResult<string> {
  const checked = shareableConfiguration(config)
  if (!checked.ok) return checked
  const json = exportConfiguration(checked.value)
  if (detectSecrets(json).length > 0) {
    return {
      ok: false,
      issues: [issue(['export'], 'Exported JSON unexpectedly triggered credential scanning')],
    }
  }
  return { ok: true, value: json }
}
