import type { AgentId, RunId, Snapshot } from '@traitverse/schema/index'

export type ObjectKind = Snapshot['objects'][number]['kind']

export const DEFAULT_WORLD_SCALE = 12
export const DEFAULT_WORLD_PADDING_PX = 40
export const MIN_CAMERA_ZOOM = 0.2
export const MAX_CAMERA_ZOOM = 4

export type RenderBackendMode = 'auto' | 'canvas' | 'webgl'
export type PositionSource = 'exact' | 'interpolated'
export type PlaybackSpeed = 0.5 | 1 | 2 | 5 | 10
export type ArenaViewMode = 'spectator' | 'knowledge'
export type DialogueBubbleTone = 'neutral' | 'cooperative' | 'cautious' | 'firm' | 'urgent'

export interface DialogueBubble {
  readonly id: string
  readonly speakerId: AgentId
  readonly recipientId: AgentId | null
  readonly text: string
  readonly speechKind: string
  readonly tone: DialogueBubbleTone
  readonly tick: number
  readonly expiresAtTick: number
}

export interface WorldPoint {
  readonly x: number
  readonly y: number
}

export interface PlacementPreview {
  readonly kind: ObjectKind
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly valid: boolean
  readonly label?: string | undefined
}

export interface RendererCharacterMeta {
  readonly id: string
  readonly name: string
  readonly color: string
  readonly perceptionRange?: number | undefined
}

export interface RendererMetadata {
  readonly worldWidth: number
  readonly worldHeight: number
  readonly characters: readonly RendererCharacterMeta[]
  readonly scenarioName?: string | undefined
}

export interface RendererPlaybackState {
  readonly paused: boolean
  readonly speed: PlaybackSpeed
}

export interface SetSnapshotOptions {
  readonly paused?: boolean | undefined
  readonly speed?: PlaybackSpeed | undefined
  readonly immediate?: boolean | undefined
  readonly nowMs?: number | undefined
}

export interface CameraState {
  readonly zoom: number
  readonly minZoom: number
  readonly maxZoom: number
  readonly centerX: number
  readonly centerY: number
  readonly followSelected: boolean
  readonly viewportWidth: number
  readonly viewportHeight: number
}

export interface RenderStats {
  readonly runId: RunId | null
  readonly tick: number
  readonly previousTick: number | null
  readonly alpha: number
  readonly positionSource: PositionSource
  readonly isExtrapolating: false
  readonly backend: 'webgl' | 'canvas' | 'pending'
  readonly agentCount: number
  readonly objectCount: number
}

export interface InterpolatedAgent {
  readonly id: AgentId
  readonly x: number
  readonly y: number
  readonly authoritativeX: number
  readonly authoritativeY: number
  readonly radius: number
  readonly energy: number
  readonly result: Snapshot['agents'][number]['result']
  readonly positionSource: PositionSource
}

export interface InterpolatedFrame {
  readonly runId: RunId
  readonly tick: number
  readonly previousTick: number | null
  readonly status: Snapshot['status']
  readonly alpha: number
  readonly positionSource: PositionSource
  readonly isExtrapolating: false
  readonly agents: readonly InterpolatedAgent[]
  readonly objects: Snapshot['objects']
}

export interface ObjectVisualStyle {
  readonly fill: number
  readonly fillAlpha: number
  readonly stroke: number
  readonly strokeAlpha: number
  readonly strokeWidth: number
  readonly label: string
  readonly textColor: string
}

export interface ArenaRendererCallbacks {
  readonly onSelectAgent?: ((agentId: AgentId | null) => void) | undefined
  readonly onPickWorldPoint?: ((point: WorldPoint) => void) | undefined
  readonly onHoverWorldPoint?: ((point: WorldPoint | null) => void) | undefined
  readonly onCameraChange?: ((camera: CameraState) => void) | undefined
  readonly onStatsChange?: ((stats: RenderStats) => void) | undefined
  readonly onReady?: (() => void) | undefined
  readonly onError?: ((message: string) => void) | undefined
}

export interface ArenaRendererOptions extends ArenaRendererCallbacks {
  readonly container: HTMLElement
  readonly metadata?: RendererMetadata | undefined
  readonly backend?: RenderBackendMode | undefined
  readonly worldScale?: number | undefined
  readonly paddingPx?: number | undefined
  readonly showLabels?: boolean | undefined
  readonly showBubbles?: boolean | undefined
  readonly showTrails?: boolean | undefined
  readonly showFov?: boolean | undefined
  readonly showGrid?: boolean | undefined
  readonly followSelected?: boolean | undefined
  readonly reducedMotion?: boolean | undefined
  readonly viewMode?: ArenaViewMode | undefined
  readonly highContrastLabels?: boolean | undefined
}

export interface ArenaRenderer {
  setMetadata(metadata: RendererMetadata): void
  setSnapshot(snapshot: Snapshot, options?: SetSnapshotOptions): void
  setPlayback(playback: RendererPlaybackState): void
  setSelectedAgent(agentId: AgentId | null): void
  setFollowSelected(enabled: boolean): void
  setShowLabels(enabled: boolean): void
  setShowBubbles?(enabled: boolean): void
  setDialogueBubbles?(bubbles: readonly DialogueBubble[]): void
  setShowTrails(enabled: boolean): void
  setShowFov?(enabled: boolean): void
  setShowGrid(enabled: boolean): void
  setReducedMotion(enabled: boolean): void
  setViewMode(mode: ArenaViewMode): void
  setHighContrastLabels(enabled: boolean): void
  setPickMode(enabled: boolean): void
  setPlacementPreview(preview: PlacementPreview | null): void
  fitToWorld(): void
  zoomBy(factor: number): void
  setZoom(zoom: number): void
  panBy(dxScreenPx: number, dyScreenPx: number): void
  centerOnWorld(worldX: number, worldY: number): void
  centerOnAgent(agentId: AgentId): boolean
  getCameraState(): CameraState
  getRenderStats(): RenderStats
  destroy(): void
}
