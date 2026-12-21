import { z } from 'zod'
import { bounded, parseBoundary } from '@traitverse/schema/boundary'
import { ConfigurationSchema } from '@traitverse/schema/content'
import { CommandEnvelopeSchema, SnapshotSchema } from '@traitverse/schema/runtime'
import { ENGINE_VERSION, LIMITS, REPLAY_VERSION, RunIdSchema, TickSchema, issue } from '@traitverse/schema/shared'

const checkpoint = z.object({
  snapshot: SnapshotSchema, checksum: z.string().regex(/^[0-9a-f]{8}$/, 'Expected eight lowercase hex digits'),
}).strict()

const replay = z.object({
  kind: z.literal('replay'), replayVersion: z.literal(REPLAY_VERSION), engineVersion: z.literal(ENGINE_VERSION),
  runId: RunIdSchema, throughTick: TickSchema.max(LIMITS.replayTicks), initialConfig: ConfigurationSchema,
  commands: z.array(CommandEnvelopeSchema).max(LIMITS.commands),
  checkpoints: z.array(checkpoint).max(LIMITS.checkpoints),
}).strict().superRefine((record, ctx) => {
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
  let previous = -1
  record.checkpoints.forEach(({ snapshot }, i) => {
    const path = ['checkpoints', i, 'snapshot']
    if (snapshot.runId !== record.runId) issue(ctx, [...path, 'runId'], 'Checkpoint belongs to a different run')
    if (snapshot.tick <= previous || snapshot.tick > record.throughTick) issue(ctx, [...path, 'tick'], 'Expected increasing checkpoint ticks within the recording')
    if (snapshot.status === 'ended' && snapshot.tick !== record.throughTick) issue(ctx, [...path, 'status'], 'Ended snapshot precedes final tick')
    if (snapshot.agents.length !== agents.size || snapshot.agents.some(a => !agents.has(a.id))) issue(ctx, [...path, 'agents'], 'Checkpoint lineup differs from initial configuration')
    previous = snapshot.tick
  })
})
export type Replay = z.infer<typeof replay>
export const ReplaySchema: z.ZodType<Replay, z.ZodTypeDef, unknown> = bounded(replay, LIMITS.replayBytes)
export const parseReplay = (input: unknown): Replay => parseBoundary(replay, input, LIMITS.replayBytes)
