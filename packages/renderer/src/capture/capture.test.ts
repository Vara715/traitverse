import type { Snapshot } from '@traitverse/schema/index'
import { defaultCameraBounds } from '../camera'
import { SnapshotInterpolator } from '../interpolation'
import type { RendererMetadata } from '../types'
import {
  CanvasCaptureController,
  CaptureCompositor,
  buildVideoFilename,
  computeActionFocusTarget,
  computeLayoutCamera,
  computeMediaPlacement,
  computePreviewFrameSize,
  computeSafeArea,
  detectCaptureCapabilities,
  formatVideoExtension,
  formatVideoFormatLabel,
  getLayoutSpec,
  negotiateMimeType,
  smoothCameraView,
} from './index'
import type {
  Canvas2DLike,
  CaptureCapabilityReport,
  CapturableCanvasLike,
  MediaRecorderDataEventLike,
  MediaRecorderErrorEventLike,
  MediaRecorderLike,
} from './index'

// Keep Vitest's Node ambient types out of the ES2022/DOM renderer project.
const testRunner = 'vitest'
const { describe, expect, it } = await import(testRunner)

function makeSnapshot(tick = 12, agents?: Snapshot['agents']): Snapshot {
  return {
    runId: 'run:capture-test',
    tick,
    status: 'running',
    agents: agents ?? [
      {
        id: 'agent:ada',
        position: { x: 24, y: 20 },
        radius: 1.8,
        energy: 0.72,
        result: { status: 'active' },
        lastDecision: null,
      },
      {
        id: 'agent:sol',
        position: { x: 96, y: 50 },
        radius: 1.8,
        energy: 0.9,
        result: { status: 'active' },
        lastDecision: null,
      },
      {
        id: 'agent:eve',
        position: { x: 98, y: 44 },
        radius: 1.8,
        energy: 0.65,
        result: { status: 'active' },
        lastDecision: null,
      },
    ],
    objects: [
      { id: 'object:wall_1', kind: 'wall', position: { x: 40, y: 10 }, width: 4, height: 20, active: true },
      { id: 'object:gate_1', kind: 'gate', position: { x: 60, y: 20 }, width: 4, height: 16, active: true },
      { id: 'object:switch_1', kind: 'switch', position: { x: 30, y: 25 }, width: 4, height: 4, active: false },
      { id: 'object:res_1', kind: 'resource', position: { x: 50, y: 30 }, width: 4, height: 4, active: true },
      { id: 'object:goal_1', kind: 'goal', position: { x: 110, y: 10 }, width: 6, height: 50, active: true },
    ],
  }
}

const TEST_META: RendererMetadata = {
  worldWidth: 120,
  worldHeight: 72,
  scenarioName: 'Co-op Gate Test',
  characters: [
    { id: 'ada', name: 'Ada', color: '#0072b2' },
    { id: 'sol', name: 'Sol', color: '#d55e00' },
    { id: 'eve', name: 'Eve', color: '#009e73' },
  ],
}

function createMockCanvas2D(): {
  readonly canvas: Canvas2DLike
  readonly fillTexts: string[]
  readonly drawOps: number[]
} {
  const fillTexts: string[] = []
  const drawOps: number[] = [0]
  const ctx: Record<string, unknown> = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    save: () => { drawOps[0] = (drawOps[0] ?? 0) + 1 },
    restore: () => {},
    translate: () => {},
    scale: () => {},
    beginPath: () => {},
    closePath: () => {},
    moveTo: () => {},
    lineTo: () => {},
    quadraticCurveTo: () => {},
    arc: () => {},
    fill: () => { drawOps[0] = (drawOps[0] ?? 0) + 1 },
    stroke: () => { drawOps[0] = (drawOps[0] ?? 0) + 1 },
    fillRect: () => { drawOps[0] = (drawOps[0] ?? 0) + 1 },
    strokeRect: () => { drawOps[0] = (drawOps[0] ?? 0) + 1 },
    setLineDash: () => {},
    measureText: (text: string) => ({ width: text.length * 7 }),
    fillText: (text: string) => {
      fillTexts.push(text)
      drawOps[0] = (drawOps[0] ?? 0) + 1
    },
  }
  return {
    canvas: {
      width: 300,
      height: 150,
      getContext: (kind: '2d') => (kind === '2d' ? (ctx as unknown as CanvasRenderingContext2D) : null),
    },
    fillTexts,
    drawOps,
  }
}

