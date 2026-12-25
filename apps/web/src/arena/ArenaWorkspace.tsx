import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { KeyboardEvent } from 'react'
import type {
  ArenaRenderer,
  ArenaViewMode,
  CameraState,
  DialogueBubble,
  PlacementPreview,
  RenderStats,
  WorldPoint,
} from '@traitverse/renderer/index'
import type { AgentId, Configuration } from '@traitverse/schema/index'
import { buildRendererMetadata, formatSimTime } from '../app/courseCatalog'
import { saveReplayToLibrary } from '../replays/index'
import { ResultsPanel } from '../results/ResultsPanel'
import { SettingsPanel } from '../settings/SettingsPanel'
import { useEffectiveReducedMotion, useUiSettings } from '../settings/settingsStore'
import { createScenarioShareUrl } from '../sharing/index'
import { SimulationClientError } from '../simulation-client/index'
import type { SimulationClientState } from '../simulation-client/index'
import { getStorage } from '../storage/index'
import { createTelemetrySimulationClient } from '../worker/index'
import type { SimulationTelemetry, SpeedMultiplier, TelemetrySimulationHandle } from '../worker/index'
import { AgentInspector } from './AgentInspector'
import { ArenaCanvas } from './ArenaCanvas'
import { CameraToolbar } from './CameraToolbar'
import { ConfirmRestartDialog } from './ConfirmRestartDialog'
import { EventFeedPanel } from './EventFeedPanel'
import { LiveWorldTools } from './LiveWorldTools'
import { PlaybackBar } from './PlaybackBar'
import { RankingPanel } from './RankingPanel'
import { SocialFeedPanel } from './SocialFeedPanel'
import {
  buildConfigIndexes,
  deriveEventFeed,
  derivePlaybackAvailability,
  deriveRunSummary,
  deriveSelectedAgent,
} from './deriveViewModel'
import type { EventFeedFilters } from './deriveViewModel'

type DockTab = 'ranking' | 'inspector' | 'messages' | 'events' | 'results'

const DOCK_TABS: readonly { readonly id: DockTab; readonly label: string }[] = [
  { id: 'ranking', label: 'Ranking' },
  { id: 'inspector', label: 'Inspector' },
  { id: 'messages', label: 'Messages' },
  { id: 'events', label: 'Events' },
  { id: 'results', label: 'Results' },
] as const

const EMPTY_CLIENT_STATE: SimulationClientState = {
  status: 'idle',
  runId: null,
  tick: 0,
  paused: true,
  speed: 1,
  snapshot: null,
  events: [],
  lastEventSequence: 0,
  eventHistoryTruncated: false,
  droppedEventCount: 0,
  rejections: [],
  errors: [],
  lag: {
    isLagging: false,
    backlogTicks: 0,
    droppedTicks: 0,
    totalDroppedTicks: 0,
    behindMs: 0,
    maxCatchUpTicks: 8,
    expectedTick: 0,
    observedTick: 0,
    lastReportAtMs: null,
    lastMessage: null,
  },
  pendingRequests: 0,
  staleFramesDropped: 0,
  outOfOrderEventsDropped: 0,
  disposed: false,
}

const NOOP_SUBSCRIBE = () => () => {}

const LEGEND_ITEMS: readonly { readonly label: string; readonly swatch: string }[] = [
  { label: 'Wall', swatch: 'bg-slate-700 border-slate-900' },
  { label: 'Gate (closed)', swatch: 'bg-amber-600 border-amber-900' },
  { label: 'Switch', swatch: 'bg-violet-600 border-violet-900' },
  { label: 'Resource', swatch: 'bg-teal-600 border-teal-900 rounded-full' },
  { label: 'Puzzle', swatch: 'bg-indigo-200 border-indigo-700' },
  { label: 'Rest', swatch: 'bg-sky-200 border-sky-700' },
  { label: 'Checkpoint', swatch: 'bg-teal-100 border-teal-700 border-dashed' },
  { label: 'Goal', swatch: 'bg-emerald-200 border-emerald-700' },
] as const

export interface ArenaWorkspaceProps {
  readonly config: Configuration
  readonly templateSetLabel: string
  readonly initialSpeed?: SpeedMultiplier | undefined
  readonly autoResume?: boolean | undefined
  readonly onExit: () => void
}

