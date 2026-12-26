import {
  buildVideoFilename,
  detectCaptureCapabilities,
  formatVideoFormatLabel,
  negotiateMimeType,
} from './capabilities'
import type { CaptureCapabilityReport, CaptureFormatPreference } from './capabilities'
import { getLayoutSpec } from './layouts'
import type { PresentationLayoutId } from './layouts'

export type CapturePhase =
  | 'idle'
  | 'unsupported'
  | 'recording'
  | 'finalizing'
  | 'ready'
  | 'cancelled'
  | 'error'

export interface CaptureMetadata {
  readonly layoutId: PresentationLayoutId
  readonly width: number
  readonly height: number
  readonly fps: number
  readonly requestedMimeType: string | null
  readonly actualMimeType: string
  readonly formatLabel: string
  readonly durationMs: number
  readonly frameCount: number
  readonly byteSize: number
  readonly sourceKind: 'live' | 'replay'
  readonly startedAtMs: number
  readonly endedAtMs: number
}

export interface CaptureResult {
  readonly blob: Blob
  readonly filename: string
  readonly metadata: CaptureMetadata
}

export interface CaptureState {
  readonly phase: CapturePhase
  readonly capabilities: CaptureCapabilityReport
  readonly elapsedMs: number
  readonly recordedBytes: number
  readonly frameCount: number
  readonly activeMimeType: string | null
  readonly activeFormatLabel: string | null
  readonly width: number | null
  readonly height: number | null
  readonly fps: number | null
  readonly layoutId: PresentationLayoutId | null
  readonly sourceKind: 'live' | 'replay' | null
  readonly result: CaptureResult | null
  readonly error: string | null
  readonly warning: string | null
}

export interface CaptureTrackLike {
  stop(): void
}

export interface CaptureStreamLike {
  getTracks(): readonly CaptureTrackLike[]
}

export interface CapturableCanvasLike {
  captureStream(frameRate?: number): CaptureStreamLike
}

export interface MediaRecorderDataEventLike {
  readonly data: Blob
}

export interface MediaRecorderErrorEventLike {
  readonly error?: { readonly message?: string | undefined } | undefined
}

export interface MediaRecorderLike {
  readonly state: 'inactive' | 'recording' | 'paused'
  readonly mimeType: string
  ondataavailable: ((event: MediaRecorderDataEventLike) => void) | null
  onstop: (() => void) | null
  onerror: ((event: MediaRecorderErrorEventLike) => void) | null
  start(timeslice?: number): void
  stop(): void
}

export interface StartCaptureOptions {
  readonly canvas: CapturableCanvasLike
  readonly layoutId: PresentationLayoutId
  readonly scenarioName: string
  readonly sourceKind: 'live' | 'replay'
  readonly fps?: number | undefined
  readonly formatPreference?: CaptureFormatPreference | undefined
  readonly videoBitsPerSecond?: number | undefined
  readonly maxDurationMs?: number | undefined
  readonly renderFrame: (nowMs: number) => void
}

export interface CaptureControllerEnv {
  readonly capabilities?: CaptureCapabilityReport | undefined
  readonly createRecorder?:
    | ((stream: CaptureStreamLike, options: { mimeType?: string; videoBitsPerSecond?: number }) => MediaRecorderLike)
    | undefined
  readonly now?: (() => number) | undefined
  readonly requestFrame?: ((callback: (nowMs: number) => void) => number) | undefined
  readonly cancelFrame?: ((handle: number) => void) | undefined
  readonly setInterval?: ((callback: () => void, ms: number) => ReturnType<typeof setInterval>) | undefined
  readonly clearInterval?: ((handle: ReturnType<typeof setInterval>) => void) | undefined
  readonly downloadBlob?: ((blob: Blob, filename: string) => void) | undefined
}

const DEFAULT_MAX_DURATION_MS = 5 * 60 * 1000
const DEFAULT_TIMESLICE_MS = 250
const DEFAULT_PROGRESS_INTERVAL_MS = 120

function defaultDownloadBlob(blob: Blob, filename: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('Local video downloads require a browser document with Blob URL support.')
  }
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.style.display = 'none'
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  setTimeout(() => {
    URL.revokeObjectURL(url)
  }, 1500)
}

