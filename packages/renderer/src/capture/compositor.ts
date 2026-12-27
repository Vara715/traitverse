import type { AgentId, Snapshot } from '@traitverse/schema/index'
import { clamp, defaultCameraBounds } from '../camera'
import type { CameraView } from '../camera'
import { hexColorToNumber } from '../color'
import type { TrailPoint } from '../interpolation'
import {
  DEFAULT_WORLD_PADDING_PX,
  DEFAULT_WORLD_SCALE,
} from '../types'
import type {
  ArenaViewMode,
  DialogueBubble,
  DialogueBubbleTone,
  InterpolatedAgent,
  InterpolatedFrame,
  ObjectKind,
  RendererCharacterMeta,
  RendererMetadata,
} from '../types'
import {
  computeActionFocusTarget,
  computeLayoutCamera,
  getLayoutSpec,
  smoothCameraView,
} from './layouts'
import type { ActionFocusTarget, PresentationLayoutId } from './layouts'

interface CanvasObjectStyle {
  readonly fill: string
  readonly stroke: string
  readonly strokeWidth: number
}

const OBJECT_STYLES_HEX: Readonly<Record<ObjectKind, CanvasObjectStyle>> = {
  wall: { fill: 'rgba(51,65,85,0.96)', stroke: '#0f172a', strokeWidth: 2 },
  gate: { fill: 'rgba(217,119,6,0.88)', stroke: '#78350f', strokeWidth: 2.5 },
  switch: { fill: 'rgba(124,58,237,0.92)', stroke: '#4c1d95', strokeWidth: 2 },
  resource: { fill: 'rgba(13,148,136,0.92)', stroke: '#115e59', strokeWidth: 2 },
  puzzle: { fill: 'rgba(79,70,229,0.24)', stroke: '#4338ca', strokeWidth: 2.5 },
  rest: { fill: 'rgba(2,132,199,0.2)', stroke: '#0369a1', strokeWidth: 2 },
  checkpoint: { fill: 'rgba(15,118,110,0.14)', stroke: 'rgba(15,118,110,0.72)', strokeWidth: 2 },
  goal: { fill: 'rgba(22,163,74,0.26)', stroke: '#15803d', strokeWidth: 3 },
}

const FALLBACK_COLORS = [
  '#0072b2',
  '#d55e00',
  '#009e73',
  '#cc79a7',
  '#6241ae',
  '#e69f00',
  '#0284c7',
  '#be123c',
  '#15803d',
  '#475569',
] as const

const TONE_PALETTE: Readonly<Record<DialogueBubbleTone, { readonly bg: string; readonly border: string; readonly text: string }>> = {
  cooperative: { bg: '#ecfdf5', border: '#059669', text: '#064e3b' },
  cautious: { bg: '#f0f9ff', border: '#0284c7', text: '#0c4a6e' },
  firm: { bg: '#fffbeb', border: '#d97706', text: '#78350f' },
  urgent: { bg: '#fff1f2', border: '#e11d48', text: '#881337' },
  neutral: { bg: '#ffffff', border: '#4338ca', text: '#1e1b4b' },
}

const DRAW_ORDER: Readonly<Record<ObjectKind, number>> = {
  goal: 0,
  checkpoint: 1,
  rest: 2,
  puzzle: 3,
  resource: 4,
  switch: 5,
  gate: 6,
  wall: 7,
}

export interface CompositorActionOverlay {
  readonly title: string
  readonly actionLabel: string
  readonly detail: string | null
  readonly accentColor: string
  readonly energy: number | null
  readonly statusTag: string | null
}

export interface CaptureFrameContext {
  readonly frame: InterpolatedFrame | null
  readonly latestSnapshot: Snapshot | null
  readonly getTrail: (agentId: AgentId) => readonly TrailPoint[]
  readonly metadata: RendererMetadata
  readonly layoutId: PresentationLayoutId
  readonly selectedAgentId: AgentId | null
  readonly actionOverlay: CompositorActionOverlay | null
  readonly statusLabel: string
  readonly sourceKind: 'live' | 'replay'
  readonly dialogueBubbles: readonly DialogueBubble[]
  readonly showLabels: boolean
  readonly showBubbles: boolean
  readonly showTrails: boolean
  readonly showGrid: boolean
  readonly viewMode: ArenaViewMode
  readonly highContrastLabels: boolean
  readonly reducedMotion: boolean
  readonly worldScale?: number | undefined
}

export interface Canvas2DLike {
  width: number
  height: number
  getContext(contextId: '2d'): CanvasRenderingContext2D | null
}

function stripPrefix(id: string, prefix: string): string {
  return id.startsWith(prefix) ? id.slice(prefix.length) : id
}

function hashString(input: string): number {
  let hash = 2166136261
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

function fallbackColorFor(agentId: AgentId): string {
  return FALLBACK_COLORS[hashString(agentId) % FALLBACK_COLORS.length] ?? '#0f766e'
}

function resolveCharacter(
  metaMap: ReadonlyMap<string, RendererCharacterMeta>,
  agentId: AgentId,
): { readonly name: string; readonly color: string; readonly monogram: string } {
  const rawId = stripPrefix(agentId, 'agent:')
  const meta = metaMap.get(rawId)
  const name = meta?.name ?? rawId
  const color = meta?.color ?? fallbackColorFor(agentId)
  const monogram = name.trim().slice(0, 2).toUpperCase() || '?'
  return { name, color, monogram }
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, Math.max(0, w / 2), Math.max(0, h / 2))
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.lineTo(x + w - radius, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius)
  ctx.lineTo(x + w, y + h - radius)
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h)
  ctx.lineTo(x + radius, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius)
  ctx.lineTo(x, y + radius)
  ctx.quadraticCurveTo(x, y, x + radius, y)
  ctx.closePath()
}

