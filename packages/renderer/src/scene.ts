import Phaser from 'phaser'
import type { AgentId, Snapshot } from '@traitverse/schema/index'
import { clamp } from './camera'
import { hexColorToNumber } from './color'
import type { CameraView } from './camera'
import { SnapshotInterpolator } from './interpolation'
import type {
  ArenaViewMode,
  DialogueBubble,
  DialogueBubbleTone,
  InterpolatedAgent,
  InterpolatedFrame,
  ObjectKind,
  ObjectVisualStyle,
  PlacementPreview,
  RenderStats,
  RendererCharacterMeta,
  RendererMetadata,
} from './types'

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

export const OBJECT_STYLES: ReadonlyMap<ObjectKind, ObjectVisualStyle> = new Map<ObjectKind, ObjectVisualStyle>([
  ['wall', { fill: 0x334155, fillAlpha: 0.96, stroke: 0x0f172a, strokeAlpha: 1, strokeWidth: 2, label: '', textColor: '#f8fafc' }],
  ['gate', { fill: 0xd97706, fillAlpha: 0.88, stroke: 0x78350f, strokeAlpha: 1, strokeWidth: 2.5, label: 'GATE', textColor: '#fffbeb' }],
  ['switch', { fill: 0x7c3aed, fillAlpha: 0.9, stroke: 0x4c1d95, strokeAlpha: 1, strokeWidth: 2, label: 'SW', textColor: '#ffffff' }],
  ['resource', { fill: 0x0d9488, fillAlpha: 0.9, stroke: 0x115e59, strokeAlpha: 1, strokeWidth: 2, label: '+', textColor: '#ffffff' }],
  ['puzzle', { fill: 0x4f46e5, fillAlpha: 0.24, stroke: 0x4338ca, strokeAlpha: 0.95, strokeWidth: 2.5, label: 'PZL', textColor: '#312e81' }],
  ['rest', { fill: 0x0284c7, fillAlpha: 0.2, stroke: 0x0369a1, strokeAlpha: 0.9, strokeWidth: 2, label: 'REST', textColor: '#0c4a6e' }],
  ['checkpoint', { fill: 0x0f766e, fillAlpha: 0.14, stroke: 0x0f766e, strokeAlpha: 0.72, strokeWidth: 2, label: 'CP', textColor: '#115e59' }],
  ['goal', { fill: 0x16a34a, fillAlpha: 0.26, stroke: 0x15803d, strokeAlpha: 1, strokeWidth: 3, label: 'GOAL', textColor: '#14532d' }],
])

export const DEFAULT_OBJECT_STYLE: ObjectVisualStyle = {
  fill: 0x64748b,
  fillAlpha: 0.5,
  stroke: 0x334155,
  strokeAlpha: 0.9,
  strokeWidth: 2,
  label: '',
  textColor: '#0f172a',
}

export { hexColorToNumber }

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
  const index = hashString(agentId) % FALLBACK_COLORS.length
  return FALLBACK_COLORS[index] ?? '#0f766e'
}

function drawDashedRect(
  g: Phaser.GameObjects.Graphics,
  x: number,
  y: number,
  w: number,
  h: number,
  dash = 8,
  gap = 6,
): void {
  const step = dash + gap
  g.beginPath()
  for (let px = x; px < x + w; px += step) {
    g.moveTo(px, y)
    g.lineTo(Math.min(x + w, px + dash), y)
    g.moveTo(px, y + h)
    g.lineTo(Math.min(x + w, px + dash), y + h)
  }
  for (let py = y; py < y + h; py += step) {
    g.moveTo(x, py)
    g.lineTo(x, Math.min(y + h, py + dash))
    g.moveTo(x + w, py)
    g.lineTo(x + w, Math.min(y + h, py + dash))
  }
  g.strokePath()
}

function drawHatch(
  g: Phaser.GameObjects.Graphics,
  x: number,
  y: number,
  w: number,
  h: number,
  spacing = 12,
): void {
  g.beginPath()
  for (let offset = -h; offset < w + h; offset += spacing) {
    const x1 = x + offset
    const y1 = y
    const x2 = x + offset - h
    const y2 = y + h
    // Clip segment against rectangle [x, x+w] x [y, y+h] with y going down and dx = -dy.
    const tMinY = 0
    const tMaxY = 1
    const span = h > 0 ? h : 1
    const t1 = (x + w - x1) / -span
    const t2 = (x - x1) / -span
    const low = Math.max(tMinY, Math.min(t1, t2))
    const high = Math.min(tMaxY, Math.max(t1, t2))
    if (low >= high) continue
    g.moveTo(x1 + (x2 - x1) * low, y1 + (y2 - y1) * low)
    g.lineTo(x1 + (x2 - x1) * high, y1 + (y2 - y1) * high)
  }
  g.strokePath()
}

function drawCheckeredGoal(
  g: Phaser.GameObjects.Graphics,
  x: number,
  y: number,
  w: number,
  h: number,
  cell = 18,
): void {
  const cols = Math.max(1, Math.ceil(w / cell))
  const rows = Math.max(1, Math.ceil(h / cell))
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if ((r + c) % 2 !== 0) continue
      const cx = x + c * cell
      const cy = y + r * cell
      const cw = Math.min(cell, x + w - cx)
      const ch = Math.min(cell, y + h - cy)
      g.fillStyle(0x15803d, 0.24)
      g.fillRect(cx, cy, cw, ch)
    }
  }
}

interface AgentVisual {
  readonly id: AgentId
  readonly bodyContainer: Phaser.GameObjects.Container
  readonly bodyGraphics: Phaser.GameObjects.Graphics
  readonly monogram: Phaser.GameObjects.Text
  readonly labelContainer: Phaser.GameObjects.Container
  readonly labelText: Phaser.GameObjects.Text
  lastSignature: string
}

