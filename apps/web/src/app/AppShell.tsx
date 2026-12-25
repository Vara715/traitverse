import { useCallback, useEffect, useState } from 'react'
import type { CuratedScenarioId } from '@traitverse/content/catalog/index'
import type { Configuration } from '@traitverse/schema/index'
import { App } from '../App'
import { ArenaWorkspace } from '../arena/ArenaWorkspace'
import { parseScenarioFragment } from '../sharing/index'
import { CuratedMapsPanel } from './CuratedMapsPanel'
import { EditorView } from './EditorView'
import { ExperimentsView } from './ExperimentsView'
import { ReplayView } from './ReplayView'
import { SharingView } from './SharingView'

type AppView = 'setup' | 'editor' | 'replays' | 'sharing' | 'experiments'

interface ActiveRun {
  readonly config: Configuration
  readonly templateSetLabel: string
  readonly autoResume: boolean
}

const NAV_ITEMS: readonly { readonly id: AppView; readonly label: string }[] = [
  { id: 'setup', label: 'Setup & Demo' },
  { id: 'editor', label: 'Editor' },
  { id: 'replays', label: 'Replays' },
  { id: 'sharing', label: 'Sharing' },
  { id: 'experiments', label: 'Experiments' },
] as const

export function AppShell() {
  const [view, setView] = useState<AppView>('setup')
  const [activeRun, setActiveRun] = useState<ActiveRun | null>(null)
  const [editorInitialConfig, setEditorInitialConfig] = useState<Configuration | null>(null)
  const [sharedInitialConfig, setSharedInitialConfig] = useState<Configuration | null>(null)
  const [experimentScenarioId, setExperimentScenarioId] = useState<CuratedScenarioId | null>(null)

  useEffect(() => {
    if (typeof window === 'undefined') return
    const hash = window.location.hash
    if (!hash || !hash.includes('scenario=')) return
    let cancelled = false
    void parseScenarioFragment(hash)
      .then((config) => {
        if (cancelled) return
        setSharedInitialConfig(config)
        setView('sharing')
      })
      .catch(() => {
        // Leave user on Setup view if the hash is unrelated or malformed.
      })
    return () => {
      cancelled = true
    }
  }, [])

  const handleLaunchScenario = useCallback((payload: ActiveRun) => {
    setActiveRun(payload)
  }, [])

  const handleEditScenario = useCallback((config: Configuration) => {
    setEditorInitialConfig(config)
    setActiveRun(null)
    setView('editor')
  }, [])

  const handleOpenExperiments = useCallback((scenarioId: CuratedScenarioId) => {
    setExperimentScenarioId(scenarioId)
    setActiveRun(null)
    setView('experiments')
  }, [])

  if (activeRun) {
    return (
      <ArenaWorkspace
        config={activeRun.config}
        templateSetLabel={activeRun.templateSetLabel}
        autoResume={activeRun.autoResume}
        onExit={() => setActiveRun(null)}
      />
    )
  }

  return (
    <div className="min-h-screen bg-[#f4f1ea] text-stone-900">
      <header className="sticky top-0 z-30 border-b border-stone-300 bg-white/95 backdrop-blur-xs">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-2 px-4 py-2.5 sm:px-6">
          <button
            type="button"
            onClick={() => setView('setup')}
            className="flex items-center gap-2 rounded-md px-1 py-0.5 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
          >
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-teal-700" aria-hidden="true" />
            <span className="font-serif text-lg font-bold tracking-tight text-stone-900">
              Traitverse
            </span>
          </button>

          <nav aria-label="Primary navigation" className="flex flex-wrap items-center gap-1">
            {NAV_ITEMS.map((item) => {
              const active = view === item.id
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => setView(item.id)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700 ${
                    active
                      ? 'bg-teal-800 text-white'
                      : 'text-stone-700 hover:bg-stone-100 hover:text-stone-950'
                  }`}
                >
                  {item.label}
                </button>
              )
            })}
          </nav>
        </div>
      </header>

      <main>
        {view === 'setup' && (
          <>
            <App />
            <CuratedMapsPanel
              onLaunchScenario={handleLaunchScenario}
              onEditScenario={handleEditScenario}
              onOpenExperiments={handleOpenExperiments}
            />
          </>
        )}
        {view === 'editor' && (
          <EditorView
            initialConfig={editorInitialConfig}
            onLaunchConfig={handleLaunchScenario}
          />
        )}
        {view === 'replays' && (
          <ReplayView onLaunchScenario={handleLaunchScenario} />
        )}
        {view === 'sharing' && (
          <SharingView
            initialImportedConfig={sharedInitialConfig}
            onLaunchScenario={handleLaunchScenario}
            onEditScenario={handleEditScenario}
            onOpenReplays={() => setView('replays')}
          />
        )}
        {view === 'experiments' && (
          <ExperimentsView
            key={experimentScenarioId ?? 'default'}
            initialScenarioId={experimentScenarioId}
            onOpenSetup={() => setView('setup')}
          />
        )}
      </main>
    </div>
  )
}