function defaultCreateRecorder(
  stream: CaptureStreamLike,
  options: { mimeType?: string; videoBitsPerSecond?: number },
): MediaRecorderLike {
  const recorderOptions: MediaRecorderOptions = {}
  if (options.mimeType) recorderOptions.mimeType = options.mimeType
  if (options.videoBitsPerSecond) recorderOptions.videoBitsPerSecond = options.videoBitsPerSecond
  return new MediaRecorder(stream as unknown as MediaStream, recorderOptions) as unknown as MediaRecorderLike
}

function normalizeMime(value: string | null | undefined): string {
  return typeof value === 'string' ? value.trim() : ''
}

interface ActiveSession {
  readonly recorder: MediaRecorderLike
  readonly stream: CaptureStreamLike
  readonly chunks: Blob[]
  readonly layoutId: PresentationLayoutId
  readonly scenarioName: string
  readonly sourceKind: 'live' | 'replay'
  readonly width: number
  readonly height: number
  readonly fps: number
  readonly requestedMimeType: string | null
  readonly startedAtMs: number
  readonly maxDurationMs: number
  readonly renderFrame: (nowMs: number) => void
  readonly warning: string | null
  firstChunkMimeType: string
  recordedBytes: number
  frameCount: number
  rafHandle: number | null
  intervalHandle: ReturnType<typeof setInterval> | null
  cancelled: boolean
  cleanedUp: boolean
  stopping: boolean
  finalized: boolean
}

/**
 * Framework-agnostic MediaRecorder controller for canvas capture.
 * Runs entirely on presentation/media timers and rAF — never stepping,
 * pausing, or mutating simulation ticks.
 */
export class CanvasCaptureController {
  private readonly capabilities: CaptureCapabilityReport
  private readonly createRecorder: (
    stream: CaptureStreamLike,
    options: { mimeType?: string; videoBitsPerSecond?: number },
  ) => MediaRecorderLike
  private readonly now: () => number
  private readonly requestFrame: (callback: (nowMs: number) => void) => number
  private readonly cancelFrame: (handle: number) => void
  private readonly scheduleInterval: (callback: () => void, ms: number) => ReturnType<typeof setInterval>
  private readonly unscheduleInterval: (handle: ReturnType<typeof setInterval>) => void
  private readonly downloadBlob: (blob: Blob, filename: string) => void

  private readonly listeners = new Set<() => void>()
  private session: ActiveSession | null = null
  private state: CaptureState
  private disposed = false

