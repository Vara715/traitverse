import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import {
  DEFAULT_WORLD_PADDING_PX,
  DEFAULT_WORLD_SCALE,
  createArenaRenderer,
  defaultCameraBounds,
} from '@traitverse/renderer/index'
import type {
  ArenaRenderer,
  ArenaViewMode,
  CameraState,
  DialogueBubble,
  PlacementPreview,
  RenderStats,
  RendererMetadata,
  WorldPoint,
} from '@traitverse/renderer/index'
import {
  computeActionFocusTarget,
  computeLayoutCamera,
  smoothCameraView,
} from '@traitverse/renderer/capture/index'
import type {
  CompositorActionOverlay,
  PresentationLayoutId,
} from '@traitverse/renderer/capture/index'
import type { AgentId, Snapshot } from '@traitverse/schema/index'
import type { SimulationClient } from '../simulation-client/index'
import type { SpeedMultiplier } from '../worker/index'

export interface ArenaCanvasProps {
  readonly client: SimulationClient | null
  readonly useExternalSnapshot?: boolean | undefined
  readonly externalSnapshot?: Snapshot | null | undefined
  readonly externalPaused?: boolean | undefined
  readonly externalSpeed?: SpeedMultiplier | undefined
  readonly metadata: RendererMetadata
  readonly paused: boolean
  readonly speed: SpeedMultiplier
  readonly selectedAgentId: AgentId | null
  readonly followSelected: boolean
  readonly showLabels: boolean
  readonly showBubbles?: boolean | undefined
  readonly dialogueBubbles?: readonly DialogueBubble[] | undefined
  readonly showTrails: boolean
  readonly showFov?: boolean | undefined
  readonly showGrid: boolean
  readonly viewMode: ArenaViewMode
  readonly layoutId?: PresentationLayoutId | undefined
  readonly autoFrameNonce?: number | undefined
  readonly actionOverlay?: CompositorActionOverlay | null | undefined
  readonly statusLabel?: string | null | undefined
  readonly sourceKind?: 'live' | 'replay' | undefined
  readonly highContrastLabels: boolean
  readonly reducedMotion: boolean
  readonly pickMode: boolean
  readonly placementPreview: PlacementPreview | null
  readonly onSelectAgent: (agentId: AgentId | null) => void
  readonly onPickWorldPoint?: ((point: WorldPoint) => void) | undefined
  readonly onHoverWorldPoint?: ((point: WorldPoint | null) => void) | undefined
  readonly onCancelPick?: (() => void) | undefined
  readonly onCameraChange: (camera: CameraState) => void
  readonly onStatsChange: (stats: RenderStats) => void
  readonly onRendererReady: (renderer: ArenaRenderer | null) => void
  readonly onTogglePlaybackShortcut?: (() => void) | undefined
}

const PAN_STEP_PX = 56
const AUTO_FRAME_MIN_INTERVAL_MS = 50

