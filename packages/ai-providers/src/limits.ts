export interface AiLimitProfile {
  readonly maxInputBytes: number
  readonly maxOutputBytes: number
  readonly maxPromptChars: number
  readonly maxTextChars: number
  readonly maxJsonBytes: number
  readonly maxJsonDepth: number
  readonly maxJsonNodes: number
  readonly maxJsonProperties: number
  readonly maxJsonArrayItems: number
  readonly maxTimeoutMs: number
  readonly defaultTimeoutMs: number
  readonly maxRetries: number
  readonly maxTraits: number
  readonly maxModifiers: number
  readonly maxCharacters: number
  readonly maxScenarioObjects: number
  readonly maxStarts: number
  readonly maxObjectives: number
  readonly maxRuleBytes: number
  readonly maxRuleDepth: number
  readonly maxRuleNodes: number
  readonly maxRuleReferences: number
  readonly maxRuleChildren: number
}

export const AI_LIMITS: Readonly<AiLimitProfile> = Object.freeze({
  maxInputBytes: 32 * 1024,
  maxOutputBytes: 48 * 1024,
  maxPromptChars: 12_000,
  maxTextChars: 240,
  maxJsonBytes: 64 * 1024,
  maxJsonDepth: 24,
  maxJsonNodes: 4_000,
  maxJsonProperties: 48,
  maxJsonArrayItems: 128,
  maxTimeoutMs: 20_000,
  defaultTimeoutMs: 8_000,
  maxRetries: 2,
  maxTraits: 12,
  maxModifiers: 12,
  maxCharacters: 10,
  maxScenarioObjects: 64,
  maxStarts: 10,
  maxObjectives: 16,
  maxRuleBytes: 16 * 1024,
  maxRuleDepth: 8,
  maxRuleNodes: 64,
  maxRuleReferences: 16,
  maxRuleChildren: 8,
})

export const RESERVED_KEYS: ReadonlySet<string> = new Set(['__proto__', 'prototype', 'constructor'])

export interface ValidationIssue {
  readonly path: readonly (string | number)[]
  readonly message: string
}

export type ValidationResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly issues: readonly ValidationIssue[] }

export function issue(path: readonly (string | number)[], message: string): ValidationIssue {
  return { path: [...path], message }
}

export function ok<T>(value: T): ValidationResult<T> {
  return { ok: true, value }
}

export function fail<T>(issues: readonly ValidationIssue[]): ValidationResult<T> {
  return { ok: false, issues: [...issues] }
}

