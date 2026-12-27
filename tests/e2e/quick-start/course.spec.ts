import { expect, test } from '@playwright/test'
import { createSimulation } from '../../../packages/core/src/index'
import type { Event as SimEvent, Snapshot, WorkerResponse } from '../../../packages/schema/src/index'
import { course, historyHash, referenceRun, verifyCourseFinish } from '../../integration/first-course/history'

interface Capture {
  events: SimEvent[]
  initial?: Snapshot
  terminal?: Snapshot
  errors: string[]
  deliveredFrames: number
}

declare global {
  interface Window { courseCapture: Capture }
}

for (const [speed, frameStride] of [[1, 1], [10, 1], [10, 4]] as const) {
  test(`Quick Start matches headless results at ${speed}×, drawing every ${frameStride} display frames`, async ({ page, browser }) => {
    const pageErrors: string[] = []
    page.on('pageerror', error => pageErrors.push(error.message))
    await page.addInitScript((stride: number) => {
      const capture: Capture = { events: [], errors: [], deliveredFrames: 0 }
      window.courseCapture = capture
      // Observe messages before React batches updates or trims the inspector feed.
      window.Worker = class extends Worker {
        constructor(url: string | URL, options?: WorkerOptions) {
          super(url, options)
          this.addEventListener('message', ({ data }: MessageEvent<WorkerResponse>) => {
            if (data.type === 'frame') {
              capture.events.push(...data.events)
              if (data.tick === 0) capture.initial = data.snapshot
              if (data.snapshot.status === 'ended') capture.terminal = data.snapshot
            } else if (data.type === 'error' && data.path.join('/') !== 'scheduler/lag') {
              capture.errors.push(data.message)
            }
          })
        }
      }

      // Reduce only main-window drawing opportunities. The worker keeps its
      // native clock, message transport and unmodified simulation.
      const request = window.requestAnimationFrame.bind(window)
      const cancel = window.cancelAnimationFrame.bind(window)
      let nextId = 0
      const pending = new Map<number, number>()
      window.requestAnimationFrame = callback => {
        const id = ++nextId
        let remaining = stride
        const advance = (time: number) => {
          if (--remaining > 0) pending.set(id, request(advance))
          else {
            pending.delete(id)
            capture.deliveredFrames++
            callback(time)
          }
        }
        pending.set(id, request(advance))
        return id
      }
      window.cancelAnimationFrame = id => {
        const handle = pending.get(id)
        if (handle !== undefined) cancel(handle)
        pending.delete(id)
      }
    }, frameStride)

    await page.goto('/')
    await page.getByRole('button', { name: 'Play Simulation' }).click()
    const roster = page.getByRole('list', { name: 'Templates launching in Quick Start' })
    await expect(roster.getByRole('listitem')).toHaveCount(6)
    await expect(page.getByLabel('Seed', { exact: true })).toHaveValue(String(course.seed))
    for (const agent of course.characters) await expect(roster).toContainText(agent.name)
    await expect(page.getByLabel('Start playing immediately')).toBeChecked()
    await page.getByRole('button', { name: 'Quick Start' }).click()
    const controls = page.getByRole('region', { name: 'Simulation playback controls' })
    await controls.getByRole('button', { name: 'Pause' }).click()
    await expect(page.locator('.arena-canvas-host canvas')).toBeVisible()
    await expect(page.getByTitle(/^Renderer only interpolates/)).toContainText(/WEBGL|CANVAS/)
    const stepButton = controls.getByRole('button', { name: 'Step +1' })
    await expect(stepButton).toBeEnabled()
    const progress = controls.getByText(/^\d+ \/ \d+$/)
    const pausedTick = Number((await progress.innerText()).split(' / ')[0])
    const speedButton = controls.getByRole('button', { name: `${speed}×`, exact: true })
    await speedButton.click()
    await expect(speedButton).toHaveAttribute('aria-pressed', 'true')
    await stepButton.click()
    await expect(progress).toHaveText(`${pausedTick + 1} / ${course.scenario.tickLimit}`)
    await controls.getByRole('button', { name: 'Resume' }).click()

    // Surface a worker failure immediately instead of waiting for a UI timeout.
    await page.waitForFunction(() => window.courseCapture.terminal || window.courseCapture.errors.length, null, {
      polling: 100, timeout: 150_000,
    })
    const capture = await page.evaluate(() => window.courseCapture)
    expect(capture.errors).toEqual([])
    expect(pageErrors).toEqual([])
    expect(capture.deliveredFrames).toBeGreaterThan(0)
    if (!capture.initial || !capture.terminal) throw new Error('Missing initial or terminal worker frame')
    const { runId } = capture.terminal
    expect(capture.initial).toEqual(createSimulation(course, runId).snapshot())
    const reference = referenceRun(runId)
    const crossings = verifyCourseFinish(reference.events, reference.snapshot)
    const digest = historyHash(capture.events, runId)
    const expectedDigest = historyHash(reference.events, runId)
    if (digest !== expectedDigest) {
      expect(capture.events.length, 'worker event count').toBe(reference.events.length)
      for (const [i, event] of reference.events.entries()) {
        expect(capture.events[i], `worker event ${event.sequence} at tick ${event.tick}`).toEqual(event)
      }
    }
    expect(digest).toBe(expectedDigest)
    expect(capture.terminal).toEqual(reference.snapshot)
    expect(capture.initial.agents.map(a => a.position)).not.toEqual(capture.terminal.agents.map(a => a.position))

    await expect(page.getByRole('heading', { name: 'Run completed' })).toBeVisible()
    await expect(page.getByText(`Ended at tick ${reference.snapshot.tick}`, { exact: false })).toBeVisible()
    const table = page.getByRole('table', { name: 'Simulation objective standings' })
    const rows = table.locator('tbody tr')
    await expect(rows).toHaveCount(6)
    const order = [...crossings].sort((a, b) => a.tick - b.tick || a.agentId.localeCompare(b.agentId))
    for (const [index, finish] of order.entries()) {
      const rank = order.findIndex(e => e.tick === finish.tick) + 1
      const tied = order.filter(e => e.tick === finish.tick).length > 1
      const cells = rows.nth(index).getByRole('cell')
      await expect(cells.nth(0)).toHaveText(`${tied ? '=' : '#'}${rank}`)
      const name = course.characters.find(c => 'agent:' + c.id === finish.agentId)!.name
      await expect(cells.nth(1).getByRole('button', { name, exact: true })).toBeVisible()
      await expect(cells.nth(2)).toContainText('Finished')
      await expect(cells.nth(3)).toContainText(`t=${finish.tick} ·`)
    }
    console.info('Browser course', { chromium: browser.version(), node: process.version, speed, frameStride,
      seed: course.seed, tick: reference.snapshot.tick, events: capture.events.length, digest })
  })
}
