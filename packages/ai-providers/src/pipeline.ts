import { validTaskInput, validTaskOutput } from './wire.mjs'
import { AI_LIMITS, canonicalJson, clampInt, deepFreeze, fingerprint, inspectJsonBoundary, issue, parseBoundedJson, utf8Bytes } from './limits'
import type { ValidationIssue, ValidationResult } from './limits'
import type { ConsentGate, ConsentReceipt, GenerationTask } from './consent'
import { computePayloadFingerprint, DESKTOP_SECRET_STORE_DESTINATION, verifyConsent } from './consent'
import {
  validateDialogueParaphraseArtifact, validateMapArtifact, validateScenarioArtifact, validateTraitsArtifact,
} from './content'
import type { DialogueParaphraseArtifact, MapArtifact, ScenarioArtifact, TraitsArtifact } from './content'
import { localArtifactForTask } from './localTemplates'
import type { LocalTemplateOptions } from './localTemplates'
import { assertNoSecrets, DEFAULT_BROWSER_AI_CONFIG, validateBrowserAiConfig, validateSecretRef } from './secrets'
import type { BrowserAiConfig } from './secrets'
import { linkAbortSignal, normalizeRetries, normalizeTimeout, ProviderError } from './transport'
import type { ProviderAdapter, ProviderErrorCode, ProviderRequest } from './transport'

export type GeneratedArtifact = TraitsArtifact | ScenarioArtifact | MapArtifact | DialogueParaphraseArtifact

export interface GenerationOptions {
  readonly task: GenerationTask
  readonly config?: BrowserAiConfig
  readonly input: unknown
  readonly prompt: string
  readonly adapter?: ProviderAdapter | null
  readonly secretRef?: string | null
  readonly consentGate?: ConsentGate | null
  readonly consentReceipt?: ConsentReceipt | null
  readonly signal?: AbortSignal
  readonly timeoutMs?: number
  readonly maxRetries?: number
  readonly retryDelayMs?: number
  readonly fallbackOnError?: boolean
  readonly now?: number | (() => number)
}

export interface GenerationSuccess {
  readonly ok: true
  readonly task: GenerationTask
  readonly source: 'provider' | 'local-template'
  readonly artifact: GeneratedArtifact
  readonly attempts: number
  readonly fallbackReason: string | null
  readonly providerId: string
  readonly destination: string
  readonly payloadFingerprint: string
  readonly outputFingerprint: string
  readonly consentFingerprint: string | null
}

export interface GenerationFailure {
  readonly ok: false
  readonly task: GenerationTask
  readonly code: ProviderErrorCode
  readonly message: string
  readonly attempts: number
  readonly fallbackReason: string | null
  readonly issues: readonly ValidationIssue[]
}

export type GenerationResult = GenerationSuccess | GenerationFailure

function validateArtifact(task: GenerationTask, value: unknown): ValidationResult<GeneratedArtifact> {
  switch (task) {
    case 'traits': return validateTraitsArtifact(value)
    case 'scenario': return validateScenarioArtifact(value)
    case 'map': return validateMapArtifact(value)
    case 'dialogue-paraphrase': return validateDialogueParaphraseArtifact(value)
  }
}

function localOptions(input: unknown): LocalTemplateOptions {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return {}
  const record = input as Record<string, unknown>
  return {
    ...(typeof record['seed'] === 'number' ? { seed: record['seed'] } : {}),
    ...(typeof record['participantCount'] === 'number' ? { participantCount: record['participantCount'] } : {}),
    ...(typeof record['text'] === 'string' ? { originalText: record['text'] } : {}),
  }
}

function localFallback(
  task: GenerationTask,
  input: unknown,
  attempts: number,
  fallbackReason: string,
  payloadFingerprint: string,
  consentFingerprint: string | null,
): GenerationResult {
  const candidate = localArtifactForTask(task, localOptions(input))
  const validated = validateArtifact(task, candidate)
  if (!validated.ok) {
    return {
      ok: false, task, code: 'invalid-output', message: 'Local template fallback failed validation',
      attempts, fallbackReason, issues: validated.issues,
    }
  }
  return {
    ok: true, task, source: 'local-template', artifact: deepFreeze(validated.value),
    attempts, fallbackReason, providerId: 'local-template', destination: 'local-template',
    payloadFingerprint, outputFingerprint: fingerprint(validated.value), consentFingerprint,
  }
}

