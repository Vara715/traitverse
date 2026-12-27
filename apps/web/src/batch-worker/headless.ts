import { createSimulation } from '@traitverse/core/index'
import { LIMITS, RunIdSchema } from '@traitverse/schema/index'
import type { Configuration, Event, RunId, Snapshot } from '@traitverse/schema/index'
import { createRunRecord } from '../../../../packages/analytics/src/index'
import type {
  CreateRunRecordInput,
  ExperimentJob,
  RunHeadlessResult,
  RunRecord,
  RunInsights,
  RunStatus,
  StartAssignment,
  TrajectoryAgentSample,
  TrajectorySample,
} from '../../../../packages/analytics/src/types'

export interface HeadlessRunOptions {
  readonly signal?: AbortSignal | undefined
  readonly isCancelled?: (() => boolean) | undefined
  readonly sampleInterval?: number | undefined
  readonly yieldEveryMs?: number | undefined
  readonly onProgress?: ((tick: number) => void) | undefined
}

export interface HeadlessSimulationOptions extends HeadlessRunOptions {
  readonly runId?: string | undefined
  readonly seed?: number | undefined
  readonly rotation?: number | undefined
  readonly startAssignments?: readonly StartAssignment[] | undefined
}

const DEFAULT_SAMPLE_INTERVAL = 30
const DEFAULT_YIELD_EVERY_MS = 8

function errorText(error: unknown): string {
  if (error instanceof Error) {
    const message = error.message.trim() || error.name
    return message.length > 512 ? `${message.slice(0, 509)}...` : message
  }
  const text = String(error)
  return text.length > 512 ? `${text.slice(0, 509)}...` : text
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, ms)
  })
}

function sampleSnapshot(snapshot: Snapshot): TrajectorySample {
  const agents: TrajectoryAgentSample[] = snapshot.agents.map(agent => ({
    agentId: agent.id,
    x: agent.position.x,
    y: agent.position.y,
    energy: agent.energy,
    status:
      agent.result.status === 'finished' ? 'finished' : agent.result.status === 'dnf' ? 'dnf' : 'active',
  }))
  return { tick: snapshot.tick, agents }
}

function pushSample(trajectory: TrajectorySample[], snapshot: Snapshot): void {
  const sample = sampleSnapshot(snapshot)
  const last = trajectory[trajectory.length - 1]
  if (last && last.tick === sample.tick) trajectory[trajectory.length - 1] = sample
  else trajectory.push(sample)
}

function summarizeRun(simulation: ReturnType<typeof createSimulation>, snapshot: Snapshot, seed: number): RunInsights {
  const data = simulation.telemetry()
  const learners = Object.values(data.learningByAgent)
  const gate = snapshot.objects.find(o => o.id === 'object:coop_gate')
  const puzzle = snapshot.objects.find(o => o.id === 'object:puzzle_north')
  const report = data.rankings
  const entries = report?.mode === 'teamObjective' ? report.teamRankings : report?.rankings
  return {
    seed,
    endTick: snapshot.tick,
    finishedCount: snapshot.agents.filter(a => a.result.status === 'finished').length,
    totalAgents: snapshot.agents.length,
    coopGateOpen: gate ? !gate.active : null,
    puzzleSolved: puzzle ? !puzzle.active : null,
    messagesSent: data.socialSummary.messagesSent,
    messagesDelivered: data.socialSummary.messagesDelivered,
    activeAlliances: data.socialSummary.activeAlliances.length,
    collectedResources: snapshot.objects.filter(o => o.kind === 'resource' && !o.active).map(o => o.id).sort(),
    totalLearningEpisodes: learners.reduce((sum, a) => sum + a.episodicMemory.totalRecorded, 0),
    traitChanges: learners.reduce((sum, a) => sum + a.traitDrift.totalChanges, 0),
    activations: learners.reduce((sum, a) => sum + a.emergence.totalActivations, 0),
    practiceGain: learners.reduce((sum, a) => sum + a.practice.totalGain, 0),
    mode: report?.mode ?? 'completionOrder',
    leaders: entries?.filter(row => row.rank === 1).map(row => 'agentId' in row ? row.agentId : row.teamId) ?? [],
  }
}

