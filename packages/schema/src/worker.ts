import { z } from 'zod'
import { bounded, parseBoundary } from '@traitverse/schema/boundary'
import { ConfigurationSchema } from '@traitverse/schema/content'
import { ReplaySchema } from '@traitverse/schema/replay'
import { CommandEnvelopeSchema, EventSchema, SimulationCommandSchema, SnapshotSchema } from '@traitverse/schema/runtime'
import { LIMITS, PROTOCOL_VERSION, RunIdSchema, TickSchema, issue } from '@traitverse/schema/shared'

const header = { protocolVersion: z.literal(PROTOCOL_VERSION), requestId: TickSchema, runId: RunIdSchema }
const speed = z.union([z.literal(0.5), z.literal(1), z.literal(2), z.literal(5), z.literal(10)])
const request = z.discriminatedUnion('type', [
  z.object({ ...header, type: z.literal('start'), config: ConfigurationSchema }).strict(),
  z.object({ ...header, type: z.literal('reset'), newRunId: RunIdSchema }).strict(),
  z.object({ ...header, type: z.literal('restore'), replay: ReplaySchema }).strict(),
  z.object({ ...header, type: z.literal('dispatch'), command: SimulationCommandSchema }).strict(),
  z.object({ ...header, type: z.literal('pause') }).strict(),
  z.object({ ...header, type: z.literal('resume') }).strict(),
  z.object({ ...header, type: z.literal('step') }).strict(),
  z.object({ ...header, type: z.literal('speed'), multiplier: speed }).strict(),
  z.object({ ...header, type: z.literal('serialize') }).strict(),
]).superRefine((message, ctx) => {
  if (message.type === 'reset' && message.runId === message.newRunId) issue(ctx, ['newRunId'], 'Reset requires a fresh run ID')
  if (message.type === 'restore' && message.runId !== message.replay.runId) issue(ctx, ['runId'], 'Expected the recorded run ID')
})
export const WorkerRequestSchema = bounded(request, LIMITS.messageBytes)
export type WorkerRequest = z.infer<typeof WorkerRequestSchema>
export const parseWorkerRequest = (input: unknown): WorkerRequest => parseBoundary(request, input, LIMITS.messageBytes)

const reply = { ...header, tick: TickSchema }
const response = z.discriminatedUnion('type', [
  z.object({ ...reply, type: z.literal('ack') }).strict(),
  z.object({ ...reply, type: z.literal('queued'), envelope: CommandEnvelopeSchema }).strict(),
  z.object({ ...reply, type: z.literal('replay'), replay: ReplaySchema }).strict(),
  z.object({ ...reply, type: z.literal('frame'), requestId: TickSchema.nullable(), snapshot: SnapshotSchema,
    events: z.array(EventSchema).max(LIMITS.frameEvents) }).strict(),
  z.object({ ...reply, type: z.literal('error'), code: z.enum(['invalid', 'staleRun', 'conflict', 'limit']),
    message: z.string().min(1).max(512), path: z.array(z.union([z.string().max(80), TickSchema])).max(LIMITS.jsonDepth) }).strict(),
]).superRefine((message, ctx) => {
  if (message.type === 'queued' && (message.runId !== message.envelope.runId || message.envelope.tick !== message.tick + 1)) {
    issue(ctx, ['envelope'], 'Expected a command for the next tick of this run')
  }
  if (message.type === 'replay' && (message.runId !== message.replay.runId || message.tick !== message.replay.throughTick)) {
    issue(ctx, ['replay'], 'Replay must match the reply run and tick')
  }
  if (message.type === 'frame') {
    if (message.snapshot.runId !== message.runId || message.snapshot.tick !== message.tick) issue(ctx, ['snapshot'], 'Snapshot must match the frame run and tick')
    let tick = 0
    let sequence = 0
    message.events.forEach((event, i) => {
      if (event.runId !== message.runId) issue(ctx, ['events', i, 'runId'], 'Event belongs to a different run')
      if (event.tick < tick || event.tick > message.tick) issue(ctx, ['events', i, 'tick'], 'Expected an ordered event at or before frame tick')
      if (event.sequence <= sequence) issue(ctx, ['events', i, 'sequence'], 'Event sequence must strictly increase')
      tick = event.tick
      sequence = event.sequence
    })
  }
})
export const WorkerResponseSchema = bounded(response, LIMITS.messageBytes)
export type WorkerResponse = z.infer<typeof WorkerResponseSchema>
export const parseWorkerResponse = (input: unknown): WorkerResponse => parseBoundary(response, input, LIMITS.messageBytes)
