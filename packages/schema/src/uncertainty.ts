import { z } from 'zod'
import { deepFreeze, parseBoundary } from './boundary'
import type { Immutable } from './boundary'
import { SimulationSaveSchema } from './replay'
import { AgentIdSchema, ContentIdSchema, LIMITS, UnitSchema, integer, uniqueIds } from './shared'

// This is a companion to the strict V3 options, never an extra field in a V1 configuration.
const probabilities = z.object({
  temporaryRoute: UnitSchema, resourceChange: UnitSchema, obstacleVariation: UnitSchema,
  discovery: UnitSchema, interactionOpportunity: UnitSchema, minorSetback: UnitSchema,
}).strict()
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
const settings = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('disabled') }).strict(),
  z.object({ mode: z.enum(['low', 'moderate', 'high']), ...eligibility }).strict(),
  z.object({
    mode: z.literal('custom'), ...eligibility, probabilities,
    severity: UnitSchema, durationTicks: integer(1800).min(1), cooldownTicks: integer(3600),
  }).strict(),
])
export type UncertaintySettings = z.infer<typeof settings>
export function parseUncertaintySettings(input: unknown): Immutable<UncertaintySettings> {
  return deepFreeze(parseBoundary(settings, input, LIMITS.configBytes))
}

// A vanilla engine cannot reconstruct these checkpoints without the versioned settings.
const record = z.object({
  kind: z.literal('uncertaintyRun'), version: z.literal(1), settings,
  simulation: SimulationSaveSchema, lifecycleChecksum: z.string().regex(/^[0-9a-f]{8}$/),
}).strict()
export type UncertaintyRecord = z.infer<typeof record>
export function parseUncertaintyRecord(input: unknown): UncertaintyRecord {
  return parseBoundary(record, input, LIMITS.replayBytes)
}
