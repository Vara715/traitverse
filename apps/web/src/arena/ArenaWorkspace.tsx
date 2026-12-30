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
import type { PresentationLayoutId } from '@traitverse/renderer/capture/index'
import type { AgentId, Configuration } from '@traitverse/schema/index'
import { buildRendererMetadata, formatSimTime } from '../app/courseCatalog'
import {
  CapturePanel,
  ReplayCaptureControls,
  deriveActionOverlay,
  deriveStatusLabel,
  useCanvasCapture,
} from '../capture/index'
import type { CaptureFrameSource, CaptureFrameSourceSnapshot } from '../capture/index'
import {
  createReplayPlayer,
  importReplayIntoLibrary,
  listReplayLibrary,
  loadReplayEntry,
  saveReplayToLibrary,
} from '../replays/index'
import type { ReplayLibraryItem, ReplayPlayer } from '../replays/index'
import { RunAwards } from '../progression/RunAwards'
import { ArenaStrip } from './ArenaStrip'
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
  computePlaybackAvailability,
  deriveEventFeedFromLists,
  deriveRunSummaryFromParts,
  deriveSelectedAgentFromParts,
  stripAgentPrefix,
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
const getEmptyClientState = (): SimulationClientState => EMPTY_CLIENT_STATE
const getNull = () => null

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

const EMPTY_DIALOGUE_BUBBLES: readonly DialogueBubble[] = []
const EMPTY_CAPTURE_SNAPSHOT: CaptureFrameSourceSnapshot = {
  snapshot: null,
  paused: true,
  speed: 1,
  tick: 0,
  throughTick: null,
}

const DISABLED_CAPTURE_SOURCE: CaptureFrameSource = {
  sourceKind: 'live',
  subscribe: NOOP_SUBSCRIBE,
  getSnapshot: () => EMPTY_CAPTURE_SNAPSHOT,
}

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
  readonly onRematchWithSeed?: ((seed: number) => void) | undefined
  readonly onExit: () => void
}