interface FakeRecorderHarness {
  readonly recorder: MediaRecorderLike
  readonly getStoppedTracks: () => number
  readonly emitChunk: (bytes: number, type?: string) => void
  readonly emitError: (message: string) => void
  readonly finishStop: () => void
  readonly startCalledWith: (number | undefined)[]
  readonly stopCalls: () => number
  readonly handlersCleared: () => boolean
}

function createFakeRecorderEnv(options?: {
  readonly mimeType?: string
  readonly startThrows?: string
  readonly autoStopOnStop?: boolean
}): {
  readonly canvas: CapturableCanvasLike
  readonly harnessRef: { current: FakeRecorderHarness | null }
  readonly createRecorder: (
    stream: { getTracks(): readonly { stop(): void }[] },
    recOptions: { mimeType?: string; videoBitsPerSecond?: number },
  ) => MediaRecorderLike
  readonly requestedOptions: { mimeType?: string; videoBitsPerSecond?: number }[]
} {
  let stoppedTracks = 0
  let stopCalls = 0
  const startCalledWith: (number | undefined)[] = []
  const requestedOptions: { mimeType?: string; videoBitsPerSecond?: number }[] = []
  const harnessRef: { current: FakeRecorderHarness | null } = { current: null }

  const canvas: CapturableCanvasLike = {
    captureStream: () => ({
      getTracks: () => [
        {
          stop: () => {
            stoppedTracks += 1
          },
        },
      ],
    }),
  }

  const createRecorder = (
    _stream: { getTracks(): readonly { stop(): void }[] },
    recOptions: { mimeType?: string; videoBitsPerSecond?: number },
  ): MediaRecorderLike => {
    requestedOptions.push(recOptions)
    let state: 'inactive' | 'recording' | 'paused' = 'inactive'
    const recorder: MediaRecorderLike = {
      get state() {
        return state
      },
      mimeType: options?.mimeType ?? recOptions.mimeType ?? 'video/webm;codecs=vp8',
      ondataavailable: null,
      onstop: null,
      onerror: null,
      start: (timeslice?: number) => {
        startCalledWith.push(timeslice)
        if (options?.startThrows) {
          throw new Error(options.startThrows)
        }
        state = 'recording'
      },
      stop: () => {
        stopCalls += 1
        state = 'inactive'
        if (options?.autoStopOnStop !== false) {
          recorder.onstop?.()
        }
      },
    }

    harnessRef.current = {
      recorder,
      getStoppedTracks: () => stoppedTracks,
      emitChunk: (bytes: number, type?: string) => {
        const event: MediaRecorderDataEventLike = {
          data: new Blob([new Uint8Array(new ArrayBuffer(bytes))], type ? { type } : undefined),
        }
        recorder.ondataavailable?.(event)
      },
      emitError: (message: string) => {
        const event: MediaRecorderErrorEventLike = { error: { message } }
        recorder.onerror?.(event)
      },
      finishStop: () => {
        recorder.onstop?.()
      },
      startCalledWith,
      stopCalls: () => stopCalls,
      handlersCleared: () =>
        recorder.ondataavailable === null && recorder.onstop === null && recorder.onerror === null,
    }

    return recorder
  }

  return { canvas, harnessRef, createRecorder, requestedOptions }
}

const SUPPORTED_CAPS: CaptureCapabilityReport = {
  supported: true,
  hasCanvasCaptureStream: true,
  hasMediaRecorder: true,
  hasBlobDownload: true,
  hasIsTypeSupported: true,
  supportedMimeTypes: ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'],
  preferredMimeType: 'video/webm;codecs=vp9',
  unsupportedReasons: [],
  limitations: [],
}

