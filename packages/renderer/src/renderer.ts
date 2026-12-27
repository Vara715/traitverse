import Phaser from 'phaser'
import type { AgentId, Snapshot } from '@traitverse/schema/index'
import {
  clamp,
  clampCameraView,
  computeFitCamera,
  defaultCameraBounds,
  zoomAtScreenPoint,
} from './camera'
import type { CameraBounds, CameraView } from './camera'
import { SnapshotInterpolator } from './interpolation'
import { ArenaScene } from './scene'
import type {
  ArenaRenderer,
  ArenaRendererOptions,
  ArenaViewMode,
  CameraState,
  DialogueBubble,
  PlacementPreview,
  RenderStats,
  RendererMetadata,
  RendererPlaybackState,
  SetSnapshotOptions,
  WorldPoint,
} from './types'
import {
  DEFAULT_WORLD_PADDING_PX,
  DEFAULT_WORLD_SCALE,
} from './types'

const DRAG_THRESHOLD_PX = 5
const DEFAULT_METADATA: RendererMetadata = {
  worldWidth: 120,
  worldHeight: 72,
  characters: [],
}

function backendTypeFor(mode: ArenaRendererOptions['backend']): number {
  if (mode === 'canvas') return Phaser.CANVAS
  if (mode === 'webgl') return Phaser.WEBGL
  return Phaser.AUTO
}

