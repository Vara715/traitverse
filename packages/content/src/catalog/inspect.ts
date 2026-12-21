import { LIMITS } from '@traitverse/schema/shared'
import type { CatalogLoadError } from './types'

const RESERVED_KEYS = new Set(['__proto__', 'prototype', 'constructor'])
const SCRIPT_KEYS = new Set(['script', 'code', 'eval', 'fn', 'handlerCode', 'callback', 'expression'])

function utf8ByteLength(text: string): number {
  let count = 0
  for (const ch of text) {
    const point = ch.codePointAt(0) ?? 0
    count += point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4
  }
  return count
}

export type PlainJsonResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly errors: readonly CatalogLoadError[] }

function error(code: CatalogLoadError['code'], path: readonly (string | number)[], message: string, hint: string | null = null): CatalogLoadError {
  return { code, path, message, hint }
}

/**
 * Pure-ES2022 JSON boundary parser and safety inspector.
 * Rejects oversized UTF-8 inputs before JSON.parse, rejects getters/accessors/symbols/cycles,
 * rejects reserved prototype keys and script-bearing properties, and returns a detached clone.
 */
export function parsePlainJsonBoundary(input: unknown, byteLimit: number = LIMITS.configBytes): PlainJsonResult {
  const errors: CatalogLoadError[] = []
  let parsed = input

  if (typeof input === 'string') {
    if (input.length > byteLimit || utf8ByteLength(input) > byteLimit) {
      return {
        ok: false,
        errors: [error('sizeLimit', [], `Input exceeds the ${byteLimit} UTF-8 byte limit.`)],
      }
    }
    try {
      parsed = JSON.parse(input) as unknown
    } catch (err) {
      return {
        ok: false,
        errors: [error('invalidJson', [], `Invalid JSON syntax: ${err instanceof Error ? err.message : 'syntax error'}`)],
      }
    }
  }

  let size = 0
  let nodes = 0
  const ancestors = new Set<object>()

  function charge(amount: number, path: readonly (string | number)[]): boolean {
    size += amount
    if (size > byteLimit) {
      errors.push(error('sizeLimit', path, `Input exceeds the ${byteLimit} UTF-8 byte limit.`))
      return false
    }
    return true
  }

  function cloneAndCheck(value: unknown, path: readonly (string | number)[]): unknown {
    if (errors.length >= 20) return null
    nodes += 1
    if (nodes > LIMITS.jsonNodes) {
      errors.push(error('sizeLimit', path, `Input exceeds the ${LIMITS.jsonNodes} JSON node limit.`))
      return null
    }
    if (path.length > LIMITS.jsonDepth) {
      errors.push(error('sizeLimit', path, `JSON nesting exceeds maximum depth ${LIMITS.jsonDepth}.`))
      return null
    }

    if (value === null || typeof value === 'boolean') {
      charge(String(value).length, path)
      return value
    }
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) {
        errors.push(error('invalidSchema', path, 'Expected a finite number.'))
        return null
      }
      charge(String(value).length, path)
      return value
    }
    if (typeof value === 'string') {
      const encoded = JSON.stringify(value)
      if (!charge(utf8ByteLength(encoded), path)) return null
      return value
    }
    if (typeof value !== 'object') {
      errors.push(
        error(
          typeof value === 'function' ? 'scriptRejected' : 'invalidSchema',
          path,
          typeof value === 'function' ? 'Executable functions are not allowed in content assets.' : 'Expected plain JSON data.',
        ),
      )
      return null
    }

    const isArr = Array.isArray(value)
    const proto: unknown = Object.getPrototypeOf(value)
    if (isArr ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) {
      errors.push(error('invalidSchema', path, 'Expected a plain JSON object or array.'))
      return null
    }
    if (ancestors.has(value)) {
      errors.push(error('invalidSchema', path, 'Circular JSON reference is not allowed.'))
      return null
    }
    if (isArr && value.length > LIMITS.jsonArrayItems) {
      errors.push(error('sizeLimit', path, `Array exceeds ${LIMITS.jsonArrayItems} items.`))
      return null
    }

    ancestors.add(value)
    charge(2, path)
    const keys = Reflect.ownKeys(value)
    if (keys.length > (isArr ? value.length + 1 : LIMITS.jsonProperties)) {
      errors.push(error('sizeLimit', path, `Object exceeds ${LIMITS.jsonProperties} properties.`))
      ancestors.delete(value)
      return null
    }

    if (isArr) {
      const clonedArray: unknown[] = []
      let index = 0
      for (const key of keys) {
        if (key === 'length') continue
        if (typeof key !== 'string' || key !== String(index)) {
          errors.push(error('invalidSchema', path, 'Expected a dense JSON array with string index keys.'))
          break
        }
        const desc = Object.getOwnPropertyDescriptor(value, key)
        if (!desc || !desc.enumerable || !('value' in desc)) {
          errors.push(error('invalidSchema', [...path, index], 'Expected an enumerable data property.'))
          break
        }
        if (index > 0) charge(1, path)
        clonedArray.push(cloneAndCheck(desc.value, [...path, index]))
        index += 1
      }
      if (index !== value.length) {
        errors.push(error('invalidSchema', path, 'Sparse arrays are not allowed in content assets.'))
      }
      ancestors.delete(value)
      return clonedArray
    }

    const clonedObj: Record<string, unknown> = {}
    let propCount = 0
    for (const key of keys) {
      if (typeof key !== 'string') {
        errors.push(error('invalidSchema', path, 'Symbol keys are not allowed in content assets.'))
        break
      }
      const childPath = [...path, key]
      if (RESERVED_KEYS.has(key)) {
        errors.push(error('scriptRejected', childPath, `Reserved property '${key}' is forbidden.`))
        continue
      }
      if (SCRIPT_KEYS.has(key)) {
        errors.push(
          error(
            'scriptRejected',
            childPath,
            `Property '${key}' is forbidden because content assets cannot embed executable scripts.`,
          ),
        )
        continue
      }
      const desc = Object.getOwnPropertyDescriptor(value, key)
      if (!desc || !desc.enumerable || !('value' in desc)) {
        errors.push(error('invalidSchema', childPath, 'Expected an enumerable data property.'))
        continue
      }
      if (propCount > 0) charge(1, path)
      charge(utf8ByteLength(JSON.stringify(key)) + 1, path)
      clonedObj[key] = cloneAndCheck(desc.value, childPath)
      propCount += 1
    }
    ancestors.delete(value)
    return clonedObj
  }

  const cloned = cloneAndCheck(parsed, [])
  if (errors.length > 0) {
    return { ok: false, errors }
  }
  return { ok: true, value: cloned }
}
