import { memo } from 'react'
import type { ArenaViewMode, CameraState, RenderStats } from '@traitverse/renderer/index'
import { LAYOUT_ORDER, getLayoutSpec } from '@traitverse/renderer/capture/index'
import type { PresentationLayoutId } from '@traitverse/renderer/capture/index'
import { CAMERA_DIRECTOR_OPTIONS } from './cameraDirector'
import type { CameraDirectorMode } from './cameraDirector'
import type { ArenaDisplayMode } from './spectatorModel'

export interface CameraToolbarProps {
  readonly camera: CameraState | null
  readonly stats: RenderStats | null
  readonly hasSelectedAgent: boolean
  readonly followSelected: boolean
  readonly showLabels: boolean
  readonly showBubbles: boolean
  readonly showTrails: boolean
  readonly showFov?: boolean | undefined
  readonly showGrid: boolean
  readonly showPaths?: boolean | undefined
  readonly showConflicts?: boolean | undefined
  readonly showRelationships?: boolean | undefined
  readonly arenaMode?: ArenaDisplayMode | undefined
  readonly directorMode?: CameraDirectorMode | undefined
  readonly viewMode: ArenaViewMode
  readonly layoutId?: PresentationLayoutId | undefined
  readonly captureOpen?: boolean | undefined
  readonly isRecording?: boolean | undefined
  readonly settingsOpen: boolean
  readonly liveToolsOpen: boolean
  readonly onDirectorModeChange?: ((mode: CameraDirectorMode) => void) | undefined
  readonly onViewModeChange: (mode: ArenaViewMode) => void
  readonly onLayoutChange?: ((layoutId: PresentationLayoutId) => void) | undefined
  readonly onToggleCapture?: (() => void) | undefined
  readonly onToggleSettings: () => void
  readonly onToggleLiveTools: () => void
  readonly onFit: () => void
  readonly onZoomIn: () => void
  readonly onZoomOut: () => void
  readonly onToggleFollow: () => void
  readonly onCenterSelected: () => void
  readonly onToggleLabels: () => void
  readonly onToggleBubbles: () => void
  readonly onToggleTrails: () => void
  readonly onToggleFov?: (() => void) | undefined
  readonly onToggleGrid: () => void
  readonly onTogglePaths?: (() => void) | undefined
  readonly onToggleConflicts?: (() => void) | undefined
  readonly onToggleRelationships?: (() => void) | undefined
}

