import { AI_LIMITS, canonicalJson, inspectJsonBoundary, isPlainRecord, issue, utf8Bytes } from './limits'
import type { ValidationIssue, ValidationResult } from './limits'

export const DIMENSIONS = Object.freeze([
  'persistence', 'adaptability', 'riskTolerance', 'creativity', 'planning', 'cooperation',
  'competitiveness', 'selfControl', 'curiosity', 'learningRate', 'emotionalStability', 'resourceEfficiency',
] as const)
export type Dimension = typeof DIMENSIONS[number]
export const DIMENSION_SET: ReadonlySet<string> = new Set(DIMENSIONS)

export const STATS = Object.freeze(['energy', 'morale', 'focus', 'confidence'] as const)
export type Stat = typeof STATS[number]
export const STAT_SET: ReadonlySet<string> = new Set(STATS)

export type Predicate =
  | { readonly op: 'always' }
  | { readonly op: 'atObject'; readonly objectId: string }
  | { readonly op: 'objectActive'; readonly objectId: string; readonly value: boolean }
  | { readonly op: 'compareStat'; readonly stat: Stat; readonly cmp: 'lt' | 'lte' | 'eq' | 'gte' | 'gt'; readonly value: number }
  | { readonly op: 'not'; readonly child: Predicate }
  | { readonly op: 'all' | 'any'; readonly children: readonly Predicate[] }

export type Effect =
  | { readonly op: 'changeStat'; readonly stat: Stat; readonly delta: number }
  | { readonly op: 'setObjectActive'; readonly objectId: string; readonly value: boolean }

export interface RuleContext {
  readonly issues: ValidationIssue[]
  nodes: number
  references: number
}

const COMPARISONS: ReadonlySet<string> = new Set(['lt', 'lte', 'eq', 'gte', 'gt'])
const PREDICATE_ID = /^[a-z][a-z0-9_-]{0,47}$/

function record(value: unknown, allowed: readonly string[], path: readonly (string | number)[], ctx: RuleContext): Record<string, unknown> | null {
  if (!isPlainRecord(value)) {
    ctx.issues.push(issue(path, 'Expected a plain rule object'))
    return null
  }
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      ctx.issues.push(issue([...path, key], `Unexpected rule field '${key}'`))
      return null
    }
  }
  return value
}

function unit(value: unknown, path: readonly (string | number)[], ctx: RuleContext, signed: boolean): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < (signed ? -1 : 0) || value > 1) {
    ctx.issues.push(issue(path, signed ? 'Expected a finite number in -1..1' : 'Expected a finite number in 0..1'))
    return null
  }
  return value
}

export function parsePredicate(value: unknown, path: readonly (string | number)[], ctx: RuleContext, depth: number): Predicate | null {
  if (depth > AI_LIMITS.maxRuleDepth) {
    ctx.issues.push(issue(path, 'Predicate exceeds the depth limit'))
    return null
  }
  if (++ctx.nodes > AI_LIMITS.maxRuleNodes) {
    ctx.issues.push(issue(path, 'Predicate exceeds the node limit'))
    return null
  }
  if (!isPlainRecord(value) || typeof value['op'] !== 'string') {
    ctx.issues.push(issue(path, 'Expected a predicate with an op field'))
    return null
  }
  switch (value['op']) {
    case 'always': {
      if (record(value, ['op'], path, ctx) === null) return null
      return { op: 'always' }
    }
    case 'atObject': {
      if (record(value, ['op', 'objectId'], path, ctx) === null) return null
      const objectId = value['objectId']
      if (typeof objectId !== 'string' || !PREDICATE_ID.test(objectId)) {
        ctx.issues.push(issue([...path, 'objectId'], 'Expected a lowercase content ID'))
        return null
      }
      ctx.references += 1
      if (ctx.references > AI_LIMITS.maxRuleReferences) {
        ctx.issues.push(issue([...path, 'objectId'], 'Too many object references'))
        return null
      }
      return { op: 'atObject', objectId }
    }
    case 'objectActive': {
      if (record(value, ['op', 'objectId', 'value'], path, ctx) === null) return null
      const objectId = value['objectId']
      const active = value['value']
      if (typeof objectId !== 'string' || !PREDICATE_ID.test(objectId) || typeof active !== 'boolean') {
        ctx.issues.push(issue(path, 'Expected a lowercase content objectId and boolean value'))
        return null
      }
      ctx.references += 1
      if (ctx.references > AI_LIMITS.maxRuleReferences) {
        ctx.issues.push(issue([...path, 'objectId'], 'Too many object references'))
        return null
      }
      return { op: 'objectActive', objectId, value: active }
    }
    case 'compareStat': {
      if (record(value, ['op', 'stat', 'cmp', 'value'], path, ctx) === null) return null
      const stat = value['stat']
      const cmp = value['cmp']
      if (typeof stat !== 'string' || !STAT_SET.has(stat)) {
        ctx.issues.push(issue([...path, 'stat'], 'Unknown stat'))
        return null
      }
      if (typeof cmp !== 'string' || !COMPARISONS.has(cmp)) {
        ctx.issues.push(issue([...path, 'cmp'], 'Unknown comparison'))
        return null
      }
      const n = unit(value['value'], [...path, 'value'], ctx, false)
      if (n === null) return null
      return { op: 'compareStat', stat: stat as Stat, cmp: cmp as 'lt' | 'lte' | 'eq' | 'gte' | 'gt', value: n }
    }
    case 'not': {
      if (record(value, ['op', 'child'], path, ctx) === null) return null
      const child = parsePredicate(value['child'], [...path, 'child'], ctx, depth + 1)
      return child === null ? null : { op: 'not', child }
    }
    case 'all':
    case 'any': {
      if (record(value, ['op', 'children'], path, ctx) === null) return null
      const children = value['children']
      if (!Array.isArray(children) || children.length < 1 || children.length > AI_LIMITS.maxRuleChildren) {
        ctx.issues.push(issue([...path, 'children'], `Expected 1..${AI_LIMITS.maxRuleChildren} predicate children`))
        return null
      }
      const parsed: Predicate[] = []
      children.forEach((child, i) => {
        if (ctx.issues.length > 0) return
        const node = parsePredicate(child, [...path, 'children', i], ctx, depth + 1)
        if (node !== null) parsed.push(node)
      })
      return ctx.issues.length > 0 ? null : { op: value['op'] as 'all' | 'any', children: parsed }
    }
    default:
      ctx.issues.push(issue([...path, 'op'], `Unsupported predicate '${String(value['op'])}'`))
      return null
  }
}