function drawHatch(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  spacing: number,
): void {
  ctx.beginPath()
  const span = h > 0 ? h : 1
  for (let offset = -h; offset < w + h; offset += spacing) {
    const x1 = x + offset
    const t1 = (x + w - x1) / -span
    const t2 = (x - x1) / -span
    const low = Math.max(0, Math.min(t1, t2))
    const high = Math.min(1, Math.max(t1, t2))
    if (low >= high) continue
    ctx.moveTo(x1 - h * low, y + h * low)
    ctx.lineTo(x1 - h * high, y + h * high)
  }
  ctx.stroke()
}

function truncateText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (maxWidth <= 0) return ''
  if (ctx.measureText(text).width <= maxWidth) return text
  const ellipsis = '…'
  let low = 0
  let high = text.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    const candidate = `${text.slice(0, mid)}${ellipsis}`
    if (ctx.measureText(candidate).width <= maxWidth) {
      low = mid
    } else {
      high = mid - 1
    }
  }
  return low > 0 ? `${text.slice(0, low)}${ellipsis}` : ellipsis
}

function drawPillBadge(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  text: string,
  font: string,
  color: string,
  bgColor: string,
  padX: number,
  padY: number,
  align: 'left' | 'center' | 'right' = 'left',
  vertical: 'top' | 'middle' | 'bottom' = 'top',
): { readonly width: number; readonly height: number } {
  ctx.save()
  ctx.font = font
  const metrics = ctx.measureText(text)
  const textW = Math.max(8, metrics.width)
  const fontSizeMatch = /(\d+(?:\.\d+)?)px/.exec(font)
  const fontSize = fontSizeMatch ? Number(fontSizeMatch[1]) : 12
  const w = textW + padX * 2
  const h = Math.round(fontSize * 1.25) + padY * 2
  const left = align === 'center' ? x - w / 2 : align === 'right' ? x - w : x
  const top = vertical === 'middle' ? y - h / 2 : vertical === 'bottom' ? y - h : y
  ctx.fillStyle = bgColor
  drawRoundedRect(ctx, left, top, w, h, Math.min(8, h / 2))
  ctx.fill()
  ctx.fillStyle = color
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, left + w / 2, top + h / 2 + 0.5)
  ctx.restore()
  return { width: w, height: h }
}

function toHexRgba(hex: string, alpha: number): string {
  const num = hexColorToNumber(hex, 0x0f766e)
  const r = (num >> 16) & 255
  const g = (num >> 8) & 255
  const b = num & 255
  return `rgba(${r},${g},${b},${alpha})`
}

/**
 * Pure 2D canvas presentation compositor for live and replay video export.
 * Renders directly from detached read-only frames so it never depends on WebGL
 * drawing-buffer retention, never blocks the Phaser renderer, and never mutates
 * simulation ticks or state.
 */
export class CaptureCompositor {
  private readonly canvas: Canvas2DLike
  private readonly ctx: CanvasRenderingContext2D
  private cameraView: CameraView | null = null
  private lastLayoutId: PresentationLayoutId | null = null
  private lastRenderMs: number | null = null
  private lastFocusTarget: ActionFocusTarget | null = null
  private readonly characterMetaMap = new Map<string, RendererCharacterMeta>()

