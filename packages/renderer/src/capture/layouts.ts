import type { AgentId } from '@traitverse/schema/index'
import {
  clamp,
  clampCameraView,
  computeFitCamera,
} from '../camera'
import type { CameraBounds, CameraView } from '../camera'
import { MAX_CAMERA_ZOOM, MIN_CAMERA_ZOOM } from '../types'
import type { InterpolatedAgent, InterpolatedFrame } from '../types'

export type PresentationLayoutId = 'standard' | 'cinematic' | 'vertical-9-16'

export const DEFAULT_LAYOUT_ID: PresentationLayoutId = 'standard'

export const LAYOUT_ORDER: readonly PresentationLayoutId[] = [
  'standard',
  'cinematic',
  'vertical-9-16',
] as const

export interface PresentationLayoutSpec {
  readonly id: PresentationLayoutId
  readonly label: string
  readonly shortLabel: string
  readonly description: string
  readonly aspectWidth: number | null
  readonly aspectHeight: number | null
  readonly cssAspectRatio: string | null
  readonly exportWidth: number
  readonly exportHeight: number
  /** Fraction of viewport height reserved above the safe framing zone. */
  readonly safeMarginTopRatio: number
  /** Fraction of viewport height reserved below the safe framing zone. */
  readonly safeMarginBottomRatio: number
  /** Fraction of viewport width reserved on each side of the safe framing zone. */
  readonly safeMarginSideRatio: number
  /** Subtle top/bottom matte bar fraction drawn in cinematic presentation. */
  readonly letterboxRatio: number
  readonly recommendedFps: number
  readonly defaultVideoBitsPerSecond: number
  readonly autoFrameAction: boolean
}

export const PRESENTATION_LAYOUTS: Readonly<Record<PresentationLayoutId, PresentationLayoutSpec>> = {
  standard: {
    id: 'standard',
    label: 'Standard',
    shortLabel: 'Standard',
    description: 'Full responsive arena viewport with free pan and zoom.',
    aspectWidth: null,
    aspectHeight: null,
    cssAspectRatio: null,
    exportWidth: 1280,
    exportHeight: 720,
    safeMarginTopRatio: 0.08,
    safeMarginBottomRatio: 0.09,
    safeMarginSideRatio: 0.04,
    letterboxRatio: 0,
    recommendedFps: 30,
    defaultVideoBitsPerSecond: 4_000_000,
    autoFrameAction: false,
  },
  cinematic: {
    id: 'cinematic',
    label: 'Cinematic 16:9',
    shortLabel: 'Cinematic',
    description: 'Widescreen 16:9 frame with subtle matte bars, title strip, and smooth action tracking.',
    aspectWidth: 16,
    aspectHeight: 9,
    cssAspectRatio: '16 / 9',
    exportWidth: 1280,
    exportHeight: 720,
    safeMarginTopRatio: 0.12,
    safeMarginBottomRatio: 0.16,
    safeMarginSideRatio: 0.04,
    letterboxRatio: 0.085,
    recommendedFps: 30,
    defaultVideoBitsPerSecond: 5_000_000,
    autoFrameAction: true,
  },
  'vertical-9-16': {
    id: 'vertical-9-16',
    label: 'Vertical 9:16',
    shortLabel: '9:16',
    description: 'Portrait 9:16 frame tuned to keep the selected agent and nearby action legible.',
    aspectWidth: 9,
    aspectHeight: 16,
    cssAspectRatio: '9 / 16',
    exportWidth: 720,
    exportHeight: 1280,
    safeMarginTopRatio: 0.12,
    safeMarginBottomRatio: 0.2,
    safeMarginSideRatio: 0.05,
    letterboxRatio: 0,
    recommendedFps: 30,
    defaultVideoBitsPerSecond: 4_500_000,
    autoFrameAction: true,
  },
}

export function getLayoutSpec(id: PresentationLayoutId): PresentationLayoutSpec {
  return PRESENTATION_LAYOUTS[id]
}

export interface LayoutRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

export interface ViewportSize {
  readonly width: number
  readonly height: number
}

export function computeSafeArea(
  viewportWidth: number,
  viewportHeight: number,
  layoutId: PresentationLayoutId,
): LayoutRect {
  const safeW = Math.max(1, viewportWidth)
  const safeH = Math.max(1, viewportHeight)
  const spec = getLayoutSpec(layoutId)
  const left = safeW * spec.safeMarginSideRatio
  const top = safeH * spec.safeMarginTopRatio
  const width = Math.max(1, safeW * (1 - spec.safeMarginSideRatio * 2))
  const height = Math.max(1, safeH * (1 - spec.safeMarginTopRatio - spec.safeMarginBottomRatio))
  return { x: left, y: top, width, height }
}

