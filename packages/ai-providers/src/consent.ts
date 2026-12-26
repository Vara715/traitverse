import { validReceiptShape } from './wire.mjs'
import { AI_LIMITS, canonicalJson, clampInt, deepFreeze, fnv1aHex, inspectJsonBoundary, issue, utf8Bytes } from './limits'
import type { ValidationResult } from './limits'
import { assertNoSecrets, detectSecrets, validateProxyEndpoint } from './secrets'

export const GENERATION_TASKS = Object.freeze([
  'traits', 'scenario', 'map', 'dialogue-paraphrase',
] as const)
export type GenerationTask = typeof GENERATION_TASKS[number]
const TASK_SET: ReadonlySet<string> = new Set(GENERATION_TASKS)
export const DESKTOP_SECRET_STORE_DESTINATION = 'desktop-secret-store'

export interface ConsentScope {
  readonly version: 1
  readonly tasks: readonly GenerationTask[]
  readonly destination: string
  readonly payloadFingerprint: string
  readonly payloadBytes: number
  readonly issuedAt: string
  readonly expiresAt: string
}

export interface ConsentReceipt extends ConsentScope {
  readonly receiptId: string
}

export interface ConsentExpectation {
  readonly task: GenerationTask
  readonly destination: string
  readonly payloadFingerprint: string
  readonly payloadBytes: number
  readonly now?: number
}

export interface ConsentPromptData {
  readonly destination: string
  readonly tasks: readonly GenerationTask[]
  readonly payloadBytes: number
  readonly payloadFingerprint: string
  readonly preview: string
  readonly expiresAt: string
  readonly hasDetectedSecrets: boolean
}

export const MAX_CONSENT_TTL_MS = 10 * 60 * 1000
export const DEFAULT_CONSENT_TTL_MS = 2 * 60 * 1000

export function computePayloadFingerprint(payload: unknown): string {
  return fnv1aHex(canonicalJson(payload))
}

export function validateConsentDestination(raw: unknown): ValidationResult<string> {
  if (raw === DESKTOP_SECRET_STORE_DESTINATION) return { ok: true, value: raw }
  return validateProxyEndpoint(raw, true)
}

export function createConsentReceipt(
  input: {
    readonly tasks: readonly GenerationTask[]
    readonly destination: string
    readonly payload: unknown
    readonly now?: number
    readonly ttlMs?: number
  },
): ValidationResult<ConsentReceipt> {
  const now = typeof input.now === 'number' && Number.isFinite(input.now) ? input.now : Date.now()
  const ttlMs = clampInt(input.ttlMs ?? DEFAULT_CONSENT_TTL_MS, 1, MAX_CONSENT_TTL_MS, DEFAULT_CONSENT_TTL_MS)
  const destination = validateConsentDestination(input.destination)
  if (!destination.ok) return { ok: false, issues: destination.issues }
  if (!Array.isArray(input.tasks) || input.tasks.length !== 1 || input.tasks.some(t => !TASK_SET.has(t))) {
    return { ok: false, issues: [issue(['tasks'], 'Expected one supported generation task')] }
  }
  const boundary = inspectJsonBoundary(input.payload, AI_LIMITS.maxInputBytes)
  if (boundary.length > 0) return { ok: false, issues: boundary }
  if (!assertNoSecrets(input.payload)) {
    return { ok: false, issues: [issue(['payload'], 'Payload appears to contain a credential; remove it before granting consent')] }
  }
  const encoded = canonicalJson(input.payload)
  const payloadBytes = utf8Bytes(encoded)
  const payloadFingerprint = fnv1aHex(encoded)
  const scope: ConsentScope = {
    version: 1,
    tasks: [...new Set(input.tasks)] as GenerationTask[],
    destination: destination.value,
    payloadFingerprint,
    payloadBytes,
    issuedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + ttlMs).toISOString(),
  }
  const receiptId = fnv1aHex(canonicalJson(scope))
  return { ok: true, value: { ...scope, receiptId } }
}

