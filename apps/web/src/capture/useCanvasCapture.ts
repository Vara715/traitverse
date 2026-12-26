import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { SnapshotInterpolator } from '@traitverse/renderer/index'
import type {
  ArenaViewMode,
  DialogueBubble,
  PlaybackSpeed,
  RendererMetadata,
} from '@traitverse/renderer/index'
import {
  CanvasCaptureController,
  CaptureCompositor,
  detectCaptureCapabilities,
} from '@traitverse/renderer/capture/index'
import type {
  CapturableCanvasLike,
  CaptureFormatPreference,
  CaptureState,
  PresentationLayoutId,
} from '@traitverse/renderer/capture/index'
import type { AgentId, Snapshot } from '@traitverse/schema/index'
import { deriveActionOverlay, deriveStatusLabel } from './actionSummary'

export interface CaptureFrameSourceSnapshot {
  readonly snapshot: Snapshot | null
  readonly paused: boolean
  readonly speed: PlaybackSpeed
  readonly tick: number
  readonly throughTick: number | null
}

export interface CaptureFrameSource {
  readonly sourceKind: 'live' | 'replay'
  readonly subscribe: (listener: () => void) => () => void
  readonly getSnapshot: () => CaptureFrameSourceSnapshot
}

export interface UseCanvasCaptureOptions {
  readonly source: CaptureFrameSource
  readonly metadata: RendererMetadata
  readonly layoutId: PresentationLayoutId
  readonly selectedAgentId: AgentId | null
  readonly actionNames?: ReadonlyMap<string, string> | null | undefined
  readonly dialogueBubbles: readonly DialogueBubble[]
  readonly showLabels: boolean
  readonly showBubbles: boolean
  readonly showTrails: boolean
  readonly showGrid: boolean
  readonly viewMode: ArenaViewMode
  readonly highContrastLabels: boolean
  readonly reducedMotion: boolean
}

export interface StartRecordingParams {
  readonly fps: number
  readonly formatPreference: CaptureFormatPreference
}

export interface CanvasCaptureHookResult {
  readonly state: CaptureState
  readonly previewUrl: string | null
  readonly canRecord: boolean
  readonly isRecording: boolean
  readonly isBusy: boolean
  readonly startRecording: (params: StartRecordingParams) => boolean
  readonly stopRecording: () => boolean
  readonly cancelRecording: () => boolean
  readonly downloadRecording: () => { readonly ok: true; readonly filename: string } | { readonly ok: false; readonly error: string }
  readonly clearResult: () => void
}

