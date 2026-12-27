import { useCallback, useEffect, useState } from 'react'
import type { CuratedScenarioId } from '@traitverse/content/catalog/index'
import type { Configuration, TraitDefinition } from '@traitverse/schema/index'
import { App } from '../App'
import { ArenaWorkspace } from '../arena/ArenaWorkspace'
import { parseScenarioFragment } from '../sharing/index'
import { CuratedMapsPanel } from './CuratedMapsPanel'
import { EditorView } from './EditorView'
import { ExperimentsView } from './ExperimentsView'
import { ReplayView } from './ReplayView'
import { SharingView } from './SharingView'

import { GalleryView } from '../gallery/GalleryView'
import { persistDisplayPreferences } from '../settings/persistence'
import { SettingsPanel } from '../settings/SettingsPanel'
import { PolicyPanel, type Policy } from '../settings/PolicyPanel'
import { desktopCapabilities } from '../settings/desktop'
import { getStorage } from '../storage/index'
import { BASE_TRAITS } from '../setup/setupModel'
import { CreateView } from './CreateView'
import { ModeStandings } from './ModeStandings'
import { SetupContext, withPolicy, type ActiveRun, type SetupDraft } from './launch'

// Queue the versioned open before main.tsx invokes the legacy unversioned
// profile reader. IndexedDB orders opens for the same database. Never block paint.
if (typeof indexedDB !== 'undefined') void getStorage().open()

type AppView = 'setup' | 'editor' | 'replays' | 'sharing' | 'experiments' | 'create' | 'gallery' | 'settings'

const NAV_ITEMS: readonly { readonly id: AppView; readonly label: string }[] = [
  { id: 'setup', label: 'Setup & Demo' },
  { id: 'create', label: 'Create' },
  { id: 'gallery', label: 'Gallery' },
  { id: 'editor', label: 'Editor' },
  { id: 'replays', label: 'Replays' },
  { id: 'sharing', label: 'Sharing' },
  { id: 'experiments', label: 'Experiments' },
  { id: 'settings', label: 'Settings' },
] as const

