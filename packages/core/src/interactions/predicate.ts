import { PredicateSchema } from '@traitverse/schema/rules'
import { LIMITS } from '@traitverse/schema/shared'
import { overlapsObject } from './geometry'
import type {
  ActorStats,
  ComparisonOp,
  EvaluationUsage,
  EvaluationWorkBudget,
  PredicateContext,
  PredicateError,
  PredicateEvaluationOptions,
  PredicateEvaluationResult,
  StatName,
  WorldObjectState,
} from './types'

export const DEFAULT_EVALUATION_BUDGET: EvaluationWorkBudget = Object.freeze({
  maxDepth: LIMITS.ruleDepth,
  maxNodes: LIMITS.ruleNodes,
  maxReferences: LIMITS.ruleReferences,
  maxChildren: LIMITS.ruleChildren,
  maxEffects: LIMITS.effects,
  maxRuleBytes: LIMITS.ruleBytes,
  maxRules: LIMITS.actions,
})

const RESERVED_KEYS = new Set(['__proto__', 'prototype', 'constructor'])

export function resolveBudget(overrides?: Partial<EvaluationWorkBudget>): EvaluationWorkBudget {
  if (!overrides) return DEFAULT_EVALUATION_BUDGET
  return {
    maxDepth: boundedPositiveInt(overrides.maxDepth, DEFAULT_EVALUATION_BUDGET.maxDepth, LIMITS.ruleDepth),
    maxNodes: boundedPositiveInt(overrides.maxNodes, DEFAULT_EVALUATION_BUDGET.maxNodes, LIMITS.ruleNodes),
    maxReferences: boundedPositiveInt(overrides.maxReferences, DEFAULT_EVALUATION_BUDGET.maxReferences, LIMITS.ruleReferences),
    maxChildren: boundedPositiveInt(overrides.maxChildren, DEFAULT_EVALUATION_BUDGET.maxChildren, LIMITS.ruleChildren),
    maxEffects: boundedPositiveInt(overrides.maxEffects, DEFAULT_EVALUATION_BUDGET.maxEffects, LIMITS.effects),
    maxRuleBytes: boundedPositiveInt(overrides.maxRuleBytes, DEFAULT_EVALUATION_BUDGET.maxRuleBytes, LIMITS.ruleBytes),
    maxRules: boundedPositiveInt(overrides.maxRules, DEFAULT_EVALUATION_BUDGET.maxRules, 256),
  }
}

function boundedPositiveInt(value: number | undefined, fallback: number, ceiling: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) return fallback
  return value < ceiling ? value : ceiling
}

export function indexObjectsByContentId(objects: readonly WorldObjectState[]): Map<string, WorldObjectState> {
  const map = new Map<string, WorldObjectState>()
  for (const obj of objects) {
    map.set(obj.contentId, obj)
  }
  return map
}

function readStat(stats: ActorStats, name: string): number | null {
  switch (name) {
    case 'energy':
      return stats.energy
    case 'morale':
      return stats.morale
    case 'focus':
      return stats.focus
    case 'confidence':
      return stats.confidence
    default:
      return null
  }
}

function isStatName(value: unknown): value is StatName {
  return value === 'energy' || value === 'morale' || value === 'focus' || value === 'confidence'
}

function isComparisonOp(value: unknown): value is ComparisonOp {
  return value === 'lt' || value === 'lte' || value === 'eq' || value === 'gte' || value === 'gt'
}

function compareNumbers(actual: number, cmp: ComparisonOp, target: number): boolean {
  switch (cmp) {
    case 'lt':
      return actual < target
    case 'lte':
      return actual <= target
    case 'eq':
      return actual === target
    case 'gte':
      return actual >= target
    case 'gt':
      return actual > target
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function hasOnlySafeDataKeys(record: Record<string, unknown>, allowedKeys: ReadonlySet<string>): { ok: true } | { ok: false; key: string; reason: string } {
  const keys = Reflect.ownKeys(record)
  for (const key of keys) {
    if (typeof key !== 'string') {
      return { ok: false, key: '<symbol>', reason: 'Symbol keys are not permitted in declarative rules' }
    }
    if (RESERVED_KEYS.has(key)) {
      return { ok: false, key, reason: `Reserved property '${key}' is forbidden` }
    }
    if (!allowedKeys.has(key)) {
      return { ok: false, key, reason: `Unexpected property '${key}' in declarative rule` }
    }
    const descriptor = Object.getOwnPropertyDescriptor(record, key)
    if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) {
      return { ok: false, key, reason: `Property '${key}' must be an enumerable data property` }
    }
  }
  return { ok: true }
}

function readDataProp(record: Record<string, unknown>, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(record, key)
  if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) return undefined
  return descriptor.value
}