export function utf8Bytes(text: string): number {
  let bytes = 0
  for (const ch of text) {
    const point = ch.codePointAt(0) ?? 0xfffd
    bytes += point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4
  }
  return bytes
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

export function inspectJsonBoundary(
  value: unknown,
  maxBytes: number = AI_LIMITS.maxJsonBytes,
  limits: Readonly<AiLimitProfile> = AI_LIMITS,
): readonly ValidationIssue[] {
  const issues: ValidationIssue[] = []
  const ancestors = new Set<object>()
  let bytes = 0
  let nodes = 0
  const charge = (amount: number, path: readonly (string | number)[]): boolean => {
    bytes += amount
    if (bytes > maxBytes) {
      issues.push(issue(path, `Payload exceeds ${maxBytes} UTF-8 bytes`))
      return false
    }
    return true
  }
  const visit = (item: unknown, path: readonly (string | number)[]): void => {
    if (issues.length > 0) return
    if (++nodes > limits.maxJsonNodes) {
      issues.push(issue(path, `Payload exceeds ${limits.maxJsonNodes} JSON values`))
      return
    }
    if (path.length > limits.maxJsonDepth) {
      issues.push(issue(path, `Payload exceeds ${limits.maxJsonDepth} nesting levels`))
      return
    }
    if (item === null || typeof item === 'boolean') {
      charge(item === null ? 4 : item ? 4 : 5, path)
      return
    }
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) {
        issues.push(issue(path, 'Expected a finite JSON number'))
        return
      }
      charge(String(item).length, path)
      return
    }
    if (typeof item === 'string') {
      if (item.length > maxBytes - bytes) {
        issues.push(issue(path, `Payload exceeds ${maxBytes} UTF-8 bytes`))
        return
      }
      const encoded = utf8Bytes(item)
      if (encoded > maxBytes - bytes) {
        issues.push(issue(path, `Payload exceeds ${maxBytes} UTF-8 bytes`))
        return
      }
      const jsonEncoded = utf8Bytes(JSON.stringify(item))
      if (jsonEncoded > maxBytes - bytes) {
        issues.push(issue(path, `Payload exceeds ${maxBytes} UTF-8 bytes`))
        return
      }
      charge(jsonEncoded, path)
      return
    }
    if (!isPlainRecord(item) && !Array.isArray(item)) {
      issues.push(issue(path, 'Expected plain JSON data'))
      return
    }
    if (ancestors.has(item)) {
      issues.push(issue(path, 'Circular JSON reference'))
      return
    }
    const array = Array.isArray(item)
    if (array && Object.getPrototypeOf(item) !== Array.prototype) {
      issues.push(issue(path, 'Expected a plain array'))
      return
    }
    const keys = Reflect.ownKeys(item)
    if (array && item.length > limits.maxJsonArrayItems) {
      issues.push(issue(path, `Array exceeds ${limits.maxJsonArrayItems} items`))
      return
    }
    if (!array && keys.length > limits.maxJsonProperties) {
      issues.push(issue(path, `Object exceeds ${limits.maxJsonProperties} properties`))
      return
    }
    if (!charge(2, path)) return
    ancestors.add(item)
    let index = 0
    for (const key of keys) {
      if (array && key === 'length') continue
      if (typeof key !== 'string') {
        issues.push(issue([...path, String(key)], 'Symbol keys are not JSON'))
        break
      }
      if (RESERVED_KEYS.has(key)) {
        issues.push(issue([...path, key], `Reserved property name '${key}'`))
        break
      }
      const descriptor = Object.getOwnPropertyDescriptor(item, key)
      if (descriptor === undefined || !descriptor.enumerable || !('value' in descriptor)) {
        issues.push(issue([...path, key], 'Expected an enumerable data property'))
        break
      }
      const childPath = [...path, array ? index : key]
      if (array && key !== String(index)) {
        issues.push(issue(childPath, 'Expected a dense JSON array'))
        break
      }
      if (index++ > 0 && !charge(1, path)) break
      if (!array) {
        const keyBytes = utf8Bytes(JSON.stringify(key))
        if (keyBytes + 1 > maxBytes - bytes) {
          issues.push(issue(childPath, `Payload exceeds ${maxBytes} UTF-8 bytes`))
          break
        }
        charge(keyBytes + 1, path)
      }
      visit(descriptor.value, childPath)
      if (issues.length > 0) break
    }
    if (array && index !== item.length && issues.length === 0) {
      issues.push(issue(path, 'Expected a dense JSON array'))
    }
    ancestors.delete(item)
  }
  visit(value, [])
  return issues
}

export function parseBoundedJson(
  text: string,
  maxBytes: number = AI_LIMITS.maxJsonBytes,
  limits: Readonly<AiLimitProfile> = AI_LIMITS,
): ValidationResult<unknown> {
  if (text.length > maxBytes || utf8Bytes(text) > maxBytes) return fail([issue([], `Input exceeds ${maxBytes} UTF-8 bytes`)])
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    return fail([issue([], 'Invalid JSON')])
  }
  const issues = inspectJsonBoundary(parsed, maxBytes, limits)
  return issues.length === 0 ? ok(parsed) : fail(issues)
}

export function canonicalJson(value: unknown, ancestors: WeakSet<object> = new WeakSet()): string {
  if (value === null || typeof value === 'boolean') return JSON.stringify(value)
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null'
  if (typeof value === 'string') return JSON.stringify(value)
  if (Array.isArray(value)) {
    if (ancestors.has(value)) throw new TypeError('Circular JSON reference')
    ancestors.add(value)
    const encoded = `[${value.map(item => canonicalJson(item, ancestors)).join(',')}]`
    ancestors.delete(value)
    return encoded
  }
  if (isPlainRecord(value)) {
    if (ancestors.has(value)) throw new TypeError('Circular JSON reference')
    ancestors.add(value)
    const keys = Object.keys(value).sort()
    const encoded = `{${keys.map(key => `${JSON.stringify(key)}:${canonicalJson(value[key], ancestors)}`).join(',')}}`
    ancestors.delete(value)
    return encoded
  }
  return 'null'
}

function feedUtf8(hash: number, text: string): number {
  let value = hash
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
  return value >>> 0
}

export function fnv1aHex(text: string): string {
  return feedUtf8(0x811c9dc5, text).toString(16).padStart(8, '0')
}

export function fingerprint(value: unknown): string {
  return fnv1aHex(canonicalJson(value))
}

export function deepFreeze<T>(value: T, seen: WeakSet<object> = new WeakSet()): T {
  if (value !== null && typeof value === 'object') {
    if (seen.has(value)) return value
    seen.add(value)
    if (!Object.isFrozen(value)) {
      for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child, seen)
      Object.freeze(value)
    }
  }
  return value
}

export function clampInt(value: number, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.floor(value)))
}
