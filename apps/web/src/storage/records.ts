import { z } from 'zod'
import { validateReplayPayload } from '../sharing/envelope'
import {
  CharacterTemplateSchema,
  ConfigurationSchema,
  ContentIdSchema,
  LIMITS,
  RunIdSchema,
} from '@traitverse/schema/index'
import {
  NameSchema,
  SeedSchema,
  TickSchema,
} from '@traitverse/schema/shared'
import { issue } from '@traitverse/schema/shared'

export const RECORD_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/
export const RecordIdSchema = z.string().regex(RECORD_ID_PATTERN, 'Expected a record ID up to 128 characters')

export const SettingRecordSchema = z.object({
  key: z.string().min(1).max(128),
  value: z.unknown().refine(value => value !== undefined, 'Missing setting value'),
  updatedAt: z.number().int().nonnegative(),
}).strict()
export type SettingRecord = z.infer<typeof SettingRecordSchema>

export const TemplateRecordSchema = z.object({
  id: ContentIdSchema,
  template: CharacterTemplateSchema,
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
}).strict().superRefine((record, ctx) => {
  if (record.id !== record.template.id) {
    issue(ctx, ['id'], 'Record ID must match the template ID')
  }
})
export type TemplateRecord = z.infer<typeof TemplateRecordSchema>

export const ScenarioRecordSchema = z.object({
  id: RecordIdSchema,
  name: NameSchema,
  description: z.string().max(512).optional(),
  config: ConfigurationSchema,
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
}).strict()
export type ScenarioRecord = z.infer<typeof ScenarioRecordSchema>

export const ReplayMetadataSchema = z.object({
  id: RecordIdSchema,
  recordVersion: z.literal(1),
  name: NameSchema,
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  engineVersion: z.string().min(1).max(64).nullable(),
  replayVersion: z.number().int().nonnegative().nullable(),
  configVersion: z.number().int().nonnegative().nullable(),
  runId: RunIdSchema.nullable(),
  seed: SeedSchema.nullable(),
  scenarioName: NameSchema.nullable(),
  throughTick: TickSchema.nullable(),
  checkpointCount: z.number().int().nonnegative().max(LIMITS.checkpoints),
  byteSize: z.number().int().nonnegative().max(LIMITS.replayBytes + 16 * 1024),
  replay: z.unknown(),
}).strict()

// Stored byte counts are advisory. Historical builds sometimes counted UTF-16
// code units. Check the actual payload before trusting its metadata.
export const ReplayRecordSchema = ReplayMetadataSchema.superRefine((record, ctx) => {
  try {
    validateReplayPayload(record.replay)
  } catch (error) {
    issue(ctx, ['replay'], error instanceof Error ? error.message : 'Invalid replay payload')
  }
})
export type ReplayRecord = z.infer<typeof ReplayRecordSchema>

export const STORE_NAMES = ['settings', 'templates', 'scenarios', 'replays'] as const
export type StoreName = (typeof STORE_NAMES)[number]
export const LEGACY_PREFERENCES_STORE = 'preferences'
export const KEY_PATHS: Readonly<Record<StoreName, 'key' | 'id'>> = Object.freeze({
  settings: 'key',
  templates: 'id',
  scenarios: 'id',
  replays: 'id',
})
