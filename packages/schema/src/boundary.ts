import { z } from 'zod'
import { LIMITS } from '@traitverse/schema/shared'

type Path = (string | number)[]

function invalid(path: Path, message: string): never {
  throw new z.ZodError([{ code: 'custom', path, message }])
}

// Count UTF-8 without requiring a DOM or Node global. Lone surrogates encode as U+FFFD.
function bytes(text: string) {
  let count = 0
  for (const ch of text) {
    const point = ch.codePointAt(0)!
    count += point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4
  }
  return count
}

// Measure the compact JSON representation without invoking accessors or toJSON.
// Stop before any recursive Zod schema, array validation or defensive copy runs.
function inspect(value: unknown, limit: number) {
  let size = 0
  let nodes = 0
  const ancestors = new Set<object>()
  function charge(amount: number, path: Path) {
    size += amount
    if (size > limit) invalid(path, `Input exceeds ${limit} UTF-8 bytes`)
  }
  function string(s: string, path: Path) {
    if (s.length > limit - size) invalid(path, `Input exceeds ${limit} UTF-8 bytes`)
    charge(bytes(JSON.stringify(s)), path)
  }
  function visit(item: unknown, path: Path) {
    if (++nodes > LIMITS.jsonNodes) invalid(path, 'Too many JSON values')
    if (path.length > LIMITS.jsonDepth) invalid(path, 'JSON nesting is too deep')
    if (item === null || typeof item === 'boolean' || typeof item === 'number') {
      if (typeof item === 'number' && !Number.isFinite(item)) invalid(path, 'Expected a finite number')
      charge(String(item).length, path)
      return
    }
    if (typeof item === 'string') return string(item, path)
    if (typeof item !== 'object') invalid(path, 'Expected plain JSON data')
    const array = Array.isArray(item)
    const proto: unknown = Object.getPrototypeOf(item)
    if (array ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) {
      invalid(path, 'Expected a plain JSON object or array')
    }
    if (ancestors.has(item)) invalid(path, 'Circular JSON reference')
    if (array && item.length > LIMITS.jsonArrayItems) invalid(path, `Array exceeds ${LIMITS.jsonArrayItems} items`)
    ancestors.add(item)
    charge(2, path)
    const keys = Reflect.ownKeys(item)
    if (keys.length > (array ? item.length + 1 : LIMITS.jsonProperties)) invalid(path, 'Too many object properties')
    let index = 0
    for (const key of keys) {
      if (array && key === 'length') continue
      if (typeof key !== 'string') invalid(path, 'Symbol keys are not JSON')
      if (array && key !== String(index)) invalid(path, 'Expected a dense JSON array')
      const child = [...path, array ? index : key]
      if (['__proto__', 'prototype', 'constructor'].includes(key)) invalid(child, 'Reserved property name')
      const descriptor = Object.getOwnPropertyDescriptor(item, key)!
      if (!descriptor.enumerable || !('value' in descriptor)) invalid(child, 'Expected an enumerable data property')
      if (index++) charge(1, path)
      if (!array) {
        string(key, path)
        charge(1, path)
      }
      visit(descriptor.value, child)
    }
    if (array && index !== item.length) invalid(path, 'Sparse arrays are not JSON')
    ancestors.delete(item)
  }
  visit(value, [])
}

export function bounded<S extends z.ZodTypeAny>(schema: S, limit: number) {
  return z.unknown().superRefine((value, ctx) => {
    try {
      inspect(value, limit)
    } catch (error) {
      if (!(error instanceof z.ZodError)) throw error
      for (const entry of error.issues) ctx.addIssue({ ...entry, fatal: true })
    }
  }).pipe(schema)
}

// Text imports are capped including whitespace, before JSON.parse allocates the tree.
export function parseBoundary<S extends z.ZodTypeAny>(schema: S, input: unknown, limit: number): z.output<S> {
  if (typeof input === 'string') {
    if (input.length > limit || bytes(input) > limit) invalid([], `Input exceeds ${limit} UTF-8 bytes`)
    try {
      input = JSON.parse(input) as unknown
    } catch (error) {
      invalid([], `Invalid JSON: ${error instanceof Error ? error.message : 'syntax error'}`)
    }
  }
  // Inspect before even Zod's root type detection for direct object inputs.
  inspect(input, limit)
  return schema.parse(input)
}

export type Immutable<T> = T extends object ? { readonly [K in keyof T]: Immutable<T[K]> } : T

export function deepFreeze<T>(parsed: T): Immutable<T> {
  if (parsed && typeof parsed === 'object' && !Object.isFrozen(parsed)) {
    for (const child of Object.values(parsed)) deepFreeze(child)
    Object.freeze(parsed)
  }
  return parsed as Immutable<T>
}