export function verifyConsent(receipt: unknown, expected: ConsentExpectation): ValidationResult<true> {
  if (inspectJsonBoundary(receipt, 2048).length || receipt === null || typeof receipt !== 'object' || Array.isArray(receipt)) {
    return { ok: false, issues: [issue(['consent'], 'Consent receipt is required before transmitting content')] }
  }
  const value = receipt as Record<string, unknown>
  if (value['version'] !== 1) return { ok: false, issues: [issue(['consent', 'version'], 'Unsupported consent version')] }
  const tasks = value['tasks']
  if (!validReceiptShape(value, expected.task) || !Array.isArray(tasks)) {
    return { ok: false, issues: [issue(['consent', 'tasks'], 'Consent does not cover this generation task')] }
  }
  const destination = validateConsentDestination(value['destination'])
  if (!destination.ok || destination.value !== expected.destination) {
    return { ok: false, issues: [issue(['consent', 'destination'], 'Consent destination does not match the request')] }
  }
  if (value['payloadFingerprint'] !== expected.payloadFingerprint) {
    return { ok: false, issues: [issue(['consent', 'payloadFingerprint'], 'Content changed after consent was granted')] }
  }
  if (value['payloadBytes'] !== expected.payloadBytes || !Number.isInteger(expected.payloadBytes) ||
      expected.payloadBytes < 1 || expected.payloadBytes > AI_LIMITS.maxInputBytes) {
    return { ok: false, issues: [issue(['consent', 'payloadBytes'], 'Payload size does not match consent')] }
  }
  const expiresAt = Date.parse(String(value['expiresAt']))
  const issuedAt = Date.parse(String(value['issuedAt']))
  const now = expected.now ?? Date.now()
  if (!Number.isFinite(expiresAt) || !Number.isFinite(issuedAt) || expiresAt < issuedAt || expiresAt - issuedAt > MAX_CONSENT_TTL_MS) {
    return { ok: false, issues: [issue(['consent', 'expiresAt'], 'Invalid consent lifetime')] }
  }
  if (!Number.isFinite(now) || now >= expiresAt || now < issuedAt || value['issuedAt'] !== new Date(issuedAt).toISOString() || value['expiresAt'] !== new Date(expiresAt).toISOString()) {
    return { ok: false, issues: [issue(['consent', 'expiresAt'], 'Consent has expired or is not yet valid')] }
  }
  const scope: ConsentScope = {
    version: 1,
    tasks: tasks as GenerationTask[],
    destination: destination.value,
    payloadFingerprint: expected.payloadFingerprint,
    payloadBytes: expected.payloadBytes,
    issuedAt: new Date(issuedAt).toISOString(),
    expiresAt: new Date(expiresAt).toISOString(),
  }
  if (value['receiptId'] !== fnv1aHex(canonicalJson(scope))) {
    return { ok: false, issues: [issue(['consent', 'receiptId'], 'Consent receipt checksum mismatch')] }
  }
  return { ok: true, value: true }
}

export function createConsentPromptData(
  tasks: readonly GenerationTask[],
  destination: string,
  payload: unknown,
  ttlMs?: number,
  now: number = Date.now(),
): ConsentPromptData | null {
  const dest = validateConsentDestination(destination)
  if (!dest.ok) return null
  if (!Array.isArray(tasks) || tasks.length !== 1 || tasks.some(t => !TASK_SET.has(t))) return null
  const boundary = inspectJsonBoundary(payload, AI_LIMITS.maxInputBytes)
  if (boundary.length > 0) return null
  const safeNow = typeof now === 'number' && Number.isFinite(now) ? now : Date.now()
  const safeTtl = clampInt(ttlMs ?? DEFAULT_CONSENT_TTL_MS, 1, MAX_CONSENT_TTL_MS, DEFAULT_CONSENT_TTL_MS)
  const encoded = canonicalJson(payload)
  const hasDetectedSecrets = detectSecrets(encoded).length > 0 || !assertNoSecrets(payload)
  const preview = hasDetectedSecrets ? '[Blocked because this content may contain credentials]' : encoded
  return {
    destination: dest.value,
    tasks: [...new Set(tasks)] as GenerationTask[],
    payloadBytes: utf8Bytes(encoded),
    payloadFingerprint: fnv1aHex(encoded),
    preview,
    expiresAt: new Date(safeNow + safeTtl).toISOString(),
    hasDetectedSecrets,
  }
}

export interface ConsentDecision {
  readonly granted: boolean
  readonly receipt: ConsentReceipt | null
  readonly decidedAt: number
}

export function createConsentGate() {
  let decision: ConsentDecision = { granted: false, receipt: null, decidedAt: 0 }
  return {
    getDecision(): ConsentDecision {
      return { ...decision }
    },
    grant(receipt: ConsentReceipt, now: number = Date.now()): boolean {
      decision = { granted: false, receipt: null, decidedAt: now }
      if (inspectJsonBoundary(receipt, 2048).length) return false
      const task = receipt?.tasks?.[0]
      if (!task || !TASK_SET.has(task) || !verifyConsent(receipt, {
        task, destination: receipt.destination, payloadFingerprint: receipt.payloadFingerprint,
        payloadBytes: receipt.payloadBytes, now,
      }).ok) return false
      const approved = deepFreeze({ ...receipt, tasks: [...receipt.tasks] })
      decision = { granted: true, receipt: approved, decidedAt: now }
      return true
    },
    deny(now: number = Date.now()): void {
      decision = { granted: false, receipt: null, decidedAt: now }
    },
    revoke(): void {
      decision = { granted: false, receipt: null, decidedAt: 0 }
    },
    require(expected: ConsentExpectation): ValidationResult<true> {
      if (!decision.granted || decision.receipt === null) {
        return { ok: false, issues: [issue(['consent'], 'User has not granted consent to transmit content')] }
      }
      return verifyConsent(decision.receipt, expected)
    },
  }
}
export type ConsentGate = ReturnType<typeof createConsentGate>