export interface ArenaSceneHooks {
  readonly interpolator: SnapshotInterpolator
  readonly getWorldScale: () => number
  readonly getMetadata: () => RendererMetadata
  readonly getCameraView: () => CameraView
  readonly setCameraCenter: (centerX: number, centerY: number) => void
  readonly getSelectedAgentId: () => AgentId | null
  readonly isFollowSelected: () => boolean
  readonly getShowLabels: () => boolean
  readonly getShowBubbles: () => boolean
  readonly getDialogueBubbles: () => readonly DialogueBubble[]
  readonly getShowTrails: () => boolean
  readonly getShowFov?: () => boolean
  readonly getShowGrid: () => boolean
  readonly getViewMode: () => ArenaViewMode
  readonly getHighContrastLabels: () => boolean
  readonly getPlacementPreview: () => PlacementPreview | null
  readonly onReady: (backend: 'webgl' | 'canvas') => void
  readonly onStats: (stats: RenderStats) => void
}

export class ArenaScene extends Phaser.Scene {
  private readonly hooks: ArenaSceneHooks
  private ready = false
  private backend: 'webgl' | 'canvas' = 'canvas'

  private bgGraphics: Phaser.GameObjects.Graphics | null = null
  private objectsGraphics: Phaser.GameObjects.Graphics | null = null
  private objectsLabelGroup: Phaser.GameObjects.Container | null = null
  private fovGraphics: Phaser.GameObjects.Graphics | null = null
  private trailsGraphics: Phaser.GameObjects.Graphics | null = null
  private knowledgeGraphics: Phaser.GameObjects.Graphics | null = null
  private knowledgeLabelGroup: Phaser.GameObjects.Container | null = null
  private previewGraphics: Phaser.GameObjects.Graphics | null = null
  private previewLabel: Phaser.GameObjects.Text | null = null
  private bubblesLayer: Phaser.GameObjects.Container | null = null

  private readonly agentVisuals = new Map<AgentId, AgentVisual>()
  private readonly characterMetaMap = new Map<string, RendererCharacterMeta>()

  private lastObjectsKey = ''
  private lastGridKey = ''
  private lastFovKey = ''
  private lastTrailsKey = ''
  private lastKnowledgeKey = ''
  private lastPreviewKey = ''
  private readonly visibleBubbles = new Map<AgentId, {
    readonly key: string
    readonly container: Phaser.GameObjects.Container
  }>()
  private lastObservationLabels = ''
  private lastReportedStatsKey = ''
  private currentFrame: InterpolatedFrame | null = null

  constructor(hooks: ArenaSceneHooks) {
    super({ key: 'ArenaScene' })
    this.hooks = hooks
  }

  create(): void {
    this.backend = this.sys.game.renderer.type === Phaser.WEBGL
      ? 'webgl'
      : 'canvas'
    this.cameras.main.setBackgroundColor('#e6ede6')
    this.cameras.main.roundPixels = false

    this.bgGraphics = this.add.graphics().setDepth(0)
    this.objectsGraphics = this.add.graphics().setDepth(10)
    this.objectsLabelGroup = this.add.container(0, 0).setDepth(15)
    this.fovGraphics = this.add.graphics().setDepth(18)
    this.trailsGraphics = this.add.graphics().setDepth(20)
    this.knowledgeGraphics = this.add.graphics().setDepth(25)
    this.knowledgeLabelGroup = this.add.container(0, 0).setDepth(26)
    this.previewGraphics = this.add.graphics().setDepth(50)
    this.previewLabel = this.add.text(0, 0, '', {
      fontFamily: 'system-ui, -apple-system, sans-serif',
      fontSize: '11px',
      fontStyle: 'bold',
      color: '#ffffff',
      backgroundColor: '#0f766e',
      padding: { x: 4, y: 2 },
      resolution: this.getTextResolution(),
    }).setOrigin(0.5, 1).setDepth(51).setVisible(false)
    this.bubblesLayer = this.add.container(0, 0).setDepth(60)

    this.refreshMetadataIndex()
    this.applyCameraView(this.hooks.getCameraView())
    this.redrawBackground()

    this.events.once(Phaser.Scenes.Events.DESTROY, () => {
      this.cleanupVisuals()
    })

    this.ready = true
    this.hooks.onReady(this.backend)
    this.syncFrame(performance.now(), true)
  }

  override update(): void {
    if (!this.ready) return
    this.syncFrame(performance.now(), false)
  }

  isSceneReady(): boolean {
    return this.ready
  }

  getBackend(): 'webgl' | 'canvas' | 'pending' {
    return this.ready ? this.backend : 'pending'
  }

  getLastFrame(): InterpolatedFrame | null {
    return this.currentFrame
  }

  notifyMetadataChanged(): void {
    this.refreshMetadataIndex()
    this.lastObservationLabels = ''
    this.lastKnowledgeKey = ''
    this.lastGridKey = ''
    this.lastObjectsKey = ''
    this.lastFovKey = ''
    this.lastTrailsKey = ''
    for (const visual of this.agentVisuals.values()) {
      visual.lastSignature = ''
    }
    if (this.ready) {
      this.redrawBackground()
      this.syncFrame(performance.now(), true)
    }
  }

  notifyVisualOptionsChanged(): void {
    this.lastGridKey = ''
    this.lastObjectsKey = ''
    this.lastFovKey = ''
    this.lastTrailsKey = ''
    this.lastKnowledgeKey = ''
    this.lastPreviewKey = ''
    this.lastObservationLabels = ''
    for (const visual of this.agentVisuals.values()) {
      visual.lastSignature = ''
    }
    if (this.ready) {
      this.redrawBackground()
      this.syncFrame(performance.now(), true)
    }
  }

  applyCameraView(view: CameraView): void {
    if (!this.sys?.cameras?.main) return
    const cam = this.cameras.main
    cam.setZoom(view.zoom)
    cam.centerOn(view.centerX, view.centerY)
    this.updateLabelScales(view.zoom)
  }

  private refreshMetadataIndex(): void {
    this.characterMetaMap.clear()
    const meta = this.hooks.getMetadata()
    for (const entry of meta.characters) {
      this.characterMetaMap.set(entry.id, entry)
    }
  }