function fail(
  code: PredicateError['code'],
  path: readonly (string | number)[],
  message: string,
  usage: EvaluationUsage,
): PredicateEvaluationResult {
  return {
    ok: false,
    value: false,
    usage,
    error: { code, path, message },
  }
}

const ALWAYS_KEYS = new Set(['op'])
const AT_KEYS = new Set(['op', 'objectId'])
const STATE_KEYS = new Set(['op', 'objectId', 'value'])
const COMPARE_KEYS = new Set(['op', 'stat', 'cmp', 'value'])
const NOT_KEYS = new Set(['op', 'child'])
const GROUP_KEYS = new Set(['op', 'children'])

type StackFrame =
  | { readonly phase: 'enter'; readonly node: unknown; readonly depth: number; readonly path: readonly (string | number)[] }
  | { readonly phase: 'finishNot'; readonly path: readonly (string | number)[] }
  | {
      readonly phase: 'stepGroup'
      readonly op: 'all' | 'any'
      readonly children: readonly unknown[]
      readonly nextIndex: number
      readonly accumulator: boolean
      readonly depth: number
      readonly path: readonly (string | number)[]
    }

function isPlainDenseArray(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false
  if (Object.getPrototypeOf(value) !== Array.prototype) return false
  const keys = Reflect.ownKeys(value)
  if (keys.length !== value.length + 1) return false
  for (let i = 0; i < value.length; i += 1) {
    const desc = Object.getOwnPropertyDescriptor(value, String(i))
    if (!desc || !desc.enumerable || !('value' in desc)) return false
  }
  return true
}

/**
 * Compile and validate an untrusted predicate through @traitverse/schema's bounded PredicateSchema.
 * Guarantees no scripts, unknown ops, reserved keys, or oversized trees enter runtime evaluation.
 */
export function validateDeclarativePredicate(input: unknown):
  | { readonly ok: true; readonly predicate: ReturnType<typeof PredicateSchema.parse> }
  | { readonly ok: false; readonly errors: readonly { readonly path: readonly (string | number)[]; readonly message: string }[] } {
  const parsed = PredicateSchema.safeParse(input)
  if (!parsed.success) {
    return {
      ok: false,
      errors: parsed.error.issues.map(issue => ({
        path: issue.path,
        message: issue.message,
      })),
    }
  }
  return { ok: true, predicate: parsed.data }
}

/**
 * Pure, iterative, bounded, zero-script predicate evaluator.
 * - Uses an explicit stack (no unbounded recursion).
 * - Enforces depth, node, reference, and children budgets at runtime even if called with raw input.
 * - Never triggers property getters, toJSON, eval, Function, or dynamic code.
 * - Uses Map/Set lookups to prevent prototype pollution.
 * - Missing objects or unknown observations evaluate their leaf to false.
 */