export async function runHeadlessSimulation(
  config: Configuration,
  options: HeadlessSimulationOptions = {},
): Promise<RunHeadlessResult> {
  const now = Date.now()
  const runIdText = options.runId ?? 'run:headless'
  const seed = options.seed ?? config.seed
  const rotation = options.rotation ?? 0
  const startAssignments = options.startAssignments ?? []
  const sampleInterval = Math.max(1, Math.floor(options.sampleInterval ?? DEFAULT_SAMPLE_INTERVAL))
  const yieldEveryMs = Math.max(0, Math.floor(options.yieldEveryMs ?? DEFAULT_YIELD_EVERY_MS))
  const isCancelled = (): boolean => options.signal?.aborted === true || options.isCancelled?.() === true

  if (isCancelled()) {
    return {
      runId: runIdText,
      seed,
      rotation,
      startAssignments,
      config,
      status: 'cancelled',
      started: false,
      endReason: null,
      terminalTick: null,
      ticksSimulated: 0,
      durationMs: 0,
      startedAtMs: now,
      finishedAtMs: now,
      events: [],
      finalSnapshot: null,
      trajectory: [],
      error: null,
      cancelledAtTick: null,
    }
  }

  let parsedRunId: RunId
  let simulation: ReturnType<typeof createSimulation>
  try {
    parsedRunId = RunIdSchema.parse(runIdText)
    simulation = createSimulation(config, parsedRunId)
  } catch (error) {
    const finished = Date.now()
    return {
      runId: runIdText,
      seed,
      rotation,
      startAssignments,
      config,
      status: 'failed',
      started: false,
      endReason: null,
      terminalTick: null,
      ticksSimulated: 0,
      durationMs: finished - now,
      startedAtMs: now,
      finishedAtMs: finished,
      events: [],
      finalSnapshot: null,
      trajectory: [],
      error: errorText(error),
      cancelledAtTick: null,
    }
  }

  const startedAtMs = Date.now()
  const events: Event[] = []
  const trajectory: TrajectorySample[] = []
  let finalSnapshot: Snapshot | null = null
  let lastEndedReason: 'completed' | 'tickLimit' | 'stopped' | null = null
  let ticksSimulated = 0
  let started = false
  let cancelled = false
  let failedError: string | null = null
  const tickLimit = config.scenario.tickLimit
  const effectiveLimit = tickLimit ?? LIMITS.tick
  let lastYieldAt = Date.now()

  if (isCancelled()) {
    const finished = Date.now()
    return {
      runId: runIdText,
      seed,
      rotation,
      startAssignments,
      config,
      status: 'cancelled',
      started: false,
      endReason: null,
      terminalTick: null,
      ticksSimulated: 0,
      durationMs: finished - now,
      startedAtMs: now,
      finishedAtMs: finished,
      events: [],
      finalSnapshot: null,
      trajectory: [],
      error: null,
      cancelledAtTick: null,
    }
  }

  try {
    started = true
    pushSample(trajectory, simulation.snapshot())
    let reachedLimit = false
    for (;;) {
      simulation.step()
      ticksSimulated += 1
      const drained = simulation.events() as readonly Event[]
      if (drained.length > 0) {
        events.push(...drained)
        for (const event of drained) {
          if (event.type === 'ended') lastEndedReason = event.reason
        }
      }
      const ended = lastEndedReason !== null
      if (ticksSimulated >= effectiveLimit) reachedLimit = true
      const tickReached = ended || reachedLimit
      if (ticksSimulated % sampleInterval === 0 || tickReached) {
        const snapshot = simulation.snapshot()
        pushSample(trajectory, snapshot)
        options.onProgress?.(ticksSimulated)
        if (tickReached) finalSnapshot = snapshot
      }
      if (ended || reachedLimit) break
      if (isCancelled()) {
        cancelled = true
        const snapshot = simulation.snapshot()
        pushSample(trajectory, snapshot)
        finalSnapshot = snapshot
        break
      }
      const nowMs = Date.now()
      if (nowMs - lastYieldAt >= yieldEveryMs) {
        await delay(0)
        lastYieldAt = Date.now()
        if (isCancelled()) {
          cancelled = true
          const snapshot = simulation.snapshot()
          pushSample(trajectory, snapshot)
          finalSnapshot = snapshot
          break
        }
      }
    }
  } catch (error) {
    failedError = errorText(error)
    try {
      const drained = simulation.events() as readonly Event[]
      if (drained.length > 0) events.push(...drained)
      finalSnapshot = simulation.snapshot()
      pushSample(trajectory, finalSnapshot)
    } catch {
      // Best effort recovery of partial trace.
    }
  }

  const finishedAtMs = Date.now()
  let status: RunStatus
  if (failedError !== null) status = 'failed'
  else if (cancelled) status = 'cancelled'
  else if (lastEndedReason === 'completed') status = 'completed'
  else status = 'incomplete'
  const cancelledMidRun = status === 'cancelled' && started
  return {
    ...(finalSnapshot?.status === 'ended' && !failedError && !cancelled
      ? { insights: summarizeRun(simulation, finalSnapshot, seed) } : {}),
    runId: runIdText,
    seed,
    rotation,
    startAssignments,
    config,
    status,
    started,
    endReason: lastEndedReason,
    terminalTick: status === 'completed' || status === 'incomplete' ? (finalSnapshot?.tick ?? ticksSimulated) : null,
    ticksSimulated,
    durationMs: Math.max(0, finishedAtMs - startedAtMs),
    startedAtMs,
    finishedAtMs,
    events,
    finalSnapshot,
    trajectory,
    error: failedError,
    cancelledAtTick: cancelledMidRun ? ticksSimulated : null,
  }
}

