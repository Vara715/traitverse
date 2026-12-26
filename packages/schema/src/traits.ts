import { z } from 'zod'
import { deepFreeze } from './boundary'
import { ColorSchema, ContentIdSchema, NameSchema, SignedSchema, uniqueIds } from './shared'

const dimension = z.enum(['persistence', 'adaptability', 'riskTolerance', 'creativity', 'planning', 'cooperation',
  'competitiveness', 'selfControl', 'curiosity', 'learningRate', 'emotionalStability', 'resourceEfficiency'])

// Compose the validating schemas so a catalog can report field and reference errors together.
// Freeze the parsed copy at each public entry point.
export const traitDefinition = z.object({
  id: ContentIdSchema, name: NameSchema, description: z.string().max(512), color: ColorSchema,
  modifiers: z.array(z.object({ dimension, value: SignedSchema }).strict()).max(dimension.options.length),
}).strict().superRefine((trait, ctx) =>
  uniqueIds(trait.modifiers.map(m => m.dimension), ctx, ['modifiers'], 'dimension'))
export const TraitDefinitionSchema = traitDefinition.transform(deepFreeze)
export type TraitDefinition = z.infer<typeof TraitDefinitionSchema>

