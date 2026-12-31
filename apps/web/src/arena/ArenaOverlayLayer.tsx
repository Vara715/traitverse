import { memo, useEffect, useState } from 'react'
import { DEFAULT_WORLD_SCALE } from '@traitverse/renderer/index'
import type { ArenaRenderer, ArenaViewMode, CameraState } from '@traitverse/renderer/index'
import type { AgentId, Snapshot } from '@traitverse/schema/index'
import type { PresentationLayoutId } from '@traitverse/renderer/capture/index'
import type { ArenaConflictItem, DirectionalRelationshipRow, PlannedTargetVector } from './analysisModel'
import type { AgentPathHistory } from './pathHistory'
import { placeSpeechBubble } from './spectatorModel'
import type { AgentExpressiveState, ArenaDisplayMode, BubbleRect, DisplayBubble } from './spectatorModel'

export interface ArenaOverlayLayerProps {
  readonly renderer: ArenaRenderer | null
  readonly arenaMode: ArenaDisplayMode
  readonly layoutId: PresentationLayoutId
  readonly viewMode: ArenaViewMode
  readonly snapshot: Snapshot | null
  readonly selectedAgentId: AgentId | null
  readonly expressiveStates: readonly AgentExpressiveState[]
  readonly displayBubbles: readonly DisplayBubble[]
  readonly showBubbles: boolean
  readonly pathHistory: AgentPathHistory
  readonly showPaths: boolean
  readonly plannedTargets: readonly PlannedTargetVector[]
  readonly conflicts: readonly ArenaConflictItem[]
  readonly showConflicts: boolean
  readonly relationships: readonly DirectionalRelationshipRow[]
  readonly showRelationships: boolean
  readonly reducedMotion: boolean
  readonly highContrastLabels: boolean
  readonly isShowingReplay: boolean
}

function project(
  worldX: number,
  worldY: number,
  camera: CameraState,
  scale: number,
): { readonly x: number; readonly y: number } {
  return {
    x: (worldX * scale - camera.centerX) * camera.zoom + camera.viewportWidth / 2,
    y: (worldY * scale - camera.centerY) * camera.zoom + camera.viewportHeight / 2,
  }
}

function sameCameraState(a: CameraState | null, b: CameraState | null): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    Math.abs(a.centerX - b.centerX) < 0.3 &&
    Math.abs(a.centerY - b.centerY) < 0.3 &&
    Math.abs(a.zoom - b.zoom) < 0.002 &&
    a.viewportWidth === b.viewportWidth &&
    a.viewportHeight === b.viewportHeight
  )
}

