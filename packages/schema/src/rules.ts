import { z } from 'zod'
import { bounded, deepFreeze } from '@traitverse/schema/boundary'
import { ContentIdSchema, LIMITS, SignedSchema, UnitSchema, issue } from '@traitverse/schema/shared'

export const StatSchema = z.enum(['energy', 'morale', 'focus', 'confidence'])
const Always = z.object({ op: z.literal('always') }).strict()
const At = z.object({ op: z.literal('atObject'), objectId: ContentIdSchema }).strict()
const State = z.object({ op: z.literal('objectActive'), objectId: ContentIdSchema, value: z.boolean() }).strict()
const Compare = z.object({
  op: z.literal('compareStat'), stat: StatSchema, cmp: z.enum(['lt', 'lte', 'eq', 'gte', 'gt']), value: UnitSchema,
}).strict()
type Leaf = z.infer<typeof Always> | z.infer<typeof At> | z.infer<typeof State> | z.infer<typeof Compare>
type Expression = Leaf | { op: 'not'; child: Expression } | { op: 'all' | 'any'; children: readonly Expression[] }

const expression: z.ZodType<Expression> = z.lazy(() => operations)
const children = z.array(expression).min(1).max(LIMITS.ruleChildren)
const operations = z.discriminatedUnion('op', [
  Always, At, State, Compare,
  z.object({ op: z.literal('not'), child: expression }).strict(),
  z.object({ op: z.literal('all'), children }).strict(),
  z.object({ op: z.literal('any'), children }).strict(),
])

export function visitPredicate(node: Expression, visit: (node: Expression, path: (string | number)[], depth: number) => void,
  path: (string | number)[] = [], depth = 1): void {
  visit(node, path, depth)
  if (node.op === 'not') visitPredicate(node.child, visit, [...path, 'child'], depth + 1)
  if (node.op === 'all' || node.op === 'any') {
    node.children.forEach((child, i) => visitPredicate(child, visit, [...path, 'children', i], depth + 1))
  }
}

export const PredicateSchema = bounded(expression, LIMITS.ruleBytes).superRefine((root, ctx) => {
  let nodes = 0
  let references = 0
  visitPredicate(root, (node, path, depth) => {
    if (depth === LIMITS.ruleDepth + 1) issue(ctx, path, 'Predicate exceeds the depth limit')
    if (++nodes === LIMITS.ruleNodes + 1) issue(ctx, path, 'Predicate exceeds the node limit')
    if ('objectId' in node && ++references === LIMITS.ruleReferences + 1) issue(ctx, path, 'Too many object references')
  })
}).transform(deepFreeze)
export type Predicate = z.infer<typeof PredicateSchema>

export const EffectSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('changeStat'), stat: StatSchema, delta: SignedSchema }).strict(),
  z.object({ op: z.literal('setObjectActive'), objectId: ContentIdSchema, value: z.boolean() }).strict(),
]).transform(deepFreeze)
export type Effect = z.infer<typeof EffectSchema>
