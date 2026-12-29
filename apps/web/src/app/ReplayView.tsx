import { curatedConfig } from './launch'
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { CURATED_SCENARIOS } from '@traitverse/content/catalog/index'
import { Run } from '@traitverse/core/simulation/run'
import { committedReplay } from '@traitverse/core/simulation/replay'
import { parseConfiguration } from '@traitverse/schema/index'
import type { Configuration } from '@traitverse/schema/index'
import {
  ReplayLibraryPanel,
  ReplayPlayerPanel,
  createReplayPlayer,
  deleteReplayFromLibrary,
  exportReplayFromLibrary,
  importReplayIntoLibrary,
  listReplayLibrary,
  loadReplayEntry,
  renameReplayInLibrary,
  saveReplayToLibrary,
} from '../replays/index'
import type { ReplayLibraryItem, ReplayPlayer } from '../replays/index'
import { getStorage } from '../storage/index'

export interface ReplayViewProps {
  readonly onLaunchScenario?: ((payload: {
    readonly config: Configuration
    readonly templateSetLabel: string
    readonly autoResume: boolean
  }) => void) | undefined
}

const NOOP_SUBSCRIBE = () => () => {}

function SnapshotPreview({ player }: { readonly player: ReplayPlayer }) {
  const state = useSyncExternalStore(player.subscribe, player.getState, player.getState)
  const snapshot = state.snapshot
  const config = state.config
  if (!snapshot) return null
  const width = config?.scenario.width ?? 120
  const height = config?.scenario.height ?? 72
  return (
    <div className="rounded-xl border border-stone-300 bg-white p-3">
      <div className="mb-2 flex items-center justify-between text-[11px] text-stone-600">
        <span className="font-semibold text-stone-800">Recorded frame preview</span>
        <span className="font-mono tabular-nums">t={snapshot.tick} · {snapshot.status}</span>
      </div>
      {config && (
        <div className="mb-2 text-xs text-stone-700">
          <p>{config.runtime?.extensions?.modeId ?? config.scenario.name} · {config.runtime?.ruleset?.primaryMode ?? 'completionOrder'}
            {' · '}{config.runtime?.policy
              ? `Q-policy ${config.runtime.policy.version} · ${config.runtime.policy.artifactChecksum} · baseline ${config.runtime.policy.baseline}`
              : 'Heuristic utility 1.0.0'}</p>
          {config.runtime?.generation && <p>Confirmed {config.runtime.generation.task} · {config.runtime.generation.source} · {config.runtime.generation.providerId} · {config.runtime.generation.outputFingerprint}</p>}
          {config.runtime?.procedural && <p>Procedural · {config.runtime.procedural.template} · {config.runtime.procedural.fingerprint}</p>}
        </div>
      )}
      <svg
        viewBox={`0 0 ${width} ${height}`}
        aria-label="Replay arena frame preview"
        className="h-56 w-full rounded-lg border border-stone-200 bg-[#eaf1ea]"
      >
        {snapshot.objects.map((obj) => (
          <rect
            key={obj.id}
            x={obj.position.x}
            y={obj.position.y}
            width={obj.width}
            height={obj.height}
            fill={
              obj.kind === 'wall'
                ? '#334155'
                : obj.kind === 'goal'
                  ? '#86efac'
                  : obj.kind === 'gate'
                    ? (obj.active ? '#d97706' : '#bbf7d0')
                    : obj.kind === 'switch'
                      ? (obj.active ? '#16a34a' : '#7c3aed')
                      : obj.kind === 'resource'
                        ? '#0d9488'
                        : obj.kind === 'puzzle'
                          ? '#818cf8'
                          : obj.kind === 'rest'
                            ? '#38bdf8'
                            : '#99f6e4'
            }
            opacity={obj.active || obj.kind === 'gate' || obj.kind === 'switch' ? 0.85 : 0.25}
          />
        ))}
        {snapshot.agents.map((agent) => {
          const char = config?.characters.find((c) => `agent:${c.id}` === agent.id)
          return (
            <g key={agent.id}>
              <circle
                cx={agent.position.x}
                cy={agent.position.y}
                r={Math.max(1.4, agent.radius)}
                fill={char?.color ?? '#0f766e'}
                stroke="#0f172a"
                strokeWidth="0.3"
              />
            </g>
          )
        })}
      </svg>
    </div>
  )
}

