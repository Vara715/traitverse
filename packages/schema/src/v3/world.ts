import { z } from 'zod'
import { deepFreeze, parseBoundary } from '../boundary'
import type { Immutable } from '../boundary'
import { AgentIdSchema, ContentIdSchema, LIMITS, UnitSchema, integer, uniqueIds } from '../shared'

const probabilities = z.object({
  temporaryRoute: UnitSchema, resourceChange: UnitSchema, obstacleVariation: UnitSchema,
  discovery: UnitSchema, interactionOpportunity: UnitSchema, minorSetback: UnitSchema,
}).strict()
export const UncertaintyKindSchema = probabilities.keyof()
export type UncertaintyKind = keyof z.infer<typeof probabilities>

const eligibility = {
  eligibleObjectIds: z.array(ContentIdSchema).max(LIMITS.objects).superRefine((ids, ctx) => {
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', message: 'Duplicate object ID' })
  }).optional(),
  individualModifiers: z.object({
    enabled: z.boolean(),
    entries: z.array(z.object({
      agentId: AgentIdSchema, adjustment: z.number().finite().min(-0.5).max(0.5),
    }).strict()).max(LIMITS.agents).superRefine((rows, ctx) =>
      uniqueIds(rows.map(row => row.agentId), ctx, [], 'agentId')),
  }).strict().optional(),
}
export const UncertaintySettingsSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('disabled') }).strict(),
  z.object({ mode: z.enum(['low', 'moderate', 'high']), ...eligibility }).strict(),
  z.object({
    mode: z.literal('custom'), ...eligibility, probabilities,
    severity: UnitSchema, durationTicks: integer(1800).min(1), cooldownTicks: integer(3600),
  }).strict(),
])
export type UncertaintySettings = z.infer<typeof UncertaintySettingsSchema>
export function parseUncertaintySettings(input: unknown): Immutable<UncertaintySettings> {
  return deepFreeze(parseBoundary(UncertaintySettingsSchema, input, LIMITS.configBytes))
}