export function createArenaRenderer(options: ArenaRendererOptions): ArenaRenderer {
  const container = options.container
  const worldScale = options.worldScale ?? DEFAULT_WORLD_SCALE
  const paddingPx = options.paddingPx ?? DEFAULT_WORLD_PADDING_PX
  const interpolator = new SnapshotInterpolator()

  let metadata: RendererMetadata = options.metadata ?? DEFAULT_METADATA
  let selectedAgentId: AgentId | null = null
  let followSelected = options.followSelected ?? false
  let showLabels = options.showLabels ?? true
  let showBubbles = options.showBubbles ?? true
  let dialogueBubbles: readonly DialogueBubble[] = []
  let showTrails = options.showTrails ?? true
  let showFov = options.showFov ?? false
  let showGrid = options.showGrid ?? true
  let reducedMotion = options.reducedMotion ?? false
  let viewMode: ArenaViewMode = options.viewMode ?? 'spectator'
  let highContrastLabels = options.highContrastLabels ?? false
  let pickMode = false
  let placementPreview: PlacementPreview | null = null
  let destroyed = false
  let userAdjustedCamera = false
  interpolator.setReducedMotion(reducedMotion, performance.now())

  let viewportWidth = Math.max(320, Math.round(container.clientWidth || 720))
  let viewportHeight = Math.max(220, Math.round(container.clientHeight || 432))

  let bounds: CameraBounds = defaultCameraBounds(
    metadata.worldWidth,
    metadata.worldHeight,
    worldScale,
    paddingPx,
  )
  let fit = computeFitCamera(bounds, viewportWidth, viewportHeight)
  let cameraView: CameraView = fit.view
  let minZoom = fit.minZoom
  let maxZoom = fit.maxZoom

  let lastStats: RenderStats = {
    runId: null,
    tick: 0,
    previousTick: null,
    alpha: 1,
    positionSource: 'exact',
    isExtrapolating: false,
    backend: 'pending',
    agentCount: 0,
    objectCount: 0,
  }

  let scene: ArenaScene | null = null
  let game: Phaser.Game | null = null

  function emitCamera(): void {
    options.onCameraChange?.(getCameraState())
  }

  function applyAndEmitCamera(next: CameraView, clearFollow = false): void {
    if (clearFollow && followSelected) {
      followSelected = false
    }
    cameraView = clampCameraView(next, bounds, minZoom, maxZoom)
    scene?.applyCameraView(cameraView)
    emitCamera()
  }

  function applyFollowCenter(centerX: number, centerY: number): void {
    const next = clampCameraView(
      { centerX, centerY, zoom: cameraView.zoom },
      bounds,
      minZoom,
      maxZoom,
    )
    if (
      Math.abs(next.centerX - cameraView.centerX) < 0.1 &&
      Math.abs(next.centerY - cameraView.centerY) < 0.1
    ) {
      return
    }
    cameraView = next
    scene?.applyCameraView(cameraView)
  }

  function getCameraState(): CameraState {
    return {
      zoom: cameraView.zoom,
      minZoom,
      maxZoom,
      centerX: cameraView.centerX,
      centerY: cameraView.centerY,
      followSelected,
      viewportWidth,
      viewportHeight,
    }
  }

  function fitToWorld(): void {
    userAdjustedCamera = false
    followSelected = false
    fit = computeFitCamera(bounds, viewportWidth, viewportHeight)
    minZoom = fit.minZoom
    maxZoom = fit.maxZoom
    cameraView = fit.view
    scene?.applyCameraView(cameraView)
    emitCamera()
  }

  function handleResize(): void {
    if (destroyed) return
    const nextW = Math.max(120, Math.round(container.clientWidth || viewportWidth))
    const nextH = Math.max(120, Math.round(container.clientHeight || viewportHeight))
    if (nextW === viewportWidth && nextH === viewportHeight) return
    viewportWidth = nextW
    viewportHeight = nextH
    if (game) {
      game.scale.resize(viewportWidth, viewportHeight)
    }
    fit = computeFitCamera(bounds, viewportWidth, viewportHeight)
    minZoom = fit.minZoom
    maxZoom = fit.maxZoom
    if (!userAdjustedCamera) {
      cameraView = fit.view
    } else {
      cameraView = clampCameraView(cameraView, bounds, minZoom, maxZoom)
    }
    scene?.applyCameraView(cameraView)
    emitCamera()
  }

  function screenToWorld(localX: number, localY: number): WorldPoint {
    return {
      x: (cameraView.centerX + (localX - viewportWidth / 2) / cameraView.zoom) / worldScale,
      y: (cameraView.centerY + (localY - viewportHeight / 2) / cameraView.zoom) / worldScale,
    }
  }

  function pickAgentAtScreenPoint(localX: number, localY: number): AgentId | null {
    const frame = scene?.getLastFrame() ?? interpolator.sample(performance.now())
    if (!frame) return null
    const world = screenToWorld(localX, localY)
    const worldX = world.x
    const worldY = world.y
    const hitSlack = Math.max(0.75, 10 / (worldScale * Math.max(0.3, cameraView.zoom)))

    let bestId: AgentId | null = null
    let bestDist = Infinity
    for (const agent of frame.agents) {
      if (viewMode === 'knowledge' && agent.id !== selectedAgentId) continue
      const dist = Math.hypot(worldX - agent.x, worldY - agent.y)
      if (dist <= agent.radius + hitSlack && dist < bestDist) {
        bestDist = dist
        bestId = agent.id
      }
    }
    return bestId
  }

  // Pointer interaction state on container (handles click-select, drag-pan, wheel-zoom).
  let activePointerId: number | null = null
  let dragStartX = 0
  let dragStartY = 0
  let dragLastX = 0
  let dragLastY = 0
  let dragging = false

  function localCoords(event: { clientX: number; clientY: number }): { x: number; y: number } {
    const rect = container.getBoundingClientRect()
    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    }
  }

  function onPointerDown(event: PointerEvent): void {
    if (destroyed || (event.button !== 0 && event.button !== 1)) return
    activePointerId = event.pointerId
    dragStartX = event.clientX
    dragStartY = event.clientY
    dragLastX = event.clientX
    dragLastY = event.clientY
    dragging = false
    container.setPointerCapture?.(event.pointerId)
  }

  function onPointerMove(event: PointerEvent): void {
    if (destroyed) return
    if (activePointerId !== event.pointerId) {
      if (pickMode && options.onHoverWorldPoint) {
        const local = localCoords(event)
        options.onHoverWorldPoint(screenToWorld(local.x, local.y))
      }
      return
    }
    const totalDist = Math.hypot(event.clientX - dragStartX, event.clientY - dragStartY)
    if (!dragging && totalDist >= DRAG_THRESHOLD_PX) {
      dragging = true
    }
    if (!dragging) return
    const dx = event.clientX - dragLastX
    const dy = event.clientY - dragLastY
    dragLastX = event.clientX
    dragLastY = event.clientY
    userAdjustedCamera = true
    applyAndEmitCamera(
      {
        centerX: cameraView.centerX - dx / cameraView.zoom,
        centerY: cameraView.centerY - dy / cameraView.zoom,
        zoom: cameraView.zoom,
      },
      true,
    )
  }

  function onPointerUp(event: PointerEvent): void {
    if (destroyed || activePointerId !== event.pointerId) return
    activePointerId = null
    if (container.hasPointerCapture?.(event.pointerId)) {
      container.releasePointerCapture(event.pointerId)
    }
    if (!dragging && event.button === 0) {
      const local = localCoords(event)
      if (pickMode && options.onPickWorldPoint) {
        options.onPickWorldPoint(screenToWorld(local.x, local.y))
      } else {
        const picked = pickAgentAtScreenPoint(local.x, local.y)
        options.onSelectAgent?.(picked)
      }
    }
    dragging = false
  }

  function onPointerLeave(): void {
    if (destroyed || !pickMode) return
    options.onHoverWorldPoint?.(null)
  }

  function onPointerCancel(event: PointerEvent): void {
    if (activePointerId !== event.pointerId) return
    activePointerId = null
    dragging = false
  }

  function onWheel(event: WheelEvent): void {
    if (destroyed) return
    event.preventDefault()
    const local = localCoords(event)
    const factor = event.deltaY < 0 ? 1.14 : 1 / 1.14
    userAdjustedCamera = true
    applyAndEmitCamera(
      zoomAtScreenPoint(
        cameraView,
        cameraView.zoom * factor,
        local.x,
        local.y,
        viewportWidth,
        viewportHeight,
        bounds,
        minZoom,
        maxZoom,
      ),
      false,
    )
  }

  container.addEventListener('pointerdown', onPointerDown)
  container.addEventListener('pointermove', onPointerMove)
  container.addEventListener('pointerup', onPointerUp)
  container.addEventListener('pointercancel', onPointerCancel)
  container.addEventListener('pointerleave', onPointerLeave)
  container.addEventListener('wheel', onWheel, { passive: false })

  const resizeObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => handleResize())
    : null
  resizeObserver?.observe(container)

  try {
    scene = new ArenaScene({
      interpolator,
      getWorldScale: () => worldScale,
      getMetadata: () => metadata,
      getCameraView: () => cameraView,
      setCameraCenter: applyFollowCenter,
      getSelectedAgentId: () => selectedAgentId,
      isFollowSelected: () => followSelected,
      getShowLabels: () => showLabels,
      getShowBubbles: () => showBubbles,
      getDialogueBubbles: () => dialogueBubbles,
      getShowTrails: () => showTrails,
      getShowFov: () => showFov,
      getShowGrid: () => showGrid,
      getViewMode: () => viewMode,
      getHighContrastLabels: () => highContrastLabels,
      getPlacementPreview: () => placementPreview,
      onReady: (backend) => {
        if (destroyed) return
        lastStats = { ...lastStats, backend }
        options.onReady?.()
        options.onStatsChange?.(lastStats)
        emitCamera()
      },
      onStats: (stats) => {
        if (destroyed) return
        lastStats = stats
        options.onStatsChange?.(stats)
      },
    })

    game = new Phaser.Game({
      type: backendTypeFor(options.backend),
      parent: container,
      width: viewportWidth,
      height: viewportHeight,
      backgroundColor: '#e6ede6',
      banner: false,
      audio: { noAudio: true },
      render: {
        antialias: true,
        pixelArt: false,
        roundPixels: false,
      },
      scale: {
        mode: Phaser.Scale.NONE,
        autoCenter: Phaser.Scale.NO_CENTER,
        width: viewportWidth,
        height: viewportHeight,
      },
      scene: [scene],
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unable to initialize Phaser renderer'
    options.onError?.(message)
  }

  return {
    setMetadata(nextMetadata: RendererMetadata): void {
      if (destroyed) return
      const sizeChanged =
        nextMetadata.worldWidth !== metadata.worldWidth ||
        nextMetadata.worldHeight !== metadata.worldHeight
      metadata = nextMetadata
      if (sizeChanged) {
        bounds = defaultCameraBounds(
          metadata.worldWidth,
          metadata.worldHeight,
          worldScale,
          paddingPx,
        )
        fit = computeFitCamera(bounds, viewportWidth, viewportHeight)
        minZoom = fit.minZoom
        maxZoom = fit.maxZoom
        if (!userAdjustedCamera) {
          cameraView = fit.view
          scene?.applyCameraView(cameraView)
          emitCamera()
        }
      }
      scene?.notifyMetadataChanged()
    },

    setSnapshot(snapshot: Snapshot, setOptions?: SetSnapshotOptions): void {
      if (destroyed) return
      interpolator.push(snapshot, {
        ...setOptions,
        nowMs: setOptions?.nowMs ?? performance.now(),
      })
    },

    setPlayback(playback: RendererPlaybackState): void {
      if (destroyed) return
      interpolator.setPlayback(playback.paused, playback.speed, performance.now())
    },

    setSelectedAgent(agentId: AgentId | null): void {
      if (destroyed) return
      selectedAgentId = agentId
      if (agentId === null && followSelected) {
        followSelected = false
        emitCamera()
      }
    },

    setFollowSelected(enabled: boolean): void {
      if (destroyed) return
      followSelected = enabled && selectedAgentId !== null
      if (followSelected && selectedAgentId !== null) {
        const frame = interpolator.sample(performance.now())
        const agent = frame?.agents.find((a) => a.id === selectedAgentId)
        if (agent) {
          applyFollowCenter(agent.x * worldScale, agent.y * worldScale)
        }
      }
      emitCamera()
    },

    setShowLabels(enabled: boolean): void {
      if (destroyed) return
      showLabels = enabled
      scene?.notifyVisualOptionsChanged()
    },

    setShowBubbles(enabled: boolean): void {
      if (destroyed) return
      showBubbles = enabled
      scene?.notifyVisualOptionsChanged()
    },

    setDialogueBubbles(bubbles: readonly DialogueBubble[]): void {
      if (destroyed) return
      dialogueBubbles = bubbles
    },

    setShowTrails(enabled: boolean): void {
      if (destroyed) return
      showTrails = enabled
      scene?.notifyVisualOptionsChanged()
    },

    setShowFov(enabled: boolean): void {
      if (destroyed) return
      showFov = enabled
      scene?.notifyVisualOptionsChanged()
    },

    setShowGrid(enabled: boolean): void {
      if (destroyed) return
      showGrid = enabled
      scene?.notifyVisualOptionsChanged()
    },

    setReducedMotion(enabled: boolean): void {
      if (destroyed) return
      reducedMotion = enabled
      interpolator.setReducedMotion(enabled, performance.now())
      scene?.notifyVisualOptionsChanged()
    },

    setViewMode(mode: ArenaViewMode): void {
      if (destroyed) return
      viewMode = mode
      scene?.notifyVisualOptionsChanged()
    },

    setHighContrastLabels(enabled: boolean): void {
      if (destroyed) return
      highContrastLabels = enabled
      scene?.notifyVisualOptionsChanged()
    },

    setPickMode(enabled: boolean): void {
      if (destroyed) return
      pickMode = enabled
      if (!enabled) options.onHoverWorldPoint?.(null)
    },

    setPlacementPreview(preview: PlacementPreview | null): void {
      if (destroyed) return
      placementPreview = preview
      scene?.notifyVisualOptionsChanged()
    },

    fitToWorld,

    zoomBy(factor: number): void {
      if (destroyed || !Number.isFinite(factor) || factor <= 0) return
      userAdjustedCamera = true
      applyAndEmitCamera(
        {
          centerX: cameraView.centerX,
          centerY: cameraView.centerY,
          zoom: clamp(cameraView.zoom * factor, minZoom, maxZoom),
        },
        false,
      )
    },

    setZoom(zoom: number): void {
      if (destroyed || !Number.isFinite(zoom)) return
      userAdjustedCamera = true
      applyAndEmitCamera(
        {
          centerX: cameraView.centerX,
          centerY: cameraView.centerY,
          zoom: clamp(zoom, minZoom, maxZoom),
        },
        false,
      )
    },

    panBy(dxScreenPx: number, dyScreenPx: number): void {
      if (destroyed) return
      userAdjustedCamera = true
      applyAndEmitCamera(
        {
          centerX: cameraView.centerX - dxScreenPx / cameraView.zoom,
          centerY: cameraView.centerY - dyScreenPx / cameraView.zoom,
          zoom: cameraView.zoom,
        },
        true,
      )
    },

    centerOnWorld(worldX: number, worldY: number): void {
      if (destroyed) return
      userAdjustedCamera = true
      applyAndEmitCamera(
        {
          centerX: worldX * worldScale,
          centerY: worldY * worldScale,
          zoom: cameraView.zoom,
        },
        true,
      )
    },

    centerOnAgent(agentId: AgentId): boolean {
      if (destroyed) return false
      const frame = interpolator.sample(performance.now())
      const agent = frame?.agents.find((a) => a.id === agentId)
      if (!agent) return false
      userAdjustedCamera = true
      applyAndEmitCamera(
        {
          centerX: agent.x * worldScale,
          centerY: agent.y * worldScale,
          zoom: Math.max(cameraView.zoom, fit.view.zoom),
        },
        false,
      )
      return true
    },

    getCameraState,

    getRenderStats(): RenderStats {
      return lastStats
    },

    destroy(): void {
      if (destroyed) return
      destroyed = true
      resizeObserver?.disconnect()
      container.removeEventListener('pointerdown', onPointerDown)
      container.removeEventListener('pointermove', onPointerMove)
      container.removeEventListener('pointerup', onPointerUp)
      container.removeEventListener('pointercancel', onPointerCancel)
      container.removeEventListener('pointerleave', onPointerLeave)
      container.removeEventListener('wheel', onWheel)
      interpolator.clear()
      scene = null
      if (game) {
        game.destroy(true)
        game = null
      }
    },
  }
}
