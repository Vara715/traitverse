import { describe, expect, it } from 'vitest'
import { OBSTACLE_COURSE_CONFIGURATION } from '@traitverse/content/catalog/index'
import {
  buildExperimentPlan,
  createRunRecord,
} from '../../../../packages/analytics/src/index'
import { runExperimentJob, runHeadlessSimulation, startExperimentBatch } from './index'
import type { BatchWorkerLike, ExperimentWorkerRequest, ExperimentWorkerResponse } from './index'

class FakeWorker implements BatchWorkerLike {
  readonly sent: ExperimentWorkerRequest[] = []
  terminated = false
  private readonly messageListeners = new Set<(event: { readonly data: unknown }) => void>()
  private readonly errorListeners = new Set<(event: { readonly message?: string }) => void>()

  constructor(
    private readonly handler: (worker: FakeWorker, message: ExperimentWorkerRequest) => void,
  ) {}

  postMessage(message: ExperimentWorkerRequest): void {
    this.sent.push(message)
    this.handler(this, message)
  }

  addEventListener(type: 'message', listener: (event: { readonly data: unknown }) => void): void
  addEventListener(type: 'error', listener: (event: { readonly message?: string }) => void): void
  addEventListener(
    type: 'message' | 'error',
    listener:
      | ((event: { readonly data: unknown }) => void)
      | ((event: { readonly message?: string }) => void),
  ): void {
    if (type === 'message') {
      this.messageListeners.add(listener as (event: { readonly data: unknown }) => void)
    } else {
      this.errorListeners.add(listener as (event: { readonly message?: string }) => void)
    }
  }

  removeEventListener(type: 'message', listener: (event: { readonly data: unknown }) => void): void
  removeEventListener(type: 'error', listener: (event: { readonly message?: string }) => void): void
  removeEventListener(
    type: 'message' | 'error',
    listener:
      | ((event: { readonly data: unknown }) => void)
      | ((event: { readonly message?: string }) => void),
  ): void {
    if (type === 'message') {
      this.messageListeners.delete(listener as (event: { readonly data: unknown }) => void)
    } else {
      this.errorListeners.delete(listener as (event: { readonly message?: string }) => void)
    }
  }

  terminate(): void {
    this.terminated = true
    this.messageListeners.clear()
    this.errorListeners.clear()
  }

  emit(response: ExperimentWorkerResponse): void {
    if (this.terminated) return
    for (const listener of Array.from(this.messageListeners)) {
      listener({ data: response })
    }
  }

  emitError(message: string): void {
    if (this.terminated) return
    for (const listener of Array.from(this.errorListeners)) {
      listener({ message })
    }
  }
}

describe('headless simulation runner', () => {
  it('completes the obstacle course deterministically and respects rotated start coordinates', async () => {
    const plan = buildExperimentPlan({
      config: OBSTACLE_COURSE_CONFIGURATION,
      seeds: [20261220],
      rotations: [0, 1],
    })
    const job0 = plan.runs[0]!
    const job1 = plan.runs[1]!

    const [run0a, run0b, run1] = await Promise.all([
      runExperimentJob(job0, { sampleInterval: 60, yieldEveryMs: 50 }),
      runExperimentJob(job0, { sampleInterval: 60, yieldEveryMs: 50 }),
      runExperimentJob(job1, { sampleInterval: 60, yieldEveryMs: 50 }),
    ])

    expect(run0a.status).toBe('completed')
    expect(run0a.terminalTick).toBe(390)
    expect(run0a.finishTicks).toEqual(run0b.finishTicks)
    expect(run0a.startAssignments.map(a => `${a.templateId}@${a.startIndex}`)).not.toEqual(
      run1.startAssignments.map(a => `${a.templateId}@${a.startIndex}`),
    )
    expect(run1.status).toBe('completed')
    expect(run1.terminalTick).toBeGreaterThan(0)
  })

  it('supports cooperative mid-run cancellation producing a partial record', async () => {
    const controller = new AbortController()
    let ticksSeen = 0
    const result = await runHeadlessSimulation(OBSTACLE_COURSE_CONFIGURATION, {
      runId: 'run:cancel-mid',
      seed: 20261220,
      signal: controller.signal,
      sampleInterval: 10,
      yieldEveryMs: 0,
      onProgress: (tick) => {
        ticksSeen = tick
        if (tick >= 20) controller.abort()
      },
    })
    expect(ticksSeen).toBeGreaterThanOrEqual(20)
    expect(result.status).toBe('cancelled')
    expect(result.started).toBe(true)
    expect(result.cancelledAtTick).toBeGreaterThanOrEqual(20)
    expect(result.terminalTick).toBeNull()
  })
})