describe('presentation layouts and framing math', () => {
  it('defines exact cinematic 16:9 and vertical 9:16 specs and preview sizing', () => {
    const cinematic = getLayoutSpec('cinematic')
    const vertical = getLayoutSpec('vertical-9-16')
    expect(cinematic.exportWidth / cinematic.exportHeight).toBeCloseTo(16 / 9, 4)
    expect(vertical.exportWidth / vertical.exportHeight).toBeCloseTo(9 / 16, 4)

    const preview9x16 = computePreviewFrameSize(1000, 640, 'vertical-9-16')
    expect(preview9x16.height).toBe(640)
    expect(preview9x16.width).toBe(360)

    const preview16x9 = computePreviewFrameSize(640, 640, 'cinematic')
    expect(preview16x9.width).toBe(640)
    expect(preview16x9.height).toBe(360)
  })

  it('zooms tighter onto the selected agent or densest cluster in 9:16 and centers within the safe area', () => {
    const bounds = defaultCameraBounds(120, 72, 12, 40)
    const snap = makeSnapshot()
    const frame = {
      agents: snap.agents.map((a) => ({
        id: a.id,
        x: a.position.x,
        y: a.position.y,
        authoritativeX: a.position.x,
        authoritativeY: a.position.y,
        radius: a.radius,
        energy: a.energy,
        result: a.result,
        positionSource: 'exact' as const,
      })),
    }

    const selectedFocus = computeActionFocusTarget(frame, bounds, 'agent:ada', 'vertical-9-16')
    expect(selectedFocus.reason).toBe('selected')
    expect(selectedFocus.focusAgentId).toBe('agent:ada')
    expect(selectedFocus.worldX).toBe(24)
    expect(selectedFocus.worldY).toBe(20)

    const clusterFocus = computeActionFocusTarget(frame, bounds, null, 'vertical-9-16')
    expect(clusterFocus.reason).toBe('active-cluster')
    // Two agents are clustered near x=96..98 vs one at x=24, so cluster picks the denser front pair.
    expect(clusterFocus.worldX).toBeGreaterThan(90)

    const standardCam = computeLayoutCamera(bounds, 720, 1280, 'standard', selectedFocus)
    const verticalCam = computeLayoutCamera(bounds, 720, 1280, 'vertical-9-16', selectedFocus)
    expect(verticalCam.view.zoom).toBeGreaterThan(standardCam.view.zoom)

    const safe = computeSafeArea(720, 1280, 'vertical-9-16')
    // World focal point should project near the center of the safe zone (clear of bottom overlay card).
    const projectedY = 1280 / 2 + (selectedFocus.worldY * bounds.scale - verticalCam.view.centerY) * verticalCam.view.zoom
    expect(projectedY).toBeGreaterThanOrEqual(safe.y)
    expect(projectedY).toBeLessThanOrEqual(safe.y + safe.height)
  })

  it('smooths camera transitions and snaps immediately when reducedMotion is enabled', () => {
    const start = { centerX: 100, centerY: 100, zoom: 1 }
    const target = { centerX: 300, centerY: 200, zoom: 1.5 }
    const step = smoothCameraView(start, target, 100, false)
    expect(step.centerX).toBeGreaterThan(100)
    expect(step.centerX).toBeLessThan(300)

    const snapped = smoothCameraView(start, target, 16, true)
    expect(snapped).toEqual(target)

    const contain = computeMediaPlacement(1600, 900, 720, 1280, 'contain')
    expect(contain.destWidth).toBe(720)
    expect(contain.destHeight).toBeCloseTo(405, 1)

    const cover = computeMediaPlacement(1600, 900, 720, 1280, 'cover')
    expect(cover.sourceHeight).toBe(900)
    expect(cover.sourceWidth).toBeCloseTo(506.25, 1)
  })
})

