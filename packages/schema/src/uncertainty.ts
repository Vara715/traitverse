import { z } from 'zod'
import { parseBoundary } from './boundary'
import { SimulationSaveSchema } from './replay'
import { LIMITS } from './shared'
import { UncertaintySettingsSchema as settings } from './v3/world'
export * from './v3/world'

const record = z.object({
  kind: z.literal('uncertaintyRun'), version: z.literal(1), settings,
  simulation: SimulationSaveSchema, lifecycleChecksum: z.string().regex(/^[0-9a-f]{8}$/),
}).strict()
export type UncertaintyRecord = z.infer<typeof record>
export function parseUncertaintyRecord(input: unknown): UncertaintyRecord {
  return parseBoundary(record, input, LIMITS.replayBytes)
}