export const ArenaOverlayLayer = memo(function ArenaOverlayLayer({
  renderer,
  arenaMode,
  layoutId,
  viewMode,
  snapshot,
  selectedAgentId,
  expressiveStates,
  displayBubbles,
  showBubbles,
  pathHistory,
  showPaths,
  plannedTargets,
  conflicts,
  showConflicts,
  relationships,
  showRelationships,
  reducedMotion,
  highContrastLabels,
  isShowingReplay,
}: ArenaOverlayLayerProps) {
  const [camera, setCamera] = useState<CameraState | null>(() =>
    renderer ? renderer.getCameraState() : null,
  )

  const showGameLayer = arenaMode === 'game' && !isShowingReplay
  const showAnalysisPaths = arenaMode === 'analysis' && showPaths
  const showAnalysisConflicts = arenaMode === 'analysis' && showConflicts
  const showAnalysisRels = arenaMode === 'analysis' && showRelationships
  const hasOverlayContent = Boolean(
    snapshot && (
      (showGameLayer && (
        (showBubbles && displayBubbles.length > 0) ||
        expressiveStates.some(
          (state) => state.evolution?.recent || state.mood === 'victory' || (state.isLowEnergy && state.status === 'active'),
        )
      )) ||
      (showAnalysisPaths && (pathHistory.pointsByAgent.size > 0 || plannedTargets.length > 0)) ||
      (showAnalysisConflicts && conflicts.length > 0) ||
      (showAnalysisRels && viewMode !== 'knowledge' && relationships.length > 0)
    ),
  )

  useEffect(() => {
    if (!renderer || !hasOverlayContent) return
    let rafId = 0
    let cancelled = false
    let lastSampled: CameraState | null = null
    let lastCheckMs = 0

    const sync = (nowMs: number) => {
      rafId = 0
      if (cancelled) return
      // Throttle sampling cleanly so overlay never competes with Phaser frames.
      if (lastSampled === null || nowMs - lastCheckMs >= 32) {
        lastCheckMs = nowMs
        const next = renderer.getCameraState()
        if (!sameCameraState(lastSampled, next)) {
          lastSampled = next
          setCamera(next)
        }
      }
      rafId = requestAnimationFrame(sync)
    }

    rafId = requestAnimationFrame(sync)
    return () => {
      cancelled = true
      if (rafId !== 0) cancelAnimationFrame(rafId)
    }
  }, [renderer, hasOverlayContent])

  if (!camera || !snapshot || !hasOverlayContent) return null
  const scale = DEFAULT_WORLD_SCALE
  const w = Math.max(1, camera.viewportWidth)
  const h = Math.max(1, camera.viewportHeight)
  const agentMap = new Map(snapshot.agents.map((a) => [a.id, a]))
  const colorById = new Map(expressiveStates.map((e) => [e.agentId, e.color]))
  const inset = layoutId === 'standard' ? 8 : layoutId === 'cinematic' ? Math.max(48, h * 0.09 + 8) : 96
  const placed: (BubbleRect & { bubble: DisplayBubble })[] = []
  if (showGameLayer && showBubbles) {
    for (const bubble of displayBubbles) {
      const point = project(bubble.x, bubble.y, camera, scale)
      const rect = placeSpeechBubble(
        { ...point, radius: Math.max(8, bubble.radius * scale * camera.zoom) },
        { width: w, height: h, inset },
        placed,
      )
      if (rect) placed.push({ ...rect, bubble })
    }
  }

  return (
    <div
      className="tv-overlay-layer"
      data-motion={reducedMotion ? 'reduced' : 'full'}
      data-high-contrast={highContrastLabels ? 'true' : 'false'}
    >
      <svg aria-hidden="true" className="tv-overlay-svg" width={w} height={h} viewBox={`0 0 ${w} ${h}`}>
        <defs>
          <marker
            id="tv-arrow-plan"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="5"
            markerHeight="5"
            orient="auto-start-reverse"
          >
            <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#4338ca" />
          </marker>
          <marker
            id="tv-arrow-trust"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="5"
            markerHeight="5"
            orient="auto-start-reverse"
          >
            <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#0f766e" />
          </marker>
          <marker
            id="tv-arrow-rivalry"
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="5"
            markerHeight="5"
            orient="auto-start-reverse"
          >
            <path d="M 0 1.5 L 8.5 5 L 0 8.5 z" fill="#be123c" />
          </marker>
        </defs>

        {/* Analysis view: committed movement paths */}
        {showAnalysisPaths && [...pathHistory.pointsByAgent.entries()].map(([agentId, points]) => {
          if (viewMode === 'knowledge' && agentId !== selectedAgentId) return null
          if (points.length < 2) return null
          const d = points
            .map((pt, idx) => {
              const p = project(pt.x, pt.y, camera, scale)
              return `${idx === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`
            })
            .join(' ')
          const isSelected = agentId === selectedAgentId
          return (
            <path
              key={`path:${agentId}`}
              d={d}
              fill="none"
              stroke={colorById.get(agentId) ?? '#0f766e'}
              strokeWidth={isSelected ? 2.6 : 1.5}
              strokeOpacity={isSelected ? 0.85 : 0.4}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )
        })}

        {/* Analysis view: planned target vectors */}
        {showAnalysisPaths && plannedTargets.map((vec) => {
          const from = project(vec.fromX, vec.fromY, camera, scale)
          const to = project(vec.toX, vec.toY, camera, scale)
          const dist = Math.hypot(to.x - from.x, to.y - from.y)
          if (dist < 14) return null
          return (
            <line
              key={`plan:${vec.agentId}`}
              x1={from.x}
              y1={from.y}
              x2={to.x}
              y2={to.y}
              stroke="#4338ca"
              strokeWidth={vec.agentId === selectedAgentId ? 2 : 1.3}
              strokeOpacity={vec.agentId === selectedAgentId ? 0.9 : 0.55}
              strokeDasharray="5 4"
              markerEnd="url(#tv-arrow-plan)"
            />
          )
        })}

        {/* Analysis view: live directional relationship arrows */}
        {showAnalysisRels && relationships.slice(0, 12).map((edge) => {
          const fromAgent = agentMap.get(edge.from)
          const toAgent = agentMap.get(edge.to)
          if (!fromAgent || !toAgent) return null
          if (viewMode === 'knowledge') return null
          const p1 = project(fromAgent.position.x, fromAgent.position.y, camera, scale)
          const p2 = project(toAgent.position.x, toAgent.position.y, camera, scale)
          const dx = p2.x - p1.x
          const dy = p2.y - p1.y
          const dist = Math.hypot(dx, dy)
          if (dist < 22) return null
          const nx = -dy / dist
          const ny = dx / dist
          const bend = 16
          const mx = (p1.x + p2.x) / 2 + nx * bend
          const my = (p1.y + p2.y) / 2 + ny * bend
          const isRivalry = edge.rivalry >= 0.3 || edge.negativeCount > edge.positiveCount
          const color = isRivalry ? '#be123c' : '#0f766e'
          return (
            <path
              key={`rel:${edge.key}`}
              d={`M${p1.x.toFixed(1)},${p1.y.toFixed(1)} Q${mx.toFixed(1)},${my.toFixed(1)} ${p2.x.toFixed(1)},${p2.y.toFixed(1)}`}
              fill="none"
              stroke={color}
              strokeWidth={edge.from === selectedAgentId || edge.to === selectedAgentId ? 2.2 : 1.4}
              strokeOpacity={edge.from === selectedAgentId || edge.to === selectedAgentId ? 0.85 : 0.45}
              markerEnd={isRivalry ? 'url(#tv-arrow-rivalry)' : 'url(#tv-arrow-trust)'}
            />
          )
        })}

        {/* Game view: expressive rings & evolution pulses */}
        {showGameLayer && expressiveStates.map((state) => {
          const agent = agentMap.get(state.agentId)
          if (!agent) return null
          const p = project(agent.position.x, agent.position.y, camera, scale)
          const r = Math.max(10, agent.radius * scale * camera.zoom)
          if (p.x < -60 || p.x > w + 60 || p.y < -60 || p.y > h + 60) return null

          if (state.evolution?.recent) {
            return (
              <circle
                key={`evo:${state.agentId}`}
                cx={p.x}
                cy={p.y}
                r={r + 8}
                className="tv-overlay-evo-ring"
                stroke="#6366f1"
                strokeWidth="2.4"
                fill="none"
              />
            )
          }
          if (state.mood === 'victory') {
            return (
              <circle
                key={`vic:${state.agentId}`}
                cx={p.x}
                cy={p.y}
                r={r + 7}
                className="tv-overlay-vic-ring"
                stroke="#f59e0b"
                strokeWidth="2.4"
                fill="none"
              />
            )
          }
          if (state.isLowEnergy && state.status === 'active') {
            return (
              <circle
                key={`low:${state.agentId}`}
                cx={p.x}
                cy={p.y}
                r={r + 6}
                stroke="#d97706"
                strokeWidth="2"
                strokeDasharray="4 4"
                fill="none"
              />
            )
          }
          return null
        })}

        {/* Analysis view: conflict hotspot markers */}
        {showAnalysisConflicts && conflicts.slice(0, 8).map((conflict) => {
          if (conflict.worldX === null || conflict.worldY === null) return null
          const p = project(conflict.worldX, conflict.worldY, camera, scale)
          if (p.x < -30 || p.x > w + 30 || p.y < -30 || p.y > h + 30) return null
          const color = conflict.severity === 'high' ? '#e11d48' : conflict.severity === 'medium' ? '#d97706' : '#6366f1'
          return (
            <g key={`cfl:${conflict.id}`} transform={`translate(${p.x.toFixed(1)}, ${(p.y - 24).toFixed(1)})`}>
              <polygon points="0,-10 9,7 -9,7" fill={color} stroke="#ffffff" strokeWidth="1.6" />
              <text x="0" y="4.5" textAnchor="middle" fill="#ffffff" fontSize="9.5" fontWeight="800">!</text>
            </g>
          )
        })}
      </svg>

      {/* Game view: meaningful, non-overlapping HTML speech bubbles */}
      {placed.map(({ bubble, left, top, width, height }) => {
        return (
          <div
            key={bubble.id}
            className={`tv-speech-bubble tv-speech-bubble--${bubble.tone}`}
            style={{
              width,
              maxHeight: height,
              transform: `translate3d(${left}px, ${top}px, 0)`,
            }}
          >
            <span className="tv-speech-bubble__head">
              <span aria-hidden="true" className="tv-speech-bubble__glyph">{bubble.glyph}</span>
              <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: bubble.speakerColor }} />
              <span className="truncate">
                {bubble.speakerName}
              </span>
              {bubble.recipientName && (
                <span className="tv-speech-bubble__to">→ {bubble.recipientName}</span>
              )}
              <span className="tv-speech-bubble__kind">{bubble.kindLabel}</span>
            </span>
            <span className="tv-speech-bubble__text">{bubble.text}</span>
          </div>
        )
      })}
    </div>
  )
})