export function computePreviewFrameSize(
  availableWidth: number,
  availableHeight: number,
  layoutId: PresentationLayoutId,
): ViewportSize {
  const safeW = Math.max(1, availableWidth)
  const safeH = Math.max(1, availableHeight)
  const spec = getLayoutSpec(layoutId)
  if (!spec.aspectWidth || !spec.aspectHeight) {
    return { width: Math.round(safeW), height: Math.round(safeH) }
  }
  const targetRatio = spec.aspectWidth / spec.aspectHeight
  const containerRatio = safeW / safeH
  if (containerRatio > targetRatio) {
    const height = safeH
    return { width: Math.max(1, Math.round(height * targetRatio)), height: Math.max(1, Math.round(height)) }
  }
  const width = safeW
  return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(width / targetRatio)) }
}

export interface ActionFocusTarget {
  readonly worldX: number
  readonly worldY: number
  readonly spanWidth: number
  readonly spanHeight: number
  readonly focusAgentId: AgentId | null
  readonly reason: 'selected' | 'active-cluster' | 'world-center'
}

const VERTICAL_SELECTED_SPAN_W = 30
const VERTICAL_SELECTED_SPAN_H = 38
const VERTICAL_CLUSTER_WINDOW_W = 40
const VERTICAL_MAX_CLUSTER_SPAN_W = 44
const VERTICAL_MAX_CLUSTER_SPAN_H = 54
const CINEMATIC_MAX_SPAN_RATIO = 0.88
const CINEMATIC_SELECTED_SPAN_W = 58
const CINEMATIC_SELECTED_SPAN_H = 34

function agentBounds(agents: readonly InterpolatedAgent[]): {
  readonly minX: number
  readonly maxX: number
  readonly minY: number
  readonly maxY: number
  readonly centerX: number
  readonly centerY: number
} {
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  let sumX = 0
  let sumY = 0
  for (const agent of agents) {
    if (agent.x < minX) minX = agent.x
    if (agent.x > maxX) maxX = agent.x
    if (agent.y < minY) minY = agent.y
    if (agent.y > maxY) maxY = agent.y
    sumX += agent.x
    sumY += agent.y
  }
  return {
    minX,
    maxX,
    minY,
    maxY,
    centerX: sumX / agents.length,
    centerY: sumY / agents.length,
  }
}

/**
 * Selects the tightest horizontal window containing the densest active cluster,
 * breaking ties toward the front (highest x) so portrait framing follows action
 * instead of zooming out into tiny unreadable dots.
 */
function pickVerticalCluster(agents: readonly InterpolatedAgent[]): readonly InterpolatedAgent[] {
  if (agents.length <= 1) return agents
  const full = agentBounds(agents)
  if (full.maxX - full.minX <= VERTICAL_CLUSTER_WINDOW_W) return agents

  let best: readonly InterpolatedAgent[] = [agents[0]!]
  let bestScore = -Infinity

  for (const anchor of agents) {
    const startX = anchor.x - VERTICAL_CLUSTER_WINDOW_W * 0.5
    const endX = anchor.x + VERTICAL_CLUSTER_WINDOW_W * 0.5
    const group = agents.filter((agent) => agent.x >= startX && agent.x <= endX)
    const meanX = group.reduce((acc, agent) => acc + agent.x, 0) / group.length
    const score = group.length * 100 + meanX * 0.1
    if (score > bestScore) {
      bestScore = score
      best = group
    }
  }
  return best
}