  private resolveCharacter(agentId: AgentId): { name: string; color: string; monogram: string } {
    const rawId = stripPrefix(agentId, 'agent:')
    const meta = this.characterMetaMap.get(rawId)
    const name = meta?.name ?? rawId
    const color = meta?.color ?? fallbackColorFor(agentId)
    const monogram = name.trim().slice(0, 2).toUpperCase() || '?'
    return { name, color, monogram }
  }

  private redrawBackground(): void {
    if (!this.bgGraphics) return
    const meta = this.hooks.getMetadata()
    const scale = this.hooks.getWorldScale()
    const showGrid = this.hooks.getShowGrid()
    const key = `${meta.worldWidth}x${meta.worldHeight}:${scale}:${showGrid}`
    if (key === this.lastGridKey) return
    this.lastGridKey = key

    const w = meta.worldWidth * scale
    const h = meta.worldHeight * scale
    const g = this.bgGraphics
    g.clear()

    // Warm, calm arena floor surface.
    g.fillStyle(0xf8faf6, 1)
    g.fillRect(0, 0, w, h)

    if (showGrid) {
      const minorStep = 4 * scale
      g.lineStyle(1, 0xdbe5da, 0.7)
      g.beginPath()
      for (let x = minorStep; x < w; x += minorStep) {
        g.moveTo(x, 0)
        g.lineTo(x, h)
      }
      for (let y = minorStep; y < h; y += minorStep) {
        g.moveTo(0, y)
        g.lineTo(w, y)
      }
      g.strokePath()

      const majorStep = 20 * scale
      g.lineStyle(1.2, 0xc1d0c0, 0.9)
      g.beginPath()
      for (let x = majorStep; x < w; x += majorStep) {
        g.moveTo(x, 0)
        g.lineTo(x, h)
      }
      for (let y = majorStep; y < h; y += majorStep) {
        g.moveTo(0, y)
        g.lineTo(w, y)
      }
      g.strokePath()
    }

    // Subtle start-lane staging stripe on west edge of course.
    g.fillStyle(0x0f766e, 0.04)
    g.fillRect(2 * scale, 2 * scale, 14 * scale, Math.max(0, (meta.worldHeight - 4) * scale))

    // Outer world border.
    g.lineStyle(2, 0x94a3b8, 0.9)
    g.strokeRect(0, 0, w, h)
  }

  private redrawObjects(objects: Snapshot['objects'], visibleIds: ReadonlySet<string> | null): void {
    if (!this.objectsGraphics || !this.objectsLabelGroup) return
    const scale = this.hooks.getWorldScale()
    const filterKey = visibleIds ? [...visibleIds].sort().join(',') : 'all'
    const key = `${scale}:${filterKey}#` + objects
      .map((o) => `${o.id}:${o.kind}:${o.position.x},${o.position.y},${o.width},${o.height}:${o.active ? 1 : 0}`)
      .join('|')
    if (key === this.lastObjectsKey) return
    this.lastObjectsKey = key

    const g = this.objectsGraphics
    g.clear()
    this.objectsLabelGroup.removeAll(true)

    const order: ReadonlyMap<ObjectKind, number> = new Map([
      ['goal', 0],
      ['checkpoint', 1],
      ['rest', 2],
      ['puzzle', 3],
      ['resource', 4],
      ['switch', 5],
      ['gate', 6],
      ['wall', 7],
    ])
    const filtered = visibleIds ? objects.filter((o) => visibleIds.has(o.id)) : objects
    const sorted = [...filtered].sort((a, b) => (order.get(a.kind) ?? 5) - (order.get(b.kind) ?? 5))
    const resolution = this.getTextResolution()

    for (const obj of sorted) {
      const style = OBJECT_STYLES.get(obj.kind) ?? DEFAULT_OBJECT_STYLE
      const x = obj.position.x * scale
      const y = obj.position.y * scale
      const w = obj.width * scale
      const h = obj.height * scale
      const cx = x + w / 2
      const cy = y + h / 2

      if (visibleIds) {
        // A sighting gives geometry at the last sweep. Do not expose a later
        // activation, depletion or gate change from the spectator snapshot.
        g.fillStyle(style.fill, 0.18)
        g.fillRect(x, y, w, h)
        g.lineStyle(1.6, style.stroke, 0.8)
        g.strokeRect(x, y, w, h)
        if (style.label) this.addObjectLabel(cx, cy, style.label, '#ffffff', '#134e4a', resolution, w, h, true)
        continue
      }

      if (obj.kind === 'wall') {
        if (obj.active) {
          g.fillStyle(style.fill, style.fillAlpha)
          g.fillRect(x, y, w, h)
          g.lineStyle(style.strokeWidth, style.stroke, style.strokeAlpha)
          g.strokeRect(x, y, w, h)
        } else {
          g.lineStyle(1.5, 0x94a3b8, 0.7)
          drawDashedRect(g, x, y, w, h)
        }
        continue
      }

      if (obj.kind === 'gate') {
        if (obj.active) {
          g.fillStyle(style.fill, style.fillAlpha)
          g.fillRect(x, y, w, h)
          g.lineStyle(1.5, 0xfef3c7, 0.7)
          drawHatch(g, x, y, w, h, 14)
          g.lineStyle(style.strokeWidth, style.stroke, style.strokeAlpha)
          g.strokeRect(x, y, w, h)
          this.addObjectLabel(cx, cy, 'GATE', '#fffbeb', '#92400e', resolution, w, h, true)
        } else {
          g.fillStyle(0x16a34a, 0.08)
          g.fillRect(x, y, w, h)
          g.lineStyle(1.8, 0x16a34a, 0.65)
          drawDashedRect(g, x, y, w, h)
          this.addObjectLabel(cx, cy, 'OPEN', '#14532d', '#dcfce7', resolution, w, h, true)
        }
        continue
      }

      if (obj.kind === 'goal') {
        if (obj.active) {
          g.fillStyle(style.fill, 0.14)
          g.fillRect(x, y, w, h)
          drawCheckeredGoal(g, x, y, w, h, 18)
          g.lineStyle(style.strokeWidth, style.stroke, style.strokeAlpha)
          g.strokeRect(x, y, w, h)
          this.addObjectLabel(cx, cy, 'GOAL', '#ffffff', '#15803d', resolution, w, h, false)
        } else {
          g.lineStyle(2, 0x94a3b8, 0.7)
          drawDashedRect(g, x, y, w, h)
          this.addObjectLabel(cx, cy, 'GOAL OFF', '#475569', '#f1f5f9', resolution, w, h, false)
        }
        continue
      }

      if (obj.kind === 'checkpoint') {
        g.fillStyle(style.fill, obj.active ? style.fillAlpha : 0.04)
        g.fillRect(x, y, w, h)
        g.lineStyle(style.strokeWidth, style.stroke, obj.active ? style.strokeAlpha : 0.35)
        drawDashedRect(g, x, y, w, h, 10, 6)
        this.addObjectLabel(cx, y + Math.min(20, h / 2), 'CP', style.textColor, '#f0fdfa', resolution, w, h, false)
        continue
      }

      if (obj.kind === 'switch') {
        const fill = obj.active ? 0x15803d : style.fill
        const stroke = obj.active ? 0x14532d : style.stroke
        const label = obj.active ? 'ON' : 'SW'
        g.fillStyle(fill, 0.92)
        g.fillRoundedRect(x, y, w, h, 8)
        g.lineStyle(style.strokeWidth, stroke, 1)
        g.strokeRoundedRect(x, y, w, h, 8)
        this.addObjectLabel(cx, cy, label, '#ffffff', obj.active ? '#15803d' : '#5b21b6', resolution, w, h, false)
        continue
      }

      if (obj.kind === 'resource') {
        const r = Math.max(8, Math.min(w, h) * 0.45)
        if (obj.active) {
          g.fillStyle(style.fill, 0.9)
          g.fillCircle(cx, cy, r)
          g.lineStyle(style.strokeWidth, style.stroke, 1)
          g.strokeCircle(cx, cy, r)
          this.addObjectLabel(cx, cy, '+', '#ffffff', '#0f766e', resolution, w, h, false)
        } else {
          g.lineStyle(1.8, 0x94a3b8, 0.7)
          g.strokeCircle(cx, cy, r * 0.85)
        }
        continue
      }

      if (obj.kind === 'puzzle') {
        g.fillStyle(style.fill, obj.active ? style.fillAlpha : 0.06)
        g.fillRoundedRect(x, y, w, h, 8)
        g.lineStyle(style.strokeWidth, obj.active ? style.stroke : 0x64748b, obj.active ? 0.95 : 0.55)
        g.strokeRoundedRect(x, y, w, h, 8)
        this.addObjectLabel(
          cx,
          cy,
          obj.active ? 'PZL' : 'DONE',
          obj.active ? '#312e81' : '#475569',
          obj.active ? '#e0e7ff' : '#f1f5f9',
          resolution,
          w,
          h,
          false,
        )
        continue
      }

      // rest or fallback
      g.fillStyle(style.fill, obj.active ? style.fillAlpha : 0.06)
      g.fillRoundedRect(x, y, w, h, 10)
      g.lineStyle(style.strokeWidth, obj.active ? style.stroke : 0x94a3b8, obj.active ? 0.9 : 0.5)
      g.strokeRoundedRect(x, y, w, h, 10)
      if (style.label) {
        this.addObjectLabel(cx, cy, style.label, style.textColor, '#e0f2fe', resolution, w, h, false)
      }
    }
  }