export function ReplayView({ onLaunchScenario }: ReplayViewProps) {
  const [items, setItems] = useState<readonly ReplayLibraryItem[]>([])
  const [active, setActive] = useState<{ id: string; player: ReplayPlayer } | null>(null)
  const player = active?.player
  const requests = useRef({ open: 0, list: 0, openingId: null as string | null, mounted: true })
  const [skipped, setSkipped] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const playerState = useSyncExternalStore(
    player ? player.subscribe : NOOP_SUBSCRIBE,
    player ? player.getState : () => null,
    () => null,
  )

  const receiveList = useCallback((request: number, listed: Awaited<ReturnType<typeof listReplayLibrary>>) => {
    if (request !== requests.current.list) return
    if (listed.ok) {
      setItems(listed.value)
      setSkipped(listed.skipped?.length ?? 0)
      setError(null)
    } else {
      setError(listed.error.message)
    }
    setLoading(false)
  }, [])

  const refresh = async () => {
    const request = ++requests.current.list
    setLoading(true)
    receiveList(request, await listReplayLibrary(getStorage()))
  }

  useEffect(() => {
    const pending = requests.current
    pending.mounted = true
    const request = ++pending.list
    void listReplayLibrary(getStorage()).then(listed => receiveList(request, listed))
    return () => {
      pending.mounted = false
      pending.list++
      pending.open++
      pending.openingId = null
    }
  }, [receiveList])

  useEffect(() => {
    return () => {
      player?.dispose()
    }
  }, [player])

  const handleOpen = async (id: string) => {
    setError(null)
    setNotice(null)
    const request = ++requests.current.open
    requests.current.openingId = id
    const loaded = await loadReplayEntry(getStorage(), id)
    if (request !== requests.current.open) return
    requests.current.openingId = null
    if (!loaded.ok) {
      setError(loaded.error.message)
      return
    }
    setActive({ id, player: createReplayPlayer(loaded.value.raw) })
    if (loaded.warning) setNotice(loaded.warning)
  }

  const handleRename = async (id: string, nextName: string) => {
    const res = await renameReplayInLibrary(getStorage(), id, nextName)
    if (!requests.current.mounted) return
    if (!res.ok) setError(res.error.message)
    else void refresh()
  }

  const handleDelete = async (id: string) => {
    const res = await deleteReplayFromLibrary(getStorage(), id)
    if (!requests.current.mounted) return
    if (!res.ok) {
      setError(res.error.message)
      return
    }
    if (requests.current.openingId === id) {
      requests.current.open++
      requests.current.openingId = null
    }
    setActive(current => current?.id === id ? null : current)
    setNotice(null)
    void refresh()
  }

  const handleExport = async (id: string) => {
    const res = await exportReplayFromLibrary(getStorage(), id)
    if (!requests.current.mounted) return
    if (!res.ok) {
      setError(res.error.message)
      return
    }
    const blob = new Blob([res.value], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${id}.traitverse-replay.json`
    a.click()
    setTimeout(() => {
      URL.revokeObjectURL(url)
    }, 1000)
    setNotice(res.warning ? `Exported replay "${id}". ${res.warning}` : `Exported replay "${id}".`)
  }

  const handleImportText = async (jsonText: string) => {
    setError(null)
    setNotice(null)
    const res = await importReplayIntoLibrary(getStorage(), jsonText)
    if (!requests.current.mounted) return false
    if (!res.ok) {
      setError(res.error.message)
      return false
    }
    setNotice(res.warning ? `Imported replay "${res.value.name}". ${res.warning}` : `Imported replay "${res.value.name}".`)
    await refresh()
    if (!requests.current.mounted) return true
    await handleOpen(res.value.id)
    return true
  }

  const handleRecordSample = async () => {
    setError(null)
    setNotice(null)
    try {
      const sampleScenario = CURATED_SCENARIOS.find((s) => s.id === 'coop-gate') ?? CURATED_SCENARIOS[0]!
      const run = new Run(parseConfiguration(curatedConfig(sampleScenario)), `run:sample-${Date.now().toString(36)}`)
      for (let i = 0; i < 180 && !run.ended; i++) {
        run.step()
        run.drain()
      }
      const replay = committedReplay(run)
      const saved = await saveReplayToLibrary(getStorage(), replay, {
        name: `${sampleScenario.name} sample (t=${replay.throughTick})`,
      })
      if (!requests.current.mounted) return
      if (!saved.ok) {
        setError(saved.error.message)
        return
      }
      setNotice(`Recorded deterministic sample replay "${saved.value.name}".`)
      await refresh()
      if (!requests.current.mounted) return
      await handleOpen(saved.value.id)
    } catch (err) {
      if (requests.current.mounted) {
        setError(err instanceof Error ? err.message : 'Unable to record sample replay.')
      }
    }
  }

  return (
    <main className="mx-auto flex max-w-6xl flex-col gap-5 px-6 py-8">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-stone-300 pb-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-teal-800">Replay library & viewer</p>
          <h1 className="mt-1 font-serif text-4xl tracking-tight text-stone-900">Replays</h1>
          <p className="mt-1 text-sm text-stone-600">
            Save runs from the arena, import/export JSON replays, verify checkpoint checksums, and scrub tick-by-tick.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void handleRecordSample()}
          className="rounded-xl border border-teal-800 bg-teal-800 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-900"
        >
          Generate Cooperative Gate Sample Replay
        </button>
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,380px)_minmax(0,1fr)]">
        <ReplayLibraryPanel
          items={items}
          selectedId={active?.id}
          loading={loading}
          error={error}
          notice={[
            skipped ? `${skipped} unreadable replay record(s) skipped.` : null,
            notice,
          ].filter(Boolean).join(' ') || null}
          onOpen={(id) => void handleOpen(id)}
          onRename={(id, next) => void handleRename(id, next)}
          onDelete={(id) => void handleDelete(id)}
          onExport={(id) => void handleExport(id)}
          onImportText={handleImportText}
        />

        <div className="flex flex-col gap-4">
          {player ? (
            <>
              <SnapshotPreview player={player} />
              <ReplayPlayerPanel
                player={player}
                onClose={() => {
                  requests.current.open++
                  setActive(null)
                }}
              />
              {onLaunchScenario && playerState?.config && (
                <button
                  type="button"
                  onClick={() => {
                    if (!playerState.config) return
                    onLaunchScenario({
                      config: playerState.config,
                      templateSetLabel: `Fresh run from ${playerState.config.scenario.name}`,
                      autoResume: true,
                    })
                  }}
                  className="self-start rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs font-medium text-stone-800 hover:bg-stone-50"
                >
                  Launch fresh run from replay config
                </button>
              )}
            </>
          ) : (
            <div className="rounded-2xl border border-dashed border-stone-300 bg-white p-10 text-center text-sm text-stone-600">
              <p className="font-semibold text-stone-800">Select a replay to inspect</p>
              <p className="mt-1 text-xs text-stone-500">
                Save a run from the arena header, import a JSON replay, or generate a cooperative sample replay on the left.
              </p>
            </div>
          )}
        </div>
      </div>
    </main>
  )
}