function cancelled(task: GenerationTask, attempts: number): GenerationFailure {
  return {
    ok: false, task, code: 'cancelled', message: 'Generation was cancelled',
    attempts, fallbackReason: 'cancelled', issues: [issue(['signal'], 'Generation was cancelled')],
  }
}

function sleepWithAbort(delayMs: number, signal: AbortSignal | undefined): Promise<boolean> {
  if (delayMs <= 0) return Promise.resolve(signal?.aborted !== true)
  if (signal?.aborted === true) return Promise.resolve(false)
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve(true)
    }, delayMs)
    const onAbort = () => {
      clearTimeout(timer)
      resolve(false)
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export function resolveProviderId(config: BrowserAiConfig): string {
  if (config.providerId !== null && config.providerId.length > 0) return config.providerId
  if (!config.enabled) return 'local-template'
  return config.useDesktopSecretStore ? 'desktop-secret-store' : 'ai-proxy'
}

export function buildGenerationPayload(
  task: GenerationTask,
  config: BrowserAiConfig,
  prompt: string,
  input: unknown,
): {
  readonly task: GenerationTask
  readonly providerId: string
  readonly model: string
  readonly prompt: string
  readonly input: unknown
} {
  return {
    task,
    providerId: resolveProviderId(config),
    model: config.model ?? '',
    prompt,
    input,
  }
}

export function validateGenerationPayload(payload: ReturnType<typeof buildGenerationPayload>): ValidationResult<true> {
  const issues = inspectJsonBoundary(payload, AI_LIMITS.maxInputBytes)
  if (issues.length) return { ok: false, issues }
  if (typeof payload.prompt !== 'string' || payload.prompt.length > AI_LIMITS.maxPromptChars) {
    return { ok: false, issues: [issue(['prompt'], 'Invalid or oversized generation prompt')] }
  }
  if (!validTaskInput(payload.task, payload.input)) {
    return { ok: false, issues: [issue(['input'], 'Invalid input for this generation task')] }
  }
  return { ok: true, value: true }
}

export async function runGeneration(options: GenerationOptions): Promise<GenerationResult> {
  const task = options.task
  const signal = options.signal
  const isCancelled = () => signal?.aborted === true
  if (isCancelled()) return cancelled(task, 0)

  const validatedConfig = validateBrowserAiConfig(options.config ?? DEFAULT_BROWSER_AI_CONFIG)
  if (!validatedConfig.ok) {
    return {
      ok: false, task, code: 'endpoint-rejected',
      message: validatedConfig.issues[0]?.message ?? 'Invalid AI provider settings',
      attempts: 0, fallbackReason: null, issues: validatedConfig.issues,
    }
  }
  const config = validatedConfig.value

  const checkedSecretRef = validateSecretRef(options.secretRef)
  if (!checkedSecretRef.ok) {
    return {
      ok: false, task, code: 'secret-detected',
      message: checkedSecretRef.issues[0]?.message ?? 'Invalid secret reference',
      attempts: 0, fallbackReason: null, issues: checkedSecretRef.issues,
    }
  }

  const payload = buildGenerationPayload(task, config, options.prompt, options.input)
  const providerId = payload.providerId
  const model = payload.model
  const checked = validateGenerationPayload(payload)
  if (!checked.ok) {
    return {
      ok: false, task, code: 'limit-exceeded', message: checked.issues[0]?.message ?? 'Invalid generation input',
      attempts: 0, fallbackReason: null,
      issues: checked.issues,
    }
  }
  const input: unknown = deepFreeze(JSON.parse(canonicalJson(payload.input)))
  const payloadFingerprint = computePayloadFingerprint(payload)
  const payloadBytes = utf8Bytes(canonicalJson(payload))
  const fallbackOnError = options.fallbackOnError !== false

  if (config.enabled !== true || config.consentRequired !== true) {
    return localFallback(task, input, 0, 'providers-disabled', payloadFingerprint, null)
  }

  const adapter = options.adapter ?? null
  if (adapter === null || adapter.id === 'local-template') {
    return localFallback(task, input, 0, 'no-adapter', payloadFingerprint, null)
  }
  const destination = adapter.destination
  const expectedDestination = config.useDesktopSecretStore
    ? DESKTOP_SECRET_STORE_DESTINATION
    : config.proxyUrl
  if (destination !== expectedDestination) {
    return {
      ok: false, task, code: 'endpoint-rejected',
      message: 'Adapter destination does not match the explicitly configured proxy or desktop secret store',
      attempts: 0, fallbackReason: null,
      issues: [issue(['adapter', 'destination'], 'Destination mismatch')],
    }
  }

  if (!assertNoSecrets(payload)) {
    return {
      ok: false, task, code: 'secret-detected',
      message: 'Refusing to transmit content that appears to contain credentials',
      attempts: 0, fallbackReason: null,
      issues: [issue(['payload'], 'Remove credential-like values before transmitting')],
    }
  }

  const clock = options.now
  const readClock = typeof clock === 'function' ? clock : () => clock ?? Date.now()
  const now = readClock()
  let receipt: ConsentReceipt | null = options.consentReceipt ?? null
  if (options.consentGate !== undefined && options.consentGate !== null) {
    const consentCheck = options.consentGate.require({
      task, destination, payloadFingerprint, payloadBytes, now,
    })
    if (!consentCheck.ok) {
      return fallbackOnError
        ? localFallback(task, input, 0, 'consent-not-granted', payloadFingerprint, null)
        : { ok: false, task, code: 'consent-denied', message: consentCheck.issues[0]?.message ?? 'Consent required', attempts: 0, fallbackReason: null, issues: consentCheck.issues }
    }
    receipt = options.consentGate.getDecision().receipt
  } else if (receipt !== null) {
    const consentCheck = verifyConsent(receipt, { task, destination, payloadFingerprint, payloadBytes, now })
    if (!consentCheck.ok) {
      return fallbackOnError
        ? localFallback(task, input, 0, 'consent-not-granted', payloadFingerprint, null)
        : { ok: false, task, code: 'consent-denied', message: consentCheck.issues[0]?.message ?? 'Consent denied', attempts: 0, fallbackReason: null, issues: consentCheck.issues }
    }
  } else {
    return fallbackOnError
      ? localFallback(task, input, 0, 'consent-not-granted', payloadFingerprint, null)
      : { ok: false, task, code: 'consent-required', message: 'Explicit user consent is required before transmitting content', attempts: 0, fallbackReason: null, issues: [issue(['consent'], 'Consent required')] }
  }

  const timeoutMs = normalizeTimeout(options.timeoutMs)
  const maxRetries = normalizeRetries(options.maxRetries)
  const retryDelayMs = clampInt(options.retryDelayMs ?? 0, 0, 2_000, 0)
  const request = deepFreeze<ProviderRequest>({
    task, providerId, model, destination, prompt: payload.prompt, input,
    secretRef: checkedSecretRef.value, maxOutputBytes: AI_LIMITS.maxOutputBytes, timeoutMs, maxRetries, consent: receipt === null ? null : { ...receipt, tasks: [...receipt.tasks] },
  })

  let attempts = 0
  let lastCode: ProviderErrorCode = 'network'
  let lastMessage = 'Provider unavailable'
  let lastIssues: readonly ValidationIssue[] = []
  const runAttempt = async (): Promise<{ raw: string } | { error: ProviderError }> => {
    const linked = linkAbortSignal(signal, timeoutMs)
    try {
      const raw = await raceWithAbort(adapter.send(request, linked.signal), linked.signal)
      return typeof raw === 'string'
        ? { raw }
        : { error: new ProviderError('invalid-output', 'Adapter must return a string payload') }
    } catch (error) {
      const reason = linked.reason()
      if (reason === 'timeout') return { error: new ProviderError('timeout', 'Provider timed out') }
      if (signal?.aborted === true) return { error: new ProviderError('cancelled', 'Generation was cancelled') }
      if (error instanceof ProviderError) return { error }
      return { error: new ProviderError('network', 'Provider call failed') }
    } finally {
      linked.cleanup()
    }
  }

  while (attempts <= maxRetries) {
    if (signal?.aborted === true) return cancelled(task, attempts)
    const expected = { task, destination, payloadFingerprint, payloadBytes, now: readClock() }
    if (!verifyConsent(request.consent, expected).ok || (options.consentGate && !options.consentGate.require(expected).ok)) {
      lastCode = 'consent-denied'
      lastMessage = 'Approval expired or was revoked'
      lastIssues = [issue(['consent'], lastMessage)]
      break
    }
    attempts += 1
    const outcome = await runAttempt()
    if (isCancelled()) return cancelled(task, attempts)
    if ('error' in outcome) {
      lastCode = outcome.error.code
      lastMessage = outcome.error.message
      lastIssues = [issue(['provider'], outcome.error.message)]
      if (outcome.error.code === 'cancelled') return cancelled(task, attempts)
      if (!outcome.error.retryable || attempts > maxRetries) break
      const keepWaiting = await sleepWithAbort(retryDelayMs * attempts, signal)
      if (!keepWaiting) return cancelled(task, attempts)
      continue
    }
    const jsonParsed = parseBoundedJson(outcome.raw, request.maxOutputBytes)
    if (!jsonParsed.ok) {
      lastCode = outcome.raw.length > request.maxOutputBytes || utf8Bytes(outcome.raw) > request.maxOutputBytes ? 'limit-exceeded' : 'invalid-output'
      lastMessage = jsonParsed.issues[0]?.message ?? 'Provider returned invalid JSON'
      lastIssues = jsonParsed.issues
      break
    }
    if (!assertNoSecrets(jsonParsed.value)) {
      lastCode = 'secret-detected'
      lastMessage = 'Provider output contained credential patterns and was rejected'
      lastIssues = [issue(['output'], lastMessage)]
      break
    }
    if (!validTaskOutput(task, input, jsonParsed.value)) {
      lastCode = 'invalid-output'
      lastMessage = 'Provider response does not match the requested task or participant count'
      lastIssues = [issue(['output'], lastMessage)]
      break
    }
    const validated = validateArtifact(task, jsonParsed.value)
    if (!validated.ok) {
      lastCode = 'invalid-output'
      lastMessage = validated.issues[0]?.message ?? 'Provider output failed schema validation'
      lastIssues = validated.issues
      break
    }
    return {
      ok: true, task, source: 'provider', artifact: deepFreeze(validated.value),
      attempts, fallbackReason: null, providerId, destination,
      payloadFingerprint, outputFingerprint: fingerprint(validated.value),
      consentFingerprint: receipt === null ? null : fingerprint(receipt.receiptId),
    }
  }
  if (!fallbackOnError) {
    return {
      ok: false, task, code: lastCode, message: lastMessage,
      attempts, fallbackReason: null, issues: lastIssues,
    }
  }
  return localFallback(task, input, attempts, lastCode, payloadFingerprint,
    receipt === null ? null : fingerprint(receipt.receiptId))
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error('aborted'))
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error('aborted'))
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      value => { signal.removeEventListener('abort', onAbort); resolve(value) },
      error => { signal.removeEventListener('abort', onAbort); reject(error) },
    )
  })
}

export type TaskOptions<T extends GenerationTask> = Omit<GenerationOptions, 'task' | 'input' | 'prompt'> & {
  readonly task?: T
  readonly input?: unknown
  readonly prompt?: string
}

export function generateTraits(options: TaskOptions<'traits'> = {}): Promise<GenerationResult> {
  return runGeneration({ ...options, task: 'traits', input: options.input ?? {}, prompt: options.prompt ?? '' })
}

export function generateScenario(options: TaskOptions<'scenario'> = {}): Promise<GenerationResult> {
  return runGeneration({ ...options, task: 'scenario', input: options.input ?? {}, prompt: options.prompt ?? '' })
}

export function generateMap(options: TaskOptions<'map'> = {}): Promise<GenerationResult> {
  return runGeneration({ ...options, task: 'map', input: options.input ?? {}, prompt: options.prompt ?? '' })
}

export function paraphraseDialogueText(options: TaskOptions<'dialogue-paraphrase'> = {}): Promise<GenerationResult> {
  return runGeneration({ ...options, task: 'dialogue-paraphrase', input: options.input ?? {}, prompt: options.prompt ?? '' })
}
