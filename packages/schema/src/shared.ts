import { z } from 'zod'

export const CONFIG_VERSION = 1
export const REPLAY_VERSION = 1
export const PROTOCOL_VERSION = 1
export const ENGINE_VERSION = '1.0.0'
export const TICKS_PER_SECOND = 30

export const LIMITS = Object.freeze({
  configBytes: 256 * 1024, replayBytes: 4 * 1024 * 1024, messageBytes: 5 * 1024 * 1024,
  jsonDepth: 40, jsonNodes: 250_000, jsonProperties: 64, jsonArrayItems: 8192,
  commands: 8192, checkpoints: 128, replayTicks: 108_000,
  agents: 10, objects: 256, actions: 64, traits: 64, objectives: 16,
  ruleBytes: 16 * 1024, ruleDepth: 8, ruleNodes: 64, ruleReferences: 16, ruleChildren: 8, effects: 16,
  observations: 64, frameEvents: 256,
  worldExtent: 16_384, tick: 2_147_483_647,
})

export const ObjectKindSchema = z.enum(['wall', 'gate', 'switch', 'resource', 'goal', 'checkpoint', 'rest', 'puzzle'])
export const ContentIdSchema = z.string().max(48).regex(/^[a-z][a-z0-9_-]*$/, 'Expected a lowercase content ID')
export const RunIdSchema = z.string().regex(/^run:[a-zA-Z0-9_-]{1,64}$/, 'Expected run:<id>')
  .transform(id => id as `run:${string}`)
export const AgentIdSchema = z.string().regex(/^agent:[a-z][a-z0-9_-]{0,47}$/, 'Expected agent:<template ID>')
  .transform(id => id as `agent:${string}`)
export const ObjectIdSchema = z.string().regex(/^object:[a-z][a-z0-9_-]{0,47}$/, 'Expected object:<content ID>')
  .transform(id => id as `object:${string}`)
export type RunId = z.infer<typeof RunIdSchema>
export type AgentId = z.infer<typeof AgentIdSchema>
export type ObjectId = z.infer<typeof ObjectIdSchema>
export const integer = (max: number) => z.number().int().min(0).max(max)
export const TickSchema = integer(LIMITS.tick)
export const SeedSchema = integer(0xffff_ffff)
export const UnitSchema = z.number().finite().min(0).max(1)
export const SignedSchema = z.number().finite().min(-1).max(1)
export const NameSchema = z.string().min(1).max(80)
export const ColorSchema = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Expected #RRGGBB')
export const ExtentSchema = z.number().finite().positive().max(LIMITS.worldExtent)
export const PointSchema = z.object({
  x: z.number().finite().min(0).max(LIMITS.worldExtent),
  y: z.number().finite().min(0).max(LIMITS.worldExtent),
}).strict()

export function issue(ctx: z.RefinementCtx, path: (number | string)[], message: string) {
  ctx.addIssue({ code: 'custom', path, message })
}

export function uniqueIds(ids: readonly string[], ctx: z.RefinementCtx, path: (number | string)[], field: string) {
  const seen = new Set<string>()
  ids.forEach((id, i) => {
    if (seen.has(id)) issue(ctx, [...path, i, field], `Duplicate ${field}: ${id}`)
    seen.add(id)
  })
}
