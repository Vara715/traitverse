import { z } from 'zod'
import { StreamStateSchema } from './v3/streams'
import { V3_LIMITS, V3_VERSION } from './v3/keys'
import { bounded, parseBoundary } from '@traitverse/schema/boundary'
import type { Configuration } from './content'
import { ConfigurationSchema } from '@traitverse/schema/content'
import { CommandEnvelopeSchema, SnapshotSchema } from '@traitverse/schema/runtime'
import { ENGINE_VERSION, LIMITS, REPLAY_VERSION, RunIdSchema, TickSchema, issue } from '@traitverse/schema/shared'

export const ENVIRONMENT_ENGINE_VERSION = '1.2.0'
export const INTELLIGENCE_ENGINE_VERSION = '1.1.0'

export function engineVersionFor(config: Configuration) {
  const flags = config.runtime?.v3?.experiments
  if (config.environment || flags?.socialKnowledge || (flags?.worldActions && config.runtime?.v3?.worldActions?.length)) {
    return ENVIRONMENT_ENGINE_VERSION
  }
  return flags?.uncertainty || flags?.traits || flags?.transientStates || flags?.learning
    ? INTELLIGENCE_ENGINE_VERSION : ENGINE_VERSION
}

const checkpoint = z.object({
  snapshot: SnapshotSchema, checksum: z.string().regex(/^[0-9a-f]{8}$/, 'Expected eight lowercase hex digits'),
}).strict()

const replayFields = z.object({
  kind: z.literal('replay'), replayVersion: z.literal(REPLAY_VERSION), engineVersion: z.enum([ENGINE_VERSION, INTELLIGENCE_ENGINE_VERSION, ENVIRONMENT_ENGINE_VERSION]),
  runId: RunIdSchema, throughTick: TickSchema.max(LIMITS.replayTicks), initialConfig: ConfigurationSchema,
  commands: z.array(CommandEnvelopeSchema).max(LIMITS.commands),
  checkpoints: z.array(checkpoint).max(LIMITS.checkpoints),
}).strict()

function validateReplay(record: z.infer<typeof replayFields>, ctx: z.RefinementCtx) {
  if (record.engineVersion !== engineVersionFor(record.initialConfig)) {
    issue(ctx, ['engineVersion'], 'Engine does not match the configured simulation')
  }
  const { scenario } = record.initialConfig
  if (scenario.tickLimit !== null && record.throughTick > scenario.tickLimit) issue(ctx, ['throughTick'], 'Recording exceeds tick limit')
  let lastTick = 0
  let lastSequence = 0
  const objects = new Set(scenario.objects.map(o => o.id))
  const actions = new Set(record.initialConfig.actions.map(a => a.id))
  record.commands.forEach((envelope, i) => {
    const path = ['commands', i]
    if (envelope.runId !== record.runId) issue(ctx, [...path, 'runId'], 'Command belongs to a different run')
    if (envelope.tick < lastTick || envelope.tick > record.throughTick) issue(ctx, [...path, 'tick'], 'Expected an ordered tick within the recording')
    if (envelope.sequence <= lastSequence) issue(ctx, [...path, 'sequence'], 'Sequence must strictly increase')
    lastTick = envelope.tick
    lastSequence = envelope.sequence
    const command = envelope.command
    if (command.type === 'addObject') {
      const object = command.object
      if (objects.has(object.id) || objects.size >= LIMITS.objects) issue(ctx, [...path, 'command', 'object', 'id'], 'Duplicate object or full world')
      if (object.position.x + object.width > scenario.width || object.position.y + object.height > scenario.height) {
        issue(ctx, [...path, 'command', 'object', 'position'], 'Object extends beyond the scenario')
      }
      object.actionIds.forEach((id, j) => {
        if (!actions.has(id)) issue(ctx, [...path, 'command', 'object', 'actionIds', j], `Unknown action: ${id}`)
      })
      objects.add(object.id)
    }
    if (command.type === 'removeObject' && !objects.delete(command.objectId.slice('object:'.length))) {
      issue(ctx, [...path, 'command', 'objectId'], 'Unknown object in recording')
    }
    if (command.type === 'stop' && (envelope.tick !== record.throughTick || i !== record.commands.length - 1)) {
      issue(ctx, path, 'Stop must be the last command at the final tick')
    }
  })
  const agents = new Set(record.initialConfig.characters.map(c => 'agent:' + c.id))
  const v3 = record.initialConfig.runtime?.v3
  const extended = Object.values(v3?.experiments ?? {}).some(Boolean)
  if (v3?.tournament?.previous?.sourceRunId === record.runId) issue(ctx, ['runId'], 'Cannot carry over from the same run')
  let previous = -1
  record.checkpoints.forEach(({ snapshot }, i) => {
    const path = ['checkpoints', i, 'snapshot']
    if (snapshot.runId !== record.runId) issue(ctx, [...path, 'runId'], 'Checkpoint belongs to a different run')
    if (snapshot.tick <= previous || snapshot.tick > record.throughTick) issue(ctx, [...path, 'tick'], 'Expected increasing checkpoint ticks within the recording')
    if (snapshot.status === 'ended' && snapshot.tick !== record.throughTick) issue(ctx, [...path, 'status'], 'Ended snapshot precedes final tick')
    if (snapshot.agents.length !== agents.size || snapshot.agents.some(a => !agents.has(a.id))) issue(ctx, [...path, 'agents'], 'Checkpoint lineup differs from initial configuration')
    if (Boolean(snapshot.v3?.environment) !== Boolean(record.initialConfig.environment)) {
      issue(ctx, [...path, 'v3', 'environment'], 'Environment checkpoint does not match configuration')
    }
    if (Boolean(snapshot.v3) !== extended) issue(ctx, [...path, 'v3'], 'Feature version does not match configuration')
    if (snapshot.v3 && snapshot.v3.history.length > (v3?.explanations?.history ?? V3_LIMITS.defaultHistory)) {
      issue(ctx, [...path, 'v3', 'history'], 'Configured history limit exceeded')
    }
    previous = snapshot.tick
  })
}
const replay = replayFields.superRefine(validateReplay)
export type Replay = z.infer<typeof replay>
export const ReplaySchema: z.ZodType<Replay, z.ZodTypeDef, unknown> = bounded(replay, LIMITS.replayBytes)
export const parseReplay = (input: unknown): Replay => parseBoundary(replay, input, LIMITS.replayBytes)