export function ArenaWorkspace({
  config,
  templateSetLabel,
  initialSpeed = 1,
  autoResume = true,
  onRematchWithSeed,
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
    client ? client.getState : getEmptyClientState,
    getEmptyClientState,
  )
  const latestTelemetry: SimulationTelemetry | null = useSyncExternalStore(
    handle ? handle.subscribeTelemetry : NOOP_SUBSCRIBE,
    handle ? handle.getTelemetry : getNull,
    getNull,
  )
  // Telemetry and simulation frames arrive on independent ports.
  const telemetry = latestTelemetry && latestTelemetry.runId === state.runId ? latestTelemetry : null
  const rendererRef = useRef<ArenaRenderer | null>(null)
  const mountedRef = useRef(true)
  const replayRequestIdRef = useRef(0)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  const [showBubbles, setShowBubbles] = useState(true)
  const [showFov, setShowFov] = useState(false)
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
  const lastCameraRef = useRef<CameraState | null>(null)
  const lastFollowSelectedRef = useRef(false)
  const lastRenderStatsRef = useRef<RenderStats | null>(null)
  const showLabels = useUiSettings((store) => store.showLabels)
  const showTrails = useUiSettings((store) => store.showTrails)
  const showGrid = useUiSettings((store) => store.showGrid)
  const highContrastLabels = useUiSettings((store) => store.highContrastLabels)
  const setSetting = useUiSettings((store) => store.setSetting)
  const reducedMotion = useEffectiveReducedMotion()
  const [viewMode, setViewMode] = useState<ArenaViewMode>('spectator')
  const [layoutId, setLayoutId] = useState<PresentationLayoutId>('standard')
  const [autoFrameNonce, setAutoFrameNonce] = useState(0)
  const [pauseAutoFrameNonce, setPauseAutoFrameNonce] = useState(0)
  const [captureOpen, setCaptureOpen] = useState(false)
  const [captureSourceKind, setCaptureSourceKind] = useState<'live' | 'replay'>('live')
  const [replayItems, setReplayItems] = useState<readonly ReplayLibraryItem[]>([])
  const [replaySelectedId, setReplaySelectedId] = useState<string | null>(null)
  const [replayPlayer, setReplayPlayer] = useState<ReplayPlayer | null>(null)
  const [replayLoading, setReplayLoading] = useState(false)
  const [replayError, setReplayError] = useState<string | null>(null)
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
  const replayState = useSyncExternalStore(
    replayPlayer ? replayPlayer.subscribe : NOOP_SUBSCRIBE,
    replayPlayer ? replayPlayer.getState : getNull,
    getNull,
  )
  const isReplayPresentation = captureSourceKind === 'replay'
  const isShowingReplay = isReplayPresentation && replayPlayer !== null
  const replayConfig = isShowingReplay ? (replayState?.config ?? null) : null
  const activeMetadata = useMemo(
    () => (replayConfig ? buildRendererMetadata(replayConfig) : metadata),
    [replayConfig, metadata],
  )
  const activeIndexes = useMemo(
    () => (replayConfig ? buildConfigIndexes(replayConfig) : indexes),
    [replayConfig, indexes],
  )
  const activeSnapshot = isShowingReplay ? (replayState?.snapshot ?? null) : (isReplayPresentation ? null : state.snapshot)
  const canvasSnapshot = isShowingReplay ? (replayState?.snapshot ?? null) : state.snapshot
  const canvasTick = isShowingReplay ? (replayState?.tick ?? 0) : state.tick
  const canvasThroughTick = isShowingReplay ? (replayState?.throughTick ?? null) : config.scenario.tickLimit
  const canvasPaused = isShowingReplay ? !(replayState?.playing ?? false) : state.paused
  const canvasSpeed = isShowingReplay ? (replayState?.speed ?? 1) : state.speed

  const captureSource: CaptureFrameSource = useMemo(() => {
    if (isReplayPresentation && replayPlayer) {
      return {
        sourceKind: 'replay',
        subscribe: replayPlayer.subscribe,
        getSnapshot: () => {
          const rs = replayPlayer.getState()
          return {
            snapshot: rs.snapshot,
            paused: !rs.playing,
            speed: rs.speed,
            tick: rs.tick,
            throughTick: rs.throughTick,
          }
        },
      }
    }
    if (isReplayPresentation) {
      return {
        sourceKind: 'replay',
        subscribe: NOOP_SUBSCRIBE,
        getSnapshot: () => ({
          snapshot: null,
          paused: true,
          speed: 1,
          tick: 0,
          throughTick: null,
        }),
      }
    }
    return {
      sourceKind: 'live',
      subscribe: client ? client.subscribe : NOOP_SUBSCRIBE,
      getSnapshot: () => {
        const cs = client ? client.getState() : EMPTY_CLIENT_STATE
        return {
          snapshot: cs.snapshot,
          paused: cs.paused,
          speed: cs.speed,
          tick: cs.tick,
          throughTick: config.scenario.tickLimit,
        }
      },
    }
  }, [isReplayPresentation, replayPlayer, client, config.scenario.tickLimit])

  const summary = useMemo(
    () => deriveRunSummaryFromParts(state.runId, state.tick, state.snapshot, state.events, config),
    [state.runId, state.tick, state.snapshot, state.events, config],
  )
  const snapshotStatus = state.snapshot?.status ?? null
  const hasProgressTick = state.tick > 0
  const hasProgressEvents = state.events.length > 0
  const availability = useMemo(
    () => computePlaybackAvailability({
      runId: state.runId,
      disposed: state.disposed,
      status: state.status,
      snapshotStatus,
      paused: state.paused,
      hasProgressTick,
      hasProgressEvents,
    }),
    [state.runId, state.disposed, state.status, snapshotStatus, state.paused, hasProgressTick, hasProgressEvents],
  )
  const shownTab: DockTab =
    summary.ended && state.runId !== null && dismissedResultsRunId !== state.runId
      ? 'results'
      : activeTab
  const needsAgent = shownTab === 'inspector'
  const finalTelemetry = summary.ended && telemetry?.tick === summary.terminalTick ? telemetry : null
  const selectedAgent = useMemo(
    () => needsAgent
      ? deriveSelectedAgentFromParts(state.runId, state.tick, state.snapshot, state.events, config, selectedAgentId)
      : null,
    [state.runId, state.tick, state.snapshot, state.events, config, selectedAgentId, needsAgent],
  )
  const selectedAgentName = selectedAgentId
    ? (selectedAgent?.name ?? indexes.characters.get(stripAgentPrefix(selectedAgentId))?.name ?? stripAgentPrefix(selectedAgentId))
    : null
  const feedItems = useMemo(
    () => shownTab === 'events'
      ? deriveEventFeedFromLists(state.events, state.rejections, state.errors, config, eventFilters)
      : [],
    [state.events, state.rejections, state.errors, config, eventFilters, shownTab],
  )
  const dialogueBubbles: readonly DialogueBubble[] = useMemo(() => {
    if (!telemetry || telemetry.activeBubbles.length === 0) return EMPTY_DIALOGUE_BUBBLES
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
  const activeBubbles = isShowingReplay ? EMPTY_DIALOGUE_BUBBLES : dialogueBubbles
  const actionOverlay = useMemo(
    () => layoutId === 'standard' || (viewMode === 'knowledge' && !canvasSnapshot?.agents.some(agent => agent.id === selectedAgentId))
      ? null : deriveActionOverlay(canvasSnapshot, activeMetadata, selectedAgentId, activeIndexes.actionNames),
    [layoutId, canvasSnapshot, activeMetadata, selectedAgentId, activeIndexes.actionNames, viewMode],
  )
  const statusLabel = useMemo(
    () => deriveStatusLabel({
      sourceKind: isShowingReplay ? 'replay' : 'live',
      tick: canvasTick,
      throughTick: canvasThroughTick,
      paused: canvasPaused,
    }),
    [isShowingReplay, canvasTick, canvasThroughTick, canvasPaused],
  )
  const capture = useCanvasCapture({
    source: captureOpen ? captureSource : DISABLED_CAPTURE_SOURCE,
    metadata: activeMetadata,
    layoutId,
    selectedAgentId,
    actionNames: activeIndexes.actionNames,
    dialogueBubbles: activeBubbles,
    showLabels,
    showBubbles: showBubbles && !isShowingReplay,
    showTrails,
    showGrid,
    viewMode,
    highContrastLabels,
    reducedMotion,
  })
  const focusSummary = useMemo(() => {
    if (selectedAgentId) {
      const raw = selectedAgentId.startsWith('agent:') ? selectedAgentId.slice(6) : selectedAgentId
      const meta = activeMetadata.characters.find((entry) => entry.id === raw)
      return `Following ${meta?.name ?? raw}`
    }
    return layoutId === 'standard' ? 'Full course' : 'Auto-framing active cluster'
  }, [selectedAgentId, activeMetadata.characters, layoutId])

  useEffect(() => {
    return () => {
      replayPlayer?.dispose()
    }
  }, [replayPlayer])

  useEffect(() => {
    if (captureOpen) return
    if (captureSourceKind === 'replay') replayPlayer?.pause()
  }, [captureOpen, captureSourceKind, replayPlayer])

  const refreshReplayLibrary = useCallback(async () => {
    if (!mountedRef.current) return
    setReplayLoading(true)
    const listed = await listReplayLibrary(getStorage())
    if (!mountedRef.current) return
    if (listed.ok) {
      setReplayItems(listed.value)
      setReplayError(null)
    } else {
      setReplayError(listed.error.message)
    }
    setReplayLoading(false)
  }, [])

  const handleSelectReplayForCapture = useCallback(async (id: string) => {
    const requestId = ++replayRequestIdRef.current
    if (!mountedRef.current) return
    setReplayError(null)
    const loaded = await loadReplayEntry(getStorage(), id)
    if (!mountedRef.current || requestId !== replayRequestIdRef.current) return
    if (!loaded.ok) {
      setReplayError(loaded.error.message)
      return
    }
    const nextPlayer = createReplayPlayer(loaded.value.raw)
    if (!mountedRef.current || requestId !== replayRequestIdRef.current) {
      nextPlayer.dispose()
      return
    }
    setReplaySelectedId(id)
    setReplayPlayer(nextPlayer)
  }, [])

  const handleImportReplayForCapture = useCallback(async (jsonText: string) => {
    if (!mountedRef.current) return
    setReplayError(null)
    const imported = await importReplayIntoLibrary(getStorage(), jsonText)
    if (!mountedRef.current) return
    if (!imported.ok) {
      setReplayError(imported.error.message)
      return
    }
    await refreshReplayLibrary()
    if (!mountedRef.current) return
    await handleSelectReplayForCapture(imported.value.id)
  }, [refreshReplayLibrary, handleSelectReplayForCapture])

  const handleCaptureSourceChange = useCallback((nextSource: 'live' | 'replay') => {
    setCaptureSourceKind(nextSource)
    if (nextSource === 'replay') {
      void refreshReplayLibrary()
    } else {
      replayPlayer?.pause()
    }
  }, [refreshReplayLibrary, replayPlayer])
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
      if (!mountedRef.current) return
      if (saved.ok) {
        setActionNotice(`Saved replay "${saved.value.name}" to the Replay library.`)
        if (captureOpen || captureSourceKind === 'replay') {
          void refreshReplayLibrary()
        }
      } else {
        setActionNotice(`Could not save replay: ${saved.error.message}`)
      }
    } catch (error) {
      if (!mountedRef.current) return
      setActionNotice(error instanceof Error ? error.message : 'Unable to save replay.')
    }
  }, [client, config.scenario.name, captureOpen, captureSourceKind, refreshReplayLibrary])

  const handleShareConfig = useCallback(async () => {
    setActionNotice(null)
    try {
      const url = await createScenarioShareUrl(config)
      if (!mountedRef.current) return
      setShareUrl(url)
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url).then(
          () => { if (mountedRef.current) setActionNotice('Copied share link to clipboard.') },
          () => { if (mountedRef.current) setActionNotice('Share link ready below.') },
        )
      } else {
        setActionNotice('Share link ready below.')
      }
    } catch (error) {
      if (!mountedRef.current) return
      setActionNotice(error instanceof Error ? error.message : 'Unable to create share link.')
    }
  }, [config])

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

  const setFollowState = useCallback((next: boolean) => {
    lastFollowSelectedRef.current = next
    setFollowSelected(next)
  }, [])

  const handlePreviewChange = useCallback((next: PlacementPreview | null) => {
    setPlacementPreview((previous) => (samePlacementPreview(previous, next) ? previous : next))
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
    const previousCamera = lastCameraRef.current
    const zoomChanged = previousCamera === null ||
      Math.round(previousCamera.zoom * 100) !== Math.round(nextCamera.zoom * 100)
    if (zoomChanged) {
      lastCameraRef.current = nextCamera
      setCamera(nextCamera)
    }
    if (lastFollowSelectedRef.current !== nextCamera.followSelected) {
      lastFollowSelectedRef.current = nextCamera.followSelected
      setFollowSelected(nextCamera.followSelected)
    }
  }, [])

  const handleStatsChange = useCallback((nextStats: RenderStats) => {
    const previous = lastRenderStatsRef.current
    if (
      previous !== null &&
      previous.positionSource === nextStats.positionSource &&
      previous.backend === nextStats.backend
    ) {
      return
    }
    lastRenderStatsRef.current = nextStats
    setRenderStats(nextStats)
  }, [])

  const handleCancelConfirm = useCallback(() => {
    setConfirmIntent(null)
  }, [])

  const handleSelectAgentFromCanvas = useCallback((agentId: AgentId | null) => {
    setSelectedAgentId(agentId)
    if (agentId === null) {
      setFollowState(false)
      return
    }
    if (!summary.ended) {
      setActiveTab('inspector')
    }
  }, [summary.ended, setFollowState])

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
    let target: (typeof DOCK_TABS)[number] | undefined
    if (event.key === 'ArrowRight') {
      target = DOCK_TABS[(idx + 1) % DOCK_TABS.length]
    } else if (event.key === 'ArrowLeft') {
      target = DOCK_TABS[(idx - 1 + DOCK_TABS.length) % DOCK_TABS.length]
    } else if (event.key === 'Home') {
      target = DOCK_TABS[0]
    } else if (event.key === 'End') {
      target = DOCK_TABS[DOCK_TABS.length - 1]
    }
    if (!target) return
    event.preventDefault()
    selectDockTab(target.id)
    document.getElementById(`arena-tab-${target.id}`)?.focus()
  }

  const runAction = useCallback(async (action: () => Promise<void>, fallbackMessage: string) => {
    setBusy(true)
    setControlError(null)
    try {
      await action()
    } catch (error) {
      if (!mountedRef.current) return
      if (error instanceof SimulationClientError && error.code === 'terminated') return
      setControlError(error instanceof Error ? error.message : fallbackMessage)
    } finally {
      if (mountedRef.current) setBusy(false)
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
    setFollowState(false)
    setActiveTab('ranking')
    setDismissedResultsRunId(null)
    void runAction(async () => {
      await client.reset()
    }, 'Unable to restart simulation.')
  }, [client, runAction, setFollowState])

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
    setAutoFrameNonce((n) => n + 1)
    rendererRef.current?.centerOnAgent(selectedAgentId)
  }, [selectedAgentId])

  const handleLayoutChange = useCallback((nextLayout: PresentationLayoutId) => {
    setLayoutId(nextLayout)
    setAutoFrameNonce((n) => n + 1)
  }, [])

  const handleToggleCapture = useCallback(() => {
    setCaptureOpen((prev) => (prev && capture.isBusy ? prev : !prev))
  }, [capture.isBusy])

  const handleToggleSettings = useCallback(() => setSettingsOpen((prev) => !prev), [])

  const handleFitCamera = useCallback(() => {
    setPauseAutoFrameNonce((n) => n + 1)
    rendererRef.current?.fitToWorld()
  }, [])

  const handleZoomIn = useCallback(() => {
    setPauseAutoFrameNonce((n) => n + 1)
    rendererRef.current?.zoomBy(1.2)
  }, [])

  const handleZoomOut = useCallback(() => {
    setPauseAutoFrameNonce((n) => n + 1)
    rendererRef.current?.zoomBy(1 / 1.2)
  }, [])

  const handleToggleFollow = useCallback(() => {
    setFollowSelected((prev) => {
      const next = !prev
      lastFollowSelectedRef.current = next
      return next
    })
    setAutoFrameNonce((n) => n + 1)
  }, [])

  const handleToggleLabels = useCallback(() => setSetting('showLabels', !showLabels), [setSetting, showLabels])
  const handleToggleBubbles = useCallback(() => setShowBubbles((prev) => !prev), [])
  const handleToggleTrails = useCallback(() => setSetting('showTrails', !showTrails), [setSetting, showTrails])
  const handleToggleFov = useCallback(() => setShowFov((prev) => !prev), [])
  const handleToggleGrid = useCallback(() => setSetting('showGrid', !showGrid), [setSetting, showGrid])

  const handleClearSelectedAgent = useCallback(() => {
    setSelectedAgentId(null)
    setFollowState(false)
  }, [setFollowState])

  const handleInspectAgentFromFeed = useCallback((agentId: AgentId) => {
    setSelectedAgentId(agentId)
    setActiveTab('inspector')
    if (state.runId !== null) setDismissedResultsRunId(state.runId)
  }, [state.runId])

  const nonLagErrors = useMemo(
    () => state.errors.filter((error) => error.source !== 'lag'),
    [state.errors],
  )
  const latestNonLagError = nonLagErrors.at(-1) ?? null

  return (
    <div data-motion={reducedMotion ? 'reduced' : 'full'} className="game-arena mx-auto flex min-h-screen max-w-[1480px] flex-col gap-4 px-4 py-4 sm:px-6 sm:py-5">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-stone-300 pb-3">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1">
          <span className="text-lg font-bold tracking-tight text-stone-900">Traitverse</span>
          <h1 className="truncate font-serif text-2xl tracking-tight text-stone-900">
            {config.scenario.name}
          </h1>
          <span className="max-w-full break-words rounded-full border border-stone-300 bg-white px-2.5 py-0.5 text-[11px] font-medium text-stone-600">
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
              onClick={() => {
                selectDockTab('results')
                document.getElementById('arena-tab-results')?.focus()
              }}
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

      {summary.ended && state.runId && (
        <RunAwards key={state.runId} summary={summary} telemetry={finalTelemetry} />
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
            showFov={showFov}
            showGrid={showGrid}
            viewMode={viewMode}
            layoutId={layoutId}
            captureOpen={captureOpen}
            isRecording={capture.isRecording}
            settingsOpen={settingsOpen}
            liveToolsOpen={liveToolsOpen}
            onViewModeChange={setViewMode}
            onLayoutChange={handleLayoutChange}
            onToggleCapture={handleToggleCapture}
            onToggleSettings={handleToggleSettings}
            onToggleLiveTools={handleToggleLiveTools}
            onFit={handleFitCamera}
            onZoomIn={handleZoomIn}
            onZoomOut={handleZoomOut}
            onToggleFollow={handleToggleFollow}
            onCenterSelected={handleCenterSelected}
            onToggleLabels={handleToggleLabels}
            onToggleBubbles={handleToggleBubbles}
            onToggleTrails={handleToggleTrails}
            onToggleFov={handleToggleFov}
            onToggleGrid={handleToggleGrid}
          />

          {(captureOpen || capture.isBusy) && (
            <CapturePanel
              capture={capture}
              layoutId={layoutId}
              onLayoutChange={(nextLayout) => {
                setLayoutId(nextLayout)
                setAutoFrameNonce((n) => n + 1)
              }}
              sourceKind={captureSourceKind}
              onSourceKindChange={handleCaptureSourceChange}
              hasSnapshot={activeSnapshot !== null}
              focusSummary={focusSummary}
              replaySourceSlot={
                captureSourceKind === 'replay' ? (
                  <ReplayCaptureControls
                    items={replayItems}
                    selectedId={replaySelectedId}
                    player={replayPlayer}
                    loading={replayLoading}
                    error={replayError}
                    disabled={capture.isBusy}
                    onSelectReplay={(id) => void handleSelectReplayForCapture(id)}
                    onRefresh={() => void refreshReplayLibrary()}
                    onImportJsonText={(text) => void handleImportReplayForCapture(text)}
                  />
                ) : undefined
              }
              onClose={() => {
                if (!capture.isBusy) setCaptureOpen(false)
              }}
            />
          )}

          {settingsOpen && (
            <div id="arena-settings-panel" className="border-b border-stone-200 bg-white p-3">
              <SettingsPanel compact />
            </div>
          )}

          {viewMode === 'knowledge' && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-indigo-200 bg-indigo-50 px-3 py-2 text-[11px] text-indigo-950">
              <p>
                <span className="font-semibold">Agent knowledge view.</span>{' '}
                {selectedAgentName
                  ? `Only ${selectedAgentName} and recorded observations are shown. Teal rays mark sightings and violet rays mark reports.`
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

          {!isShowingReplay && layoutId === 'standard' && (
            <ArenaStrip config={config} telemetry={telemetry} selected={selectedAgentId}
              snapshot={state.snapshot} knowledge={viewMode === 'knowledge'} />
          )}

          <div className="flex flex-1 flex-col min-h-[360px] lg:min-h-[460px]">
            <ArenaCanvas
              client={client}
              useExternalSnapshot={isShowingReplay}
              externalSnapshot={isShowingReplay ? canvasSnapshot : null}
              externalPaused={canvasPaused}
              externalSpeed={canvasSpeed}
              metadata={activeMetadata}
              paused={canvasPaused}
              speed={canvasSpeed}
              selectedAgentId={selectedAgentId}
              followSelected={followSelected}
              showLabels={showLabels}
              showBubbles={showBubbles && !isShowingReplay}
              dialogueBubbles={activeBubbles}
              showTrails={showTrails}
              showFov={showFov}
              showGrid={showGrid}
              viewMode={viewMode}
              layoutId={layoutId}
              autoFrameNonce={autoFrameNonce}
              pauseAutoFrameNonce={pauseAutoFrameNonce}
              actionOverlay={actionOverlay}
              statusLabel={layoutId === 'standard' ? null : statusLabel}
              sourceKind={isShowingReplay ? 'replay' : 'live'}
              highContrastLabels={highContrastLabels}
              reducedMotion={reducedMotion}
              pickMode={pickMode && !isShowingReplay}
              placementPreview={isShowingReplay ? null : placementPreview}
              onSelectAgent={handleSelectAgentFromCanvas}
              onPickWorldPoint={handlePickWorldPoint}
              onHoverWorldPoint={handleHoverWorldPoint}
              onCancelPick={handleCancelPick}
              onCameraChange={handleCameraChange}
              onStatsChange={handleStatsChange}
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
              onPreviewChange={handlePreviewChange}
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
            tabIndex={0}
            aria-labelledby={`arena-tab-${shownTab}`}
            className="flex-1 overflow-y-auto p-4 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-teal-700"
          >
            {shownTab === 'ranking' && (
              <RankingPanel
                snapshot={state.snapshot}
                actionNames={indexes.actionNames}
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
                onClearSelection={handleClearSelectedAgent}
                onCenterOnAgent={handleCenterSelected}
              />
            )}

            {shownTab === 'messages' && (
              <SocialFeedPanel
                telemetry={telemetry}
                config={config}
                onSelectAgent={handleInspectAgentFromFeed}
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
                onSelectAgent={handleInspectAgentFromFeed}
              />
            )}

            {shownTab === 'results' && (
              <ResultsPanel
                snapshot={state.snapshot}
                config={config}
                telemetry={finalTelemetry}
                onSaveReplay={handleSaveReplay}
                summary={summary}
                runId={state.runId}
                seed={config.seed}
                currentTick={state.tick}
                currentTime={formatSimTime(state.tick)}
                tickLimit={config.scenario.tickLimit}
                selectedAgentId={selectedAgentId}
                onSelectAgent={handleSelectAgentFromPanel}
                onRequestRestart={handleRequestRestart}
                onRematchNewSeed={onRematchWithSeed ? () => onRematchWithSeed((config.seed + 1) >>> 0) : undefined}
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
        onCancel={handleCancelConfirm}
        onConfirm={handleConfirmDialog}
      />
    </div>
  )
}
