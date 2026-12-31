import { LIMITS } from '@traitverse/schema/shared'

export const FORBIDDEN_PROPERTY_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'prototype',
  'constructor',
  'script',
  'code',
  'eval',
  'fn',
  'handlerCode',
  'handlercode',
  'callback',
  'expression',
  'function',
  'wasm',
  'module',
  'require',
  'import',
  'bytecode',
  'source',
  'templateCode',
  'executable',
  'onClick',
  'onclick',
  'onerror',
  'onload',
  'innerHTML',
  'outerHTML',
  'dangerouslySetInnerHTML',
  'srcdoc',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
])

const EXECUTABLE_TEXT_PATTERNS: readonly RegExp[] = [
  /<\s*script\b/i,
  /<\s*iframe\b/i,
  /\bjavascript\s*:/i,
  /\bvbscript\s*:/i,
  /\bdata\s*:\s*(?:text\/html|application\/javascript|text\/javascript)/i,
  /\beval\s*\(/i,
  /\bnew\s+Function\b/i,
  /\bFunction\s*\(/,
  /\bimport\s*\(/i,
  /\brequire\s*\(/i,
  /\bglobalThis\b/,
  /\bprocess\s*\.\s*(?:env|exit|binding|mainModule)\b/,
  /\bchild_process\b/i,
  /\b__proto__\b/,
  /\bconstructor\s*\[\s*['"`]prototype['"`]\s*\]/,
  /\bfunction\s+[a-zA-Z_$][\w$]*\s*\(/,
  /\bfunction\s*\([^)]*\)\s*\{/,
  /=>\s*\{/,
]

export interface SecurityIssue {
  readonly path: readonly (string | number)[]
  readonly message: string
}

export function containsExecutableText(text: string): string | null {
  for (const pattern of EXECUTABLE_TEXT_PATTERNS) {
    if (pattern.test(text)) {
      return `Text contains forbidden executable pattern (${pattern.source})`
    }
  }
  return null
}

/**
 * Inspect raw imported data before Zod parsing to reject functions, getters,
 * non-plain prototypes, circular references, reserved/script keys, and
 * executable text payloads without ever invoking accessors or toJSON().
 */
export function scanForUnsafeContent(
  input: unknown,
  maxBytes: number = LIMITS.configBytes,
  maxNodes: number = LIMITS.jsonNodes,
  maxDepth: number = LIMITS.jsonDepth,
): readonly SecurityIssue[] {
  const issues: SecurityIssue[] = []
  let nodes = 0
  let estimatedBytes = 0
  const ancestors = new Set<object>()

  const push = (path: readonly (string | number)[], message: string): void => {
    if (issues.length < 32) issues.push({ path, message })
  }

  const visit = (value: unknown, path: readonly (string | number)[]): void => {
    if (issues.length >= 32) return
    if (++nodes > maxNodes) {
      push(path, `Input exceeds node limit (${maxNodes})`)
      return
    }
    if (path.length > maxDepth) {
      push(path, `Input exceeds depth limit (${maxDepth})`)
      return
    }
    if (value === null || typeof value === 'boolean') {
      estimatedBytes += 5
      if (estimatedBytes > maxBytes) push(path, `Input exceeds byte limit (${maxBytes})`)
      return
    }
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) {
        push(path, 'Expected a finite number')
        return
      }
      estimatedBytes += String(value).length
      if (estimatedBytes > maxBytes) push(path, `Input exceeds byte limit (${maxBytes})`)
      return
    }
    if (typeof value === 'string') {
      estimatedBytes += value.length + 2
      if (estimatedBytes > maxBytes) {
        push(path, `Input exceeds byte limit (${maxBytes})`)
        return
      }
      const hit = containsExecutableText(value)
      if (hit) push(path, hit)
      return
    }
    if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
      push(path, `Executable or non-JSON value type '${typeof value}' is forbidden`)
      return
    }
    if (typeof value !== 'object') {
      push(path, 'Expected plain JSON data')
      return
    }
    const isArray = Array.isArray(value)
    const proto: unknown = Object.getPrototypeOf(value)
    if (isArray ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) {
      push(path, 'Expected a plain JSON object or array')
      return
    }
    if (ancestors.has(value)) {
      push(path, 'Circular reference is forbidden')
      return
    }
    if (isArray && value.length > LIMITS.jsonArrayItems) {
      push(path, `Array exceeds item limit (${LIMITS.jsonArrayItems})`)
      return
    }
    ancestors.add(value)
    const keys = Reflect.ownKeys(value)
    if (!isArray && keys.length > LIMITS.jsonProperties) {
      push(path, `Object exceeds property limit (${LIMITS.jsonProperties})`)
      ancestors.delete(value)
      return
    }
    let arrayIndex = 0
    for (const key of keys) {
      if (isArray && key === 'length') continue
      if (typeof key !== 'string') {
        push(path, 'Symbol keys are forbidden')
        continue
      }
      const childPath = [...path, isArray ? arrayIndex : key]
      if (!isArray && FORBIDDEN_PROPERTY_KEYS.has(key)) {
        push(childPath, `Forbidden executable or reserved property '${key}'`)
        continue
      }
      if (isArray && key !== String(arrayIndex)) {
        push(childPath, 'Sparse arrays are forbidden')
        continue
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
        push(childPath, 'Accessor or non-enumerable properties are forbidden')
        continue
      }
      if (!isArray) {
        const keyHit = containsExecutableText(key)
        if (keyHit) push(childPath, keyHit)
      }
      visit(descriptor.value, childPath)
      arrayIndex += 1
    }
    if (isArray && arrayIndex !== value.length) {
      push(path, 'Sparse arrays are forbidden')
    }
    ancestors.delete(value)
  }

  visit(input, [])
  return issues
}