// A legacy save is a replay with an optional next-tick queue. Extended saves add
// a versioned continuation witness. Neither field belongs in a shared replay.
const continuation = z.object({
  pending: z.array(CommandEnvelopeSchema).max(LIMITS.commands),
  commandSequence: TickSchema, eventSequence: TickSchema,
}).strict()
const save = replayFields.extend({
  continuation: continuation.optional(),
  saveVersion: z.literal(V3_VERSION).optional(),
  streams: z.array(StreamStateSchema).max(LIMITS.agents).optional(),
}).superRefine((record, ctx) => {
  validateReplay(record, ctx)
  const { streams, saveVersion, initialConfig, continuation: next } = record
  if ((saveVersion === undefined) !== (streams === undefined)) issue(ctx, ['streams'], 'Incomplete versioned save')
  if (streams) {
    const owners = initialConfig.characters.map(c => 'agent:' + c.id).sort()
    if (!Object.values(initialConfig.runtime?.v3?.experiments ?? {}).some(Boolean) ||
        streams.length !== owners.length || streams.some((s, i) => s.owner !== owners[i] || s.seed !== initialConfig.seed)) {
      issue(ctx, ['streams'], 'Expected one ordered stream bank per agent with the run seed')
    }
  }
  if (!next) return
  let sequence = record.commands.at(-1)?.sequence ?? 0
  next.pending.forEach((command, i) => {
    if (command.runId !== record.runId || command.tick !== record.throughTick + 1 || command.sequence <= sequence) {
      issue(ctx, ['continuation', 'pending', i], 'Expected ordered commands for the next tick of this run')
    }
    sequence = command.sequence
  })
  if (next.commandSequence < sequence || (next.pending.length && next.commandSequence !== sequence)) {
    issue(ctx, ['continuation', 'commandSequence'], 'Invalid command sequence')
  }
})
export type SimulationSave = z.infer<typeof save>
export const SimulationSaveSchema: z.ZodType<SimulationSave, z.ZodTypeDef, unknown> = bounded(save, LIMITS.replayBytes)
export const parseSimulationSave = (input: unknown): SimulationSave => parseBoundary(save, input, LIMITS.replayBytes)