export function computeActionFocusTarget(
  frame: Pick<InterpolatedFrame, 'agents'> | null,
  bounds: CameraBounds,
  selectedAgentId: AgentId | null,
  layoutId: PresentationLayoutId,
): ActionFocusTarget {
  const worldW = Math.max(1, bounds.worldWidth)
  const worldH = Math.max(1, bounds.worldHeight)
  const fallback: ActionFocusTarget = {
    worldX: worldW / 2,
    worldY: worldH / 2,
    spanWidth: worldW,
    spanHeight: worldH,
    focusAgentId: null,
    reason: 'world-center',
  }

  if (!frame || frame.agents.length === 0 || layoutId === 'standard') {
    return fallback
  }

  const selected = selectedAgentId
    ? frame.agents.find((agent) => agent.id === selectedAgentId) ?? null
    : null

  if (selected) {
    const neighborRadius = layoutId === 'vertical-9-16' ? 16 : 26
    const neighbors = frame.agents.filter(
      (agent) =>
        agent.id !== selected.id &&
        agent.result.status === 'active' &&
        Math.hypot(agent.x - selected.x, agent.y - selected.y) <= neighborRadius,
    )

    let targetX = selected.x
    let targetY = selected.y
    if (neighbors.length > 0) {
      const avgNeighborX = neighbors.reduce((sum, a) => sum + a.x, 0) / neighbors.length
      const avgNeighborY = neighbors.reduce((sum, a) => sum + a.y, 0) / neighbors.length
      // Heavily anchor on the selected agent so nearby movement never pushes them off-frame.
      targetX = selected.x * 0.78 + avgNeighborX * 0.22
      targetY = selected.y * 0.78 + avgNeighborY * 0.22
    }

    if (layoutId === 'vertical-9-16') {
      return {
        worldX: clamp(targetX, 0, worldW),
        worldY: clamp(targetY, 0, worldH),
        spanWidth: Math.min(worldW, VERTICAL_SELECTED_SPAN_W),
        spanHeight: Math.min(worldH, VERTICAL_SELECTED_SPAN_H),
        focusAgentId: selected.id,
        reason: 'selected',
      }
    }

    return {
      worldX: clamp(targetX, 0, worldW),
      worldY: clamp(targetY, 0, worldH),
      spanWidth: Math.min(worldW, Math.max(CINEMATIC_SELECTED_SPAN_W, worldW * 0.48)),
      spanHeight: Math.min(worldH, Math.max(CINEMATIC_SELECTED_SPAN_H, worldH * 0.5)),
      focusAgentId: selected.id,
      reason: 'selected',
    }
  }

  const active = frame.agents.filter((agent) => agent.result.status === 'active')
  const pool = active.length > 0 ? active : frame.agents

  if (layoutId === 'vertical-9-16') {
    const cluster = pickVerticalCluster(pool)
    const box = agentBounds(cluster)
    const spanW = clamp(box.maxX - box.minX + 14, 26, Math.min(worldW, VERTICAL_MAX_CLUSTER_SPAN_W))
    const spanH = clamp(box.maxY - box.minY + 18, 34, Math.min(worldH, VERTICAL_MAX_CLUSTER_SPAN_H))
    return {
      worldX: clamp(box.centerX, 0, worldW),
      worldY: clamp(box.centerY, 0, worldH),
      spanWidth: spanW,
      spanHeight: spanH,
      focusAgentId: cluster[0]?.id ?? null,
      reason: 'active-cluster',
    }
  }

  const box = agentBounds(pool)
  const paddedW = (box.maxX - box.minX) + 22
  const paddedH = (box.maxY - box.minY) + 18
  return {
    worldX: clamp(box.centerX, 0, worldW),
    worldY: clamp(box.centerY, 0, worldH),
    spanWidth: clamp(paddedW, Math.min(worldW, CINEMATIC_SELECTED_SPAN_W), worldW * CINEMATIC_MAX_SPAN_RATIO),
    spanHeight: clamp(paddedH, Math.min(worldH, CINEMATIC_SELECTED_SPAN_H), worldH * CINEMATIC_MAX_SPAN_RATIO),
    focusAgentId: pool[0]?.id ?? null,
    reason: 'active-cluster',
  }
}

export interface LayoutCameraResult {
  readonly view: CameraView
  readonly minZoom: number
  readonly maxZoom: number
  readonly safeArea: LayoutRect
}