  constructor(env?: CaptureControllerEnv) {
    this.capabilities = env?.capabilities ?? detectCaptureCapabilities()
    this.createRecorder = env?.createRecorder ?? defaultCreateRecorder
    this.now = env?.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()))
    this.requestFrame =
      env?.requestFrame ??
      ((cb) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(cb) : Number(setTimeout(() => cb(this.now()), 16))))
    this.cancelFrame =
      env?.cancelFrame ??
      ((handle) => {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(handle)
        else clearTimeout(handle)
      })
    this.scheduleInterval = env?.setInterval ?? ((cb, ms) => setInterval(cb, ms))
    this.unscheduleInterval = env?.clearInterval ?? ((handle) => clearInterval(handle))
    this.downloadBlob = env?.downloadBlob ?? defaultDownloadBlob

    this.state = {
      phase: this.capabilities.supported ? 'idle' : 'unsupported',
      capabilities: this.capabilities,
      elapsedMs: 0,
      recordedBytes: 0,
      frameCount: 0,
      activeMimeType: null,
      activeFormatLabel: null,
      width: null,
      height: null,
      fps: null,
      layoutId: null,
      sourceKind: null,
      result: null,
      error: null,
      warning: null,
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getState = (): CaptureState => {
    return this.state
  }

  private emit(patch: Partial<CaptureState>): void {
    if (this.disposed) return
    this.state = { ...this.state, ...patch }
    for (const listener of this.listeners) {
      listener()
    }
  }

  private stopStreamTracks(stream: CaptureStreamLike): void {
    for (const track of stream.getTracks()) {
      try {
        track.stop()
      } catch {
        // Ignore already-stopped track errors during cleanup.
      }
    }
  }

  private cleanupSession(session: ActiveSession): void {
    if (session.cleanedUp) return
    session.cleanedUp = true

    if (session.rafHandle !== null) {
      this.cancelFrame(session.rafHandle)
      session.rafHandle = null
    }
    if (session.intervalHandle !== null) {
      this.unscheduleInterval(session.intervalHandle)
      session.intervalHandle = null
    }

    session.recorder.ondataavailable = null
    session.recorder.onstop = null
    session.recorder.onerror = null
    this.stopStreamTracks(session.stream)

    if (this.session === session) {
      this.session = null
    }
  }

  start(options: StartCaptureOptions): boolean {
    if (this.disposed) return false
    if (!this.capabilities.supported) {
      this.emit({ phase: 'unsupported', error: this.capabilities.unsupportedReasons[0]?.summary ?? 'Video capture is unsupported in this browser.' })
      return false
    }
    if (this.session) {
      return false
    }

    const spec = getLayoutSpec(options.layoutId)
    const fps = Math.max(10, Math.min(60, Math.round(options.fps ?? spec.recommendedFps)))
    const negotiated = negotiateMimeType(this.capabilities, options.formatPreference ?? 'auto')
    const warningParts: string[] = []
    if (!negotiated.matchedPreference && options.formatPreference && options.formatPreference !== 'auto') {
      const actualLabel = negotiated.mimeType ? formatVideoFormatLabel(negotiated.mimeType) : 'browser default'
      warningParts.push(
        `Requested ${options.formatPreference.toUpperCase()}, but this browser reported no matching encoder. Using ${actualLabel}.`,
      )
    }

    let stream: CaptureStreamLike | null = null
    let recorder: MediaRecorderLike | null = null

    try {
      // Paint frame 0 before starting capture so exported clips never begin blank.
      options.renderFrame(this.now())
      stream = options.canvas.captureStream(fps)
      const recorderOptions: { mimeType?: string; videoBitsPerSecond?: number } = {
        videoBitsPerSecond: options.videoBitsPerSecond ?? spec.defaultVideoBitsPerSecond,
      }
      if (negotiated.mimeType) {
        recorderOptions.mimeType = negotiated.mimeType
      }
      recorder = this.createRecorder(stream, recorderOptions)
    } catch (error) {
      if (stream) this.stopStreamTracks(stream)
      const detail = error instanceof Error ? error.message : 'Unable to start canvas video recorder.'
      this.emit({
        phase: 'error',
        error: `Could not initialize video recording: ${detail}. Simulation and replay remain usable.`,
        warning: null,
      })
      return false
    }

    const startedAtMs = this.now()
    const session: ActiveSession = {
      recorder,
      stream,
      chunks: [],
      layoutId: options.layoutId,
      scenarioName: options.scenarioName,
      sourceKind: options.sourceKind,
      width: spec.exportWidth,
      height: spec.exportHeight,
      fps,
      requestedMimeType: negotiated.mimeType,
      startedAtMs,
      maxDurationMs: options.maxDurationMs ?? DEFAULT_MAX_DURATION_MS,
      renderFrame: options.renderFrame,
      warning: warningParts.length > 0 ? warningParts.join(' ') : null,
      firstChunkMimeType: '',
      recordedBytes: 0,
      frameCount: 1,
      rafHandle: null,
      intervalHandle: null,
      cancelled: false,
      cleanedUp: false,
      stopping: false,
      finalized: false,
    }
    this.session = session

    recorder.ondataavailable = (event) => {
      if (session.cancelled || session.finalized || this.disposed) return
      if (!event.data || event.data.size === 0) return
      if (!session.firstChunkMimeType && event.data.type) {
        session.firstChunkMimeType = event.data.type
      }
      session.chunks.push(event.data)
      session.recordedBytes += event.data.size
    }

    recorder.onerror = (event) => {
      if (session.finalized || session.cancelled) return
      session.finalized = true
      this.cleanupSession(session)
      session.chunks.length = 0
      const detail = event.error?.message || 'MediaRecorder reported an encoding error.'
      this.emit({
        phase: 'error',
        error: `${detail} Simulation and replay remain usable.`,
        elapsedMs: Math.max(0, this.now() - session.startedAtMs),
        recordedBytes: 0,
        frameCount: session.frameCount,
      })
    }

    recorder.onstop = () => {
      if (session.finalized) return
      session.finalized = true
      const endedAtMs = this.now()
      const wasCancelled = session.cancelled
      const actualMimeType =
        normalizeMime(session.recorder.mimeType) ||
        normalizeMime(session.firstChunkMimeType) ||
        normalizeMime(session.requestedMimeType)
      const assembledChunks = wasCancelled ? [] : [...session.chunks]
      const warning = session.warning
      const frameCount = session.frameCount
      this.cleanupSession(session)
      session.chunks.length = 0

      if (wasCancelled || this.disposed) {
        this.emit({
          phase: 'cancelled',
          elapsedMs: 0,
          recordedBytes: 0,
          frameCount: 0,
          activeMimeType: null,
          activeFormatLabel: null,
          result: null,
          error: null,
          warning: null,
        })
        return
      }

      const blob = new Blob(
        assembledChunks,
        actualMimeType ? { type: actualMimeType } : undefined,
      )
      if (blob.size === 0) {
        this.emit({
          phase: 'error',
          error: 'No video data was produced by MediaRecorder. Try recording a slightly longer clip or switching browsers.',
          elapsedMs: Math.max(0, endedAtMs - session.startedAtMs),
          recordedBytes: 0,
          frameCount,
          result: null,
        })
        return
      }

      const formatLabel = formatVideoFormatLabel(actualMimeType)
      const filename = buildVideoFilename(
        session.scenarioName,
        session.layoutId,
        actualMimeType,
        session.sourceKind,
      )
      const mismatchWarning =
        session.requestedMimeType &&
        actualMimeType &&
        session.requestedMimeType.toLowerCase() !== actualMimeType.toLowerCase()
          ? `Requested ${formatVideoFormatLabel(session.requestedMimeType)}, recorded actual format ${formatLabel}.`
          : null

      const combinedWarning = [warning, mismatchWarning].filter(Boolean).join(' ') || null
      const result: CaptureResult = {
        blob,
        filename,
        metadata: {
          layoutId: session.layoutId,
          width: session.width,
          height: session.height,
          fps: session.fps,
          requestedMimeType: session.requestedMimeType,
          actualMimeType: actualMimeType || 'application/octet-stream',
          formatLabel,
          durationMs: Math.max(0, Math.round(endedAtMs - session.startedAtMs)),
          frameCount,
          byteSize: blob.size,
          sourceKind: session.sourceKind,
          startedAtMs: session.startedAtMs,
          endedAtMs,
        },
      }

      this.emit({
        phase: 'ready',
        elapsedMs: result.metadata.durationMs,
        recordedBytes: blob.size,
        frameCount,
        activeMimeType: result.metadata.actualMimeType,
        activeFormatLabel: formatLabel,
        width: session.width,
        height: session.height,
        fps: session.fps,
        layoutId: session.layoutId,
        sourceKind: session.sourceKind,
        result,
        error: null,
        warning: combinedWarning,
      })
    }

    try {
      recorder.start(DEFAULT_TIMESLICE_MS)
    } catch (error) {
      this.cleanupSession(session)
      const detail = error instanceof Error ? error.message : 'Unable to start MediaRecorder.'
      this.emit({
        phase: 'error',
        error: `Could not begin recording: ${detail}. Simulation and replay remain usable.`,
      })
      return false
    }

    const activeMimeType = normalizeMime(recorder.mimeType) || normalizeMime(negotiated.mimeType)
    this.emit({
      phase: 'recording',
      elapsedMs: 0,
      recordedBytes: 0,
      frameCount: 1,
      activeMimeType: activeMimeType || null,
      activeFormatLabel: activeMimeType ? formatVideoFormatLabel(activeMimeType) : 'Browser default',
      width: session.width,
      height: session.height,
      fps: session.fps,
      layoutId: session.layoutId,
      sourceKind: session.sourceKind,
      result: null,
      error: null,
      warning: session.warning,
    })

    const pump = (nowMs: number) => {
      if (session.cleanedUp || session.finalized || session.cancelled || this.disposed) return
      try {
        session.renderFrame(nowMs)
        session.frameCount += 1
      } catch (error) {
        session.cancelled = true
        session.finalized = true
        this.cleanupSession(session)
        session.chunks.length = 0
        try {
          if (session.recorder.state !== 'inactive') session.recorder.stop()
        } catch {
          // Ignore recorder stop errors after render failure.
        }
        const detail = error instanceof Error ? error.message : 'Capture frame render failed.'
        this.emit({
          phase: 'error',
          error: `Capture stopped after frame render error: ${detail}. Simulation and replay remain usable.`,
        })
        return
      }
      session.rafHandle = this.requestFrame(pump)
    }
    session.rafHandle = this.requestFrame(pump)

    session.intervalHandle = this.scheduleInterval(() => {
      if (session.cleanedUp || session.finalized || this.disposed) return
      const elapsedMs = Math.max(0, Math.round(this.now() - session.startedAtMs))
      const liveMime = normalizeMime(session.recorder.mimeType) || normalizeMime(session.firstChunkMimeType)
      this.emit({
        elapsedMs,
        recordedBytes: session.recordedBytes,
        frameCount: session.frameCount,
        ...(liveMime
          ? {
              activeMimeType: liveMime,
              activeFormatLabel: formatVideoFormatLabel(liveMime),
            }
          : {}),
      })
      if (!session.stopping && elapsedMs >= session.maxDurationMs) {
        this.stop()
      }
    }, DEFAULT_PROGRESS_INTERVAL_MS)

    return true
  }

  stop(): boolean {
    const session = this.session
    if (!session || session.stopping || session.finalized || session.cancelled) return false
    session.stopping = true
    if (session.rafHandle !== null) {
      this.cancelFrame(session.rafHandle)
      session.rafHandle = null
    }
    if (session.intervalHandle !== null) {
      this.unscheduleInterval(session.intervalHandle)
      session.intervalHandle = null
    }
    this.emit({ phase: 'finalizing' })
    try {
      if (session.recorder.state !== 'inactive') {
        session.recorder.stop()
      } else {
        // Synthesize finalization if recorder already transitioned to inactive.
        session.recorder.onstop?.()
      }
    } catch (error) {
      session.finalized = true
      this.cleanupSession(session)
      session.chunks.length = 0
      const detail = error instanceof Error ? error.message : 'Unable to finalize video recording.'
      this.emit({
        phase: 'error',
        error: `Failed to finalize recording: ${detail}.`,
      })
      return false
    }
    return true
  }

  cancel(): boolean {
    const session = this.session
    if (!session || session.finalized) return false
    session.cancelled = true
    session.stopping = true
    if (session.rafHandle !== null) {
      this.cancelFrame(session.rafHandle)
      session.rafHandle = null
    }
    if (session.intervalHandle !== null) {
      this.unscheduleInterval(session.intervalHandle)
      session.intervalHandle = null
    }
    try {
      if (session.recorder.state !== 'inactive') {
        session.recorder.stop()
      } else {
        session.finalized = true
        this.cleanupSession(session)
        session.chunks.length = 0
        this.emit({
          phase: 'cancelled',
          elapsedMs: 0,
          recordedBytes: 0,
          frameCount: 0,
          activeMimeType: null,
          activeFormatLabel: null,
          result: null,
          error: null,
          warning: null,
        })
        return true
      }
    } catch {
      session.finalized = true
      this.cleanupSession(session)
      session.chunks.length = 0
      this.emit({
        phase: 'cancelled',
        elapsedMs: 0,
        recordedBytes: 0,
        frameCount: 0,
        activeMimeType: null,
        activeFormatLabel: null,
        result: null,
        error: null,
        warning: null,
      })
      return true
    }
    // Ensure tracks are stopped immediately even if onstop is delayed.
    this.stopStreamTracks(session.stream)
    return true
  }

  clearResult(): void {
    if (this.session) return
    this.emit({
      phase: this.capabilities.supported ? 'idle' : 'unsupported',
      elapsedMs: 0,
      recordedBytes: 0,
      frameCount: 0,
      activeMimeType: null,
      activeFormatLabel: null,
      width: null,
      height: null,
      fps: null,
      layoutId: null,
      sourceKind: null,
      result: null,
      error: null,
      warning: null,
    })
  }

  downloadLastResult(): { readonly ok: true; readonly filename: string } | { readonly ok: false; readonly error: string } {
    const result = this.state.result
    if (!result) {
      return { ok: false, error: 'No completed recording is ready to download.' }
    }
    try {
      this.downloadBlob(result.blob, result.filename)
      return { ok: true, filename: result.filename }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to trigger local video download.'
      this.emit({ error: message })
      return { ok: false, error: message }
    }
  }

  dispose(): void {
    if (this.disposed) return
    const active = this.session
    if (active) {
      active.cancelled = true
      active.finalized = true
      try {
        if (active.recorder.state !== 'inactive') {
          active.recorder.stop()
        }
      } catch {
        // Best-effort shutdown on dispose.
      }
      this.cleanupSession(active)
      active.chunks.length = 0
    }
    this.disposed = true
    this.listeners.clear()
  }
}
