import { useEffect, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { createArenaRenderer } from '@traitverse/renderer/index'
import type {
  ArenaRenderer,
  CameraState,
  RenderStats,
  RendererMetadata,
} from '@traitverse/renderer/index'
import type { AgentId } from '@traitverse/schema/index'
import type { SimulationClient } from '../simulation-client/index'
import type { SpeedMultiplier } from '../worker/index'

export interface ArenaCanvasProps {
  readonly client: SimulationClient | null
  readonly metadata: RendererMetadata
  readonly paused: boolean
  readonly speed: SpeedMultiplier
  readonly selectedAgentId: AgentId | null
  readonly followSelected: boolean
  readonly showLabels: boolean
  readonly showTrails: boolean
  readonly showGrid: boolean
  readonly onSelectAgent: (agentId: AgentId | null) => void
  readonly onCameraChange: (camera: CameraState) => void
  readonly onStatsChange: (stats: RenderStats) => void
  readonly onRendererReady: (renderer: ArenaRenderer | null) => void
  readonly onTogglePlaybackShortcut?: (() => void) | undefined
}

const PAN_STEP_PX = 56

export function ArenaCanvas({
  client,
  metadata,
  paused,
  speed,
  selectedAgentId,
  followSelected,
  showLabels,
  showTrails,
  showGrid,
  onSelectAgent,
  onCameraChange,
  onStatsChange,
  onRendererReady,
  onTogglePlaybackShortcut,
}: ArenaCanvasProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const rendererRef = useRef<ArenaRenderer | null>(null)
  const [renderError, setRenderError] = useState<string | null>(null)

  // Capture initial mount props without re-mounting Phaser on every toggle.
  const initialOptionsRef = useRef({
    metadata,
    showLabels,
    showTrails,
    showGrid,
    followSelected,
  })
  const callbacksRef = useRef({
    onSelectAgent,
    onCameraChange,
    onStatsChange,
    onRendererReady,
  })
  useEffect(() => {
    callbacksRef.current = {
      onSelectAgent,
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
      showTrails: initial.showTrails,
      showGrid: initial.showGrid,
      followSelected: initial.followSelected,
      onSelectAgent: (agentId) => callbacksRef.current.onSelectAgent(agentId),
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
    rendererRef.current?.setFollowSelected(followSelected)
  }, [followSelected])

  useEffect(() => {
    rendererRef.current?.setShowLabels(showLabels)
  }, [showLabels])

  useEffect(() => {
    rendererRef.current?.setShowTrails(showTrails)
  }, [showTrails])

  useEffect(() => {
    rendererRef.current?.setShowGrid(showGrid)
  }, [showGrid])

  // Subscribe directly to SimulationClient so Phaser receives every detached
  // snapshot immediately without risking stale React state lag.
  useEffect(() => {
    if (!client) return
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
  }, [client])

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
        renderer.fitToWorld()
        break
      case ' ':
        if (onTogglePlaybackShortcut) {
          event.preventDefault()
          onTogglePlaybackShortcut()
        }
        break
    }
  }

  return (
    <div className="relative flex min-h-[340px] flex-1 overflow-hidden bg-[#e6ede6]">
      <div
        ref={hostRef}
        tabIndex={0}
        role="region"
        aria-label={`${metadata.scenarioName ?? 'Simulation'} arena canvas. Drag to pan, scroll or press plus and minus to zoom, press 0 to fit course, click an agent to inspect.`}
        onKeyDown={handleKeyDown}
        className="arena-canvas-host h-full w-full cursor-grab select-none active:cursor-grabbing focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-teal-700"
      />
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
  )
}