export function AppShell() {
  const [policy, setPolicy] = useState<Policy>()
  const [notice, setNotice] = useState<{ readonly kind: 'info' | 'error'; readonly text: string } | null>(null)
  const [importedTraits, setImportedTraits] = useState<readonly TraitDefinition[]>([])
  const [setupDraft, setSetupDraft] = useState<SetupDraft | null>(null)
  const [galleryDraft, setGalleryDraft] = useState<Configuration | null>(null)
  const capabilities = desktopCapabilities()
  const [view, setView] = useState<AppView>('setup')
  const [activeRun, setActiveRun] = useState<ActiveRun | null>(null)
  const [editorInitialConfig, setEditorInitialConfig] = useState<Configuration | null>(null)
  const [sharedInitialConfig, setSharedInitialConfig] = useState<Configuration | null>(null)
  const [experimentScenarioId, setExperimentScenarioId] = useState<CuratedScenarioId | null>(null)

  useEffect(persistDisplayPreferences, [])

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

  const handleLaunchScenario = useCallback((payload: ActiveRun, preservePolicy = false) => {
    try {
      const config = preservePolicy ? payload.config : withPolicy(payload.config, policy)
      setNotice(null)
      setActiveRun({ ...payload, config })
    } catch {
      setNotice({
        kind: 'error',
        text: 'This configuration cannot include the selected policy. Choose a smaller artifact or use the heuristic in Settings.',
      })
    }
  }, [policy])

  const prepareGallery = (config: Configuration) => {
    setGalleryDraft(config)
    setView('gallery')
  }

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
      <>
      <ArenaWorkspace
        config={activeRun.config}
        templateSetLabel={activeRun.config.runtime?.policy
          ? `${activeRun.templateSetLabel} · Q-policy ${activeRun.config.runtime.policy.version}` : activeRun.templateSetLabel}
        autoResume={activeRun.autoResume}
        onExit={() => setActiveRun(null)}
      />
      {activeRun.config.runtime?.ruleset && <ModeStandings config={activeRun.config} />}
      </>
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

      <div>
        {notice && (
          <div
            role={notice.kind === 'error' ? 'alert' : 'status'}
            className={`mx-auto mt-3 flex max-w-4xl items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
              notice.kind === 'error'
                ? 'border-rose-300 bg-rose-50 text-rose-900'
                : 'border-teal-300 bg-teal-50 text-teal-950'
            }`}
          >
            <span>{notice.text}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="shrink-0 rounded border border-current/30 bg-white/80 px-2 py-0.5 text-[11px] font-medium hover:bg-white"
            >
              Dismiss
            </button>
          </div>
        )}
        {view === 'create' && (
          <main>
            <CreateView launch={handleLaunchScenario} edit={handleEditScenario} gallery={prepareGallery} />
          </main>
        )}
        {view === 'gallery' && (
          <>
            {galleryDraft && (
              <div className="mx-auto mt-3 flex max-w-6xl items-center justify-between gap-2 px-6 text-xs">
                <p role="status" className="text-stone-700">
                  Draft ready for publishing: <strong>{galleryDraft.scenario.name}</strong>
                </p>
                <button
                  type="button"
                  onClick={() => setGalleryDraft(null)}
                  className="rounded border border-stone-300 bg-white px-2.5 py-1 font-medium text-stone-700 hover:bg-stone-50"
                >
                  Clear draft
                </button>
              </div>
            )}
            <GalleryView
              initialServiceUrl={capabilities.desktop ? null : undefined}
              onLaunchScenario={handleLaunchScenario}
              onEditScenario={handleEditScenario}
              publishDraft={galleryDraft ? { kind: 'map', payload: galleryDraft, title: galleryDraft.scenario.name } : null}
              onImportTrait={trait => {
                if (BASE_TRAITS.some(t => t.id === trait.id)) {
                  setNotice({ kind: 'error', text: 'A built-in trait already has this ID. Choose a different trait.' })
                  return
                }
                setImportedTraits(previous =>
                  previous.some(t => t.id === trait.id) ? previous : [...previous, trait])
                setNotice({ kind: 'info', text: `${trait.name} is available in the setup trait editor.` })
                setView('setup')
              }}
            />
          </>
        )}
        {view === 'settings' && (
          <main className="mx-auto max-w-4xl space-y-5 p-6">
            <SettingsPanel />
            <PolicyPanel value={policy} onChange={setPolicy} />
            <section className="space-y-2 rounded-xl border border-stone-300 bg-white p-5 text-sm">
              <h2 className="font-semibold">Local capture and integrations</h2>
              <p>{capabilities.desktop ? 'Desktop · local downloads only' : 'Browser'} · Desktop secret store {capabilities.secretStore ? 'available' : 'unavailable'}</p>
              <p>Open Capture in the arena to record live play or a saved replay. Format support depends on this device.</p>
              <button type="button" className="mr-4 underline" onClick={() => setView('create')}>Provider settings</button>
              <button type="button" className="underline" onClick={() => setView('gallery')}>Gallery and connection settings</button>
            </section>
          </main>
        )}
        {view === 'setup' && (
          <>
            {policy && <p className="mx-auto max-w-4xl px-6 pt-4 text-sm">New runs use Q-policy {policy.version}. Change it in Settings.</p>}
            <SetupContext.Provider value={{ launch: handleLaunchScenario, importedTraits, draft: setupDraft, setDraft: setSetupDraft }}>
              <App />
            </SetupContext.Provider>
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
            onPrepareGallery={prepareGallery}
          />
        )}
        {view === 'replays' && (
          <ReplayView onLaunchScenario={payload => handleLaunchScenario(payload, true)} />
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
          <main>
            <ExperimentsView
              key={experimentScenarioId ?? 'default'}
              initialScenarioId={experimentScenarioId}
              onOpenSetup={() => setView('setup')}
            />
          </main>
        )}
      </div>
    </div>
  )
}