  private addObjectLabel(
    cx: number,
    cy: number,
    text: string,
    color: string,
    bgColor: string,
    resolution: number,
    w: number,
    h: number,
    rotateVertical: boolean,
  ): void {
    if (!this.objectsLabelGroup) return
    const label = this.add.text(cx, cy, text, {
      fontFamily: 'system-ui, -apple-system, sans-serif',
      fontSize: '11px',
      fontStyle: 'bold',
      color,
      backgroundColor: bgColor,
      padding: { x: 4, y: 2 },
      resolution,
    })
    label.setOrigin(0.5, 0.5)
    if (rotateVertical && h > w * 2.2 && h >= 44) {
      label.setAngle(-90)
    }
    this.objectsLabelGroup.add(label)
  }

  private redrawFov(frame: InterpolatedFrame, viewMode: ArenaViewMode, selectedId: AgentId | null, scale: number): void {
    if (!this.fovGraphics) return
    const showFov = this.hooks.getShowFov?.() === true
    if (!showFov || (viewMode === 'knowledge' && !selectedId)) {
      if (this.lastFovKey !== 'hidden') {
        this.lastFovKey = 'hidden'
        this.fovGraphics.clear()
      }
      return
    }
    const targetAgents = selectedId
      ? frame.agents.filter((agent) => agent.id === selectedId)
      : frame.agents.filter((agent) => agent.result.status === 'active')
    const key = `${frame.runId}:${frame.tick}:${frame.alpha.toFixed(2)}:${viewMode}:${selectedId ?? 'all'}:${scale}:` +
      targetAgents.map((a) => `${a.id}:${a.x.toFixed(1)},${a.y.toFixed(1)}`).join('|')
    if (key === this.lastFovKey) return
    this.lastFovKey = key

    const g = this.fovGraphics
    g.clear()
    const meta = this.hooks.getMetadata()
    const worldW = meta.worldWidth * scale
    const worldH = meta.worldHeight * scale
    for (const agent of targetAgents) {
      const rawId = stripPrefix(agent.id, 'agent:')
      const charMeta = this.characterMetaMap.get(rawId)
      // Matches core defaultSensorConfig(radius).range * (0.5 + perceptionRange).
      const perception = charMeta?.perceptionRange ?? 0.5
      const radiusPx = agent.radius * 80 * (0.5 + perception) * scale
      const color = hexColorToNumber(this.resolveCharacter(agent.id).color)
      const cx = agent.x * scale
      const cy = agent.y * scale
      const isSelected = agent.id === selectedId
      if (radiusPx <= 0) continue
      const clampedR = Math.min(radiusPx, Math.hypot(worldW, worldH))
      g.fillStyle(color, isSelected ? 0.08 : 0.03)
      g.fillCircle(cx, cy, clampedR)
      g.lineStyle(isSelected ? 1.8 : 1.1, color, isSelected ? 0.6 : 0.28)
      g.strokeCircle(cx, cy, clampedR)
    }
  }