export function parsePredicateRoot(value: unknown, path: readonly (string | number)[] = []): ValidationResult<Predicate> {
  const boundary = inspectJsonBoundary(value, AI_LIMITS.maxRuleBytes)
  if (boundary.length > 0) return { ok: false, issues: boundary }
  const encoded = canonicalJson(value)
  if (utf8Bytes(encoded) > AI_LIMITS.maxRuleBytes) {
    return { ok: false, issues: [issue(path, `Predicate exceeds ${AI_LIMITS.maxRuleBytes} UTF-8 bytes`)] }
  }
  const ctx: RuleContext = { issues: [], nodes: 0, references: 0 }
  const parsed = parsePredicate(value, path, ctx, 1)
  if (parsed === null || ctx.issues.length > 0) {
    return { ok: false, issues: ctx.issues.length > 0 ? ctx.issues : [issue(path, 'Invalid predicate')] }
  }
  return { ok: true, value: parsed }
}

export function parseEffect(value: unknown, path: readonly (string | number)[] = []): ValidationResult<Effect> {
  const boundary = inspectJsonBoundary(value, AI_LIMITS.maxRuleBytes)
  if (boundary.length > 0) return { ok: false, issues: boundary }
  if (!isPlainRecord(value) || typeof value['op'] !== 'string') {
    return { ok: false, issues: [issue(path, 'Expected an effect with an op field')] }
  }
  switch (value['op']) {
    case 'changeStat': {
      for (const key of Object.keys(value)) {
        if (key !== 'op' && key !== 'stat' && key !== 'delta') {
          return { ok: false, issues: [issue([...path, key], `Unexpected effect field '${key}'`)] }
        }
      }
      const stat = value['stat']
      if (typeof stat !== 'string' || !STAT_SET.has(stat)) {
        return { ok: false, issues: [issue([...path, 'stat'], 'Unknown stat')] }
      }
      const ctx: RuleContext = { issues: [], nodes: 0, references: 0 }
      const delta = unit(value['delta'], [...path, 'delta'], ctx, true)
      if (delta === null) return { ok: false, issues: ctx.issues }
      return { ok: true, value: { op: 'changeStat', stat: stat as Stat, delta } }
    }
    case 'setObjectActive': {
      for (const key of Object.keys(value)) {
        if (key !== 'op' && key !== 'objectId' && key !== 'value') {
          return { ok: false, issues: [issue([...path, key], `Unexpected effect field '${key}'`)] }
        }
      }
      const objectId = value['objectId']
      const active = value['value']
      if (typeof objectId !== 'string' || !PREDICATE_ID.test(objectId) || typeof active !== 'boolean') {
        return { ok: false, issues: [issue(path, 'Expected a lowercase content objectId and boolean value')] }
      }
      return { ok: true, value: { op: 'setObjectActive', objectId, value: active } }
    }
    default:
      return { ok: false, issues: [issue([...path, 'op'], `Unsupported effect '${String(value['op'])}'`)] }
  }
}

export function visitPredicate(
  node: Predicate,
  visit: (node: Predicate, path: readonly (string | number)[], depth: number) => void,
  path: readonly (string | number)[] = [],
  depth = 1,
): void {
  visit(node, path, depth)
  if (node.op === 'not') visitPredicate(node.child, visit, [...path, 'child'], depth + 1)
  if (node.op === 'all' || node.op === 'any') {
    node.children.forEach((child, i) => visitPredicate(child, visit, [...path, 'children', i], depth + 1))
  }
}