describe('bounded worker pool', () => {
  it('enforces maxWorkers bound and releases every worker on completion', async () => {
    const plan = buildExperimentPlan({
      config: OBSTACLE_COURSE_CONFIGURATION,
      seeds: [1, 2, 3, 4, 5, 6],
      rotationCount: 1,
    })
    const created: FakeWorker[] = []
    let inFlight = 0
    let maxInFlight = 0

    const batch = startExperimentBatch(plan, {
      maxWorkers: 2,
      createWorker: () => {
        const worker = new FakeWorker((self, message) => {
          if (message.type !== 'run') return
          inFlight += 1
          maxInFlight = Math.max(maxInFlight, inFlight)
          setTimeout(() => {
            inFlight -= 1
            self.emit({
              type: 'result',
              runId: message.job.runId,
              record: createRunRecord({
                runId: message.job.runId,
                index: message.job.index,
                seed: message.job.seed,
                rotation: message.job.rotation,
                startAssignments: message.job.startAssignments,
                config: message.job.config,
                status: 'completed',
                started: true,
                endReason: 'completed',
                terminalTick: 100 + message.job.index,
                ticksSimulated: 100 + message.job.index,
              }),
            })
          }, 5)
        })
        created.push(worker)
        return worker
      },
    })

    const result = await batch.promise
    expect(maxInFlight).toBe(2)
    expect(created).toHaveLength(2)
    expect(created.every(w => w.terminated)).toBe(true)
    expect(result.cleanup).toEqual({
      maxWorkers: 2,
      workersCreated: 2,
      workersReleased: 2,
      activeWorkers: 0,
      queuedCancelled: 0,
      disposed: true,
    })
    expect(result.orderedRecords.map(r => r.index)).toEqual([0, 1, 2, 3, 4, 5])
    expect(result.aggregate.counts.completed).toBe(6)
  })

  it('cancels active and queued jobs, preserves completed records, and releases all workers', async () => {
    const plan = buildExperimentPlan({
      config: OBSTACLE_COURSE_CONFIGURATION,
      seeds: [1, 2, 3, 4, 5],
      rotationCount: 1,
    })
    const created: FakeWorker[] = []
    let activeCancelled = false

    const batch = startExperimentBatch(plan, {
      maxWorkers: 2,
      cancelGraceMs: 100,
      createWorker: () => {
        const worker = new FakeWorker((self, message) => {
          if (message.type === 'run') {
            if (message.job.index === 0) {
              setTimeout(() => {
                self.emit({
                  type: 'result',
                  runId: message.job.runId,
                  record: createRunRecord({
                    runId: message.job.runId,
                    index: 0,
                    seed: message.job.seed,
                    rotation: message.job.rotation,
                    startAssignments: message.job.startAssignments,
                    config: message.job.config,
                    status: 'completed',
                    started: true,
                    endReason: 'completed',
                    terminalTick: 120,
                    ticksSimulated: 120,
                  }),
                })
              }, 5)
            } else {
              // Report progress and wait for cancel message.
              setTimeout(() => {
                self.emit({
                  type: 'progress',
                  runId: message.job.runId,
                  tick: 30,
                  tickLimit: 1800,
                })
              }, 2)
            }
          } else if (message.type === 'cancel') {
            activeCancelled = true
            const runMsg = self.sent.filter(item => item.type === 'run').at(-1)
            if (runMsg && runMsg.type === 'run') {
              setTimeout(() => {
                self.emit({
                  type: 'result',
                  runId: runMsg.job.runId,
                  record: createRunRecord({
                    runId: runMsg.job.runId,
                    index: runMsg.job.index,
                    seed: runMsg.job.seed,
                    rotation: runMsg.job.rotation,
                    startAssignments: runMsg.job.startAssignments,
                    config: runMsg.job.config,
                    status: 'cancelled',
                    started: true,
                    ticksSimulated: 35,
                    cancelledAtTick: 35,
                  }),
                })
              }, 5)
            }
          }
        })
        created.push(worker)
        return worker
      },
    })

    setTimeout(() => {
      batch.controller.cancel()
    }, 20)

    const result = await batch.promise
    expect(activeCancelled).toBe(true)
    expect(result.cancelled).toBe(true)
    expect(created.every(w => w.terminated)).toBe(true)
    expect(result.cleanup.activeWorkers).toBe(0)
    expect(result.cleanup.workersReleased).toBe(result.cleanup.workersCreated)
    expect(result.cleanup.disposed).toBe(true)

    const byStatus = {
      completed: result.orderedRecords.filter(r => r.status === 'completed'),
      partial: result.orderedRecords.filter(r => r.partial),
      queuedCancelled: result.orderedRecords.filter(r => r.status === 'cancelled' && !r.partial),
    }
    expect(byStatus.completed.length).toBeGreaterThanOrEqual(1)
    expect(byStatus.completed[0]!.index).toBe(0)
    expect(byStatus.partial.length).toBeGreaterThanOrEqual(1)
    expect(byStatus.queuedCancelled.length).toBeGreaterThanOrEqual(1)
  })

  it('force-terminates unresponsive workers after cancelGraceMs and preserves partial tick', async () => {
    const plan = buildExperimentPlan({
      config: OBSTACLE_COURSE_CONFIGURATION,
      seeds: [1, 2],
      rotationCount: 1,
    })
    const created: FakeWorker[] = []
    const batch = startExperimentBatch(plan, {
      maxWorkers: 1,
      cancelGraceMs: 15,
      createWorker: () => {
        const worker = new FakeWorker((self, message) => {
          if (message.type === 'run') {
            self.emit({ type: 'progress', runId: message.job.runId, tick: 42, tickLimit: 1800 })
          }
          // Deliberately ignore cancel message.
        })
        created.push(worker)
        return worker
      },
    })

    setTimeout(() => batch.controller.cancel(), 5)
    const result = await batch.promise
    expect(created[0]!.terminated).toBe(true)
    expect(result.cleanup.activeWorkers).toBe(0)
    expect(result.orderedRecords[0]!.status).toBe('cancelled')
    expect(result.orderedRecords[0]!.partial).toBe(true)
    expect(result.orderedRecords[0]!.cancelledAtTick).toBe(42)
    expect(result.orderedRecords[1]!.status).toBe('cancelled')
    expect(result.orderedRecords[1]!.partial).toBe(false)
  })

  it('records worker crashes as failed and replaces worker to finish remaining jobs', async () => {
    const plan = buildExperimentPlan({
      config: OBSTACLE_COURSE_CONFIGURATION,
      seeds: [1, 2],
      rotationCount: 1,
    })
    let workerNum = 0
    const batch = startExperimentBatch(plan, {
      maxWorkers: 1,
      createWorker: () => {
        const id = workerNum++
        return new FakeWorker((self, message) => {
          if (message.type !== 'run') return
          setTimeout(() => {
            if (id === 0) {
              self.emitError('Simulated worker crash')
            } else {
              self.emit({
                type: 'result',
                runId: message.job.runId,
                record: createRunRecord({
                  runId: message.job.runId,
                  index: message.job.index,
                  seed: message.job.seed,
                  rotation: message.job.rotation,
                  startAssignments: message.job.startAssignments,
                  config: message.job.config,
                  status: 'completed',
                  started: true,
                  endReason: 'completed',
                  terminalTick: 200,
                  ticksSimulated: 200,
                }),
              })
            }
          }, 5)
        })
      },
    })

    const result = await batch.promise
    expect(result.aggregate.counts.failed).toBe(1)
    expect(result.aggregate.counts.completed).toBe(1)
    expect(result.orderedRecords[0]!.error).toContain('Simulated worker crash')
    expect(result.cleanup.workersCreated).toBe(2)
    expect(result.cleanup.workersReleased).toBe(2)
    expect(result.cleanup.activeWorkers).toBe(0)
  })
})
