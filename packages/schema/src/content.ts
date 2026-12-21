import { z } from 'zod'
import { bounded, deepFreeze, parseBoundary } from '@traitverse/schema/boundary'
import { EffectSchema, PredicateSchema, visitPredicate } from '@traitverse/schema/rules'
import { CONFIG_VERSION, ColorSchema, ContentIdSchema, ExtentSchema, LIMITS, NameSchema, PointSchema,
  SeedSchema, SignedSchema, TickSchema, UnitSchema, integer, issue, uniqueIds } from '@traitverse/schema/shared'

const dimension = z.enum(['persistence', 'adaptability', 'riskTolerance', 'creativity', 'planning', 'cooperation',
  'competitiveness', 'selfControl', 'curiosity', 'learningRate', 'emotionalStability', 'resourceEfficiency'])

// Compose the validating schemas so a catalog can report field and reference errors together.
// Freeze the parsed copy at each public entry point.
const traitDefinition = z.object({
  id: ContentIdSchema, name: NameSchema, description: z.string().max(512), color: ColorSchema,
  modifiers: z.array(z.object({ dimension, value: SignedSchema }).strict()).max(dimension.options.length),
}).strict().superRefine((trait, ctx) =>
  uniqueIds(trait.modifiers.map(m => m.dimension), ctx, ['modifiers'], 'dimension'))
export const TraitDefinitionSchema = traitDefinition.transform(deepFreeze)
export type TraitDefinition = z.infer<typeof TraitDefinitionSchema>

const characterTemplate = z.object({
  id: ContentIdSchema, name: NameSchema, color: ColorSchema,
  traits: z.array(z.object({ traitId: ContentIdSchema, intensity: UnitSchema }).strict()).min(1).max(LIMITS.traits),
}).strict().superRefine((agent, ctx) =>
  uniqueIds(agent.traits.map(t => t.traitId), ctx, ['traits'], 'traitId'))
export const CharacterTemplateSchema = characterTemplate.transform(deepFreeze)
export type CharacterTemplate = z.infer<typeof CharacterTemplateSchema>

const actionDefinition = z.object({
  id: ContentIdSchema, name: NameSchema, handler: z.enum(['move', 'interact', 'rest', 'wait']),
  precondition: PredicateSchema, effects: z.array(EffectSchema).max(LIMITS.effects),
  durationTicks: integer(3600).min(1), energyCost: UnitSchema, interruptible: z.boolean(),
}).strict()
export const ActionDefinitionSchema = actionDefinition.transform(deepFreeze)
export type ActionDefinition = z.infer<typeof ActionDefinitionSchema>

export const ObjectKindSchema = z.enum(['wall', 'gate', 'switch', 'resource', 'goal', 'checkpoint', 'rest', 'puzzle'])
const worldObject = z.object({
  id: ContentIdSchema, kind: ObjectKindSchema,
  position: PointSchema, width: ExtentSchema, height: ExtentSchema, active: z.boolean(),
  actionIds: z.array(ContentIdSchema).max(LIMITS.actions),
}).strict().superRefine((obj, ctx) => {
  if (new Set(obj.actionIds).size !== obj.actionIds.length) issue(ctx, ['actionIds'], 'Duplicate action reference')
})
export const WorldObjectSchema = worldObject.transform(deepFreeze)
export type WorldObject = z.infer<typeof WorldObjectSchema>

const objective = z.object({
  id: ContentIdSchema, name: NameSchema, completeWhen: PredicateSchema,
}).strict()
export const ObjectiveSchema = objective.transform(deepFreeze)
export type Objective = z.infer<typeof ObjectiveSchema>