  private redrawTrails(frame: InterpolatedFrame, onlyAgentId: AgentId | null): void {
    if (!this.trailsGraphics) return
    const showTrails = this.hooks.getShowTrails()
    const viewMode = this.hooks.getViewMode()
    if (!showTrails || (viewMode === 'knowledge' && !onlyAgentId)) {
      if (this.lastTrailsKey !== 'hidden') {
        this.lastTrailsKey = 'hidden'
        this.trailsGraphics.clear()
      }
      return
    }
    const selectedId = this.hooks.getSelectedAgentId()
    const scale = this.hooks.getWorldScale()
    const key = `${frame.runId}:${frame.tick}:${frame.alpha.toFixed(2)}:${viewMode}:${selectedId ?? 'none'}:${onlyAgentId ?? 'all'}:${scale}:` +
      frame.agents.map((a) => `${a.id}:${this.hooks.interpolator.getTrail(a.id).length}`).join('|')
    if (key === this.lastTrailsKey) return
    this.lastTrailsKey = key

    const g = this.trailsGraphics
    g.clear()
    for (const agent of frame.agents) {
      if (onlyAgentId !== null && agent.id !== onlyAgentId) continue
      const points = this.hooks.interpolator.getTrail(agent.id)
      if (points.length < 2) continue
      const meta = this.resolveCharacter(agent.id)
      const color = hexColorToNumber(meta.color)
      const isSelected = agent.id === selectedId
      g.lineStyle(isSelected ? 3.2 : 2, color, isSelected ? 0.55 : 0.28)
      g.beginPath()
      const first = points[0]
      if (!first) continue
      g.moveTo(first.x * scale, first.y * scale)
      for (let i = 1; i < points.length; i++) {
        const pt = points[i]
        if (!pt) continue
        g.lineTo(pt.x * scale, pt.y * scale)
      }
      g.lineTo(agent.x * scale, agent.y * scale)
      g.strokePath()
    }
  }

  private drawKnowledgeOverlay(
    frame: InterpolatedFrame,
    viewMode: ArenaViewMode,
    selectedId: AgentId | null,
    selectedAgent: InterpolatedAgent | null,
    observations: readonly {
      readonly subject: string
      readonly position: { readonly x: number; readonly y: number }
      readonly tick: number
      readonly confidence: number
      readonly source: { readonly type: 'sight' } | { readonly type: 'report'; readonly from: AgentId }
    }[],
    highContrast: boolean,
  ): void {
    if (!this.knowledgeGraphics || !this.knowledgeLabelGroup) return
    const meta = this.hooks.getMetadata()
    if (viewMode !== 'knowledge' && this.lastKnowledgeKey === 'spectator') return
    const obsKey = observations
      .map((o) => `${o.subject}:${o.position.x.toFixed(1)},${o.position.y.toFixed(1)}:${o.tick}:${o.confidence.toFixed(2)}:${o.source.type}`)
      .join('|')
    const labelKey = `${frame.runId}:${selectedId}:${highContrast}:${this.hooks.getShowLabels()}:${obsKey}`
    const key = viewMode === 'knowledge'
      ? `${labelKey}:${selectedAgent?.x.toFixed(1)},${selectedAgent?.y.toFixed(1)}`
      : 'spectator'
    if (key === this.lastKnowledgeKey) return
    this.lastKnowledgeKey = key

    const g = this.knowledgeGraphics
    g.clear()
    const redrawLabels = labelKey !== this.lastObservationLabels || viewMode !== 'knowledge'
    if (redrawLabels) {
      this.lastObservationLabels = viewMode === 'knowledge' ? labelKey : ''
      this.knowledgeLabelGroup.removeAll(true)
    }
    if (viewMode !== 'knowledge') return

    const scale = this.hooks.getWorldScale()
    const worldW = meta.worldWidth * scale
    const worldH = meta.worldHeight * scale

    // Subtle fog-of-war tint distinguishes agent-knowledge view from spectator truth.
    g.fillStyle(0x0f172a, selectedAgent ? 0.08 : 0.14)
    g.fillRect(0, 0, worldW, worldH)
    g.lineStyle(2.5, 0x4338ca, 0.72)
    drawDashedRect(g, 0, 0, worldW, worldH, 12, 8)

    if (!selectedAgent) return

    const ax = selectedAgent.x * scale
    const ay = selectedAgent.y * scale
    const resolution = this.getTextResolution()
    const showLabels = this.hooks.getShowLabels()

    // Draw dashed connecting rays and observed markers at the agent's recorded positions.
    for (const obs of observations) {
      const ox = obs.position.x * scale
      const oy = obs.position.y * scale
      const isReport = obs.source.type === 'report'
      const lineColor = isReport ? 0x7c3aed : 0x0f766e
      const dist = Math.hypot(ox - ax, oy - ay)
      if (dist > 4) {
        const steps = Math.max(1, Math.floor(dist / 14))
        g.lineStyle(1.4, lineColor, clamp(0.28 + obs.confidence * 0.45, 0.28, 0.75))
        g.beginPath()
        for (let s = 0; s < steps; s += 2) {
          const t0 = s / steps
          const t1 = Math.min(1, (s + 1) / steps)
          g.moveTo(ax + (ox - ax) * t0, ay + (oy - ay) * t0)
          g.lineTo(ax + (ox - ax) * t1, ay + (oy - ay) * t1)
        }
        g.strokePath()
      }

      if (obs.subject.startsWith('agent:')) {
        if (obs.subject === selectedAgent.id) continue
        const agentMeta = this.resolveCharacter(obs.subject as AgentId)
        const fill = hexColorToNumber(agentMeta.color)
        const r = Math.max(9, selectedAgent.radius * scale * 0.95)
        g.fillStyle(fill, 0.34)
        g.fillCircle(ox, oy, r)
        g.lineStyle(2.2, lineColor, 0.95)
        g.strokeCircle(ox, oy, r + 2)
        if (redrawLabels && (showLabels || highContrast)) {
          const srcTag = isReport ? 'RPT' : 'SIGHT'
          const label = this.add.text(
            ox,
            oy - r - 6,
            `${agentMeta.name} · ${srcTag} t=${obs.tick} (${Math.round(obs.confidence * 100)}%)`,
            {
              fontFamily: 'system-ui, -apple-system, sans-serif',
              fontSize: '11px',
              fontStyle: 'bold',
              color: highContrast ? '#ffffff' : (isReport ? '#4c1d95' : '#115e59'),
              backgroundColor: highContrast ? '#020617' : 'rgba(255,255,255,0.92)',
              padding: { x: 4, y: 2 },
              resolution,
            },
          )
          label.setOrigin(0.5, 1)
          this.knowledgeLabelGroup.add(label)
        }
      } else {
        g.fillStyle(lineColor, 0.85)
        g.fillCircle(ox, oy, 3.5)
      }
    }
  }

