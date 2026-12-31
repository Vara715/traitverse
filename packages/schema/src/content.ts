import { ObjectKindSchema } from './shared'
import { validateEnvironmentScenario } from './environment/index'
import { RunOptionsSchema } from './runOptions'
import { z } from 'zod'
import { bounded, deepFreeze, parseBoundary } from '@traitverse/schema/boundary'
import { EffectSchema, PredicateSchema, visitPredicate } from '@traitverse/schema/rules'
import { CONFIG_VERSION, ColorSchema, ContentIdSchema, ExtentSchema, LIMITS, NameSchema, PointSchema,
  SeedSchema, TickSchema, UnitSchema, integer, issue, uniqueIds } from '@traitverse/schema/shared'

import { traitDefinition } from './traits'
export { TraitDefinitionSchema, type TraitDefinition } from './traits'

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

export { ObjectKindSchema }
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
  runtime: RunOptionsSchema.optional(),
  environment: z.unknown().transform((input, ctx) => {
    const parsed = validateEnvironmentScenario(input)
    if (parsed.ok) return parsed.value
    for (const problem of parsed.issues) issue(ctx, [...problem.path], problem.message)
    return z.NEVER
  }).optional(),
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
  for (const key of Object.keys(config.runtime?.capabilitiesByCharacterId ?? {})) {
    reference(characters, key, ['runtime', 'capabilitiesByCharacterId', key])
  }
  const features = config.runtime?.v3
  const env = config.environment
  if (env) {
    const { scenario } = config
    if (!features?.experiments?.worldActions || env.id !== scenario.id || env.width !== scenario.width ||
        env.height !== scenario.height || env.tickLimit !== scenario.tickLimit ||
        env.starts.length !== characters.size || env.starts.some(start => !scenario.starts.some(s =>
          s.templateId === start.templateId && s.position.x === start.position.x && s.position.y === start.position.y)) ||
        env.actions.length !== actions.size || env.actions.some(a => !actions.has(a.id)) ||
        env.objects.some(o => !objects.has(o.id))) {
      issue(ctx, ['environment'], 'Expected world actions and a matching scenario, roster and action catalog')
    }
    if (env.objects.filter(o => !o.dynamic).length + env.retentionLimits.maxDynamicObjects > LIMITS.objects) {
      issue(ctx, ['environment'], 'Dynamic object budget exceeds frame capacity')
    }
  }
  if (features) {
    const root = ['runtime', 'v3']
    const world = features.uncertainty?.world
    if (world && world.mode !== 'disabled') {
      const path = [...root, 'uncertainty', 'world']
      world.eligibleObjectIds?.forEach((id, i) => reference(objects, id, [...path, 'eligibleObjectIds', i]))
      world.individualModifiers?.entries.forEach(({ agentId }, i) =>
        reference(characters, agentId.slice('agent:'.length), [...path, 'individualModifiers', 'entries', i, 'agentId']))
    }
    features.traits?.forEach((row, i) => reference(traits, row.traitId, [...root, 'traits', i, 'traitId']))
    features.worldActions?.forEach((row, i) => {
      const path = [...root, 'worldActions', i]
      reference(actions, row.actionId, [...path, 'actionId'])
      reference(objects, row.targetObjectId, [...path, 'targetObjectId'])
      if (!config.scenario.objects.find(o => o.id === row.targetObjectId)?.actionIds.includes(row.actionId)) {
        issue(ctx, path, 'Target must offer the declared action')
      }
    })
    const entrants = features.tournament?.previous?.entrants
    const path = [...root, 'tournament', 'previous', 'entrants']
    if (entrants && entrants.length !== characters.size) issue(ctx, path, 'Carryover must match the roster')
    entrants?.forEach((row, i) => {
      reference(characters, row.templateId, [...path, i, 'templateId'])
      row.traits.forEach((t, j) => reference(traits, t.traitId, [...path, i, 'traits', j, 'traitId']))
      row.learning.forEach((a, j) => reference(actions, a.actionId, [...path, i, 'learning', j, 'actionId']))
    })
  }
  const rules = config.runtime?.ruleset
  if (rules) {
    const end = rules.endConditions
    if (end.tickLimit !== config.scenario.tickLimit || (end.tickLimit === null && !end.allowManualStop)) {
      issue(ctx, ['runtime', 'ruleset', 'endConditions'], 'Match the scenario limit and allow manual stop on unlimited runs')
    }
    uniqueIds(rules.teams.map(t => t.id), ctx, ['runtime', 'ruleset', 'teams'], 'id')
    const members = rules.teams.flatMap(t => t.memberTemplateIds)
    uniqueIds(members, ctx, ['runtime', 'ruleset', 'teams'], 'member')
    for (const member of members) reference(characters, member, ['runtime', 'ruleset', 'teams'])
    uniqueIds(rules.objectives.map(o => o.id), ctx, ['runtime', 'ruleset', 'objectives'], 'id')
    for (const predicate of [rules.recoveryPolicy.recoverWhen, ...rules.objectives.flatMap(o =>
      [o.completeWhen, o.eliminationWhen, ...o.progressStages.map(stage => stage.when)])]) {
      if (predicate) visitPredicate(predicate, node => {
        if ('objectId' in node) reference(objects, node.objectId, ['runtime', 'ruleset'])
      })
    }
  }
  const extensions = config.runtime?.extensions
  if (extensions) {
    for (const item of extensions.timedObjects) {
      reference(objects, item.objectId, ['runtime', 'extensions', 'timedObjects'])
      if (item.actionId) reference(actions, item.actionId, ['runtime', 'extensions', 'timedObjects'])
    }
    for (const zone of extensions.zoneRules) {
      const path = ['runtime', 'extensions', 'zoneRules']
      if (zone.targetObjectId) reference(objects, zone.targetObjectId, path)
      visitPredicate(zone.when, node => { if ('objectId' in node) reference(objects, node.objectId, path) })
      for (const effect of zone.effects) if ('objectId' in effect) reference(objects, effect.objectId, path)
    }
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