const FALLBACK_CAPABILITIES = detectCaptureCapabilities({ hasDocument: false })
const EMPTY_CAPTURE_STATE: CaptureState = {
  phase: FALLBACK_CAPABILITIES.supported ? 'idle' : 'unsupported',
  capabilities: FALLBACK_CAPABILITIES,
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
const NOOP_SUBSCRIBE = () => () => {}

/**
 * Presentation-only hook connecting a read-only snapshot source (live run or
 * replay player) to CaptureCompositor + CanvasCaptureController.
 * Never steps, pauses, resumes, resets, or mutates simulation state.
 */
export function useCanvasCapture(options: UseCanvasCaptureOptions): CanvasCaptureHookResult {
  const [controllerSlot] = useState(() => {
    let current: CanvasCaptureController | null = null
    const listeners = new Set<() => void>()
    const notify = () => {
      for (const listener of listeners) listener()
    }
    return {
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
      get: () => current,
      mount: () => {
        current = new CanvasCaptureController()
        notify()
        return () => {
          const previous = current
          current = null
          previous?.dispose()
          notify()
        }
      },
    }
  })
  useEffect(() => controllerSlot.mount(), [controllerSlot])

  const controller = useSyncExternalStore(controllerSlot.subscribe, controllerSlot.get, controllerSlot.get)
  const state = useSyncExternalStore(
    controller ? controller.subscribe : NOOP_SUBSCRIBE,
    controller ? controller.getState : () => EMPTY_CAPTURE_STATE,
    () => EMPTY_CAPTURE_STATE,
  )

  const latestRef = useRef(options)
  useEffect(() => {
    latestRef.current = options
  })

  // Dedicated read-only interpolator & compositor for capture (independent of Phaser & simulation ticks).
  const interpolatorRef = useRef<SnapshotInterpolator | null>(null)
  const lastPushedSnapshotRef = useRef<Snapshot | null>(null)
  const compositorRef = useRef<CaptureCompositor | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  useEffect(() => {
    const interpolator = new SnapshotInterpolator()
    interpolatorRef.current = interpolator
    return () => {
      interpolator.clear()
      lastPushedSnapshotRef.current = null
      interpolatorRef.current = null
    }
  }, [])

  useEffect(() => {
    interpolatorRef.current?.setReducedMotion(options.reducedMotion, performance.now())
  }, [options.reducedMotion])

  // Subscribe read-only to whichever snapshot source is active (live client or replay player).
  const source = options.source
  useEffect(() => {
    const interpolator = interpolatorRef.current
    if (!interpolator) return
    interpolator.clear()
    lastPushedSnapshotRef.current = null
    compositorRef.current?.resetCamera()

    const pushSnapshot = (forceImmediate: boolean) => {
      const current = source.getSnapshot()
      if (!current.snapshot) return
      const previous = lastPushedSnapshotRef.current
      if (!forceImmediate && current.snapshot === previous) {
        interpolator.setPlayback(current.paused, current.speed, performance.now())
        return
      }
      const jumpedBackward =
        previous !== null &&
        current.snapshot.runId === previous.runId &&
        current.snapshot.tick < previous.tick
      lastPushedSnapshotRef.current = current.snapshot
      interpolator.push(current.snapshot, {
        paused: current.paused,
        speed: current.speed,
        immediate: forceImmediate || current.paused || jumpedBackward,
        nowMs: performance.now(),
      })
    }

    pushSnapshot(true)
    return source.subscribe(() => pushSnapshot(false))
  }, [source])

  // Manage preview Object URL lifecycle cleanly to prevent memory leaks.
  const [previewEntry, setPreviewEntry] = useState<{ readonly blob: Blob; readonly url: string } | null>(null)
  useEffect(() => {
    const blob = state.result?.blob ?? null
    if (!blob || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      return
    }
    let active = true
    const url = URL.createObjectURL(blob)
    queueMicrotask(() => {
      if (active) setPreviewEntry({ blob, url })
    })
    return () => {
      active = false
      URL.revokeObjectURL(url)
    }
  }, [state.result])
  const previewUrl =
    state.result?.blob && previewEntry?.blob === state.result.blob ? previewEntry.url : null

  // Ensure compositor cleans up on unmount.
  useEffect(() => {
    return () => {
      compositorRef.current?.destroy()
      compositorRef.current = null
      canvasRef.current = null
    }
  }, [])

  const ensureCompositor = useCallback((): { canvas: HTMLCanvasElement; compositor: CaptureCompositor } | null => {
    if (typeof document === 'undefined') return null
    if (canvasRef.current && compositorRef.current) {
      return { canvas: canvasRef.current, compositor: compositorRef.current }
    }
    const canvas = document.createElement('canvas')
    const compositor = new CaptureCompositor(canvas)
    canvasRef.current = canvas
    compositorRef.current = compositor
    return { canvas, compositor }
  }, [])

  const startRecording = useCallback((params: StartRecordingParams): boolean => {
    if (!controller) return false
    const setup = ensureCompositor()
    const interpolator = interpolatorRef.current
    if (!setup || !interpolator) return false

    // Reset presentation camera damping when starting a new recording so frame 0 lands on focus.
    setup.compositor.resetCamera()

    const renderFrame = (nowMs: number) => {
      const current = latestRef.current
      const sourceState = current.source.getSnapshot()
      if (sourceState.snapshot && sourceState.snapshot !== lastPushedSnapshotRef.current) {
        const previous = lastPushedSnapshotRef.current
        const jumpedBackward =
          previous !== null &&
          sourceState.snapshot.runId === previous.runId &&
          sourceState.snapshot.tick < previous.tick
        lastPushedSnapshotRef.current = sourceState.snapshot
        interpolator.push(sourceState.snapshot, {
          paused: sourceState.paused,
          speed: sourceState.speed,
          immediate: sourceState.paused || jumpedBackward,
          nowMs,
        })
      }
      const frame = interpolator.sample(nowMs)
      const latestSnapshot = interpolator.getLatestSnapshot()
      const actionOverlay = deriveActionOverlay(
        latestSnapshot,
        current.metadata,
        current.selectedAgentId,
        current.actionNames,
      )
      const statusLabel = deriveStatusLabel({
        sourceKind: current.source.sourceKind,
        tick: frame?.tick ?? sourceState.tick,
        throughTick: sourceState.throughTick,
        paused: sourceState.paused,
      })

      setup.compositor.render(
        {
          frame,
          latestSnapshot,
          getTrail: (agentId) => interpolator.getTrail(agentId),
          metadata: current.metadata,
          layoutId: current.layoutId,
          selectedAgentId: current.selectedAgentId,
          actionOverlay,
          statusLabel,
          sourceKind: current.source.sourceKind,
          dialogueBubbles: current.source.sourceKind === 'live' ? current.dialogueBubbles : [],
          showLabels: current.showLabels,
          showBubbles: current.showBubbles && current.source.sourceKind === 'live',
          showTrails: current.showTrails,
          showGrid: current.showGrid,
          viewMode: current.viewMode,
          highContrastLabels: current.highContrastLabels,
          reducedMotion: current.reducedMotion,
        },
        nowMs,
      )
    }

    return controller.start({
      canvas: setup.canvas as unknown as CapturableCanvasLike,
      layoutId: latestRef.current.layoutId,
      scenarioName: latestRef.current.metadata.scenarioName ?? 'arena',
      sourceKind: latestRef.current.source.sourceKind,
      fps: params.fps,
      formatPreference: params.formatPreference,
      renderFrame,
    })
  }, [controller, ensureCompositor])

  const stopRecording = useCallback(() => {
    return controller?.stop() ?? false
  }, [controller])

  const cancelRecording = useCallback(() => {
    return controller?.cancel() ?? false
  }, [controller])

  const downloadRecording = useCallback(() => {
    if (!controller) {
      return { ok: false as const, error: 'Capture controller is not initialized.' }
    }
    return controller.downloadLastResult()
  }, [controller])

  const clearResult = useCallback(() => {
    controller?.clearResult()
  }, [controller])

  const isRecording = state.phase === 'recording'
  const isBusy = state.phase === 'recording' || state.phase === 'finalizing'
  const canRecord = state.capabilities.supported && !isBusy && options.source.getSnapshot().snapshot !== null

  return {
    state,
    previewUrl,
    canRecord,
    isRecording,
    isBusy,
    startRecording,
    stopRecording,
    cancelRecording,
    downloadRecording,
    clearResult,
  }
}
