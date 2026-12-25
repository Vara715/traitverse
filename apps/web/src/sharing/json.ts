import { LIMITS } from '@traitverse/schema/index'
import { SharingError } from './errors'

const RESERVED_KEYS = new Set(['__proto__', 'prototype', 'constructor'])

export function utf8ByteLength(text: string): number {
  let bytes = 0
  for (const character of text) {
    const point = character.codePointAt(0)!
    bytes += point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4
  }
  return bytes
}

export function exceedsUtf8Limit(text: string, limit: number): boolean {
  if (text.length > limit) return true
  let bytes = 0
  for (const character of text) {
    const point = character.codePointAt(0)!
    bytes += point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4
    if (bytes > limit) return true
  }
  return false
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Validate plain-JSON structure, nesting, node count, reserved keys, and
 * compact UTF-8 size before passing arbitrary objects into schema parsers.
 */
export function assertBoundedJsonValue(value: unknown, limit: number, label: string): void {
  let size = 0
  let nodes = 0
  const ancestors = new Set<object>()

  const charge = (amount: number) => {
    size += amount
    if (size > limit) {
      throw new SharingError(
        'too-large',
        `${label} exceeds the ${limit}-byte limit. Reduce its size and try again.`,
      )
    }
  }

  const chargeString = (text: string) => {
    if (text.length > limit - size) {
      throw new SharingError(
        'too-large',
        `${label} exceeds the ${limit}-byte limit. Reduce its size and try again.`,
      )
    }
    charge(utf8ByteLength(JSON.stringify(text)))
  }

  const visit = (item: unknown, depth: number) => {
    if (++nodes > LIMITS.jsonNodes) {
      throw new SharingError('too-large', `${label} contains too many JSON values.`)
    }
    if (depth > LIMITS.jsonDepth) {
      throw new SharingError('too-large', `${label} JSON nesting is too deep.`)
    }
    if (item === null || typeof item === 'boolean') {
      charge(item === null ? 4 : item ? 4 : 5)
      return
    }
    if (typeof item === 'number') {
      if (!Number.isFinite(item)) {
        throw new SharingError('validation', `${label} contains a non-finite number.`)
      }
      charge(String(item).length)
      return
    }
    if (typeof item === 'string') {
      chargeString(item)
      return
    }
    if (typeof item !== 'object') {
      throw new SharingError('validation', `${label} must contain only plain JSON data.`)
    }
    const array = Array.isArray(item)
    const proto: unknown = Object.getPrototypeOf(item)
    if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) {
      throw new SharingError('validation', `${label} must be a plain JSON object or array.`)
    }
    if (ancestors.has(item)) {
      throw new SharingError('validation', `${label} contains a circular reference.`)
    }
    if (array && item.length > LIMITS.jsonArrayItems) {
      throw new SharingError('too-large', `${label} array exceeds ${LIMITS.jsonArrayItems} items.`)
    }
    ancestors.add(item)
    charge(2)
    const keys = Reflect.ownKeys(item)
    if (keys.length > (array ? item.length + 1 : LIMITS.jsonProperties)) {
      throw new SharingError('too-large', `${label} object has too many properties.`)
    }
    let count = 0
    for (const key of keys) {
      if (array && key === 'length') continue
      if (typeof key !== 'string') {
        throw new SharingError('validation', `${label} contains a non-string key.`)
      }
      if (RESERVED_KEYS.has(key)) {
        throw new SharingError('validation', `${label} contains reserved property name "${key}".`)
      }
      if (array && key !== String(count)) {
        throw new SharingError('validation', `${label} must not contain sparse arrays.`)
      }
      const descriptor = Object.getOwnPropertyDescriptor(item, key)!
      if (!descriptor.enumerable || !('value' in descriptor)) {
        throw new SharingError('validation', `${label} must contain enumerable data properties.`)
      }
      if (count++) charge(1)
      if (!array) {
        chargeString(key)
        charge(1)
      }
      visit(descriptor.value, depth + 1)
    }
    if (array && count !== item.length) {
      throw new SharingError('validation', `${label} must not contain sparse arrays.`)
    }
    ancestors.delete(item)
  }

  visit(value, 0)
}

export function parseJsonText(text: string, limit: number, label: string): unknown {
  if (exceedsUtf8Limit(text, limit)) {
    throw new SharingError(
      'too-large',
      `${label} exceeds the ${limit}-byte import limit. Reduce its size or remove attachments before importing.`,
    )
  }
  try {
    return JSON.parse(text) as unknown
  } catch (error) {
    throw new SharingError('malformed', `${label} is not valid JSON.`, { cause: error })
  }
}