export function evaluatePredicate(
  predicate: unknown,
  context: PredicateContext,
  options?: PredicateEvaluationOptions,
): PredicateEvaluationResult {
  const budget = resolveBudget(options?.budget)
  const shortCircuit = options?.shortCircuit !== false

  let nodes = 0
  let references = 0
  let maxDepthSeen = 0
  const stack: StackFrame[] = [{ phase: 'enter', node: predicate, depth: 1, path: [] }]
  const values: boolean[] = []

  const usage = (): EvaluationUsage => ({ depth: maxDepthSeen, nodes, references })

  while (stack.length > 0) {
    const frame = stack.pop()
    if (!frame) break

    if (frame.phase === 'finishNot') {
      const childValue = values.pop()
      if (childValue === undefined) {
        return fail('invalidOperand', frame.path, 'Missing operand for not', usage())
      }
      values.push(!childValue)
      continue
    }

    if (frame.phase === 'stepGroup') {
      const childValue = values.pop()
      if (childValue === undefined) {
        return fail('invalidOperand', frame.path, `Missing child result for ${frame.op}`, usage())
      }
      const nextAcc = frame.op === 'all' ? frame.accumulator && childValue : frame.accumulator || childValue
      const canStop = shortCircuit && ((frame.op === 'all' && !nextAcc) || (frame.op === 'any' && nextAcc))
      if (canStop || frame.nextIndex >= frame.children.length) {
        values.push(nextAcc)
      } else {
        stack.push({
          phase: 'stepGroup',
          op: frame.op,
          children: frame.children,
          nextIndex: frame.nextIndex + 1,
          accumulator: nextAcc,
          depth: frame.depth,
          path: frame.path,
        })
        const nextChild = Object.getOwnPropertyDescriptor(frame.children, String(frame.nextIndex))?.value
        stack.push({
          phase: 'enter',
          node: nextChild,
          depth: frame.depth + 1,
          path: [...frame.path, 'children', frame.nextIndex],
        })
      }
      continue
    }

    // phase === 'enter'
    if (frame.depth > maxDepthSeen) maxDepthSeen = frame.depth
    if (frame.depth > budget.maxDepth) {
      return fail('depthLimit', frame.path, `Predicate exceeds maximum depth ${budget.maxDepth}`, usage())
    }
    nodes += 1
    if (nodes > budget.maxNodes) {
      return fail('nodeLimit', frame.path, `Predicate exceeds maximum node count ${budget.maxNodes}`, usage())
    }
    if (!isPlainRecord(frame.node)) {
      return fail('unsafeObject', frame.path, 'Predicate node must be a plain object', usage())
    }

    const op = readDataProp(frame.node, 'op')
    if (typeof op !== 'string') {
      return fail('unknownOp', [...frame.path, 'op'], 'Predicate op must be a string', usage())
    }

    switch (op) {
      case 'always': {
        const keyCheck = hasOnlySafeDataKeys(frame.node, ALWAYS_KEYS)
        if (!keyCheck.ok) return fail('unsafeObject', [...frame.path, keyCheck.key], keyCheck.reason, usage())
        values.push(true)
        break
      }

      case 'atObject': {
        const keyCheck = hasOnlySafeDataKeys(frame.node, AT_KEYS)
        if (!keyCheck.ok) return fail('unsafeObject', [...frame.path, keyCheck.key], keyCheck.reason, usage())
        const objectId = readDataProp(frame.node, 'objectId')
        if (typeof objectId !== 'string' || objectId.length === 0 || objectId.length > 48) {
          return fail('invalidOperand', [...frame.path, 'objectId'], 'Expected a valid objectId string', usage())
        }
        references += 1
        if (references > budget.maxReferences) {
          return fail('referenceLimit', [...frame.path, 'objectId'], `Predicate exceeds maximum references ${budget.maxReferences}`, usage())
        }
        if (context.mode === 'observed') {
          const observed = context.observed
          if (!observed || !observed.objectIds.has(objectId)) {
            values.push(false)
          } else {
            values.push(observed.overlappingObjectIds.has(objectId))
          }
        } else {
          const target = context.objectsByContentId.get(objectId)
          values.push(target ? overlapsObject(context.actor.position, context.actor.radius, target) : false)
        }
        break
      }

      case 'objectActive': {
        const keyCheck = hasOnlySafeDataKeys(frame.node, STATE_KEYS)
        if (!keyCheck.ok) return fail('unsafeObject', [...frame.path, keyCheck.key], keyCheck.reason, usage())
        const objectId = readDataProp(frame.node, 'objectId')
        const expected = readDataProp(frame.node, 'value')
        if (typeof objectId !== 'string' || objectId.length === 0 || objectId.length > 48) {
          return fail('invalidOperand', [...frame.path, 'objectId'], 'Expected a valid objectId string', usage())
        }
        if (typeof expected !== 'boolean') {
          return fail('invalidOperand', [...frame.path, 'value'], 'Expected a boolean value', usage())
        }
        references += 1
        if (references > budget.maxReferences) {
          return fail('referenceLimit', [...frame.path, 'objectId'], `Predicate exceeds maximum references ${budget.maxReferences}`, usage())
        }
        if (context.mode === 'observed') {
          const observed = context.observed
          if (!observed || !observed.objectIds.has(objectId) || !observed.objectActive.has(objectId)) {
            values.push(false)
          } else {
            values.push(observed.objectActive.get(objectId) === expected)
          }
        } else {
          const target = context.objectsByContentId.get(objectId)
          values.push(target ? target.active === expected : false)
        }
        break
      }

      case 'compareStat': {
        const keyCheck = hasOnlySafeDataKeys(frame.node, COMPARE_KEYS)
        if (!keyCheck.ok) return fail('unsafeObject', [...frame.path, keyCheck.key], keyCheck.reason, usage())
        const stat = readDataProp(frame.node, 'stat')
        const cmp = readDataProp(frame.node, 'cmp')
        const target = readDataProp(frame.node, 'value')
        if (!isStatName(stat)) {
          return fail('invalidOperand', [...frame.path, 'stat'], 'Unknown stat operand', usage())
        }
        if (!isComparisonOp(cmp)) {
          return fail('invalidOperand', [...frame.path, 'cmp'], 'Unknown comparison operator', usage())
        }
        if (typeof target !== 'number' || !Number.isFinite(target) || target < 0 || target > 1) {
          return fail('invalidOperand', [...frame.path, 'value'], 'Stat threshold must be a finite number in [0, 1]', usage())
        }
        const actual = readStat(context.actor.stats, stat)
        values.push(actual !== null && Number.isFinite(actual) ? compareNumbers(actual, cmp, target) : false)
        break
      }

      case 'not': {
        const keyCheck = hasOnlySafeDataKeys(frame.node, NOT_KEYS)
        if (!keyCheck.ok) return fail('unsafeObject', [...frame.path, keyCheck.key], keyCheck.reason, usage())
        const child = readDataProp(frame.node, 'child')
        stack.push({ phase: 'finishNot', path: frame.path })
        stack.push({ phase: 'enter', node: child, depth: frame.depth + 1, path: [...frame.path, 'child'] })
        break
      }

      case 'all':
      case 'any': {
        const keyCheck = hasOnlySafeDataKeys(frame.node, GROUP_KEYS)
        if (!keyCheck.ok) return fail('unsafeObject', [...frame.path, keyCheck.key], keyCheck.reason, usage())
        const children = readDataProp(frame.node, 'children')
        if (!isPlainDenseArray(children)) {
          return fail('invalidOperand', [...frame.path, 'children'], `Expected a dense array of children for ${op}`, usage())
        }
        if (children.length < 1 || children.length > budget.maxChildren) {
          return fail(
            'childrenLimit',
            [...frame.path, 'children'],
            `Group '${op}' must have between 1 and ${budget.maxChildren} children`,
            usage(),
          )
        }
        stack.push({
          phase: 'stepGroup',
          op,
          children,
          nextIndex: 1,
          accumulator: op === 'all',
          depth: frame.depth,
          path: frame.path,
        })
        const firstChild = Object.getOwnPropertyDescriptor(children, '0')?.value
        stack.push({
          phase: 'enter',
          node: firstChild,
          depth: frame.depth + 1,
          path: [...frame.path, 'children', 0],
        })
        break
      }

      default:
        return fail('unknownOp', [...frame.path, 'op'], `Unsupported predicate op '${op}'`, usage())
    }
  }

  const finalValue = values.pop()
  if (finalValue === undefined || values.length > 0) {
    return fail('invalidOperand', [], 'Malformed predicate evaluation stack', usage())
  }
  return { ok: true, value: finalValue, usage: usage(), error: null }
}