  private drawPlacementPreview(): void {
    if (!this.previewGraphics || !this.previewLabel) return
    const preview = this.hooks.getPlacementPreview()
    const key = preview
      ? `${preview.kind}:${preview.x},${preview.y},${preview.width},${preview.height}:${preview.valid ? 1 : 0}:${preview.label ?? ''}`
      : 'none'
    if (key === this.lastPreviewKey) return
    this.lastPreviewKey = key

    const g = this.previewGraphics
    g.clear()
    if (!preview) {
      this.previewLabel.setVisible(false)
      return
    }

    const scale = this.hooks.getWorldScale()
    const x = preview.x * scale
    const y = preview.y * scale
    const w = Math.max(2, preview.width * scale)
    const h = Math.max(2, preview.height * scale)
    const fill = preview.valid ? 0x0f766e : 0xe11d48
    const stroke = preview.valid ? 0x115e59 : 0x9f1239

    g.fillStyle(fill, preview.valid ? 0.24 : 0.28)
    g.fillRect(x, y, w, h)
    if (!preview.valid) {
      g.lineStyle(1.4, stroke, 0.75)
      drawHatch(g, x, y, w, h, 10)
    }
    g.lineStyle(2.5, stroke, 0.98)
    drawDashedRect(g, x, y, w, h, 8, 5)

    this.previewLabel.setText(preview.label ?? `${preview.kind} (${preview.valid ? 'valid' : 'blocked'})`)
    this.previewLabel.setStyle({
      backgroundColor: preview.valid ? '#0f766e' : '#9f1239',
      color: '#ffffff',
    })
    this.previewLabel.setPosition(x + w / 2, Math.max(18, y - 4))
    this.previewLabel.setVisible(true)
  }

  private ensureAgentVisual(agent: InterpolatedAgent): AgentVisual {
    const existing = this.agentVisuals.get(agent.id)
    if (existing) return existing

    const resolution = this.getTextResolution()
    const bodyContainer = this.add.container(0, 0).setDepth(30)
    const bodyGraphics = this.add.graphics()
    const monogram = this.add.text(0, 0, '', {
      fontFamily: 'system-ui, -apple-system, sans-serif',
      fontSize: '13px',
      fontStyle: 'bold',
      color: '#ffffff',
      resolution,
    })
    monogram.setOrigin(0.5, 0.5)
    bodyContainer.add([bodyGraphics, monogram])

    const labelContainer = this.add.container(0, 0).setDepth(40)
    const labelText = this.add.text(0, 0, '', {
      fontFamily: 'system-ui, -apple-system, sans-serif',
      fontSize: '12px',
      fontStyle: 'bold',
      color: '#0f172a',
      backgroundColor: 'rgba(255,255,255,0.92)',
      padding: { x: 5, y: 2 },
      resolution,
    })
    labelText.setOrigin(0.5, 1)
    labelContainer.add(labelText)

    const created: AgentVisual = {
      id: agent.id,
      bodyContainer,
      bodyGraphics,
      monogram,
      labelContainer,
      labelText,
      lastSignature: '',
    }
    this.agentVisuals.set(agent.id, created)
    return created
  }