export const CameraToolbar = memo(function CameraToolbar({
  camera,
  stats,
  hasSelectedAgent,
  followSelected,
  showLabels,
  showBubbles,
  showTrails,
  showFov = false,
  showGrid,
  showPaths = false,
  showConflicts = false,
  showRelationships = false,
  arenaMode = 'game',
  directorMode = 'free',
  viewMode,
  layoutId = 'standard',
  captureOpen = false,
  isRecording = false,
  settingsOpen,
  liveToolsOpen,
  onDirectorModeChange,
  onViewModeChange,
  onLayoutChange,
  onToggleCapture,
  onToggleSettings,
  onToggleLiveTools,
  onFit,
  onZoomIn,
  onZoomOut,
  onToggleFollow,
  onCenterSelected,
  onToggleLabels,
  onToggleBubbles,
  onToggleTrails,
  onToggleFov,
  onToggleGrid,
  onTogglePaths,
  onToggleConflicts,
  onToggleRelationships,
}: CameraToolbarProps) {
  const zoomPct = camera ? Math.round(camera.zoom * 100) : 100
  const positionBadge = stats?.positionSource === 'interpolated'
    ? 'Interpolated (read-only)'
    : 'Exact tick'

  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-200 bg-stone-50 px-3 py-2 text-xs"
      role="toolbar"
      aria-label="Camera and display controls"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={onFit}
          className="rounded-md border border-stone-300 bg-white px-2.5 py-1 font-medium text-stone-800 hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
          title="Fit full course (0)"
        >
          Fit Course
        </button>

        <div className="inline-flex items-center overflow-hidden rounded-md border border-stone-300 bg-white">
          <button
            type="button"
            onClick={onZoomOut}
            aria-label="Zoom out"
            title="Zoom out (−)"
            className="px-2 py-1 font-bold text-stone-700 hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-teal-700"
          >
            −
          </button>
          <span className="min-w-12 border-x border-stone-200 px-2 py-1 text-center font-mono text-[11px] font-medium text-stone-700 tabular-nums">
            {zoomPct}%
          </span>
          <button
            type="button"
            onClick={onZoomIn}
            aria-label="Zoom in"
            title="Zoom in (+)"
            className="px-2 py-1 font-bold text-stone-700 hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-teal-700"
          >
            +
          </button>
        </div>

        <button
          type="button"
          disabled={!hasSelectedAgent}
          onClick={onCenterSelected}
          title={hasSelectedAgent ? 'Center camera on selected agent' : 'Select an agent first'}
          className="rounded-md border border-stone-300 bg-white px-2.5 py-1 font-medium text-stone-800 hover:bg-stone-100 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
        >
          Center
        </button>

        <button
          type="button"
          aria-pressed={followSelected}
          disabled={!hasSelectedAgent}
          onClick={onToggleFollow}
          title={hasSelectedAgent ? 'Keep camera centered on selected agent' : 'Select an agent first'}
          className={`rounded-md border px-2.5 py-1 font-medium transition disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 ${
            followSelected
              ? 'border-teal-800 bg-teal-800 text-white'
              : 'border-stone-300 bg-white text-stone-800 hover:bg-stone-100'
          }`}
        >
          Follow
        </button>

        {onDirectorModeChange && (
          <label className="inline-flex items-center gap-1 rounded-md border border-stone-300 bg-white px-2 py-0.5 text-[11px] font-medium text-stone-700">
            <span className="text-stone-500">Cam</span>
            <select
              aria-label="Cinematic camera mode"
              value={directorMode}
              onChange={(event) => onDirectorModeChange(event.target.value as CameraDirectorMode)}
              className="bg-transparent py-0.5 font-semibold text-stone-900 focus-visible:outline-2 focus-visible:outline-teal-700"
            >
              {CAMERA_DIRECTOR_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id} title={opt.description} disabled={opt.id === 'follow' && !hasSelectedAgent}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <div
          role="group"
          aria-label="Arena view mode"
          className="inline-flex overflow-hidden rounded-md border border-indigo-300 bg-white text-[11px]"
        >
          {(['spectator', 'knowledge'] as const).map((mode) => {
            const isActive = viewMode === mode
            return (
              <button
                key={mode}
                type="button"
                aria-pressed={isActive}
                onClick={() => onViewModeChange(mode)}
                title={
                  mode === 'spectator'
                    ? 'Show authoritative snapshot state for every agent and object'
                    : 'Show only the selected agent and what their recorded observations reveal'
                }
                className={`px-2.5 py-1 font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-indigo-700 ${
                  isActive
                    ? 'bg-indigo-700 text-white'
                    : 'text-indigo-900 hover:bg-indigo-50'
                }`}
              >
                {mode === 'spectator' ? 'Spectator' : 'Agent knowledge'}
              </button>
            )
          })}
        </div>

        {onLayoutChange && (
          <div
            role="group"
            aria-label="Presentation layout"
            className="inline-flex overflow-hidden rounded-md border border-stone-300 bg-white text-[11px]"
          >
            {LAYOUT_ORDER.map((id) => {
              const spec = getLayoutSpec(id)
              const active = layoutId === id
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={active}
                  disabled={isRecording}
                  onClick={() => onLayoutChange(id)}
                  title={isRecording ? 'Stop recording before changing layout' : spec.description}
                  className={`px-2 py-1 font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 ${
                    active
                      ? 'bg-stone-900 text-white'
                      : 'text-stone-700 hover:bg-stone-100'
                  }`}
                >
                  {spec.shortLabel}
                </button>
              )
            })}
          </div>
        )}

        {onToggleCapture && (
          <button
            type="button"
            aria-expanded={captureOpen}
            aria-controls="arena-capture-panel"
            onClick={onToggleCapture}
            title="Cinematic & 9:16 layouts and local video export"
            className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 font-medium transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 ${
              isRecording
                ? 'border-rose-700 bg-rose-700 text-white'
                : captureOpen
                  ? 'border-teal-800 bg-teal-800 text-white'
                  : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-100'
            }`}
          >
            {isRecording && (
              <span aria-hidden="true" className="inline-block size-2 rounded-full bg-white motion-safe:animate-pulse" />
            )}
            {isRecording ? 'Recording' : 'Capture'}
          </button>
        )}

        <button
          type="button"
          aria-expanded={settingsOpen}
          aria-controls="arena-settings-panel"
          onClick={onToggleSettings}
          title="Arena display and accessibility settings"
          className={`rounded-md border px-2 py-1 font-medium transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 ${
            settingsOpen
              ? 'border-stone-700 bg-stone-800 text-white'
              : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-100'
          }`}
        >
          Settings
        </button>

        <button
          type="button"
          aria-expanded={liveToolsOpen}
          aria-controls="arena-live-tools-panel"
          onClick={onToggleLiveTools}
          title="Add or remove live resources and obstacles"
          className={`rounded-md border px-2 py-1 font-medium transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 ${
            liveToolsOpen
              ? 'border-emerald-800 bg-emerald-800 text-white'
              : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-100'
          }`}
        >
          Live tools
        </button>
        <button
          type="button"
          aria-pressed={showLabels}
          onClick={onToggleLabels}
          className={`rounded-md border px-2 py-1 font-medium transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 ${
            showLabels
              ? 'border-stone-700 bg-stone-800 text-white'
              : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-100'
          }`}
        >
          Names
        </button>

        <button
          type="button"
          aria-pressed={showBubbles}
          onClick={onToggleBubbles}
          title="Toggle live message bubbles above speaking agents"
          className={`rounded-md border px-2 py-1 font-medium transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 ${
            showBubbles
              ? 'border-indigo-700 bg-indigo-700 text-white'
              : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-100'
          }`}
        >
          Bubbles
        </button>

        <button
          type="button"
          aria-pressed={showTrails}
          onClick={onToggleTrails}
          className={`rounded-md border px-2 py-1 font-medium transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 ${
            showTrails
              ? 'border-stone-700 bg-stone-800 text-white'
              : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-100'
          }`}
        >
          Trails
        </button>

        {onToggleFov && (
          <button
            type="button"
            aria-pressed={showFov}
            onClick={onToggleFov}
            title="Toggle sensor vision range ring (matches core sensor range)"
            className={`rounded-md border px-2 py-1 font-medium transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 ${
              showFov
                ? 'border-teal-800 bg-teal-800 text-white'
                : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-100'
            }`}
          >
            Vision
          </button>
        )}

        <button
          type="button"
          aria-pressed={showGrid}
          onClick={onToggleGrid}
          className={`rounded-md border px-2 py-1 font-medium transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 ${
            showGrid
              ? 'border-stone-700 bg-stone-800 text-white'
              : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-100'
          }`}
        >
          Grid
        </button>

        {arenaMode === 'analysis' && onTogglePaths && (
          <button
            type="button"
            aria-pressed={showPaths}
            onClick={onTogglePaths}
            title="Toggle committed paths and planned target vectors"
            className={`rounded-md border px-2 py-1 font-medium transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 ${
              showPaths
                ? 'border-indigo-700 bg-indigo-700 text-white'
                : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-100'
            }`}
          >
            Paths
          </button>
        )}

        {arenaMode === 'analysis' && onToggleConflicts && (
          <button
            type="button"
            aria-pressed={showConflicts}
            onClick={onToggleConflicts}
            title="Toggle conflict hotspot markers"
            className={`rounded-md border px-2 py-1 font-medium transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 ${
              showConflicts
                ? 'border-rose-700 bg-rose-700 text-white'
                : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-100'
            }`}
          >
            Conflicts
          </button>
        )}

        {arenaMode === 'analysis' && onToggleRelationships && (
          <button
            type="button"
            aria-pressed={showRelationships}
            onClick={onToggleRelationships}
            title="Toggle live directional relationship arrows"
            className={`rounded-md border px-2 py-1 font-medium transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 ${
              showRelationships
                ? 'border-emerald-800 bg-emerald-800 text-white'
                : 'border-stone-300 bg-white text-stone-700 hover:bg-stone-100'
            }`}
          >
            Links
          </button>
        )}

        <span
          className="inline-flex items-center gap-1 rounded-full border border-stone-200 bg-white px-2.5 py-1 text-[11px] font-medium text-stone-600"
          title="Renderer only interpolates between committed snapshots without extrapolating or modifying core state."
        >
          {positionBadge}
          {stats && stats.backend !== 'pending' ? ` · ${stats.backend.toUpperCase()}` : ''}
        </span>
      </div>
    </div>
  )
})
