import { memo, useEffect, useRef, useState } from 'react'
import type { KeyboardEvent, ReactNode } from 'react'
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
  readonly directorActive?: boolean | undefined
  readonly autoFrameNonce?: number | undefined
  readonly pauseAutoFrameNonce?: number | undefined
  readonly actionOverlay?: CompositorActionOverlay | null | undefined
  readonly statusLabel?: string | null | undefined
  readonly sourceKind?: 'live' | 'replay' | undefined
  readonly highContrastLabels: boolean
  readonly reducedMotion: boolean
  readonly pickMode: boolean
  readonly placementPreview: PlacementPreview | null
  readonly overlaySlot?: ReactNode | undefined
  readonly onSelectAgent: (agentId: AgentId | null) => void
  readonly onPickWorldPoint?: ((point: WorldPoint) => void) | undefined
  readonly onHoverWorldPoint?: ((point: WorldPoint | null) => void) | undefined
  readonly onCancelPick?: (() => void) | undefined
  readonly onCameraChange: (camera: CameraState) => void
  readonly onStatsChange: (stats: RenderStats) => void
  readonly onRendererReady: (renderer: ArenaRenderer | null) => void
  readonly onTogglePlaybackShortcut?: (() => void) | undefined
  readonly onManualCameraAction?: (() => void) | undefined
}

const PAN_STEP_PX = 56
const AUTO_FRAME_MIN_INTERVAL_MS = 50
const EMPTY_BUBBLES: readonly DialogueBubble[] = []

function samePlacementPreview(a: PlacementPreview | null, b: PlacementPreview | null): boolean {
  if (a === b) return true
  if (a === null || b === null) return false
  return (
    a.kind === b.kind &&
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height &&
    a.valid === b.valid &&
    a.label === b.label
  )
}

function sameDialogueBubbles(a: readonly DialogueBubble[], b: readonly DialogueBubble[]): boolean {
  if (a === b) return true
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    const left = a[i]!
    const right = b[i]!
    if (
      left.id !== right.id ||
      left.speakerId !== right.speakerId ||
      left.recipientId !== right.recipientId ||
      left.text !== right.text ||
      left.speechKind !== right.speechKind ||
      left.tone !== right.tone ||
      left.tick !== right.tick ||
      left.expiresAtTick !== right.expiresAtTick
    ) {
      return false
    }
  }
  return true
}