const scenario = z.object({
  id: ContentIdSchema, name: NameSchema, width: ExtentSchema, height: ExtentSchema,
  tickLimit: TickSchema.min(1).nullable(),
  objects: z.array(worldObject).max(LIMITS.objects),
  starts: z.array(z.object({ templateId: ContentIdSchema, position: PointSchema }).strict()).min(2).max(LIMITS.agents),
  objectives: z.array(objective).min(1).max(LIMITS.objectives),
}).strict().superRefine((scenario, ctx) => {
  uniqueIds(scenario.objects.map(o => o.id), ctx, ['objects'], 'id')
  uniqueIds(scenario.starts.map(s => s.templateId), ctx, ['starts'], 'templateId')
  uniqueIds(scenario.objectives.map(o => o.id), ctx, ['objectives'], 'id')
  scenario.objects.forEach((obj, i) => {
    if (obj.position.x + obj.width > scenario.width || obj.position.y + obj.height > scenario.height) {
      issue(ctx, ['objects', i, 'position'], 'Object extends beyond the scenario')
    }
  })
  scenario.starts.forEach((s, i) => {
    if (s.position.x > scenario.width || s.position.y > scenario.height) issue(ctx, ['starts', i, 'position'], 'Start outside scenario')
  })
  const objects = new Set(scenario.objects.map(o => o.id))
  scenario.objectives.forEach((o, i) => visitPredicate(o.completeWhen, (node, path) => {
    if ('objectId' in node && !objects.has(node.objectId)) {
      issue(ctx, ['objectives', i, 'completeWhen', ...path, 'objectId'], `Unknown object: ${node.objectId}`)
    }
  }))
})
export const ScenarioSchema = scenario.transform(deepFreeze)
export type Scenario = z.infer<typeof ScenarioSchema>

const configuration = z.object({
  kind: z.literal('configuration'), configVersion: z.literal(CONFIG_VERSION), seed: SeedSchema, scenario,
  characters: z.array(characterTemplate).min(2).max(LIMITS.agents),
  traits: z.array(traitDefinition).min(1).max(LIMITS.traits),
  actions: z.array(actionDefinition).max(LIMITS.actions),
}).strict().superRefine((config, ctx) => {
  const catalog = (items: { id: string }[], name: string) => {
    const ids = items.map(item => item.id)
    uniqueIds(ids, ctx, [name], 'id')
    return new Set(ids)
  }
  const characters = catalog(config.characters, 'characters')
  const traits = catalog(config.traits, 'traits')
  const actions = catalog(config.actions, 'actions')
  const objects = new Set(config.scenario.objects.map(o => o.id))
  function reference(ids: Set<string>, id: string, path: (string | number)[]) {
    if (!ids.has(id)) issue(ctx, path, `Unknown reference: ${id}`)
  }
  config.characters.forEach((c, i) => c.traits.forEach((t, j) => reference(traits, t.traitId, ['characters', i, 'traits', j, 'traitId'])))
  if (config.scenario.starts.length !== config.characters.length) issue(ctx, ['scenario', 'starts'], 'Expected one start per character')
  config.scenario.starts.forEach((s, i) => reference(characters, s.templateId, ['scenario', 'starts', i, 'templateId']))
  config.scenario.objects.forEach((o, i) => o.actionIds.forEach((id, j) => reference(actions, id, ['scenario', 'objects', i, 'actionIds', j])))
  config.actions.forEach((action, i) => {
    visitPredicate(action.precondition, (node, path) => {
      if ('objectId' in node) reference(objects, node.objectId, ['actions', i, 'precondition', ...path, 'objectId'])
    })
    action.effects.forEach((effect, j) => {
      if ('objectId' in effect) reference(objects, effect.objectId, ['actions', i, 'effects', j, 'objectId'])
    })
  })
})
const immutableConfiguration = configuration.transform(deepFreeze)
export type Configuration = z.infer<typeof immutableConfiguration>
export const ConfigurationSchema: z.ZodType<Configuration, z.ZodTypeDef, unknown> = bounded(immutableConfiguration, LIMITS.configBytes)
export const parseConfiguration = (input: unknown): Configuration => parseBoundary(immutableConfiguration, input, LIMITS.configBytes)