  private updateAgentVisual(
    visual: AgentVisual,
    agent: InterpolatedAgent,
    selected: boolean,
    showLabels: boolean,
    highContrast: boolean,
    scale: number,
    zoom: number,
  ): void {
    const px = agent.x * scale
    const py = agent.y * scale
    const r = Math.max(8, agent.radius * scale)
    const meta = this.resolveCharacter(agent.id)

    visual.bodyContainer.setPosition(px, py)
    visual.bodyContainer.setDepth(selected ? 35 : 30)

    const energyBucket = Math.round(clamp(agent.energy, 0, 1) * 100)
    const statusTag =
      agent.result.status === 'finished'
        ? `finished:${agent.result.finishTick}`
        : agent.result.status
    const signature = `${meta.color}:${meta.name}:${r.toFixed(1)}:${energyBucket}:${statusTag}:${selected ? 1 : 0}:${highContrast ? 1 : 0}`

    if (visual.lastSignature !== signature) {
      visual.lastSignature = signature
      const g = visual.bodyGraphics
      g.clear()

      const fill = hexColorToNumber(meta.color)
      const isDnf = agent.result.status === 'dnf'
      const isFinished = agent.result.status === 'finished'

      if (!isDnf && !highContrast) {
        g.fillStyle(fill, 0.14)
        g.fillCircle(0, 0, r + 5)
      }

      // Soft contact shadow.
      g.fillStyle(0x0f172a, 0.16)
      g.fillCircle(0, 2.5, r + 0.5)

      // Selection halo.
      if (selected) {
        g.fillStyle(0xffffff, 0.95)
        g.fillCircle(0, 0, r + 7)
        g.lineStyle(3, 0x0f172a, 1)
        g.strokeCircle(0, 0, r + 7)
      }

      // Finished outer ring.
      if (isFinished) {
        g.lineStyle(3, 0x15803d, 0.95)
        g.strokeCircle(0, 0, r + 4)
      } else if (isDnf) {
        g.lineStyle(2, 0xb45309, 0.85)
        g.strokeCircle(0, 0, r + 3)
      }

      // Main body circle.
      g.fillStyle(fill, isDnf ? 0.55 : 0.95)
      g.fillCircle(0, 0, r)
      g.lineStyle(selected ? 2.5 : 2, isDnf ? 0x78350f : 0x0f172a, 0.95)
      g.strokeCircle(0, 0, r)

      // Energy ring inset directly reflecting snapshot energy [0..1].
      const energy = clamp(agent.energy, 0, 1)
      if (energy < 0.999) {
        const arcR = Math.max(4, r - 3.5)
        g.lineStyle(2.5, 0xffffff, 0.35)
        g.strokeCircle(0, 0, arcR)
        if (energy > 0) {
          g.lineStyle(2.5, energy <= 0.25 ? 0xfef08a : 0xffffff, 0.92)
          g.beginPath()
          g.arc(0, 0, arcR, -Math.PI / 2, -Math.PI / 2 + energy * Math.PI * 2, false)
          g.strokePath()
        }
      }

      visual.monogram.setText(meta.monogram)
      visual.monogram.setFontSize(`${Math.max(10, Math.round(r * 0.62))}px`)
      visual.monogram.setAlpha(isDnf ? 0.8 : 1)

      const badge = isFinished ? ' · ✓' : isDnf ? ' · DNF' : ''
      visual.labelText.setText(`${meta.name}${badge}`)
      visual.labelText.setStyle({
        color: highContrast || selected
          ? '#ffffff'
          : isFinished
            ? '#14532d'
            : isDnf
              ? '#78350f'
              : '#0f172a',
        backgroundColor: highContrast
          ? '#020617'
          : selected
            ? '#0f172a'
            : isFinished
              ? 'rgba(220,252,231,0.95)'
              : isDnf
                ? 'rgba(254,243,199,0.95)'
                : 'rgba(255,255,255,0.94)',
      })
    }

    const labelScale = clamp(1 / Math.sqrt(Math.max(0.25, zoom)), 0.72, 1.45)
    visual.labelContainer.setPosition(px, py - r - 6)
    visual.labelContainer.setScale(labelScale)
    visual.labelContainer.setDepth(selected ? 45 : 40)
    visual.labelContainer.setVisible(showLabels || selected)
  }

  private updateLabelScales(zoom: number): void {
    const labelScale = clamp(1 / Math.sqrt(Math.max(0.25, zoom)), 0.72, 1.45)
    for (const visual of this.agentVisuals.values()) {
      visual.labelContainer.setScale(labelScale)
    }
  }

  private syncFrame(nowMs: number, forceStats: boolean): void {
    const frame = this.hooks.interpolator.sample(nowMs)
    this.currentFrame = frame
    if (!frame) {
      this.drawPlacementPreview()
      const statsKey = 'empty'
      if (forceStats || statsKey !== this.lastReportedStatsKey) {
        this.lastReportedStatsKey = statsKey
        this.hooks.onStats({
          runId: null,
          tick: 0,
          previousTick: null,
          alpha: 1,
          positionSource: 'exact',
          isExtrapolating: false,
          backend: this.backend,
          agentCount: 0,
          objectCount: 0,
        })
      }
      return
    }

    const selectedId = this.hooks.getSelectedAgentId()
    const viewMode = this.hooks.getViewMode()
    const highContrast = this.hooks.getHighContrastLabels()
    const latestSnapshot = this.hooks.interpolator.getLatestSnapshot()
    const selectedSnapAgent = selectedId
      ? latestSnapshot?.agents.find((a) => a.id === selectedId) ?? null
      : null
    const observations = selectedSnapAgent?.lastDecision?.observations ?? []

    let visibleObjectIds: ReadonlySet<string> | null = null
    if (viewMode === 'knowledge') {
      const set = new Set<string>()
      for (const obs of observations) {
        if (obs.source.type === 'sight' && obs.tick === selectedSnapAgent?.lastDecision?.tick && obs.subject.startsWith('object:')) {
          set.add(obs.subject)
        }
      }
      visibleObjectIds = set
    }

    this.redrawObjects(frame.objects, visibleObjectIds)

    const scale = this.hooks.getWorldScale()
    const showLabels = this.hooks.getShowLabels()
    const camView = this.hooks.getCameraView()
    const seen = new Set<AgentId>()
    let followTarget: InterpolatedAgent | null = null

    for (const agent of frame.agents) {
      // In knowledge mode, hide authoritative circles for other agents so unobserved state never leaks.
      if (viewMode === 'knowledge' && agent.id !== selectedId) {
        continue
      }
      seen.add(agent.id)
      const visual = this.ensureAgentVisual(agent)
      const isSelected = agent.id === selectedId
      this.updateAgentVisual(visual, agent, isSelected, showLabels, highContrast, scale, camView.zoom)
      if (isSelected) followTarget = agent
    }

    for (const [id, visual] of this.agentVisuals) {
      if (!seen.has(id)) {
        visual.bodyContainer.destroy(true)
        visual.labelContainer.destroy(true)
        this.agentVisuals.delete(id)
      }
    }

    this.redrawFov(frame, viewMode, selectedId, scale)
    this.redrawTrails(frame, viewMode === 'knowledge' ? selectedId : null)
    this.drawKnowledgeOverlay(frame, viewMode, selectedId, followTarget, observations, highContrast)
    this.drawPlacementPreview()
    this.drawDialogueBubbles(frame, viewMode, selectedId, scale, camView.zoom)

    if (this.hooks.isFollowSelected() && followTarget) {
      this.hooks.setCameraCenter(followTarget.x * scale, followTarget.y * scale)
    }

    const statsKey = `${frame.runId}:${frame.tick}:${frame.positionSource}:${this.backend}:${frame.agents.length}:${frame.objects.length}`
    if (forceStats || statsKey !== this.lastReportedStatsKey) {
      this.lastReportedStatsKey = statsKey
      this.hooks.onStats({
        runId: frame.runId,
        tick: frame.tick,
        previousTick: frame.previousTick,
        alpha: frame.alpha,
        positionSource: frame.positionSource,
        isExtrapolating: false,
        backend: this.backend,
        agentCount: frame.agents.length,
        objectCount: frame.objects.length,
      })
    }
  }