export function ArenaWorkspace({
  config,
  templateSetLabel,
  initialSpeed = 1,
  autoResume = true,
  onExit,
}: ArenaWorkspaceProps) {
  const [handleSlot] = useState(() => {
    let current: TelemetrySimulationHandle | null = null
    const listeners = new Set<() => void>()
    const notify = () => {
      for (const listener of listeners) listener()
    }
    return {
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
      get: () => current,
      mount: () => {
        current = createTelemetrySimulationClient()
        notify()
        return () => {
          const previous = current
          current = null
          previous?.dispose()
          notify()
        }
      },
    }
  })
  useEffect(() => handleSlot.mount(), [handleSlot])
  const handle = useSyncExternalStore(handleSlot.subscribe, handleSlot.get, handleSlot.get)
  const client = handle?.client ?? null
  const state = useSyncExternalStore(
    client ? client.subscribe : NOOP_SUBSCRIBE,
    client ? client.getState : () => EMPTY_CLIENT_STATE,
    () => EMPTY_CLIENT_STATE,
  )
  const telemetry: SimulationTelemetry | null = useSyncExternalStore(
    handle ? handle.subscribeTelemetry : NOOP_SUBSCRIBE,
    handle ? handle.getTelemetry : () => null,
    () => null,
  )
  const rendererRef = useRef<ArenaRenderer | null>(null)
  const [showBubbles, setShowBubbles] = useState(true)
  const [actionNotice, setActionNotice] = useState<string | null>(null)
  const [shareUrl, setShareUrl] = useState<string | null>(null)

  const [selectedAgentId, setSelectedAgentId] = useState<AgentId | null>(null)
  const [activeTab, setActiveTab] = useState<DockTab>('ranking')
  const [dismissedResultsRunId, setDismissedResultsRunId] = useState<string | null>(null)
  const [eventFilters, setEventFilters] = useState<EventFeedFilters>({
    showLifecycle: true,
    showDecisions: false,
    showErrors: true,
  })
  const [camera, setCamera] = useState<CameraState | null>(null)
  const [renderStats, setRenderStats] = useState<RenderStats | null>(null)
  const [followSelected, setFollowSelected] = useState(false)
  const showLabels = useUiSettings((store) => store.showLabels)
  const showTrails = useUiSettings((store) => store.showTrails)
  const showGrid = useUiSettings((store) => store.showGrid)
  const highContrastLabels = useUiSettings((store) => store.highContrastLabels)
  const setSetting = useUiSettings((store) => store.setSetting)
  const reducedMotion = useEffectiveReducedMotion()
  const [viewMode, setViewMode] = useState<ArenaViewMode>('spectator')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [liveToolsOpen, setLiveToolsOpen] = useState(false)
  const [pickMode, setPickMode] = useState(false)
  const [hoverPoint, setHoverPoint] = useState<WorldPoint | null>(null)
  const [pickedPoint, setPickedPoint] = useState<(WorldPoint & { readonly nonce: number }) | null>(null)
  const [placementPreview, setPlacementPreview] = useState<PlacementPreview | null>(null)
  const pickedNonceRef = useRef(0)
  const [busy, setBusy] = useState(false)
  const [controlError, setControlError] = useState<string | null>(null)
  const [confirmIntent, setConfirmIntent] = useState<'restart' | 'exit' | null>(null)

  const metadata = useMemo(() => buildRendererMetadata(config), [config])
  const indexes = useMemo(() => buildConfigIndexes(config), [config])
  const summary = useMemo(() => deriveRunSummary(state, config), [state, config])
  const availability = useMemo(() => derivePlaybackAvailability(state), [state])
  const selectedAgent = useMemo(
    () => deriveSelectedAgent(state, config, selectedAgentId),
    [state, config, selectedAgentId],
  )
  const feedItems = useMemo(
    () => deriveEventFeed(state, config, eventFilters),
    [state, config, eventFilters],
  )
  const dialogueBubbles: readonly DialogueBubble[] = useMemo(() => {
    if (!telemetry) return []
    return telemetry.activeBubbles.map((bubble) => ({
      id: bubble.id,
      speakerId: bubble.speakerId,
      recipientId: bubble.recipientId,
      text: bubble.text,
      speechKind: bubble.speechKind,
      tone: bubble.tone,
      tick: bubble.tick,
      expiresAtTick: bubble.expiresAtTick,
    }))
  }, [telemetry])
  const selectedLearning = selectedAgentId && telemetry
    ? (telemetry.learningByAgent[selectedAgentId] ?? null)
    : null
  const selectedPlanning = selectedAgentId && telemetry
    ? (telemetry.planningByAgent[selectedAgentId] ?? null)
    : null

  const handleSaveReplay = useCallback(async () => {
    if (!client) return
    setActionNotice(null)
    try {
      const replay = await client.serialize()
      const saved = await saveReplayToLibrary(getStorage(), replay, {
        name: `${config.scenario.name} (t=${replay.throughTick})`,
      })
      if (saved.ok) {
        setActionNotice(`Saved replay "${saved.value.name}" to the Replay library.`)
      } else {
        setActionNotice(`Could not save replay: ${saved.error.message}`)
      }
    } catch (error) {
      setActionNotice(error instanceof Error ? error.message : 'Unable to save replay.')
    }
  }, [client, config.scenario.name])

  const handleShareConfig = useCallback(async () => {
    setActionNotice(null)
    try {
      const url = await createScenarioShareUrl(config)
      setShareUrl(url)
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url).then(
          () => setActionNotice('Copied share link to clipboard.'),
          () => setActionNotice('Share link ready below.'),
        )
      } else {
        setActionNotice('Share link ready below.')
      }
    } catch (error) {
      setActionNotice(error instanceof Error ? error.message : 'Unable to create share link.')
    }
  }, [config])

  const shownTab: DockTab =
    summary.ended && state.runId !== null && dismissedResultsRunId !== state.runId
      ? 'results'
      : activeTab

  useEffect(() => {
    if (!client) return
    let cancelled = false
    client
      .start(config, { speed: initialSpeed, autoResume })
      .then(() => {
        if (!cancelled) setControlError(null)
      })
      .catch((error: unknown) => {
        if (cancelled) return
        if (error instanceof SimulationClientError && error.code === 'terminated') return
        setControlError(error instanceof Error ? error.message : 'Unable to start simulation worker.')
      })
    return () => {
      cancelled = true
    }
  }, [client, config, initialSpeed, autoResume])

  const handleRendererReady = useCallback((renderer: ArenaRenderer | null) => {
    rendererRef.current = renderer
  }, [])

  const handleToggleLiveTools = useCallback(() => {
    if (liveToolsOpen) {
      setPickMode(false)
      setHoverPoint(null)
      setPickedPoint(null)
      setPlacementPreview(null)
    }
    setLiveToolsOpen(!liveToolsOpen)
  }, [liveToolsOpen])

  const handlePickWorldPoint = useCallback((point: WorldPoint) => {
    pickedNonceRef.current += 1
    setPickedPoint({ x: point.x, y: point.y, nonce: pickedNonceRef.current })
    setHoverPoint(null)
  }, [])

  const handleHoverWorldPoint = useCallback((point: WorldPoint | null) => {
    setHoverPoint(point)
  }, [])

  const handleCancelPick = useCallback(() => {
    setPickMode(false)
    setHoverPoint(null)
  }, [])

  const handleCameraChange = useCallback((nextCamera: CameraState) => {
    setCamera(nextCamera)
    setFollowSelected(nextCamera.followSelected)
  }, [])

  const handleSelectAgentFromCanvas = useCallback((agentId: AgentId | null) => {
    setSelectedAgentId(agentId)
    if (agentId === null) {
      setFollowSelected(false)
      return
    }
    if (!summary.ended) {
      setActiveTab('inspector')
    }
  }, [summary.ended])

  const handleSelectAgentFromPanel = useCallback((agentId: AgentId) => {
    setSelectedAgentId(agentId)
  }, [])

  const selectDockTab = useCallback((tab: DockTab) => {
    if (state.runId !== null) setDismissedResultsRunId(state.runId)
    setActiveTab(tab)
  }, [state.runId])

  const handleTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const idx = DOCK_TABS.findIndex((tab) => tab.id === shownTab)
    if (idx < 0) return
    if (event.key === 'ArrowRight') {
      event.preventDefault()
      const next = DOCK_TABS[(idx + 1) % DOCK_TABS.length]!
      selectDockTab(next.id)
      document.getElementById(`arena-tab-${next.id}`)?.focus()
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      const prev = DOCK_TABS[(idx - 1 + DOCK_TABS.length) % DOCK_TABS.length]!
      selectDockTab(prev.id)
      document.getElementById(`arena-tab-${prev.id}`)?.focus()
    }
  }

  const runAction = useCallback(async (action: () => Promise<void>, fallbackMessage: string) => {
    setBusy(true)
    setControlError(null)
    try {
      await action()
    } catch (error) {
      if (error instanceof SimulationClientError && error.code === 'terminated') return
      setControlError(error instanceof Error ? error.message : fallbackMessage)
    } finally {
      setBusy(false)
    }
  }, [])

  const handlePause = useCallback(() => {
    if (!client) return
    void runAction(() => client.pause(), 'Unable to pause simulation.')
  }, [client, runAction])

  const handleResume = useCallback(() => {
    if (!client) return
    void runAction(() => client.resume(), 'Unable to resume simulation.')
  }, [client, runAction])

  const handleStep = useCallback(() => {
    if (!client) return
    void runAction(async () => {
      await client.step()
    }, 'Unable to advance simulation tick.')
  }, [client, runAction])

  const handleStop = useCallback(() => {
    if (!client) return
    void runAction(async () => {
      const wasPaused = client.getState().paused
      await client.dispatch({ type: 'stop' })
      if (wasPaused && client.getState().status !== 'ended') {
        await client.step()
      }
    }, 'Unable to stop simulation.')
  }, [client, runAction])

  const handleSpeedChange = useCallback((speed: SpeedMultiplier) => {
    if (!client) return
    void runAction(() => client.setSpeed(speed), 'Unable to change simulation speed.')
  }, [client, runAction])

  const performRestart = useCallback(() => {
    if (!client) return
    setConfirmIntent(null)
    setSelectedAgentId(null)
    setFollowSelected(false)
    setActiveTab('ranking')
    setDismissedResultsRunId(null)
    void runAction(async () => {
      await client.reset()
    }, 'Unable to restart simulation.')
  }, [client, runAction])

  const handleRequestRestart = useCallback(() => {
    if (availability.hasActiveProgress) {
      setConfirmIntent('restart')
      return
    }
    performRestart()
  }, [availability.hasActiveProgress, performRestart])

  const handleRequestExit = useCallback(() => {
    if (availability.hasActiveProgress) {
      setConfirmIntent('exit')
      return
    }
    onExit()
  }, [availability.hasActiveProgress, onExit])

  const handleConfirmDialog = useCallback(() => {
    if (confirmIntent === 'restart') {
      performRestart()
    } else if (confirmIntent === 'exit') {
      setConfirmIntent(null)
      onExit()
    }
  }, [confirmIntent, performRestart, onExit])

  const handleTogglePlaybackShortcut = useCallback(() => {
    if (availability.canPause) handlePause()
    else if (availability.canResume) handleResume()
  }, [availability.canPause, availability.canResume, handlePause, handleResume])

  const handleCenterSelected = useCallback(() => {
    if (!selectedAgentId) return
    rendererRef.current?.centerOnAgent(selectedAgentId)
  }, [selectedAgentId])

  const nonLagErrors = useMemo(
    () => state.errors.filter((error) => error.source !== 'lag'),
    [state.errors],
  )
  const latestNonLagError = nonLagErrors.at(-1) ?? null

  return (
    <div className="mx-auto flex min-h-screen max-w-[1480px] flex-col gap-4 px-4 py-4 sm:px-6 sm:py-5">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-300 pb-3">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="text-lg font-bold tracking-tight text-stone-900">Traitverse</span>
          <h1 className="truncate font-serif text-2xl tracking-tight text-stone-900">
            {config.scenario.name}
          </h1>
          <span className="rounded-full border border-stone-300 bg-white px-2.5 py-0.5 text-[11px] font-medium text-stone-600">
            {templateSetLabel}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="rounded-md border border-stone-200 bg-white px-2.5 py-1 font-mono text-[11px] text-stone-600 tabular-nums">
            Seed {config.seed}
          </span>
          <span
            className="max-w-44 truncate rounded-md border border-stone-200 bg-white px-2.5 py-1 font-mono text-[11px] text-stone-600"
            title={state.runId ?? 'Pending worker start'}
          >
            {state.runId ?? 'Starting…'}
          </span>
          <button
            type="button"
            disabled={state.runId === null}
            onClick={() => void handleSaveReplay()}
            className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 font-medium text-stone-800 hover:bg-stone-50 disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
          >
            Save Replay
          </button>
          <button
            type="button"
            onClick={() => void handleShareConfig()}
            className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 font-medium text-stone-800 hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
          >
            Share
          </button>
          <button
            type="button"
            onClick={handleRequestExit}
            className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 font-medium text-stone-800 hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
          >
            Setup
          </button>
        </div>
      </header>

      <PlaybackBar
        status={state.status}
        isIncompleteRun={summary.isIncomplete}
        tick={state.tick}
        tickLimit={config.scenario.tickLimit}
        paused={state.paused}
        speed={state.speed}
        lag={state.lag}
        availability={availability}
        busy={busy}
        onPause={handlePause}
        onResume={handleResume}
        onStep={handleStep}
        onStop={handleStop}
        onRequestRestart={handleRequestRestart}
        onSpeedChange={handleSpeedChange}
      />

      {(actionNotice || shareUrl) && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-200 bg-teal-50 px-4 py-2 text-xs text-teal-950">
          <div className="min-w-0 flex-1">
            {actionNotice && <p className="font-medium">{actionNotice}</p>}
            {shareUrl && (
              <input
                type="text"
                readOnly
                aria-label="Shareable scenario link"
                value={shareUrl}
                onFocus={(event) => event.currentTarget.select()}
                className="mt-1 w-full rounded border border-teal-300 bg-white px-2 py-1 font-mono text-[11px] text-stone-900"
              />
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              setActionNotice(null)
              setShareUrl(null)
            }}
            className="rounded-md border border-teal-300 bg-white px-2.5 py-1 text-xs font-medium text-teal-900 hover:bg-teal-100"
          >
            Dismiss
          </button>
        </div>
      )}

      {(controlError || latestNonLagError) && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-300 bg-rose-50 px-4 py-2.5 text-sm text-rose-900"
        >
          <span>{controlError ?? latestNonLagError?.message}</span>
          {controlError && (
            <button
              type="button"
              onClick={() => setControlError(null)}
              className="rounded-md border border-rose-300 bg-white px-2.5 py-1 text-xs font-medium text-rose-900 hover:bg-rose-100"
            >
              Dismiss
            </button>
          )}
        </div>
      )}

      {summary.ended && (
        <div
          role="status"
          className={`flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-sm ${
            summary.isIncomplete
              ? 'border-amber-300 bg-amber-50 text-amber-950'
              : 'border-emerald-300 bg-emerald-50 text-emerald-950'
          }`}
        >
          <p className="font-medium">
            {summary.isIncomplete ? 'Incomplete run: ' : 'Run completed: '}
            {summary.finishedCount}/{summary.totalAgents} finished
            {summary.dnfCount > 0 ? `, ${summary.dnfCount} DNF` : ''}
            {summary.terminalTick !== null ? ` at tick ${summary.terminalTick} (${summary.terminalTime ?? ''})` : ''}
            {summary.endReason ? ` (${summary.endReason})` : ''}.
          </p>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => selectDockTab('results')}
              className="rounded-md border border-current/25 bg-white/80 px-2.5 py-1 text-xs font-semibold hover:bg-white"
            >
              View Results
            </button>
            <button
              type="button"
              onClick={handleRequestRestart}
              className="rounded-md border border-stone-800 bg-stone-800 px-2.5 py-1 text-xs font-semibold text-white hover:bg-stone-900"
            >
              Run Again
            </button>
          </div>
        </div>
      )}

      <div className="grid flex-1 grid-cols-1 gap-4 xl:grid-cols-[minmax(0,1fr)_390px]">
        <section
          aria-label="Obstacle course arena"
          className="flex min-h-[420px] flex-col overflow-hidden rounded-2xl border border-stone-300 bg-white shadow-xs"
        >
          <CameraToolbar
            camera={camera}
            stats={renderStats}
            hasSelectedAgent={selectedAgentId !== null}
            followSelected={followSelected}
            showLabels={showLabels}
            showBubbles={showBubbles}
            showTrails={showTrails}
            showGrid={showGrid}
            viewMode={viewMode}
            settingsOpen={settingsOpen}
            liveToolsOpen={liveToolsOpen}
            onViewModeChange={setViewMode}
            onToggleSettings={() => setSettingsOpen((prev) => !prev)}
            onToggleLiveTools={handleToggleLiveTools}
            onFit={() => rendererRef.current?.fitToWorld()}
            onZoomIn={() => rendererRef.current?.zoomBy(1.2)}
            onZoomOut={() => rendererRef.current?.zoomBy(1 / 1.2)}
            onToggleFollow={() => setFollowSelected((prev) => !prev)}
            onCenterSelected={handleCenterSelected}
            onToggleLabels={() => setSetting('showLabels', !showLabels)}
            onToggleBubbles={() => setShowBubbles((prev) => !prev)}
            onToggleTrails={() => setSetting('showTrails', !showTrails)}
            onToggleGrid={() => setSetting('showGrid', !showGrid)}
          />

          {settingsOpen && (
            <div id="arena-settings-panel" className="border-b border-stone-200 bg-white p-3">
              <SettingsPanel compact />
            </div>
          )}

          {viewMode === 'knowledge' && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-indigo-200 bg-indigo-50 px-3 py-2 text-[11px] text-indigo-950">
              <p>
                <span className="font-semibold">Agent knowledge view.</span>{' '}
                {selectedAgent
                  ? `Only ${selectedAgent.name} and the objects, agents, and reports recorded in their observations are shown.`
                  : 'Select an agent in Ranking or the inspector to reveal only what their recorded observations show.'}
              </p>
              <button
                type="button"
                onClick={() => setViewMode('spectator')}
                className="rounded-md border border-indigo-300 bg-white px-2 py-1 font-medium text-indigo-900 hover:bg-indigo-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-indigo-700"
              >
                Show spectator view
              </button>
            </div>
          )}

          <div className="flex flex-1 flex-col min-h-[360px] lg:min-h-[460px]">
            <ArenaCanvas
              client={client}
              metadata={metadata}
              paused={state.paused}
              speed={state.speed}
              selectedAgentId={selectedAgentId}
              followSelected={followSelected}
              showLabels={showLabels}
              showBubbles={showBubbles}
              dialogueBubbles={dialogueBubbles}
              showTrails={showTrails}
              showGrid={showGrid}
              viewMode={viewMode}
              highContrastLabels={highContrastLabels}
              reducedMotion={reducedMotion}
              pickMode={pickMode}
              placementPreview={placementPreview}
              onSelectAgent={handleSelectAgentFromCanvas}
              onPickWorldPoint={handlePickWorldPoint}
              onHoverWorldPoint={handleHoverWorldPoint}
              onCancelPick={handleCancelPick}
              onCameraChange={handleCameraChange}
              onStatsChange={setRenderStats}
              onRendererReady={handleRendererReady}
              onTogglePlaybackShortcut={handleTogglePlaybackShortcut}
            />
          </div>

          {liveToolsOpen && (
            <LiveWorldTools
              client={client}
              config={config}
              state={state}
              pickMode={pickMode}
              hoverPoint={hoverPoint}
              pickedPoint={pickedPoint}
              onPickModeChange={setPickMode}
              onPreviewChange={setPlacementPreview}
            />
          )}

          <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-stone-200 bg-stone-50 px-3 py-2 text-[11px] text-stone-600">
            <ul className="flex flex-wrap items-center gap-x-3 gap-y-1" aria-label="Course legend">
              {LEGEND_ITEMS.map((item) => (
                <li key={item.label} className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className={`inline-block size-2.5 border ${item.swatch}`}
                  />
                  <span>{item.label}</span>
                </li>
              ))}
            </ul>
            <span className="text-[11px] text-stone-500">
              {pickMode
                ? 'Pick mode: click arena to position · Esc to cancel'
                : 'Drag to pan · Scroll to zoom · Click circle to inspect'}
            </span>
          </footer>
        </section>

        <aside
          aria-label="Simulation panels"
          className="flex min-h-[420px] flex-col overflow-hidden rounded-2xl border border-stone-300 bg-white shadow-xs"
        >
          <div
            role="tablist"
            aria-label="Arena data views"
            onKeyDown={handleTabKeyDown}
            className="grid grid-cols-5 border-b border-stone-200 bg-stone-50 p-1"
          >
            {DOCK_TABS.map((tab) => {
              const isSelected = shownTab === tab.id
              const badge =
                tab.id === 'results' && summary.ended
                  ? summary.isIncomplete
                    ? ' !'
                    : ' ✓'
                  : tab.id === 'messages' && telemetry && telemetry.dialogueHistory.length > 0
                    ? ` (${telemetry.dialogueHistory.length})`
                    : ''
              return (
                <button
                  key={tab.id}
                  id={`arena-tab-${tab.id}`}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  aria-controls={`arena-panel-${tab.id}`}
                  tabIndex={isSelected ? 0 : -1}
                  onClick={() => selectDockTab(tab.id)}
                  className={`rounded-lg px-2 py-2 text-xs font-semibold transition focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 ${
                    isSelected
                      ? 'bg-white text-stone-900 shadow-xs'
                      : 'text-stone-600 hover:text-stone-900'
                  }`}
                >
                  {tab.label}
                  {badge}
                </button>
              )
            })}
          </div>

          <div
            id={`arena-panel-${shownTab}`}
            role="tabpanel"
            aria-labelledby={`arena-tab-${shownTab}`}
            className="flex-1 overflow-y-auto p-4"
          >
            {shownTab === 'ranking' && (
              <RankingPanel
                summary={summary}
                selectedAgentId={selectedAgentId}
                onSelectAgent={handleSelectAgentFromPanel}
              />
            )}

            {shownTab === 'inspector' && (
              <AgentInspector
                agent={selectedAgent}
                config={config}
                actionNames={indexes.actionNames}
                learningSnapshot={selectedLearning}
                planningDecision={selectedPlanning}
                viewMode={viewMode}
                onClearSelection={() => {
                  setSelectedAgentId(null)
                  setFollowSelected(false)
                }}
                onCenterOnAgent={handleCenterSelected}
              />
            )}

            {shownTab === 'messages' && (
              <SocialFeedPanel
                telemetry={telemetry}
                config={config}
                onSelectAgent={(agentId) => {
                  setSelectedAgentId(agentId)
                  setActiveTab('inspector')
                  if (state.runId !== null) setDismissedResultsRunId(state.runId)
                }}
              />
            )}

            {shownTab === 'events' && (
              <EventFeedPanel
                items={feedItems}
                filters={eventFilters}
                truncated={state.eventHistoryTruncated}
                droppedEventCount={state.droppedEventCount}
                outOfOrderDropped={state.outOfOrderEventsDropped}
                onChangeFilters={setEventFilters}
                onSelectAgent={(agentId) => {
                  setSelectedAgentId(agentId)
                  setActiveTab('inspector')
                  if (state.runId !== null) setDismissedResultsRunId(state.runId)
                }}
              />
            )}

            {shownTab === 'results' && (
              <ResultsPanel
                summary={summary}
                runId={state.runId}
                seed={config.seed}
                currentTick={state.tick}
                currentTime={formatSimTime(state.tick)}
                tickLimit={config.scenario.tickLimit}
                selectedAgentId={selectedAgentId}
                onSelectAgent={handleSelectAgentFromPanel}
                onRequestRestart={handleRequestRestart}
                onRequestExit={handleRequestExit}
              />
            )}
          </div>
        </aside>
      </div>

      <ConfirmRestartDialog
        open={confirmIntent !== null}
        intent={confirmIntent ?? 'restart'}
        runId={state.runId}
        tick={state.tick}
        finishedCount={summary.finishedCount}
        activeCount={summary.activeCount}
        onCancel={() => setConfirmIntent(null)}
        onConfirm={handleConfirmDialog}
      />
    </div>
  )
}