describe('capability detection and format helpers', () => {
  it('reports actionable unsupported reasons when captureStream or MediaRecorder are absent', () => {
    const noStream = detectCaptureCapabilities({
      hasDocument: true,
      createCanvas: () => ({}),
      mediaRecorder: Object.assign(function FakeMR() {}, { isTypeSupported: () => true }),
      hasBlob: true,
      hasObjectUrl: true,
    })
    expect(noStream.supported).toBe(false)
    expect(noStream.unsupportedReasons.map((r) => r.code)).toEqual(['no-capture-stream'])

    const noRecorder = detectCaptureCapabilities({
      hasDocument: true,
      createCanvas: () => ({ captureStream: () => ({}) }),
      mediaRecorder: null,
      hasBlob: true,
      hasObjectUrl: true,
    })
    expect(noRecorder.supported).toBe(false)
    expect(noRecorder.unsupportedReasons.map((r) => r.code)).toContain('no-media-recorder')

    const noMime = detectCaptureCapabilities({
      hasDocument: true,
      createCanvas: () => ({ captureStream: () => ({}) }),
      mediaRecorder: Object.assign(function FakeMR() {}, {
        isTypeSupported: (m: string) => {
          if (m.includes('vp9')) throw new Error('boom')
          return false
        },
      }),
      hasBlob: true,
      hasObjectUrl: true,
    })
    expect(noMime.supported).toBe(false)
    expect(noMime.unsupportedReasons.map((r) => r.code)).toContain('no-supported-mime')
  })

  it('negotiates video-only formats honestly and builds clean filenames', () => {
    const caps = detectCaptureCapabilities({
      hasDocument: true,
      createCanvas: () => ({ captureStream: () => ({}) }),
      mediaRecorder: Object.assign(function FakeMR() {}, {
        isTypeSupported: (mime: string) => mime === 'video/webm;codecs=vp8' || mime === 'video/webm',
      }),
      hasBlob: true,
      hasObjectUrl: true,
    })
    expect(caps.supported).toBe(true)
    expect(caps.preferredMimeType).toBe('video/webm;codecs=vp8')
    expect(caps.limitations.length).toBeGreaterThan(0)

    const fallbackMp4 = negotiateMimeType(caps, 'mp4')
    expect(fallbackMp4.matchedPreference).toBe(false)
    expect(fallbackMp4.mimeType).toBe('video/webm;codecs=vp8')

    expect(formatVideoExtension('video/mp4;codecs=avc1.42E01E')).toBe('mp4')
    expect(formatVideoExtension('video/webm;codecs=vp9')).toBe('webm')
    expect(formatVideoFormatLabel('video/webm;codecs=vp9')).toBe('WebM (VP9)')
    expect(formatVideoFormatLabel('video/mp4;codecs=avc1.42E01E')).toBe('MP4 (H.264)')
    expect(formatVideoFormatLabel('')).toBe('Browser default')

    const filename = buildVideoFilename(
      'Co-op Gate Test',
      'vertical-9-16',
      'video/webm;codecs=vp9',
      'replay',
      new Date('2026-12-26T10:00:00Z'),
    )
    expect(filename).toBe('traitverse-co-op-gate-test-replay-9x16-2026-12-26T10-00-00.webm')
  })
})

describe('CaptureCompositor', () => {
  it('renders vertical 9:16 and cinematic 16:9 frames with exact canvas sizes and action overlays', () => {
    const mock = createMockCanvas2D()
    const compositor = new CaptureCompositor(mock.canvas)
    const interpolator = new SnapshotInterpolator()
    const snap = makeSnapshot()
    interpolator.push(snap, { paused: true, speed: 1, nowMs: 0 })
    const frame = interpolator.sample(0)

    compositor.render(
      {
        frame,
        latestSnapshot: snap,
        getTrail: (id) => interpolator.getTrail(id),
        metadata: TEST_META,
        layoutId: 'vertical-9-16',
        selectedAgentId: 'agent:ada',
        actionOverlay: {
          title: 'Ada',
          actionLabel: 'Flip switch',
          detail: 'Driven by progress (u=1.40)',
          accentColor: '#0072b2',
          energy: 0.72,
          statusTag: 'Active',
        },
        statusLabel: 'LIVE · t=12 · 0.4s',
        sourceKind: 'live',
        dialogueBubbles: [],
        showLabels: true,
        showBubbles: false,
        showTrails: true,
        showGrid: true,
        viewMode: 'spectator',
        highContrastLabels: false,
        reducedMotion: true,
      },
      0,
    )

    expect(mock.canvas.width).toBe(720)
    expect(mock.canvas.height).toBe(1280)
    expect(mock.fillTexts).toContain('9:16')
    expect(mock.fillTexts).toContain('Ada')
    expect(mock.fillTexts).toContain('Flip switch')
    expect(mock.drawOps[0] ?? 0).toBeGreaterThan(20)

    mock.fillTexts.length = 0
    compositor.render(
      {
        frame,
        latestSnapshot: snap,
        getTrail: () => [],
        metadata: TEST_META,
        layoutId: 'cinematic',
        selectedAgentId: 'agent:ada',
        actionOverlay: {
          title: 'Ada',
          actionLabel: 'Flip switch',
          detail: null,
          accentColor: '#0072b2',
          energy: 0.72,
          statusTag: 'Active',
        },
        statusLabel: 'REPLAY · t=12',
        sourceKind: 'replay',
        dialogueBubbles: [],
        showLabels: true,
        showBubbles: false,
        showTrails: false,
        showGrid: true,
        viewMode: 'knowledge',
        highContrastLabels: true,
        reducedMotion: true,
      },
      100,
    )
    expect(mock.canvas.width).toBe(1280)
    expect(mock.canvas.height).toBe(720)
    expect(mock.fillTexts.some((t) => t.includes('16:9'))).toBe(true)
    expect(mock.fillTexts).toContain('Agent knowledge view')
    compositor.destroy()
  })
})

