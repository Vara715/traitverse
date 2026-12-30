import { z } from 'zod'
import { bounded, parseBoundary } from '../boundary'
import { AgentIdSchema, SeedSchema } from '../shared'
import type { StreamName } from './keys'
import { STREAM_NAMES, V3_LIMITS, V3_VERSION } from './keys'

const state = z.object({
  version: z.literal(V3_VERSION), seed: SeedSchema, owner: AgentIdSchema,
  words: z.record(z.enum(STREAM_NAMES), SeedSchema)
    .refine((words): words is Record<StreamName, number> => STREAM_NAMES.every(key => Object.hasOwn(words, key)), 'Missing random stream'),
}).strict()
export type StreamState = z.infer<typeof state>
export const StreamStateSchema = bounded(state, V3_LIMITS.streamBytes)
export const parseStreamState = (input: unknown) => parseBoundary(state, input, V3_LIMITS.streamBytes)