export const ArenaCanvas = memo(function ArenaCanvas({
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
  directorActive = false,
  autoFrameNonce = 0,
  pauseAutoFrameNonce = 0,
  actionOverlay = null,
  statusLabel = null,
  sourceKind = 'live',
  highContrastLabels,
  reducedMotion,
  pickMode,
  placementPreview,
  overlaySlot,
  onSelectAgent,
  onPickWorldPoint,
  onHoverWorldPoint,
  onCancelPick,
  onCameraChange,
  onStatsChange,
  onRendererReady,
  onTogglePlaybackShortcut,
  onManualCameraAction,
}: ArenaCanvasProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const rendererRef = useRef<ArenaRenderer | null>(null)
  const autoFrameActiveRef = useRef(layoutId !== 'standard')
  const autoFrameControlRef = useRef<{
    readonly wake: (resetSmoothing?: boolean) => void
    readonly pause: () => void
  } | null>(null)
  const lastViewportRef = useRef<{ width: number; height: number } | null>(null)
  const externalSnapshotRef = useRef<Snapshot | null>(externalSnapshot)
  const lastExternalRef = useRef<Snapshot | null>(null)
  const [renderError, setRenderError] = useState<string | null>(null)

  useEffect(() => {
    externalSnapshotRef.current = externalSnapshot
    autoFrameControlRef.current?.wake(false)
  }, [externalSnapshot])

  const initialOptions = {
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
  }
  // Capture initial mount props without re-mounting Phaser on every toggle.
  const initialOptionsRef = useRef(initialOptions)
  // Track last-forwarded values so mount does not trigger redundant scene-wide invalidations.
  const lastAppliedRef = useRef<{
    metadata: RendererMetadata
    paused: boolean | null
    speed: SpeedMultiplier | null
    selectedAgentId: AgentId | null
    followSelected: boolean
    showLabels: boolean
    showBubbles: boolean
    dialogueBubbles: readonly DialogueBubble[]
    showTrails: boolean
    showFov: boolean
    showGrid: boolean
    viewMode: ArenaViewMode
    highContrastLabels: boolean
    reducedMotion: boolean
    pickMode: boolean
    placementPreview: PlacementPreview | null
  }>({
    metadata: initialOptions.metadata,
    paused: null,
    speed: null,
    selectedAgentId: null,
    followSelected: initialOptions.followSelected,
    showLabels: initialOptions.showLabels,
    showBubbles: initialOptions.showBubbles,
    dialogueBubbles: EMPTY_BUBBLES,
    showTrails: initialOptions.showTrails,
    showFov: initialOptions.showFov,
    showGrid: initialOptions.showGrid,
    viewMode: initialOptions.viewMode,
    highContrastLabels: initialOptions.highContrastLabels,
    reducedMotion: initialOptions.reducedMotion,
    pickMode: false,
    placementPreview: null,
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
  }, [
    onSelectAgent,
    onPickWorldPoint,
    onHoverWorldPoint,
    onCameraChange,
    onStatsChange,
    onRendererReady,
  ])

  useEffect(() => {
    const container = hostRef.current
    if (!container) return
    const initial = initialOptionsRef.current
    let disposed = false
    lastViewportRef.current = null
    lastAppliedRef.current = {
      metadata: initial.metadata,
      paused: null,
      speed: null,
      selectedAgentId: null,
      followSelected: initial.followSelected,
      showLabels: initial.showLabels,
      showBubbles: initial.showBubbles,
      dialogueBubbles: EMPTY_BUBBLES,
      showTrails: initial.showTrails,
      showFov: initial.showFov,
      showGrid: initial.showGrid,
      viewMode: initial.viewMode,
      highContrastLabels: initial.highContrastLabels,
      reducedMotion: initial.reducedMotion,
      pickMode: false,
      placementPreview: null,
    }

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
      onSelectAgent: (agentId) => {
        if (!disposed) callbacksRef.current.onSelectAgent(agentId)
      },
      onPickWorldPoint: (point) => {
        if (!disposed) callbacksRef.current.onPickWorldPoint?.(point)
      },
      onHoverWorldPoint: (point) => {
        if (!disposed) callbacksRef.current.onHoverWorldPoint?.(point)
      },
      onCameraChange: (camera) => {
        if (disposed) return
        const prevViewport = lastViewportRef.current
        if (
          prevViewport === null ||
          prevViewport.width !== camera.viewportWidth ||
          prevViewport.height !== camera.viewportHeight
        ) {
          lastViewportRef.current = { width: camera.viewportWidth, height: camera.viewportHeight }
          if (prevViewport !== null) autoFrameControlRef.current?.wake(false)
        }
        callbacksRef.current.onCameraChange(camera)
      },
      onStatsChange: (stats) => {
        if (!disposed) callbacksRef.current.onStatsChange(stats)
      },
      onError: (message) => {
        if (!disposed) setRenderError(message)
      },
    })

    rendererRef.current = renderer
    callbacksRef.current.onRendererReady(renderer)

    return () => {
      disposed = true
      callbacksRef.current.onRendererReady(null)
      rendererRef.current = null
      renderer.destroy()
    }
  }, [])

  useEffect(() => {
    if (lastAppliedRef.current.metadata === metadata) return
    lastAppliedRef.current.metadata = metadata
    rendererRef.current?.setMetadata(metadata)
    autoFrameControlRef.current?.wake(false)
  }, [metadata])

  useEffect(() => {
    if (lastAppliedRef.current.paused === paused && lastAppliedRef.current.speed === speed) return
    lastAppliedRef.current.paused = paused
    lastAppliedRef.current.speed = speed
    rendererRef.current?.setPlayback({ paused, speed })
  }, [paused, speed])

  useEffect(() => {
    if (lastAppliedRef.current.selectedAgentId === selectedAgentId) return
    lastAppliedRef.current.selectedAgentId = selectedAgentId
    rendererRef.current?.setSelectedAgent(selectedAgentId)
  }, [selectedAgentId])

  useEffect(() => {
    const effectiveFollow = layoutId === 'standard' && followSelected
    if (lastAppliedRef.current.followSelected === effectiveFollow) return
    lastAppliedRef.current.followSelected = effectiveFollow
    rendererRef.current?.setFollowSelected(effectiveFollow)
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
    if (lastAppliedRef.current.showLabels === showLabels) return
    lastAppliedRef.current.showLabels = showLabels
    rendererRef.current?.setShowLabels(showLabels)
  }, [showLabels])

  useEffect(() => {
    if (lastAppliedRef.current.showBubbles === showBubbles) return
    lastAppliedRef.current.showBubbles = showBubbles
    rendererRef.current?.setShowBubbles?.(showBubbles)
  }, [showBubbles])

  useEffect(() => {
    const nextBubbles = dialogueBubbles ?? EMPTY_BUBBLES
    if (sameDialogueBubbles(lastAppliedRef.current.dialogueBubbles, nextBubbles)) return
    lastAppliedRef.current.dialogueBubbles = nextBubbles
    rendererRef.current?.setDialogueBubbles?.(nextBubbles)
  }, [dialogueBubbles])

  useEffect(() => {
    if (lastAppliedRef.current.showTrails === showTrails) return
    lastAppliedRef.current.showTrails = showTrails
    rendererRef.current?.setShowTrails(showTrails)
  }, [showTrails])

  useEffect(() => {
    if (lastAppliedRef.current.showFov === showFov) return
    lastAppliedRef.current.showFov = showFov
    rendererRef.current?.setShowFov?.(showFov)
  }, [showFov])

  useEffect(() => {
    if (lastAppliedRef.current.showGrid === showGrid) return
    lastAppliedRef.current.showGrid = showGrid
    rendererRef.current?.setShowGrid(showGrid)
  }, [showGrid])

  useEffect(() => {
    if (lastAppliedRef.current.viewMode === viewMode) return
    lastAppliedRef.current.viewMode = viewMode
    rendererRef.current?.setViewMode(viewMode)
  }, [viewMode])

  useEffect(() => {
    if (lastAppliedRef.current.highContrastLabels === highContrastLabels) return
    lastAppliedRef.current.highContrastLabels = highContrastLabels
    rendererRef.current?.setHighContrastLabels(highContrastLabels)
  }, [highContrastLabels])

  useEffect(() => {
    if (lastAppliedRef.current.reducedMotion === reducedMotion) return
    lastAppliedRef.current.reducedMotion = reducedMotion
    rendererRef.current?.setReducedMotion(reducedMotion)
    autoFrameControlRef.current?.wake(true)
  }, [reducedMotion])

  useEffect(() => {
    if (lastAppliedRef.current.pickMode === pickMode) return
    lastAppliedRef.current.pickMode = pickMode
    rendererRef.current?.setPickMode(pickMode)
  }, [pickMode])

  useEffect(() => {
    if (samePlacementPreview(lastAppliedRef.current.placementPreview, placementPreview)) return
    lastAppliedRef.current.placementPreview = placementPreview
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
      autoFrameControlRef.current?.wake(false)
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
  }, [client, useExternalSnapshot, metadata, viewMode, selectedAgentId, reducedMotion, layoutId])

  useEffect(() => {
    if (pauseAutoFrameNonce <= 0) return
    autoFrameActiveRef.current = false
    autoFrameControlRef.current?.pause()
  }, [pauseAutoFrameNonce])

  useEffect(() => {
    if (layoutId === 'standard') return
    // Only one controller may move the camera. Manual input leaves framing
    // paused until the user requests a new layout, selection or auto-frame.
    if (directorActive) {
      autoFrameActiveRef.current = false
      return
    }
    let rafId = 0
    let cancelled = false
    let lastTickMs = 0
    let lastApplyMs = 0
    let smoothed: { centerX: number; centerY: number; zoom: number } | null = null
    let cachedBoundsMetadata: RendererMetadata | null = null
    let cachedBounds: ReturnType<typeof defaultCameraBounds> | null = null
    let frameCacheValid = false
    let frameCacheSnapshot: Snapshot | null = null
    let frameCacheViewMode: ArenaViewMode | null = null
    let frameCacheSelected: AgentId | null = null
    let cachedFrame: Parameters<typeof computeActionFocusTarget>[0] = null
    let targetCacheFrame: Parameters<typeof computeActionFocusTarget>[0] = null
    let targetCacheBounds: ReturnType<typeof defaultCameraBounds> | null = null
    let targetCacheViewportWidth = -1
    let targetCacheViewportHeight = -1
    let targetCacheLayout: PresentationLayoutId | null = null
    let targetCacheSelected: AgentId | null = null
    let cachedTarget: ReturnType<typeof computeLayoutCamera> | null = null

    const schedule = () => {
      if (cancelled || rafId !== 0 || !autoFrameActiveRef.current) return
      rafId = requestAnimationFrame(stepFrame)
    }

    const pause = () => {
      autoFrameActiveRef.current = false
      if (rafId !== 0) {
        cancelAnimationFrame(rafId)
        rafId = 0
      }
    }

    const wake = (resetSmoothing = true) => {
      if (cancelled || !autoFrameActiveRef.current) return
      if (resetSmoothing) {
        lastTickMs = 0
        smoothed = null
      }
      schedule()
    }

    const stepFrame = (nowMs: number) => {
      rafId = 0
      if (!autoFrameActiveRef.current) return
      const renderer = rendererRef.current
      if (!renderer) {
        schedule()
        return
      }
      const cfg = latestFramingRef.current
      const snapshot = cfg.useExternalSnapshot
        ? externalSnapshotRef.current
        : cfg.client?.getState().snapshot ?? null
      const camState = renderer.getCameraState()
      const viewportW = Math.max(120, camState.viewportWidth)
      const viewportH = Math.max(120, camState.viewportHeight)
      if (cachedBounds === null || cachedBoundsMetadata !== cfg.metadata) {
        cachedBoundsMetadata = cfg.metadata
        cachedBounds = defaultCameraBounds(
          cfg.metadata.worldWidth,
          cfg.metadata.worldHeight,
          DEFAULT_WORLD_SCALE,
          DEFAULT_WORLD_PADDING_PX,
        )
      }
      const bounds = cachedBounds
      if (
        !frameCacheValid ||
        frameCacheSnapshot !== snapshot ||
        frameCacheViewMode !== cfg.viewMode ||
        frameCacheSelected !== cfg.selectedAgentId
      ) {
        frameCacheValid = true
        frameCacheSnapshot = snapshot
        frameCacheViewMode = cfg.viewMode
        frameCacheSelected = cfg.selectedAgentId
        if (!snapshot) {
          cachedFrame = null
        } else if (cfg.viewMode === 'knowledge') {
          const agent = cfg.selectedAgentId
            ? snapshot.agents.find((entry) => entry.id === cfg.selectedAgentId) ?? null
            : null
          cachedFrame = agent
            ? {
                agents: [{
                  id: agent.id,
                  x: agent.position.x,
                  y: agent.position.y,
                  authoritativeX: agent.position.x,
                  authoritativeY: agent.position.y,
                  radius: agent.radius,
                  energy: agent.energy,
                  result: agent.result,
                  positionSource: 'exact' as const,
                }],
              }
            : { agents: [] }
        } else {
          cachedFrame = {
            agents: snapshot.agents.map((agent) => ({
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
        }
      }
      const frame = cachedFrame
      if (
        cachedTarget === null ||
        targetCacheFrame !== frame ||
        targetCacheBounds !== bounds ||
        targetCacheViewportWidth !== viewportW ||
        targetCacheViewportHeight !== viewportH ||
        targetCacheLayout !== cfg.layoutId ||
        targetCacheSelected !== cfg.selectedAgentId
      ) {
        const focusTarget = computeActionFocusTarget(frame, bounds, cfg.selectedAgentId, cfg.layoutId)
        cachedTarget = computeLayoutCamera(bounds, viewportW, viewportH, cfg.layoutId, focusTarget)
        targetCacheFrame = frame
        targetCacheBounds = bounds
        targetCacheViewportWidth = viewportW
        targetCacheViewportHeight = viewportH
        targetCacheLayout = cfg.layoutId
        targetCacheSelected = cfg.selectedAgentId
      }
      const target = cachedTarget
      const dtMs = lastTickMs > 0 ? Math.max(0, Math.min(200, nowMs - lastTickMs)) : 0
      lastTickMs = nowMs
      smoothed = smoothCameraView(smoothed, target.view, dtMs, cfg.reducedMotion)

      if (nowMs - lastApplyMs < AUTO_FRAME_MIN_INTERVAL_MS && !cfg.reducedMotion) {
        schedule()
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
      const settled =
        cfg.reducedMotion ||
        (Math.abs(smoothed.zoom - target.view.zoom) <= 0.004 &&
          Math.abs(smoothed.centerX - target.view.centerX) <= 0.6 &&
          Math.abs(smoothed.centerY - target.view.centerY) <= 0.6)
      if (!settled) {
        schedule()
      }
    }

    const control = { wake, pause }
    autoFrameControlRef.current = control
    schedule()
    return () => {
      cancelled = true
      if (rafId !== 0) cancelAnimationFrame(rafId)
      rafId = 0
      if (autoFrameControlRef.current === control) autoFrameControlRef.current = null
    }
  }, [layoutId, autoFrameNonce, selectedAgentId, viewMode, directorActive])

  // Yield auto-framing when the user manually pans or zooms the arena canvas.
  const pauseAutoFrame = () => {
    autoFrameActiveRef.current = false
    autoFrameControlRef.current?.pause()
    onManualCameraAction?.()
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const renderer = rendererRef.current
    if (!renderer) return
    switch (event.key) {
      case 'ArrowLeft':
        event.preventDefault()
        pauseAutoFrame()
        renderer.panBy(PAN_STEP_PX, 0)
        break
      case 'ArrowRight':
        event.preventDefault()
        pauseAutoFrame()
        renderer.panBy(-PAN_STEP_PX, 0)
        break
      case 'ArrowUp':
        event.preventDefault()
        pauseAutoFrame()
        renderer.panBy(0, PAN_STEP_PX)
        break
      case 'ArrowDown':
        event.preventDefault()
        pauseAutoFrame()
        renderer.panBy(0, -PAN_STEP_PX)
        break
      case '+':
      case '=':
        event.preventDefault()
        pauseAutoFrame()
        renderer.zoomBy(1.18)
        break
      case '-':
      case '_':
        event.preventDefault()
        pauseAutoFrame()
        renderer.zoomBy(1 / 1.18)
        break
      case '0':
        event.preventDefault()
        pauseAutoFrame()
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
    ? 'relative mx-auto aspect-[9/16] w-full max-w-[min(100%,calc(min(70vh,660px)*9/16))] shrink-0 overflow-hidden rounded-xl border border-stone-700 bg-[#e6ede6] shadow-lg'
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
          onPointerDown={pauseAutoFrame}
          onPointerUp={pauseAutoFrame}
          onPointerMove={(event) => {
            if (event.buttons !== 0) pauseAutoFrame()
          }}
          className={`arena-canvas-host h-full w-full select-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-teal-700 ${
            pickMode ? 'cursor-crosshair' : 'cursor-grab active:cursor-grabbing'
          }`}
        />

        {overlaySlot}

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
})