export async function runHeadlessExperiment(
  job: ExperimentJob,
  options?: HeadlessRunOptions,
): Promise<RunHeadlessResult>
export async function runHeadlessExperiment(
  config: Configuration,
  options?: HeadlessSimulationOptions,
): Promise<RunHeadlessResult>
export async function runHeadlessExperiment(
  input: ExperimentJob | Configuration,
  options: HeadlessRunOptions & HeadlessSimulationOptions = {},
): Promise<RunHeadlessResult> {
  if ('config' in input && 'runId' in input && 'startAssignments' in input) {
    const job = input as ExperimentJob
    return runHeadlessSimulation(job.config, {
      ...options,
      runId: job.runId,
      seed: job.seed,
      rotation: job.rotation,
      startAssignments: job.startAssignments,
    })
  }
  return runHeadlessSimulation(input as Configuration, options)
}

export function toRunRecordInput(result: RunHeadlessResult, index: number | null = null): CreateRunRecordInput {
  return {
    runId: result.runId,
    index,
    seed: result.seed,
    rotation: result.rotation,
    startAssignments: result.startAssignments,
    config: result.config,
    events: result.events,
    finalSnapshot: result.finalSnapshot,
    trajectory: result.trajectory,
    status: result.status,
    started: result.started,
    endReason: result.endReason,
    terminalTick: result.terminalTick,
    ticksSimulated: result.ticksSimulated,
    durationMs: result.durationMs,
    startedAtMs: result.startedAtMs,
    finishedAtMs: result.finishedAtMs,
    cancelledAtTick: result.cancelledAtTick,
    error: result.error,
    createdAtMs: result.finishedAtMs,
  }
}

export async function runExperimentJob(
  job: ExperimentJob,
  options: HeadlessRunOptions = {},
): Promise<RunRecord> {
  const result = await runHeadlessExperiment(job, options)
  const record = createRunRecord(toRunRecordInput(result, job.index))
  if (!result.insights) return record
  const insights = result.insights
  return {
    ...record,
    insights: insights.mode === 'completionOrder' ? { ...insights, leaders: record.winners } : insights,
  }
}

export function createCancelledJobRecord(job: ExperimentJob): RunRecord {
  return createRunRecord({
    runId: job.runId,
    index: job.index,
    seed: job.seed,
    rotation: job.rotation,
    startAssignments: job.startAssignments,
    config: job.config,
    status: 'cancelled',
    started: false,
    ticksSimulated: 0,
    endReason: null,
    terminalTick: null,
    durationMs: 0,
    error: null,
    createdAtMs: Date.now(),
    cancelledAtTick: null,
  })
}

export function createFailedJobRecord(job: ExperimentJob, error: unknown): RunRecord {
  return createRunRecord({
    runId: job.runId,
    index: job.index,
    seed: job.seed,
    rotation: job.rotation,
    startAssignments: job.startAssignments,
    config: job.config,
    status: 'failed',
    started: false,
    ticksSimulated: 0,
    endReason: null,
    terminalTick: null,
    durationMs: 0,
    error: errorText(error),
    createdAtMs: Date.now(),
    cancelledAtTick: null,
  })
}

export const createHeadlessRunner = runHeadlessExperiment