export function computeLayoutCamera(
  bounds: CameraBounds,
  viewportWidth: number,
  viewportHeight: number,
  layoutId: PresentationLayoutId,
  focusTarget?: ActionFocusTarget | null,
): LayoutCameraResult {
  const safeW = Math.max(1, viewportWidth)
  const safeH = Math.max(1, viewportHeight)
  const safeArea = computeSafeArea(safeW, safeH, layoutId)
  const baseFit = computeFitCamera(bounds, safeW, safeH)

  if (layoutId === 'standard' || !focusTarget || focusTarget.reason === 'world-center') {
    return {
      view: baseFit.view,
      minZoom: baseFit.minZoom,
      maxZoom: baseFit.maxZoom,
      safeArea,
    }
  }

  const scale = bounds.scale
  const targetPxW = Math.max(scale, focusTarget.spanWidth * scale)
  const targetPxH = Math.max(scale, focusTarget.spanHeight * scale)
  const rawZoom = Math.min(safeArea.width / targetPxW, safeArea.height / targetPxH)

  // Guarantee vertical 9:16 zooms closer than full-course fit so actions stay readable.
  const floorZoom =
    layoutId === 'vertical-9-16'
      ? Math.max(baseFit.view.zoom * 1.45, baseFit.minZoom)
      : Math.max(baseFit.view.zoom * 1.05, baseFit.minZoom)
  const ceilingZoom = layoutId === 'vertical-9-16' ? Math.min(MAX_CAMERA_ZOOM, 2.2) : Math.min(MAX_CAMERA_ZOOM, 2.0)
  const zoom = clamp(rawZoom, Math.min(floorZoom, ceilingZoom), Math.max(floorZoom, ceilingZoom))

  const safeCenterX = safeArea.x + safeArea.width / 2
  const safeCenterY = safeArea.y + safeArea.height / 2

  // Offset camera center so the world focal point sits centered inside the visible safe zone.
  const centerX = focusTarget.worldX * scale + (safeW / 2 - safeCenterX) / zoom
  const centerY = focusTarget.worldY * scale + (safeH / 2 - safeCenterY) / zoom

  const clamped = clampCameraView(
    { centerX, centerY, zoom },
    bounds,
    Math.min(baseFit.minZoom, MIN_CAMERA_ZOOM),
    baseFit.maxZoom,
  )

  return {
    view: clamped,
    minZoom: baseFit.minZoom,
    maxZoom: baseFit.maxZoom,
    safeArea,
  }
}

export function smoothCameraView(
  current: CameraView | null,
  target: CameraView,
  dtMs: number,
  reducedMotion: boolean,
): CameraView {
  if (!current || reducedMotion || !Number.isFinite(dtMs) || dtMs <= 0) {
    return target
  }
  const timeConstantMs = 180
  const alpha = clamp(1 - Math.exp(-dtMs / timeConstantMs), 0, 1)
  const nextX = current.centerX + (target.centerX - current.centerX) * alpha
  const nextY = current.centerY + (target.centerY - current.centerY) * alpha
  const nextZoom = current.zoom + (target.zoom - current.zoom) * alpha

  if (
    Math.abs(target.centerX - nextX) < 0.05 &&
    Math.abs(target.centerY - nextY) < 0.05 &&
    Math.abs(target.zoom - nextZoom) < 0.0005
  ) {
    return target
  }

  return {
    centerX: nextX,
    centerY: nextY,
    zoom: nextZoom,
  }
}

export interface MediaPlacement {
  readonly sourceX: number
  readonly sourceY: number
  readonly sourceWidth: number
  readonly sourceHeight: number
  readonly destX: number
  readonly destY: number
  readonly destWidth: number
  readonly destHeight: number
}

export function computeMediaPlacement(
  sourceWidth: number,
  sourceHeight: number,
  destWidth: number,
  destHeight: number,
  mode: 'contain' | 'cover',
): MediaPlacement {
  const sw = Math.max(1, sourceWidth)
  const sh = Math.max(1, sourceHeight)
  const dw = Math.max(1, destWidth)
  const dh = Math.max(1, destHeight)
  const sourceRatio = sw / sh
  const destRatio = dw / dh

  if (mode === 'contain') {
    let rw = dw
    let rh = dh
    if (sourceRatio > destRatio) {
      rh = dw / sourceRatio
    } else {
      rw = dh * sourceRatio
    }
    return {
      sourceX: 0,
      sourceY: 0,
      sourceWidth: sw,
      sourceHeight: sh,
      destX: (dw - rw) / 2,
      destY: (dh - rh) / 2,
      destWidth: rw,
      destHeight: rh,
    }
  }

  let cropW = sw
  let cropH = sh
  if (sourceRatio > destRatio) {
    cropW = sh * destRatio
  } else {
    cropH = sw / destRatio
  }
  return {
    sourceX: (sw - cropW) / 2,
    sourceY: (sh - cropH) / 2,
    sourceWidth: cropW,
    sourceHeight: cropH,
    destX: 0,
    destY: 0,
    destWidth: dw,
    destHeight: dh,
  }
}
