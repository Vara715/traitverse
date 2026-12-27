import { availableParallelism, arch, cpus, platform, totalmem } from 'node:os'
import { writeFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import type { WorkerResponse } from '../../../packages/schema/src/index'

interface Probe {
  frames: number[]
  ticks: { at: number; tick: number }[]
  agents: number
  ended: boolean
  errors: string[]
  lagReports: number
}
declare global {
  interface Window { arenaProbe: Probe }
}

test('ten agents sustain 30 delivered ticks/s and 60 arena draws/s at 1×', async ({ page, browser }, testInfo) => {
  const pageErrors: string[] = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.addInitScript(() => {
    const probe: Probe = { frames: [], ticks: [], agents: 0, ended: false, errors: [], lagReports: 0 }
    window.arenaProbe = probe
    window.Worker = class extends Worker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options)
        this.addEventListener('message', ({ data }: MessageEvent<WorkerResponse>) => {
          if (data.type === 'error') {
            if (data.path.join('/') === 'scheduler/lag') probe.lagReports++
            else probe.errors.push(data.message)
          }
          if (data.type !== 'frame') return
          probe.agents = data.snapshot.agents.length
          probe.ended ||= data.snapshot.status === 'ended'
          if (data.tick > (probe.ticks.at(-1)?.tick ?? -1)) probe.ticks.push({ at: performance.now(), tick: data.tick })
        })
      }
    }
    // Count a display interval only if the arena actually submits drawing commands.
    // Calls for textures, charts and other canvases are excluded.
    let frameTime = -1
    const request = requestAnimationFrame.bind(window)
    window.requestAnimationFrame = callback => request(time => {
      frameTime = time
      callback(time)
    })
    let lastDraw = -1
    function watch(proto: object, key: string) {
      const method = Object.getOwnPropertyDescriptor(proto, key)
      if (!method?.value) return
      Object.defineProperty(proto, key, { ...method, value: new Proxy(method.value, {
        apply(target, context: { canvas: HTMLCanvasElement }, args) {
          const result = Reflect.apply(target, context, args)
          if (frameTime !== lastDraw && context.canvas instanceof HTMLCanvasElement &&
            context.canvas.matches('.arena-canvas-host canvas')) {
            lastDraw = frameTime
            probe.frames.push(performance.now())
          }
          return result
        },
      }) })
    }
    watch(CanvasRenderingContext2D.prototype, 'drawImage')
    for (const proto of [WebGLRenderingContext.prototype, WebGL2RenderingContext.prototype]) {
      watch(proto, 'drawArrays')
      watch(proto, 'drawElements')
    }
  })
  await page.goto('/')
  await page.getByRole('button', { name: 'Play Simulation' }).click()
  await page.getByLabel('Roster size').selectOption('10')
  await page.getByLabel('Seed', { exact: true }).fill('20261220')
  await page.getByLabel('Start playing immediately').uncheck()
  await page.getByRole('button', { name: 'Quick Start', exact: true }).click()
  await expect(page.locator('.arena-canvas-host canvas')).toBeVisible()
  await expect(page.getByTitle(/^Renderer only interpolates/)).toContainText(/WEBGL|CANVAS/)
  await expect(page.getByRole('button', { name: '1×', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Resume' }).click()
  await page.waitForFunction(() => (window.arenaProbe.ticks.at(-1)?.tick ?? 0) >= 210 ||
    window.arenaProbe.ended || window.arenaProbe.errors.length > 0, null, { polling: 100, timeout: 60_000 })
  const probe = await page.evaluate(() => window.arenaProbe)
  expect(probe.errors).toEqual([])
  expect(pageErrors).toEqual([])
  expect(probe.agents).toBe(10)
  expect(probe.ticks.slice(0, 211).map(t => t.tick)).toEqual(Array.from({ length: 211 }, (_, i) => i))
  const start = probe.ticks.find(t => t.tick === 30)!
  const end = probe.ticks.find(t => t.tick === 210)!
  expect(end, 'run ended before sampling finished').toBeDefined()
  const frames = probe.frames.filter(time => time >= start.at && time < end.at)
  const elapsed = (end.at - start.at) / 1000
  expect(elapsed).toBeGreaterThan(0)
  const ticksPerSecond = (end.tick - start.tick) / elapsed
  const fps = frames.length / elapsed
  const backend = await page.getByTitle(/^Renderer only interpolates/).innerText()
  const gpu = await page.evaluate(() => {
    const gl = document.createElement('canvas').getContext('webgl')
    const info = gl?.getExtension('WEBGL_debug_renderer_info')
    return gl && info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : 'unavailable'
  })
  const gaps = frames.slice(1).map((time, i) => time - frames[i]!).sort((a, b) => a - b)
  const report = { chromium: browser.version(), node: process.version,
    platform: platform(), arch: arch(), cpu: cpus()[0]?.model, parallelism: availableParallelism(),
    memoryGiB: totalmem() / 2 ** 30, gpu, backend, viewport: page.viewportSize(), seed: 20261220,
    scenario: 'obstacle-course', speed: 1, deviceScaleFactor: 1, lagReports: probe.lagReports,
    agents: probe.agents, start, end, elapsed, frames: frames.length, ticksPerSecond, fps,
    p95DrawGapMs: gaps[Math.ceil(gaps.length * 0.95) - 1] ?? null,
    targets: { ticksPerSecond: 30, fps: 60 } }
  console.info('Ten-agent production benchmark', JSON.stringify(report))
  const path = testInfo.outputPath('ten-agents.json')
  await writeFile(path, JSON.stringify(report, null, 2) + '\n')
  await testInfo.attach('ten-agents.json', { path, contentType: 'application/json' })
  expect.soft(ticksPerSecond).toBeGreaterThanOrEqual(30)
  expect(fps).toBeGreaterThanOrEqual(60)
})