describe('CanvasCaptureController', () => {
  it('records, reports actual negotiated format, downloads locally, and cleans up stream tracks', () => {
    let clockMs = 1000
    let rafId = 0
    let cancelledRaf = 0
    let clearedInterval = 0
    const downloads: { filename: string; size: number }[] = []
    const env = createFakeRecorderEnv({ mimeType: 'video/webm;codecs=vp8' })
    const controller = new CanvasCaptureController({
      capabilities: SUPPORTED_CAPS,
      createRecorder: env.createRecorder,
      now: () => clockMs,
      requestFrame: () => {
        rafId += 1
        return rafId
      },
      cancelFrame: () => {
        cancelledRaf += 1
      },
      setInterval: () => 42 as unknown as ReturnType<typeof setInterval>,
      clearInterval: () => {
        clearedInterval += 1
      },
      downloadBlob: (blob, filename) => {
        downloads.push({ filename, size: blob.size })
      },
    })

    let framesRendered = 0
    expect(
      controller.start({
        canvas: env.canvas,
        layoutId: 'vertical-9-16',
        scenarioName: 'Co-op Gate',
        sourceKind: 'replay',
        fps: 30,
        formatPreference: 'mp4',
        renderFrame: () => {
          framesRendered += 1
        },
      }),
    ).toBe(true)

    expect(controller.getState().phase).toBe('recording')
    expect(framesRendered).toBe(1)
    expect(env.harnessRef.current?.startCalledWith).toEqual([250])

    clockMs = 2600
    env.harnessRef.current?.emitChunk(2048, 'video/webm;codecs=vp8')
    expect(controller.stop()).toBe(true)

    const ready = controller.getState()
    expect(ready.phase).toBe('ready')
    expect(ready.result?.metadata.width).toBe(720)
    expect(ready.result?.metadata.height).toBe(1280)
    expect(ready.result?.metadata.actualMimeType).toBe('video/webm;codecs=vp8')
    expect(ready.result?.metadata.formatLabel).toBe('WebM (VP8)')
    expect(ready.result?.metadata.byteSize).toBe(2048)
    expect(ready.result?.metadata.durationMs).toBe(1600)
    expect(ready.warning).toContain('MP4')
    expect(env.harnessRef.current?.getStoppedTracks()).toBe(1)
    expect(env.harnessRef.current?.handlersCleared()).toBe(true)
    expect(cancelledRaf).toBeGreaterThanOrEqual(1)
    expect(clearedInterval).toBeGreaterThanOrEqual(1)

    const download = controller.downloadLastResult()
    expect(download.ok).toBe(true)
    expect(downloads).toHaveLength(1)
    expect(downloads[0]?.filename.endsWith('.webm')).toBe(true)

    controller.dispose()
  })

  it('cancels recording cleanly without emitting a blob and releases tracks', () => {
    const env = createFakeRecorderEnv({ autoStopOnStop: false })
    const controller = new CanvasCaptureController({
      capabilities: SUPPORTED_CAPS,
      createRecorder: env.createRecorder,
      requestFrame: () => 1,
      cancelFrame: () => {},
      setInterval: () => 1 as unknown as ReturnType<typeof setInterval>,
      clearInterval: () => {},
    })

    controller.start({
      canvas: env.canvas,
      layoutId: 'cinematic',
      scenarioName: 'Cancel Test',
      sourceKind: 'live',
      renderFrame: () => {},
    })
    env.harnessRef.current?.emitChunk(1024, 'video/webm')
    expect(controller.cancel()).toBe(true)
    expect(env.harnessRef.current?.getStoppedTracks()).toBe(1)

    // Delayed onstop arrives after cancel: must discard chunks and stay cancelled.
    env.harnessRef.current?.finishStop()
    expect(controller.getState().phase).toBe('cancelled')
    expect(controller.getState().result).toBeNull()
    expect(env.harnessRef.current?.handlersCleared()).toBe(true)
    controller.dispose()
  })

  it('reports errors on empty output, recorder start failure, and unsupported browsers', () => {
    const emptyEnv = createFakeRecorderEnv()
    const emptyController = new CanvasCaptureController({
      capabilities: SUPPORTED_CAPS,
      createRecorder: emptyEnv.createRecorder,
      requestFrame: () => 1,
      cancelFrame: () => {},
      setInterval: () => 1 as unknown as ReturnType<typeof setInterval>,
      clearInterval: () => {},
    })
    emptyController.start({
      canvas: emptyEnv.canvas,
      layoutId: 'cinematic',
      scenarioName: 'Empty',
      sourceKind: 'live',
      renderFrame: () => {},
    })
    emptyController.stop()
    expect(emptyController.getState().phase).toBe('error')
    expect(emptyController.getState().error).toContain('No video data')
    expect(emptyEnv.harnessRef.current?.getStoppedTracks()).toBe(1)

    const throwEnv = createFakeRecorderEnv({ startThrows: 'NotSupportedError' })
    const throwController = new CanvasCaptureController({
      capabilities: SUPPORTED_CAPS,
      createRecorder: throwEnv.createRecorder,
      requestFrame: () => 1,
      cancelFrame: () => {},
      setInterval: () => 1 as unknown as ReturnType<typeof setInterval>,
      clearInterval: () => {},
    })
    expect(
      throwController.start({
        canvas: throwEnv.canvas,
        layoutId: 'standard',
        scenarioName: 'Fail',
        sourceKind: 'live',
        renderFrame: () => {},
      }),
    ).toBe(false)
    expect(throwController.getState().phase).toBe('error')
    expect(throwEnv.harnessRef.current?.getStoppedTracks()).toBe(1)

    const unsupportedCaps = detectCaptureCapabilities({ hasDocument: false })
    const unsupportedController = new CanvasCaptureController({ capabilities: unsupportedCaps })
    expect(unsupportedController.getState().phase).toBe('unsupported')
    expect(
      unsupportedController.start({
        canvas: emptyEnv.canvas,
        layoutId: 'vertical-9-16',
        scenarioName: 'No Support',
        sourceKind: 'live',
        renderFrame: () => {},
      }),
    ).toBe(false)
    expect(unsupportedController.getState().phase).toBe('unsupported')
  })

  it('cleans up active tracks and handlers if disposed mid-recording', () => {
    const env = createFakeRecorderEnv({ autoStopOnStop: false })
    const controller = new CanvasCaptureController({
      capabilities: SUPPORTED_CAPS,
      createRecorder: env.createRecorder,
      requestFrame: () => 1,
      cancelFrame: () => {},
      setInterval: () => 1 as unknown as ReturnType<typeof setInterval>,
      clearInterval: () => {},
    })
    controller.start({
      canvas: env.canvas,
      layoutId: 'vertical-9-16',
      scenarioName: 'Dispose',
      sourceKind: 'live',
      renderFrame: () => {},
    })
    controller.dispose()
    expect(env.harnessRef.current?.getStoppedTracks()).toBe(1)
    expect(env.harnessRef.current?.handlersCleared()).toBe(true)
  })
})