  private drawDialogueBubbles(
    frame: InterpolatedFrame,
    viewMode: ArenaViewMode,
    selectedId: AgentId | null,
    scale: number,
    zoom: number,
  ): void {
    if (!this.bubblesLayer) return
    const show = this.hooks.getShowBubbles()
    const raw = show ? this.hooks.getDialogueBubbles() : []
    // Keep only the latest active bubble per speaker to avoid clutter.
    const latestBySpeaker = new Map<AgentId, DialogueBubble>()
    for (const bubble of raw) {
      if (frame.tick < bubble.tick || frame.tick >= bubble.expiresAtTick) continue
      // Never anchor another speaker's message to an unseen live position.
      if (viewMode === 'knowledge' && bubble.speakerId !== selectedId) continue
      const prev = latestBySpeaker.get(bubble.speakerId)
      if (!prev || bubble.tick >= prev.tick) latestBySpeaker.set(bubble.speakerId, bubble)
    }
    const agentPositions = new Map(frame.agents.map((a) => [a.id, a]))
    for (const [id, visual] of this.visibleBubbles) {
      if (latestBySpeaker.has(id) && agentPositions.has(id)) continue
      visual.container.destroy(true)
      this.visibleBubbles.delete(id)
    }
    if (latestBySpeaker.size === 0) return

    const toneColors: Record<DialogueBubbleTone, { bg: number; border: number; text: string }> = {
      cooperative: { bg: 0xecfdf5, border: 0x059669, text: '#064e3b' },
      cautious: { bg: 0xf0f9ff, border: 0x0284c7, text: '#0c4a6e' },
      firm: { bg: 0xfffbeb, border: 0xd97706, text: '#78350f' },
      urgent: { bg: 0xfff1f2, border: 0xe11d48, text: '#881337' },
      neutral: { bg: 0xffffff, border: 0x4338ca, text: '#1e1b4b' },
    }
    const resolution = this.getTextResolution()
    const bubbleScale = clamp(1 / Math.sqrt(Math.max(0.25, zoom)), 0.72, 1.35)

    for (const [speakerId, bubble] of latestBySpeaker.entries()) {
      const agent = agentPositions.get(speakerId)
      if (!agent) continue
      const colors = toneColors[bubble.tone] ?? toneColors.neutral
      const px = agent.x * scale
      const r = Math.max(8, agent.radius * scale)
      const py = agent.y * scale - r - 28 * bubbleScale
      // Moving a speaker must not allocate a new texture on every frame.
      const key = JSON.stringify([bubble.text, bubble.tone, resolution])
      const visual = this.visibleBubbles.get(speakerId)
      if (visual?.key === key) {
        visual.container.setPosition(px, py).setScale(bubbleScale)
        continue
      }
      visual?.container.destroy(true)
      const container = this.add.container(px, py).setScale(bubbleScale)
      this.visibleBubbles.set(speakerId, { key, container })
      const text = this.add.text(0, 0, bubble.text.length > 44 ? `${bubble.text.slice(0, 41)}...` : bubble.text, {
        fontFamily: 'system-ui, -apple-system, sans-serif',
        fontSize: '10px',
        fontStyle: 'bold',
        color: colors.text,
        resolution,
      }).setOrigin(0.5, 1)
      const padX = 7
      const padY = 4
      const boxW = Math.max(36, text.width + padX * 2)
      const boxH = text.height + padY * 2
      text.setPosition(0, -padY - 4)
      const g = this.add.graphics()
      g.fillStyle(colors.bg, 0.96)
      g.lineStyle(1.6, colors.border, 0.95)
      g.fillRoundedRect(-boxW / 2, -boxH - 4, boxW, boxH, 7)
      g.strokeRoundedRect(-boxW / 2, -boxH - 4, boxW, boxH, 7)
      g.fillStyle(colors.bg, 0.96)
      g.fillTriangle(-5, -4, 5, -4, 0, 2)
      g.lineStyle(1.4, colors.border, 0.95)
      g.beginPath()
      g.moveTo(-5, -4)
      g.lineTo(0, 2)
      g.lineTo(5, -4)
      g.strokePath()
      container.add([g, text])
      this.bubblesLayer.add(container)
    }
  }

  private getTextResolution(): number {
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio : 1
    return clamp(Number.isFinite(dpr) ? dpr : 1, 1, 2)
  }

  private cleanupVisuals(): void {
    this.ready = false
    for (const visual of this.agentVisuals.values()) {
      visual.bodyContainer.destroy(true)
      visual.labelContainer.destroy(true)
    }
    this.agentVisuals.clear()
    this.objectsLabelGroup?.destroy(true)
    this.objectsLabelGroup = null
    this.knowledgeLabelGroup?.destroy(true)
    this.knowledgeLabelGroup = null
    this.previewLabel?.destroy()
    this.previewLabel = null
    this.visibleBubbles.clear()
    this.bubblesLayer?.destroy(true)
    this.bubblesLayer = null
    this.bgGraphics?.destroy()
    this.bgGraphics = null
    this.objectsGraphics?.destroy()
    this.objectsGraphics = null
    this.fovGraphics?.destroy()
    this.fovGraphics = null
    this.trailsGraphics?.destroy()
    this.trailsGraphics = null
    this.knowledgeGraphics?.destroy()
    this.knowledgeGraphics = null
    this.previewGraphics?.destroy()
    this.previewGraphics = null
    this.currentFrame = null
  }
}
