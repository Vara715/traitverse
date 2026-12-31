import { UncertaintySettingsSchema } from './world'
import { z } from 'zod'
import { bounded, deepFreeze, parseBoundary } from '../boundary'
import { ContentIdSchema as id, LIMITS, RunIdSchema, SignedSchema, TickSchema, UnitSchema,
  integer, issue, uniqueIds } from '../shared'
import { DISABLED_EXPERIMENTS, V3_LIMITS, V3_VERSION } from './keys'
import type { Experiment } from './keys'

const positive = TickSchema.min(1)
export const ExperimentTogglesSchema = z.object({
  uncertainty: z.boolean(), traits: z.boolean(), transientStates: z.boolean(), learning: z.boolean(),
  evolution: z.boolean(), socialKnowledge: z.boolean(), worldActions: z.boolean(),
  explanations: z.boolean(), tournament: z.boolean(),
}).strict().partial()

export function parseExperimentToggles(input: unknown) {
  return parseBoundary(ExperimentTogglesSchema, input, LIMITS.configBytes)
}

export const UncertaintySchema = z.object({
  perceptionNoise: UnitSchema, choiceNoise: UnitSchema, executionFailure: UnitSchema,
  environmentVariability: UnitSchema, world: UncertaintySettingsSchema.optional(),
}).strict()
export type Uncertainty = z.infer<typeof UncertaintySchema>

export const TransientStateSchema = z.object({
  energy: UnitSchema, morale: UnitSchema, focus: UnitSchema, frustration: UnitSchema,
  confidence: UnitSchema, commitment: UnitSchema,
}).strict()
export type TransientState = z.infer<typeof TransientStateSchema>
export const TraitValueSchema = z.object({ traitId: id, intensity: UnitSchema }).strict()
export const TraitValuesSchema = z.array(TraitValueSchema).max(LIMITS.traits)
  .superRefine((rows, ctx) => uniqueIds(rows.map(r => r.traitId), ctx, [], 'traitId'))
export const ActionKnowledgeSchema = z.array(z.object({
  actionId: id, value: SignedSchema, confidence: UnitSchema, samples: TickSchema,
}).strict()).max(LIMITS.actions).superRefine((rows, ctx) =>
  uniqueIds(rows.map(r => r.actionId), ctx, [], 'actionId'))

// Only these summaries can cross a match boundary. No runtime, RNG, memories or world objects.
const carryover = z.object({
  version: z.literal(V3_VERSION), tournamentId: id, sourceRunId: RunIdSchema,
  completedRound: integer(V3_LIMITS.rounds - 1).min(1),
  entrants: z.array(z.object({
    templateId: id, traits: TraitValuesSchema, learning: ActionKnowledgeSchema,
  }).strict()).min(2).max(LIMITS.agents),
}).strict().superRefine((value, ctx) =>
  uniqueIds(value.entrants.map(r => r.templateId), ctx, ['entrants'], 'templateId'))
export type TournamentCarryover = z.infer<typeof carryover>
export const TournamentCarryoverSchema = bounded(carryover, LIMITS.configBytes)
export const parseTournamentCarryover = (input: unknown) => parseBoundary(carryover, input, LIMITS.configBytes)

const tournament = z.object({
  id, round: integer(V3_LIMITS.rounds).min(1), carryTraits: z.boolean(), carryLearning: z.boolean(),
  previous: carryover.optional(),
}).strict().superRefine((value, ctx) => {
  const previous = value.previous
  if (!previous) {
    if (value.round > 1 && (value.carryTraits || value.carryLearning)) issue(ctx, ['previous'], 'Missing previous round')
    return
  }
  if (previous.tournamentId !== value.id || previous.completedRound + 1 !== value.round) {
    issue(ctx, ['previous'], 'Expected the preceding round of this tournament')
  }
  if (!value.carryTraits && !value.carryLearning) issue(ctx, ['previous'], 'Carryover disabled')
  previous.entrants.forEach((row, i) => {
    if (!value.carryTraits && row.traits.length) issue(ctx, ['previous', 'entrants', i, 'traits'], 'Trait carryover disabled')
    if (!value.carryLearning && row.learning.length) issue(ctx, ['previous', 'entrants', i, 'learning'], 'Learning carryover disabled')
  })
})

export const WorldActionSchema = z.object({
  actionId: id, targetObjectId: id, cooldownTicks: TickSchema, successProbability: UnitSchema,
}).strict()

const options = z.object({
  version: z.literal(V3_VERSION), experiments: ExperimentTogglesSchema.optional(),
  uncertainty: UncertaintySchema.optional(),
  traits: z.array(z.object({ traitId: id, weight: SignedSchema }).strict()).max(LIMITS.traits).optional(),
  transientStates: z.object({ recoveryTicks: positive, maxChange: UnitSchema }).strict().optional(),
  learning: z.object({ rate: UnitSchema, retention: UnitSchema,
    pacing: z.enum(['disabled', 'slow', 'standard', 'accelerated']).optional() }).strict().optional(),
  evolution: z.object({ minEvidence: integer(112).min(1), cooldownTicks: positive, maxDelta: UnitSchema }).strict().optional(),
  socialKnowledge: z.object({ ttlTicks: positive, maxHops: integer(8), trust: UnitSchema }).strict().optional(),
  worldActions: z.array(WorldActionSchema).max(LIMITS.actions).optional(),
  explanations: z.object({ history: integer(V3_LIMITS.history).min(1) }).strict().optional(),
  tournament: tournament.optional(),
}).strict().superRefine((value, ctx) => {
  uniqueIds((value.traits ?? []).map(row => row.traitId), ctx, ['traits'], 'traitId')
  uniqueIds((value.worldActions ?? []).map(row => row.actionId), ctx, ['worldActions'], 'actionId')
  if (value.experiments?.tournament && !value.tournament) issue(ctx, ['tournament'], 'Expected tournament settings')
  if (!value.experiments?.tournament && value.tournament?.previous) issue(ctx, ['tournament', 'previous'], 'Tournament disabled')
})
export type V3Options = z.infer<typeof options>
export const V3OptionsSchema: z.ZodType<V3Options, z.ZodTypeDef, unknown> = bounded(options, LIMITS.configBytes)

// Resolve into a detached runtime view. Never stamp migration defaults onto a V1 wire record.
export function resolveV3Options(input?: unknown) {
  const value = parseBoundary(options, input === undefined ? { version: V3_VERSION } : input, LIMITS.configBytes)
  const experiments: Record<Experiment, boolean> = { ...DISABLED_EXPERIMENTS }
  for (const key of Object.keys(experiments) as Experiment[]) experiments[key] = value.experiments?.[key] ?? false
  const uncertainty: Uncertainty = value.uncertainty ??
    { perceptionNoise: 0, choiceNoise: 0, executionFailure: 0, environmentVariability: 0 }
  return deepFreeze({
    version: value.version, experiments, enabled: Object.values(experiments).some(Boolean),
    uncertainty,
    traits: value.traits ?? [], transientStates: value.transientStates ?? { recoveryTicks: 48, maxChange: 0 },
    learning: value.learning ?? { rate: 0, retention: 1 },
    evolution: value.evolution ?? { minEvidence: 2, cooldownTicks: 30, maxDelta: 0 },
    socialKnowledge: value.socialKnowledge ?? { ttlTicks: 240, maxHops: 2, trust: 0.5 },
    worldActions: value.worldActions ?? [], explanations: value.explanations ?? { history: V3_LIMITS.defaultHistory },
    tournament: value.tournament ?? null,
  })
}
export type ResolvedV3Options = ReturnType<typeof resolveV3Options>