export function ArenaCanvas({
  client,
  useExternalSnapshot = false,
  externalSnapshot = null,
  externalPaused = true,
  externalSpeed = 1,
  metadata,
  paused,
  speed,
  selectedAgentId,
  followSelected,
  showLabels,
  showBubbles = true,
  dialogueBubbles,
  showTrails,
  showFov = false,
  showGrid,
  viewMode,
  layoutId = 'standard',
  autoFrameNonce = 0,
  actionOverlay = null,
  statusLabel = null,
  sourceKind = 'live',
  highContrastLabels,
  reducedMotion,
  pickMode,
  placementPreview,
  onSelectAgent,
  onPickWorldPoint,
  onHoverWorldPoint,
  onCancelPick,
  onCameraChange,
  onStatsChange,
  onRendererReady,
  onTogglePlaybackShortcut,
}: ArenaCanvasProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const rendererRef = useRef<ArenaRenderer | null>(null)
  const autoFrameActiveRef = useRef(layoutId !== 'standard')
  const externalSnapshotRef = useRef<Snapshot | null>(externalSnapshot)
  const lastExternalRef = useRef<Snapshot | null>(null)
  const [renderError, setRenderError] = useState<string | null>(null)

  useEffect(() => {
    externalSnapshotRef.current = externalSnapshot
  }, [externalSnapshot])

  // Capture initial mount props without re-mounting Phaser on every toggle.
  const initialOptionsRef = useRef({
    metadata,
    showLabels,
    showBubbles,
    showTrails,
    showFov,
    showGrid,
    followSelected: layoutId === 'standard' && followSelected,
    viewMode,
    highContrastLabels,
    reducedMotion,
  })
  const callbacksRef = useRef({
    onSelectAgent,
    onPickWorldPoint,
    onHoverWorldPoint,
    onCameraChange,
    onStatsChange,
    onRendererReady,
  })
  useEffect(() => {
    callbacksRef.current = {
      onSelectAgent,
      onPickWorldPoint,
      onHoverWorldPoint,
      onCameraChange,
      onStatsChange,
      onRendererReady,
    }
  })

  useEffect(() => {
    const container = hostRef.current
    if (!container) return
    const initial = initialOptionsRef.current

    const renderer = createArenaRenderer({
      container,
      metadata: initial.metadata,
      showLabels: initial.showLabels,
      showBubbles: initial.showBubbles,
      showTrails: initial.showTrails,
      showFov: initial.showFov,
      showGrid: initial.showGrid,
      followSelected: initial.followSelected,
      viewMode: initial.viewMode,
      highContrastLabels: initial.highContrastLabels,
      reducedMotion: initial.reducedMotion,
      onSelectAgent: (agentId) => callbacksRef.current.onSelectAgent(agentId),
      onPickWorldPoint: (point) => callbacksRef.current.onPickWorldPoint?.(point),
      onHoverWorldPoint: (point) => callbacksRef.current.onHoverWorldPoint?.(point),
      onCameraChange: (camera) => callbacksRef.current.onCameraChange(camera),
      onStatsChange: (stats) => callbacksRef.current.onStatsChange(stats),
      onError: (message) => setRenderError(message),
    })

    rendererRef.current = renderer
    callbacksRef.current.onRendererReady(renderer)

    return () => {
      callbacksRef.current.onRendererReady(null)
      rendererRef.current = null
      renderer.destroy()
    }
  }, [])

  useEffect(() => {
    rendererRef.current?.setMetadata(metadata)
  }, [metadata])

  useEffect(() => {
    rendererRef.current?.setPlayback({ paused, speed })
  }, [paused, speed])

  useEffect(() => {
    rendererRef.current?.setSelectedAgent(selectedAgentId)
  }, [selectedAgentId])

  useEffect(() => {
    rendererRef.current?.setFollowSelected(layoutId === 'standard' && followSelected)
  }, [followSelected, layoutId])

  const prevLayoutIdRef = useRef<PresentationLayoutId>(layoutId)
  useEffect(() => {
    const prev = prevLayoutIdRef.current
    prevLayoutIdRef.current = layoutId
    if (prev !== 'standard' && layoutId === 'standard') {
      rendererRef.current?.fitToWorld()
    }
  }, [layoutId])

  useEffect(() => {
    rendererRef.current?.setShowLabels(showLabels)
  }, [showLabels])

  useEffect(() => {
    rendererRef.current?.setShowBubbles?.(showBubbles)
  }, [showBubbles])

  useEffect(() => {
    rendererRef.current?.setDialogueBubbles?.(dialogueBubbles ?? [])
  }, [dialogueBubbles])

  useEffect(() => {
    rendererRef.current?.setShowTrails(showTrails)
  }, [showTrails])

  useEffect(() => {
    rendererRef.current?.setShowFov?.(showFov)
  }, [showFov])

  useEffect(() => {
    rendererRef.current?.setShowGrid(showGrid)
  }, [showGrid])

  useEffect(() => {
    rendererRef.current?.setViewMode(viewMode)
  }, [viewMode])

  useEffect(() => {
    rendererRef.current?.setHighContrastLabels(highContrastLabels)
  }, [highContrastLabels])

  useEffect(() => {
    rendererRef.current?.setReducedMotion(reducedMotion)
  }, [reducedMotion])

  useEffect(() => {
    rendererRef.current?.setPickMode(pickMode)
  }, [pickMode])

  useEffect(() => {
    rendererRef.current?.setPlacementPreview(placementPreview)
  }, [placementPreview])

  // Subscribe directly to SimulationClient when displaying a live run so Phaser
  // receives every detached snapshot immediately without React state lag.
  useEffect(() => {
    if (useExternalSnapshot || !client) return
    let lastSnapshot = client.getState().snapshot
    const initial = client.getState()
    if (initial.snapshot && rendererRef.current) {
      rendererRef.current.setSnapshot(initial.snapshot, {
        paused: initial.paused,
        speed: initial.speed,
        immediate: true,
      })
    }
    return client.subscribe(() => {
      const next = client.getState()
      const renderer = rendererRef.current
      if (!renderer || !next.snapshot || next.snapshot === lastSnapshot) return
      lastSnapshot = next.snapshot
      renderer.setSnapshot(next.snapshot, {
        paused: next.paused,
        speed: next.speed,
      })
    })
  }, [client, useExternalSnapshot])

  // Drive renderer directly from an external replay snapshot when previewing/capturing a replay.
  useEffect(() => {
    if (!useExternalSnapshot) {
      lastExternalRef.current = null
      return
    }
    const renderer = rendererRef.current
    if (!renderer || !externalSnapshot) return
    const previous = lastExternalRef.current
    const jumpedBackward =
      previous !== null &&
      externalSnapshot.runId === previous.runId &&
      externalSnapshot.tick < previous.tick
    const isInitial = previous === null
    lastExternalRef.current = externalSnapshot
    renderer.setSnapshot(externalSnapshot, {
      paused: externalPaused,
      speed: externalSpeed,
      immediate: isInitial || externalPaused || jumpedBackward,
    })
  }, [useExternalSnapshot, externalSnapshot, externalPaused, externalSpeed])

  // Re-engage presentation auto-framing on layout change, explicit action, or selection in portrait/cinematic modes.
  useEffect(() => {
    autoFrameActiveRef.current = layoutId !== 'standard'
  }, [layoutId, autoFrameNonce, selectedAgentId, viewMode])

  // Presentation-only framing loop for cinematic 16:9 and vertical 9:16 layouts.
  // Never steps, pauses, or mutates simulation ticks.
  const latestFramingRef = useRef({
    client,
    useExternalSnapshot,
    metadata,
    viewMode,
    selectedAgentId,
    reducedMotion,
    layoutId,
  })
  useEffect(() => {
    latestFramingRef.current = {
      client,
      useExternalSnapshot,
      metadata,
      viewMode,
      selectedAgentId,
      reducedMotion,
      layoutId,
    }
  })

  useEffect(() => {
    if (layoutId === 'standard') return
    let rafId = 0
    let lastTickMs = 0
    let lastApplyMs = 0
    let smoothed: { centerX: number; centerY: number; zoom: number } | null = null

    const stepFrame = (nowMs: number) => {
      rafId = requestAnimationFrame(stepFrame)
      if (!autoFrameActiveRef.current) return
      const renderer = rendererRef.current
      if (!renderer) return
      const cfg = latestFramingRef.current
      const snapshot = cfg.useExternalSnapshot
        ? externalSnapshotRef.current
        : cfg.client?.getState().snapshot ?? null
      const camState = renderer.getCameraState()
      const viewportW = Math.max(120, camState.viewportWidth)
      const viewportH = Math.max(120, camState.viewportHeight)
      const bounds = defaultCameraBounds(
        cfg.metadata.worldWidth,
        cfg.metadata.worldHeight,
        DEFAULT_WORLD_SCALE,
        DEFAULT_WORLD_PADDING_PX,
      )
      const frame = snapshot
        ? {
            agents: snapshot.agents.filter(agent => cfg.viewMode !== 'knowledge' || agent.id === cfg.selectedAgentId).map((agent) => ({
              id: agent.id,
              x: agent.position.x,
              y: agent.position.y,
              authoritativeX: agent.position.x,
              authoritativeY: agent.position.y,
              radius: agent.radius,
              energy: agent.energy,
              result: agent.result,
              positionSource: 'exact' as const,
            })),
          }
        : null
      const focusTarget = computeActionFocusTarget(frame, bounds, cfg.selectedAgentId, cfg.layoutId)
      const target = computeLayoutCamera(bounds, viewportW, viewportH, cfg.layoutId, focusTarget)
      const dtMs = lastTickMs > 0 ? Math.max(0, Math.min(200, nowMs - lastTickMs)) : 0
      lastTickMs = nowMs
      smoothed = smoothCameraView(smoothed, target.view, dtMs, cfg.reducedMotion)

      if (nowMs - lastApplyMs < AUTO_FRAME_MIN_INTERVAL_MS && !cfg.reducedMotion) {
        return
      }
      const zoomChanged = Math.abs(smoothed.zoom - camState.zoom) > 0.008
      const centerChanged =
        Math.abs(smoothed.centerX - camState.centerX) > 1.2 ||
        Math.abs(smoothed.centerY - camState.centerY) > 1.2
      if (zoomChanged || centerChanged) {
        lastApplyMs = nowMs
        if (zoomChanged) {
          renderer.setZoom(smoothed.zoom)
        }
        if (centerChanged) {
          renderer.centerOnWorld(
            smoothed.centerX / DEFAULT_WORLD_SCALE,
            smoothed.centerY / DEFAULT_WORLD_SCALE,
          )
        }
      }
    }

    rafId = requestAnimationFrame(stepFrame)
    return () => {
      cancelAnimationFrame(rafId)
    }
  }, [layoutId, autoFrameNonce, selectedAgentId, viewMode])

  // Yield auto-framing when the user manually pans or zooms the arena canvas.
  const pauseAutoFrame = () => {
    autoFrameActiveRef.current = false
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const renderer = rendererRef.current
    if (!renderer) return
    switch (event.key) {
      case 'ArrowLeft':
        event.preventDefault()
        renderer.panBy(PAN_STEP_PX, 0)
        break
      case 'ArrowRight':
        event.preventDefault()
        renderer.panBy(-PAN_STEP_PX, 0)
        break
      case 'ArrowUp':
        event.preventDefault()
        renderer.panBy(0, PAN_STEP_PX)
        break
      case 'ArrowDown':
        event.preventDefault()
        renderer.panBy(0, -PAN_STEP_PX)
        break
      case '+':
      case '=':
        event.preventDefault()
        renderer.zoomBy(1.18)
        break
      case '-':
      case '_':
        event.preventDefault()
        renderer.zoomBy(1 / 1.18)
        break
      case '0':
        event.preventDefault()
        autoFrameActiveRef.current = layoutId !== 'standard'
        renderer.fitToWorld()
        break
      case ' ':
        if (onTogglePlaybackShortcut) {
          event.preventDefault()
          onTogglePlaybackShortcut()
        }
        break
      case 'Escape':
        if (pickMode && onCancelPick) {
          event.preventDefault()
          onCancelPick()
        }
        break
    }
  }

  const isFramed = layoutId !== 'standard'
  const isVertical = layoutId === 'vertical-9-16'
  const stageClassName = isVertical
    ? 'relative mx-auto aspect-[9/16] h-[min(70vh,660px)] max-w-full shrink-0 overflow-hidden rounded-xl border border-stone-700 bg-[#e6ede6] shadow-lg'
    : layoutId === 'cinematic'
      ? 'relative mx-auto aspect-video w-full max-w-[1040px] shrink-0 overflow-hidden rounded-xl border border-stone-700 bg-[#e6ede6] shadow-lg'
      : 'relative flex h-full min-h-[340px] w-full flex-1 overflow-hidden bg-[#e6ede6]'
  const scenarioTitle = metadata.scenarioName ?? 'Traitverse Arena'

  return (
    <div
      className={`relative flex min-h-[340px] flex-1 overflow-hidden ${
        isFramed ? 'items-center justify-center bg-stone-950 p-3 sm:p-4' : 'bg-[#e6ede6]'
      }`}
    >
      <div className={stageClassName}>
        <div
          ref={hostRef}
          tabIndex={0}
          role="region"
          aria-label={
            pickMode
              ? `${metadata.scenarioName ?? 'Simulation'} arena canvas. Placement pick mode active: click the arena to place the object, press Escape to cancel. Drag to pan and scroll to zoom.`
              : `${metadata.scenarioName ?? 'Simulation'} arena canvas (${isVertical ? '9:16 portrait' : layoutId === 'cinematic' ? '16:9 cinematic' : 'standard'} layout). Drag to pan, scroll or press plus and minus to zoom, press 0 to fit course, click an agent to inspect, press Escape to clear pick mode.`
          }
          onKeyDown={handleKeyDown}
          onWheel={pauseAutoFrame}
          onPointerMove={(event) => {
            if (event.buttons !== 0) pauseAutoFrame()
          }}
          className={`arena-canvas-host h-full w-full select-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-teal-700 ${
            pickMode ? 'cursor-crosshair' : 'cursor-grab active:cursor-grabbing'
          }`}
        />

        {layoutId === 'cinematic' && (
          <>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-0 flex h-[9%] min-h-10 items-center justify-between border-b border-white/10 bg-stone-950/90 px-4 text-white"
            >
              <div className="min-w-0">
                <p className="text-[9px] font-bold tracking-widest text-teal-300 uppercase">Traitverse</p>
                <p className="truncate font-serif text-sm font-semibold leading-tight">{scenarioTitle}</p>
              </div>
              <span className="shrink-0 rounded-full border border-white/15 bg-stone-900/90 px-2.5 py-0.5 font-mono text-[10px] font-semibold text-stone-100">
                {statusLabel ?? (sourceKind === 'replay' ? 'REPLAY' : 'LIVE')} · 16:9
              </span>
            </div>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 flex h-[9%] min-h-10 items-center justify-between gap-3 border-t border-white/10 bg-stone-950/90 px-4 text-white"
            >
              {actionOverlay ? (
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    className="inline-block size-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: actionOverlay.accentColor }}
                  />
                  <div className="min-w-0">
                    <p className="truncate text-[11px] font-semibold text-white">
                      {actionOverlay.title} — <span className="text-teal-300">{actionOverlay.actionLabel}</span>
                    </p>
                    {actionOverlay.detail && (
                      <p className="truncate text-[10px] text-stone-300">{actionOverlay.detail}</p>
                    )}
                  </div>
                </div>
              ) : (
                <span className="text-[11px] text-stone-300">Cinematic framing active</span>
              )}
              <span className="shrink-0 text-[10px] font-medium text-stone-400">
                {viewMode === 'knowledge' ? 'Agent knowledge' : 'Cinematic view'}
              </span>
            </div>
          </>
        )}

        {isVertical && (
          <>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-2.5 top-2.5 rounded-xl border border-white/15 bg-stone-950/88 px-3 py-2 text-white shadow-sm backdrop-blur-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[9px] font-bold tracking-wider text-teal-300 uppercase">
                  Traitverse · {sourceKind === 'replay' ? 'Replay' : 'Live'}
                </span>
                <span className="rounded-full bg-teal-300 px-1.5 py-0.5 font-mono text-[9px] font-bold text-stone-950">
                  9:16
                </span>
              </div>
              <p className="mt-0.5 truncate font-serif text-sm font-semibold leading-tight">
                {scenarioTitle}
              </p>
              {statusLabel && (
                <p className="truncate font-mono text-[10px] text-stone-300">{statusLabel}</p>
              )}
            </div>

            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-2.5 bottom-2.5 rounded-xl border border-white/15 bg-stone-950/90 px-3 py-2.5 text-white shadow-md backdrop-blur-xs"
            >
              {actionOverlay ? (
                <div className="flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className="inline-block size-2.5 shrink-0 rounded-full"
                        style={{ backgroundColor: actionOverlay.accentColor }}
                      />
                      <span className="truncate text-xs font-bold">{actionOverlay.title}</span>
                    </div>
                    {actionOverlay.statusTag && (
                      <span className="shrink-0 rounded-full bg-stone-200 px-1.5 py-0.5 text-[9px] font-bold text-stone-900">
                        {actionOverlay.statusTag}
                      </span>
                    )}
                  </div>
                  <p className="truncate text-[11px] font-semibold text-teal-300">
                    {actionOverlay.actionLabel}
                  </p>
                  {actionOverlay.detail && (
                    <p className="truncate text-[10px] text-stone-300">{actionOverlay.detail}</p>
                  )}
                  {actionOverlay.energy !== null && (
                    <div className="mt-0.5 flex items-center gap-2">
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/15">
                        <div
                          className={`h-full rounded-full ${
                            actionOverlay.energy <= 0.25 ? 'bg-amber-400' : 'bg-teal-400'
                          }`}
                          style={{ width: `${Math.round(Math.max(0, Math.min(1, actionOverlay.energy)) * 100)}%` }}
                        />
                      </div>
                      <span className="shrink-0 font-mono text-[9px] font-semibold text-stone-200 tabular-nums">
                        {Math.round(Math.max(0, Math.min(1, actionOverlay.energy)) * 100)}%
                      </span>
                    </div>
                  )}
                </div>
              ) : (
                <p className="text-[11px] text-stone-300">
                  Portrait 9:16 framing · Select an agent to lock focus
                </p>
              )}
            </div>
          </>
        )}

        {renderError && (
          <div
            role="alert"
            className="absolute inset-0 flex flex-col items-center justify-center bg-stone-50/95 p-6 text-center"
          >
            <h3 className="text-base font-semibold text-rose-900">Renderer unavailable</h3>
            <p className="mt-2 max-w-md text-sm text-stone-700">
              The Phaser canvas could not initialize in this browser context: {renderError}
            </p>
            <p className="mt-2 text-xs text-stone-500">
              Playback controls, ranking, event feed, agent inspection, and results remain backed by the worker.
            </p>
          </div>
        )}
      </div>
    </div>
  )
}