  constructor(canvas: Canvas2DLike) {
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      throw new Error('Unable to acquire a 2D canvas context for video capture compositing.')
    }
    this.canvas = canvas
    this.ctx = ctx
  }

  getCanvas(): Canvas2DLike {
    return this.canvas
  }

  getCameraView(): CameraView | null {
    return this.cameraView
  }

  getLastFocusTarget(): ActionFocusTarget | null {
    return this.lastFocusTarget
  }

  resetCamera(): void {
    this.cameraView = null
    this.lastRenderMs = null
    this.lastFocusTarget = null
  }

  destroy(): void {
    this.cameraView = null
    this.lastRenderMs = null
    this.lastFocusTarget = null
    this.characterMetaMap.clear()
  }

  render(input: CaptureFrameContext, nowMs: number): void {
    const spec = getLayoutSpec(input.layoutId)
    const width = spec.exportWidth
    const height = spec.exportHeight
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width
      this.canvas.height = height
      this.cameraView = null
    }
    if (this.lastLayoutId !== input.layoutId) {
      this.lastLayoutId = input.layoutId
      this.cameraView = null
    }

    this.characterMetaMap.clear()
    for (const character of input.metadata.characters) {
      this.characterMetaMap.set(character.id, character)
    }

    const scale = input.worldScale ?? DEFAULT_WORLD_SCALE
    const bounds = defaultCameraBounds(
      input.metadata.worldWidth,
      input.metadata.worldHeight,
      scale,
      DEFAULT_WORLD_PADDING_PX,
    )

    const focusTarget = computeActionFocusTarget(
      input.viewMode === 'knowledge' && input.frame
        ? { agents: input.frame.agents.filter(agent => agent.id === input.selectedAgentId) }
        : input.frame,
      bounds,
      input.selectedAgentId,
      input.layoutId,
    )
    this.lastFocusTarget = focusTarget

    const layoutCam = computeLayoutCamera(bounds, width, height, input.layoutId, focusTarget)
    const dtMs = this.lastRenderMs !== null ? Math.max(0, Math.min(200, nowMs - this.lastRenderMs)) : 0
    this.lastRenderMs = nowMs

    this.cameraView = smoothCameraView(
      this.cameraView,
      layoutCam.view,
      dtMs,
      input.reducedMotion || input.layoutId === 'standard',
    )
    const cam = this.cameraView
    const ctx = this.ctx

    // Outer matte background matching arena mood.
    ctx.save()
    ctx.fillStyle = input.layoutId === 'standard' ? '#e6ede6' : '#1c2420'
    ctx.fillRect(0, 0, width, height)

    // Transform into scaled world coordinates centered on the presentation camera.
    ctx.save()
    ctx.translate(width / 2, height / 2)
    ctx.scale(cam.zoom, cam.zoom)
    ctx.translate(-cam.centerX, -cam.centerY)

    this.drawWorldFloor(ctx, input.metadata, scale, input.showGrid)

    if (input.frame) {
      const selectedSnapAgent = input.selectedAgentId
        ? input.latestSnapshot?.agents.find((agent) => agent.id === input.selectedAgentId) ?? null
        : null
      const observations = selectedSnapAgent?.lastDecision?.observations ?? []

      let visibleObjectIds: ReadonlySet<string> | null = null
      if (input.viewMode === 'knowledge') {
        const set = new Set<string>()
        for (const obs of observations) {
          if (obs.source.type === 'sight' && obs.tick === selectedSnapAgent?.lastDecision?.tick && obs.subject.startsWith('object:')) {
            set.add(obs.subject)
          }
        }
        visibleObjectIds = set
      }

      this.drawObjects(ctx, input.frame.objects, visibleObjectIds, scale, cam.zoom)
      this.drawTrails(
        ctx,
        input.frame,
        input.getTrail,
        input.showTrails && (input.viewMode !== 'knowledge' || input.selectedAgentId !== null),
        input.viewMode === 'knowledge' ? input.selectedAgentId : null,
        input.selectedAgentId,
        scale,
      )

      let selectedAgent: InterpolatedAgent | null = null
      const agents = input.viewMode === 'knowledge'
        ? input.frame.agents.filter((agent) => agent.id === input.selectedAgentId)
        : input.frame.agents

      for (const agent of agents) {
        if (agent.id === input.selectedAgentId) {
          selectedAgent = agent
          continue
        }
        this.drawAgent(ctx, agent, false, input.showLabels, input.highContrastLabels, scale, cam.zoom, input.layoutId)
      }

      if (input.viewMode === 'knowledge') {
        this.drawKnowledgeOverlay(
          ctx,
          input.metadata,
          input.frame,
          selectedAgent,
          observations,
          input.showLabels,
          input.highContrastLabels,
          scale,
          cam.zoom,
        )
      }

      if (selectedAgent) {
        this.drawAgent(ctx, selectedAgent, true, input.showLabels, input.highContrastLabels, scale, cam.zoom, input.layoutId)
      }

      if (input.showBubbles) {
        this.drawDialogueBubbles(
          ctx,
          input.frame,
          input.dialogueBubbles,
          input.viewMode,
          input.selectedAgentId,
          scale,
          cam.zoom,
        )
      }
    }

    ctx.restore()

    // Draw layout-native frame HUD inside safe zones (outside the central action window).
    const hideOverview = input.viewMode === 'knowledge' &&
      !input.frame?.agents.some(agent => agent.id === input.selectedAgentId)
    this.drawPresentationOverlay(ctx, width, height, hideOverview ? { ...input, actionOverlay: null } : input)
    ctx.restore()
  }

  private drawWorldFloor(
    ctx: CanvasRenderingContext2D,
    metadata: RendererMetadata,
    scale: number,
    showGrid: boolean,
  ): void {
    const w = metadata.worldWidth * scale
    const h = metadata.worldHeight * scale
    ctx.fillStyle = '#f8faf6'
    ctx.fillRect(0, 0, w, h)

    if (showGrid) {
      ctx.strokeStyle = 'rgba(219,229,218,0.75)'
      ctx.lineWidth = 1
      ctx.beginPath()
      for (let x = 4 * scale; x < w; x += 4 * scale) {
        ctx.moveTo(x, 0)
        ctx.lineTo(x, h)
      }
      for (let y = 4 * scale; y < h; y += 4 * scale) {
        ctx.moveTo(0, y)
        ctx.lineTo(w, y)
      }
      ctx.stroke()

      ctx.strokeStyle = 'rgba(193,208,192,0.92)'
      ctx.lineWidth = 1.2
      ctx.beginPath()
      for (let x = 20 * scale; x < w; x += 20 * scale) {
        ctx.moveTo(x, 0)
        ctx.lineTo(x, h)
      }
      for (let y = 20 * scale; y < h; y += 20 * scale) {
        ctx.moveTo(0, y)
        ctx.lineTo(w, y)
      }
      ctx.stroke()
    }

    ctx.fillStyle = 'rgba(15,118,110,0.045)'
    ctx.fillRect(2 * scale, 2 * scale, 14 * scale, Math.max(0, (metadata.worldHeight - 4) * scale))

    ctx.strokeStyle = 'rgba(148,163,184,0.92)'
    ctx.lineWidth = 2
    ctx.strokeRect(0, 0, w, h)
  }

  private drawObjects(
    ctx: CanvasRenderingContext2D,
    objects: Snapshot['objects'],
    visibleIds: ReadonlySet<string> | null,
    scale: number,
    zoom: number,
  ): void {
    const filtered = visibleIds ? objects.filter((obj) => visibleIds.has(obj.id)) : objects
    const sorted = [...filtered].sort((a, b) => (DRAW_ORDER[a.kind] ?? 5) - (DRAW_ORDER[b.kind] ?? 5))
    const labelScale = clamp(1 / Math.sqrt(Math.max(0.25, zoom)), 0.72, 1.35)
    const labelFont = `700 ${Math.round(11 * labelScale)}px system-ui, -apple-system, sans-serif`

    for (const obj of sorted) {
      const style = OBJECT_STYLES_HEX[obj.kind]
      const x = obj.position.x * scale
      const y = obj.position.y * scale
      const w = obj.width * scale
      const h = obj.height * scale
      const cx = x + w / 2
      const cy = y + h / 2

      ctx.save()
      if (visibleIds) {
        ctx.fillStyle = style.fill
        ctx.globalAlpha = 0.18
        ctx.fillRect(x, y, w, h)
        ctx.globalAlpha = 0.8
        ctx.strokeStyle = style.stroke
        ctx.lineWidth = 1.6
        ctx.strokeRect(x, y, w, h)
        ctx.restore()
        continue
      }
      if (obj.kind === 'wall') {
        if (obj.active) {
          ctx.fillStyle = style.fill
          ctx.fillRect(x, y, w, h)
          ctx.strokeStyle = style.stroke
          ctx.lineWidth = style.strokeWidth
          ctx.strokeRect(x, y, w, h)
        } else {
          ctx.setLineDash([8, 6])
          ctx.strokeStyle = 'rgba(148,163,184,0.75)'
          ctx.lineWidth = 1.5
          ctx.strokeRect(x, y, w, h)
        }
      } else if (obj.kind === 'gate') {
        if (obj.active) {
          ctx.fillStyle = style.fill
          ctx.fillRect(x, y, w, h)
          ctx.strokeStyle = 'rgba(254,243,199,0.72)'
          ctx.lineWidth = 1.5
          drawHatch(ctx, x, y, w, h, 14)
          ctx.strokeStyle = style.stroke
          ctx.lineWidth = style.strokeWidth
          ctx.strokeRect(x, y, w, h)
          drawPillBadge(ctx, cx, cy, 'GATE', labelFont, '#fffbeb', '#92400e', 4, 2, 'center', 'middle')
        } else {
          ctx.fillStyle = 'rgba(22,163,74,0.08)'
          ctx.fillRect(x, y, w, h)
          ctx.setLineDash([8, 6])
          ctx.strokeStyle = 'rgba(22,163,74,0.7)'
          ctx.lineWidth = 1.8
          ctx.strokeRect(x, y, w, h)
          ctx.setLineDash([])
          drawPillBadge(ctx, cx, cy, 'OPEN', labelFont, '#14532d', '#dcfce7', 4, 2, 'center', 'middle')
        }
      } else if (obj.kind === 'goal') {
        if (obj.active) {
          ctx.fillStyle = 'rgba(22,163,74,0.14)'
          ctx.fillRect(x, y, w, h)
          const cell = 18
          ctx.fillStyle = 'rgba(21,128,61,0.24)'
          for (let r = 0; r < Math.ceil(h / cell); r++) {
            for (let c = 0; c < Math.ceil(w / cell); c++) {
              if ((r + c) % 2 !== 0) continue
              const rx = x + c * cell
              const ry = y + r * cell
              ctx.fillRect(rx, ry, Math.min(cell, x + w - rx), Math.min(cell, y + h - ry))
            }
          }
          ctx.strokeStyle = style.stroke
          ctx.lineWidth = style.strokeWidth
          ctx.strokeRect(x, y, w, h)
          drawPillBadge(ctx, cx, cy, 'GOAL', labelFont, '#ffffff', '#15803d', 5, 2, 'center', 'middle')
        } else {
          ctx.setLineDash([8, 6])
          ctx.strokeStyle = 'rgba(148,163,184,0.75)'
          ctx.lineWidth = 2
          ctx.strokeRect(x, y, w, h)
          ctx.setLineDash([])
          drawPillBadge(ctx, cx, cy, 'GOAL OFF', labelFont, '#475569', '#f1f5f9', 4, 2, 'center', 'middle')
        }
      } else if (obj.kind === 'checkpoint') {
        ctx.fillStyle = obj.active ? style.fill : 'rgba(15,118,110,0.04)'
        ctx.fillRect(x, y, w, h)
        ctx.setLineDash([10, 6])
        ctx.strokeStyle = obj.active ? style.stroke : 'rgba(15,118,110,0.35)'
        ctx.lineWidth = style.strokeWidth
        ctx.strokeRect(x, y, w, h)
        ctx.setLineDash([])
        drawPillBadge(ctx, cx, y + Math.min(20, h / 2), 'CP', labelFont, '#115e59', '#f0fdfa', 4, 2, 'center', 'middle')
      } else if (obj.kind === 'switch') {
        ctx.fillStyle = obj.active ? 'rgba(21,128,61,0.92)' : style.fill
        ctx.strokeStyle = obj.active ? '#14532d' : style.stroke
        ctx.lineWidth = style.strokeWidth
        drawRoundedRect(ctx, x, y, w, h, 8)
        ctx.fill()
        ctx.stroke()
        drawPillBadge(
          ctx,
          cx,
          cy,
          obj.active ? 'ON' : 'SW',
          labelFont,
          '#ffffff',
          obj.active ? '#15803d' : '#5b21b6',
          4,
          2,
          'center',
          'middle',
        )
      } else if (obj.kind === 'resource') {
        const radius = Math.max(8, Math.min(w, h) * 0.45)
        ctx.beginPath()
        ctx.arc(cx, cy, obj.active ? radius : radius * 0.85, 0, Math.PI * 2)
        if (obj.active) {
          ctx.fillStyle = style.fill
          ctx.fill()
          ctx.strokeStyle = style.stroke
          ctx.lineWidth = style.strokeWidth
          ctx.stroke()
          drawPillBadge(ctx, cx, cy, '+', labelFont, '#ffffff', '#0f766e', 3, 1, 'center', 'middle')
        } else {
          ctx.strokeStyle = 'rgba(148,163,184,0.75)'
          ctx.lineWidth = 1.8
          ctx.stroke()
        }
      } else if (obj.kind === 'puzzle') {
        ctx.fillStyle = obj.active ? style.fill : 'rgba(100,116,139,0.06)'
        ctx.strokeStyle = obj.active ? style.stroke : 'rgba(100,116,139,0.55)'
        ctx.lineWidth = style.strokeWidth
        drawRoundedRect(ctx, x, y, w, h, 8)
        ctx.fill()
        ctx.stroke()
        drawPillBadge(
          ctx,
          cx,
          cy,
          obj.active ? 'PZL' : 'DONE',
          labelFont,
          obj.active ? '#312e81' : '#475569',
          obj.active ? '#e0e7ff' : '#f1f5f9',
          4,
          2,
          'center',
          'middle',
        )
      } else {
        ctx.fillStyle = obj.active ? style.fill : 'rgba(148,163,184,0.06)'
        ctx.strokeStyle = obj.active ? style.stroke : 'rgba(148,163,184,0.5)'
        ctx.lineWidth = style.strokeWidth
        drawRoundedRect(ctx, x, y, w, h, 10)
        ctx.fill()
        ctx.stroke()
        drawPillBadge(ctx, cx, cy, 'REST', labelFont, '#0c4a6e', '#e0f2fe', 4, 2, 'center', 'middle')
      }
      ctx.restore()
    }
  }

  private drawTrails(
    ctx: CanvasRenderingContext2D,
    frame: InterpolatedFrame,
    getTrail: (agentId: AgentId) => readonly TrailPoint[],
    showTrails: boolean,
    onlyAgentId: AgentId | null,
    selectedAgentId: AgentId | null,
    scale: number,
  ): void {
    if (!showTrails) return
    for (const agent of frame.agents) {
      if (onlyAgentId !== null && agent.id !== onlyAgentId) continue
      const trail = getTrail(agent.id)
      if (trail.length < 2) continue
      const meta = resolveCharacter(this.characterMetaMap, agent.id)
      const isSelected = agent.id === selectedAgentId
      ctx.save()
      ctx.strokeStyle = toHexRgba(meta.color, isSelected ? 0.62 : 0.3)
      ctx.lineWidth = isSelected ? 3.8 : 2.2
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.beginPath()
      const first = trail[0]
      if (!first) {
        ctx.restore()
        continue
      }
      ctx.moveTo(first.x * scale, first.y * scale)
      for (let i = 1; i < trail.length; i++) {
        const pt = trail[i]
        if (!pt) continue
        ctx.lineTo(pt.x * scale, pt.y * scale)
      }
      ctx.lineTo(agent.x * scale, agent.y * scale)
      ctx.stroke()
      ctx.restore()
    }
  }

  private drawAgent(
    ctx: CanvasRenderingContext2D,
    agent: InterpolatedAgent,
    selected: boolean,
    showLabels: boolean,
    highContrast: boolean,
    scale: number,
    zoom: number,
    layoutId: PresentationLayoutId,
  ): void {
    const px = agent.x * scale
    const py = agent.y * scale
    const radius = Math.max(8, agent.radius * scale)
    const meta = resolveCharacter(this.characterMetaMap, agent.id)
    const isFinished = agent.result.status === 'finished'
    const isDnf = agent.result.status === 'dnf'

    ctx.save()
    // Contact shadow
    ctx.fillStyle = 'rgba(15,23,42,0.16)'
    ctx.beginPath()
    ctx.arc(px, py + 2.5, radius + 0.5, 0, Math.PI * 2)
    ctx.fill()

    // High-visibility selection halo (slightly stronger in vertical 9:16).
    if (selected) {
      const haloOffset = layoutId === 'vertical-9-16' ? 9 : 7
      ctx.fillStyle = 'rgba(255,255,255,0.96)'
      ctx.beginPath()
      ctx.arc(px, py, radius + haloOffset, 0, Math.PI * 2)
      ctx.fill()
      ctx.strokeStyle = '#0f172a'
      ctx.lineWidth = layoutId === 'vertical-9-16' ? 3.5 : 3
      ctx.stroke()
    }

    if (isFinished) {
      ctx.strokeStyle = 'rgba(21,128,61,0.95)'
      ctx.lineWidth = 3
      ctx.beginPath()
      ctx.arc(px, py, radius + 4, 0, Math.PI * 2)
      ctx.stroke()
    } else if (isDnf) {
      ctx.strokeStyle = 'rgba(180,83,9,0.85)'
      ctx.lineWidth = 2
      ctx.beginPath()
      ctx.arc(px, py, radius + 3, 0, Math.PI * 2)
      ctx.stroke()
    }

    // Body circle
    ctx.fillStyle = isDnf ? toHexRgba(meta.color, 0.55) : meta.color
    ctx.beginPath()
    ctx.arc(px, py, radius, 0, Math.PI * 2)
    ctx.fill()
    ctx.strokeStyle = isDnf ? '#78350f' : '#0f172a'
    ctx.lineWidth = selected ? 2.5 : 2
    ctx.stroke()

    // Energy arc inset
    const energy = clamp(agent.energy, 0, 1)
    if (energy < 0.999) {
      const arcR = Math.max(4, radius - 3.5)
      ctx.strokeStyle = 'rgba(255,255,255,0.35)'
      ctx.lineWidth = 2.5
      ctx.beginPath()
      ctx.arc(px, py, arcR, 0, Math.PI * 2)
      ctx.stroke()
      if (energy > 0) {
        ctx.strokeStyle = energy <= 0.25 ? '#fef08a' : 'rgba(255,255,255,0.94)'
        ctx.lineWidth = 2.5
        ctx.beginPath()
        ctx.arc(px, py, arcR, -Math.PI / 2, -Math.PI / 2 + energy * Math.PI * 2, false)
        ctx.stroke()
      }
    }

    // Monogram
    ctx.fillStyle = '#ffffff'
    ctx.globalAlpha = isDnf ? 0.85 : 1
    ctx.font = `700 ${Math.max(10, Math.round(radius * 0.62))}px system-ui, -apple-system, sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(meta.monogram, px, py + 0.5)
    ctx.globalAlpha = 1

    if (showLabels || selected) {
      const labelScale = clamp(1 / Math.sqrt(Math.max(0.25, zoom)), 0.72, 1.45)
      const badge = isFinished ? ' · ✓' : isDnf ? ' · DNF' : ''
      const textColor = highContrast || selected
        ? '#ffffff'
        : isFinished
          ? '#14532d'
          : isDnf
            ? '#78350f'
            : '#0f172a'
      const bgColor = highContrast
        ? '#020617'
        : selected
          ? '#0f172a'
          : isFinished
            ? 'rgba(220,252,231,0.95)'
            : isDnf
              ? 'rgba(254,243,199,0.95)'
              : 'rgba(255,255,255,0.94)'
      const baseFontSize = layoutId === 'vertical-9-16' ? 14 : 12
      drawPillBadge(
        ctx,
        px,
        py - radius - (selected ? 11 : 7),
        `${meta.name}${badge}`,
        `700 ${Math.round(baseFontSize * labelScale)}px system-ui, -apple-system, sans-serif`,
        textColor,
        bgColor,
        6,
        3,
        'center',
        'bottom',
      )
    }

    ctx.restore()
  }

  private drawKnowledgeOverlay(
    ctx: CanvasRenderingContext2D,
    metadata: RendererMetadata,
    frame: InterpolatedFrame,
    selectedAgent: InterpolatedAgent | null,
    observations: readonly {
      readonly subject: string
      readonly position: { readonly x: number; readonly y: number }
      readonly tick: number
      readonly confidence: number
      readonly source: { readonly type: 'sight' } | { readonly type: 'report'; readonly from: AgentId }
    }[],
    showLabels: boolean,
    highContrast: boolean,
    scale: number,
    zoom: number,
  ): void {
    const worldW = metadata.worldWidth * scale
    const worldH = metadata.worldHeight * scale
    ctx.save()
    ctx.fillStyle = selectedAgent ? 'rgba(15,23,42,0.08)' : 'rgba(15,23,42,0.14)'
    ctx.fillRect(0, 0, worldW, worldH)
    ctx.setLineDash([12, 8])
    ctx.strokeStyle = 'rgba(67,56,202,0.72)'
    ctx.lineWidth = 2.5
    ctx.strokeRect(0, 0, worldW, worldH)
    ctx.setLineDash([])

    if (!selectedAgent) {
      ctx.restore()
      return
    }

    const ax = selectedAgent.x * scale
    const ay = selectedAgent.y * scale
    const labelScale = clamp(1 / Math.sqrt(Math.max(0.25, zoom)), 0.72, 1.35)
    for (const obs of observations) {
      const ox = obs.position.x * scale
      const oy = obs.position.y * scale
      const isReport = obs.source.type === 'report'
      const lineColor = isReport ? 'rgba(124,58,237,0.7)' : 'rgba(15,118,110,0.7)'

      ctx.setLineDash([8, 6])
      ctx.strokeStyle = lineColor
      ctx.lineWidth = 1.6
      ctx.beginPath()
      ctx.moveTo(ax, ay)
      ctx.lineTo(ox, oy)
      ctx.stroke()
      ctx.setLineDash([])

      if (obs.subject.startsWith('agent:') && obs.subject !== selectedAgent.id) {
        const meta = resolveCharacter(this.characterMetaMap, obs.subject as AgentId)
        const r = Math.max(9, selectedAgent.radius * scale * 0.95)
        ctx.fillStyle = toHexRgba(meta.color, 0.34)
        ctx.beginPath()
        ctx.arc(ox, oy, r, 0, Math.PI * 2)
        ctx.fill()
        ctx.strokeStyle = isReport ? '#7c3aed' : '#0f766e'
        ctx.lineWidth = 2.2
        ctx.stroke()
        if (showLabels || highContrast) {
          const age = Math.max(0, frame.tick - obs.tick)
          const srcTag = isReport ? 'RPT' : 'SIGHT'
          drawPillBadge(
            ctx,
            ox,
            oy - r - 6,
            `${meta.name} · ${srcTag} t-${age}`,
            `700 ${Math.round(11 * labelScale)}px system-ui, -apple-system, sans-serif`,
            highContrast ? '#ffffff' : isReport ? '#4c1d95' : '#115e59',
            highContrast ? '#020617' : 'rgba(255,255,255,0.94)',
            4,
            2,
            'center',
            'bottom',
          )
        }
      } else {
        ctx.fillStyle = isReport ? '#7c3aed' : '#0f766e'
        ctx.beginPath()
        ctx.arc(ox, oy, 3.5, 0, Math.PI * 2)
        ctx.fill()
      }
    }
    ctx.restore()
  }

  private drawDialogueBubbles(
    ctx: CanvasRenderingContext2D,
    frame: InterpolatedFrame,
    raw: readonly DialogueBubble[],
    viewMode: ArenaViewMode,
    selectedId: AgentId | null,
    scale: number,
    zoom: number,
  ): void {
    const latestBySpeaker = new Map<AgentId, DialogueBubble>()
    for (const bubble of raw) {
      if (frame.tick < bubble.tick || frame.tick >= bubble.expiresAtTick) continue
      if (viewMode === 'knowledge' && bubble.speakerId !== selectedId) continue
      const prev = latestBySpeaker.get(bubble.speakerId)
      if (!prev || bubble.tick >= prev.tick) {
        latestBySpeaker.set(bubble.speakerId, bubble)
      }
    }
    if (latestBySpeaker.size === 0) return

    const agentMap = new Map(frame.agents.map((agent) => [agent.id, agent]))
    const bubbleScale = clamp(1 / Math.sqrt(Math.max(0.25, zoom)), 0.72, 1.35)

    for (const [speakerId, bubble] of latestBySpeaker.entries()) {
      const agent = agentMap.get(speakerId)
      if (!agent) continue
      const palette = TONE_PALETTE[bubble.tone]
      const px = agent.x * scale
      const r = Math.max(8, agent.radius * scale)
      const py = agent.y * scale - r - 30 * bubbleScale
      const label = bubble.text.length > 42 ? `${bubble.text.slice(0, 39)}…` : bubble.text

      ctx.save()
      ctx.font = `700 ${Math.round(11 * bubbleScale)}px system-ui, -apple-system, sans-serif`
      const textW = ctx.measureText(label).width
      const padX = 7 * bubbleScale
      const padY = 4 * bubbleScale
      const boxW = Math.max(36, textW + padX * 2)
      const boxH = Math.round(14 * bubbleScale) + padY * 2

      ctx.fillStyle = palette.bg
      ctx.strokeStyle = palette.border
      ctx.lineWidth = 1.6
      drawRoundedRect(ctx, px - boxW / 2, py - boxH, boxW, boxH, 7 * bubbleScale)
      ctx.fill()
      ctx.stroke()

      ctx.fillStyle = palette.text
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(label, px, py - boxH / 2 + 0.5)
      ctx.restore()
    }
  }

  private drawPresentationOverlay(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    input: CaptureFrameContext,
  ): void {
    const spec = getLayoutSpec(input.layoutId)
    const scenarioTitle = input.metadata.scenarioName ?? 'Traitverse Arena'

    if (input.layoutId === 'cinematic') {
      const barH = Math.round(height * spec.letterboxRatio)
      ctx.fillStyle = 'rgba(12,18,16,0.92)'
      ctx.fillRect(0, 0, width, barH)
      ctx.fillRect(0, height - barH, width, barH)

      ctx.fillStyle = 'rgba(255,255,255,0.12)'
      ctx.fillRect(0, barH - 1, width, 1)
      ctx.fillRect(0, height - barH, width, 1)

      // Top cinema bar: title + live/replay metadata
      ctx.font = '700 11px system-ui, -apple-system, sans-serif'
      ctx.fillStyle = '#5eead4'
      ctx.textAlign = 'left'
      ctx.textBaseline = 'middle'
      ctx.fillText('TRAITVERSE', 28, Math.round(barH * 0.34))

      ctx.font = '600 22px Georgia, ui-serif, serif'
      ctx.fillStyle = '#f8fafc'
      const titleText = truncateText(ctx, scenarioTitle, width * 0.55)
      ctx.fillText(titleText, 28, Math.round(barH * 0.68))

      drawPillBadge(
        ctx,
        width - 28,
        Math.round(barH / 2),
        `${input.statusLabel} · 16:9`,
        '600 13px ui-monospace, SFMono-Regular, monospace',
        '#f1f5f9',
        'rgba(30,41,37,0.9)',
        10,
        5,
        'right',
        'middle',
      )

      // Bottom cinema bar: selected action readout + framing badge
      const bottomMid = height - Math.round(barH / 2)
      if (input.actionOverlay) {
        ctx.fillStyle = input.actionOverlay.accentColor
        ctx.beginPath()
        ctx.arc(36, bottomMid, 7, 0, Math.PI * 2)
        ctx.fill()

        ctx.textAlign = 'left'
        ctx.textBaseline = 'middle'
        ctx.font = '700 15px system-ui, -apple-system, sans-serif'
        ctx.fillStyle = '#f8fafc'
        const headline = truncateText(
          ctx,
          `${input.actionOverlay.title} — ${input.actionOverlay.actionLabel}`,
          width - 280,
        )
        ctx.fillText(headline, 54, bottomMid - (input.actionOverlay.detail ? 8 : 0))

        if (input.actionOverlay.detail) {
          ctx.font = '400 12px system-ui, -apple-system, sans-serif'
          ctx.fillStyle = '#cbd5e1'
          ctx.fillText(truncateText(ctx, input.actionOverlay.detail, width - 280), 54, bottomMid + 11)
        }
      }

      ctx.font = '600 12px system-ui, -apple-system, sans-serif'
      ctx.fillStyle = '#94a3b8'
      ctx.textAlign = 'right'
      ctx.textBaseline = 'middle'
      ctx.fillText(
        input.viewMode === 'knowledge' ? 'Agent knowledge view' : 'Cinematic view',
        width - 28,
        bottomMid,
      )
      return
    }

    if (input.layoutId === 'vertical-9-16') {
      const topH = Math.round(height * spec.safeMarginTopRatio)
      const bottomH = Math.round(height * spec.safeMarginBottomRatio)
      const padX = 24

      // Soft top scrim keeping header crisp without crowding the action window.
      ctx.fillStyle = 'rgba(15,23,20,0.88)'
      drawRoundedRect(ctx, 18, 18, width - 36, Math.max(92, topH - 28), 18)
      ctx.fill()
      ctx.strokeStyle = 'rgba(255,255,255,0.12)'
      ctx.lineWidth = 1.5
      ctx.stroke()

      ctx.textAlign = 'left'
      ctx.textBaseline = 'middle'
      ctx.font = '700 13px system-ui, -apple-system, sans-serif'
      ctx.fillStyle = '#5eead4'
      ctx.fillText(
        input.sourceKind === 'replay' ? 'TRAITVERSE · REPLAY' : 'TRAITVERSE · LIVE',
        padX + 14,
        46,
      )

      drawPillBadge(
        ctx,
        width - padX - 14,
        46,
        '9:16',
        '700 13px ui-monospace, SFMono-Regular, monospace',
        '#0f172a',
        '#5eead4',
        10,
        4,
        'right',
        'middle',
      )

      ctx.font = '700 28px Georgia, ui-serif, serif'
      ctx.fillStyle = '#f8fafc'
      ctx.fillText(truncateText(ctx, scenarioTitle, width - 84), padX + 14, 86)

      ctx.font = '600 15px ui-monospace, SFMono-Regular, monospace'
      ctx.fillStyle = '#cbd5e1'
      ctx.fillText(truncateText(ctx, input.statusLabel, width - 84), padX + 14, 118)

      // Bottom action card — high contrast and legible on mobile portrait screens.
      const cardY = height - bottomH + 14
      const cardH = Math.max(150, bottomH - 32)
      ctx.fillStyle = 'rgba(15,23,20,0.92)'
      drawRoundedRect(ctx, 18, cardY, width - 36, cardH, 22)
      ctx.fill()
      ctx.strokeStyle = 'rgba(255,255,255,0.14)'
      ctx.lineWidth = 1.5
      ctx.stroke()

      const overlay = input.actionOverlay ?? {
        title: 'Arena action',
        actionLabel: 'Auto-framing active agents',
        detail: 'Select an agent to lock vertical framing onto their decision.',
        accentColor: '#14b8a6',
        energy: null,
        statusTag: null,
      }

      // Accent stripe + avatar dot
      ctx.fillStyle = overlay.accentColor
      drawRoundedRect(ctx, 36, cardY + 28, 18, 18, 9)
      ctx.fill()

      ctx.textAlign = 'left'
      ctx.textBaseline = 'middle'
      ctx.font = '700 24px system-ui, -apple-system, sans-serif'
      ctx.fillStyle = '#ffffff'
      ctx.fillText(truncateText(ctx, overlay.title, width - 220), 66, cardY + 37)

      if (overlay.statusTag) {
        drawPillBadge(
          ctx,
          width - 38,
          cardY + 37,
          overlay.statusTag,
          '700 13px system-ui, -apple-system, sans-serif',
          '#0f172a',
          '#e2e8f0',
          10,
          4,
          'right',
          'middle',
        )
      }

      ctx.font = '600 22px system-ui, -apple-system, sans-serif'
      ctx.fillStyle = '#5eead4'
      ctx.fillText(truncateText(ctx, overlay.actionLabel, width - 84), 36, cardY + 80)

      if (overlay.detail) {
        ctx.font = '400 17px system-ui, -apple-system, sans-serif'
        ctx.fillStyle = '#e2e8f0'
        ctx.fillText(truncateText(ctx, overlay.detail, width - 84), 36, cardY + 118)
      }

      if (overlay.energy !== null) {
        const barX = 36
        const barY = cardY + cardH - 36
        const barW = width - 160
        const clampedEnergy = clamp(overlay.energy, 0, 1)
        ctx.fillStyle = 'rgba(255,255,255,0.16)'
        drawRoundedRect(ctx, barX, barY, barW, 12, 6)
        ctx.fill()
        ctx.fillStyle = clampedEnergy <= 0.25 ? '#fbbf24' : '#2dd4bf'
        if (clampedEnergy > 0.01) {
          drawRoundedRect(ctx, barX, barY, Math.max(12, barW * clampedEnergy), 12, 6)
          ctx.fill()
        }
        ctx.textAlign = 'right'
        ctx.textBaseline = 'middle'
        ctx.font = '700 14px ui-monospace, SFMono-Regular, monospace'
        ctx.fillStyle = '#f1f5f9'
        ctx.fillText(`${Math.round(clampedEnergy * 100)}% energy`, width - 36, barY + 6)
      } else {
        ctx.textAlign = 'left'
        ctx.textBaseline = 'middle'
        ctx.font = '500 13px system-ui, -apple-system, sans-serif'
        ctx.fillStyle = '#94a3b8'
        ctx.fillText(
          input.viewMode === 'knowledge' ? 'Agent knowledge view · 720×1280 portrait' : 'Vertical portrait framing · 720×1280',
          36,
          cardY + cardH - 28,
        )
      }
      return
    }

    // Standard layout: light, unobtrusive corner chips.
    drawPillBadge(
      ctx,
      20,
      18,
      `${truncateText(ctx, scenarioTitle, 380)} · ${input.statusLabel}`,
      '600 13px system-ui, -apple-system, sans-serif',
      '#0f172a',
      'rgba(255,255,255,0.9)',
      12,
      6,
      'left',
      'top',
    )

    if (input.actionOverlay) {
      drawPillBadge(
        ctx,
        20,
        height - 20,
        `${input.actionOverlay.title}: ${input.actionOverlay.actionLabel}`,
        '600 13px system-ui, -apple-system, sans-serif',
        '#ffffff',
        'rgba(15,23,42,0.88)',
        12,
        6,
        'left',
        'bottom',
      )
    }
  }
}
