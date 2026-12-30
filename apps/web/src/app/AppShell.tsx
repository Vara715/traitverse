import { useCallback, useEffect, useRef, useState } from 'react'
import type { CuratedScenarioId } from '@traitverse/content/catalog/index'
import { parseConfiguration, type Configuration, type TraitDefinition } from '@traitverse/schema/index'
import { App, type SetupSection } from '../App'
import { GameHome, type HomeAction } from './GameHome'
import { Achievements } from '../progression/Achievements'
import { useEffectiveReducedMotion } from '../settings/settingsStore'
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

type AppView = 'home' | 'achievements' | 'setup' | 'editor' | 'replays' | 'sharing' | 'experiments' | 'create' | 'gallery' | 'settings'

const NAV_ITEMS: readonly { readonly id: AppView; readonly label: string }[] = [
  { id: 'setup', label: 'Setup & Demo' },
  { id: 'create', label: 'Create' },
  { id: 'gallery', label: 'Gallery' },
  { id: 'editor', label: 'Editor' },
  { id: 'replays', label: 'Replays' },
  { id: 'sharing', label: 'Sharing' },
  { id: 'experiments', label: 'Experiments' },
  { id: 'achievements', label: 'Achievements' },
  { id: 'settings', label: 'Settings' },
] as const

export function AppShell() {
  const [policy, setPolicy] = useState<Policy>()
  const [notice, setNotice] = useState<{ readonly kind: 'info' | 'error'; readonly text: string } | null>(null)
  const [importedTraits, setImportedTraits] = useState<readonly TraitDefinition[]>([])
  const [setupDraft, setSetupDraft] = useState<SetupDraft | null>(null)
  const [galleryDraft, setGalleryDraft] = useState<Configuration | null>(null)
  const capabilities = desktopCapabilities()
  const [view, setView] = useState<AppView>('home')
  const [section, setSection] = useState<SetupSection>('play')
  const [sandbox, setSandbox] = useState(false)
  const [experimentConfig, setExperimentConfig] = useState<Configuration | null>(null)
  const reducedMotion = useEffectiveReducedMotion()
  const launchIdRef = useRef(0)
  const [activeRun, setActiveRun] = useState<(ActiveRun & { readonly launchId: number }) | null>(null)
  const [editorInitialConfig, setEditorInitialConfig] = useState<Configuration | null>(null)
  const [sharedInitialConfig, setSharedInitialConfig] = useState<Configuration | null>(null)
  const [experimentScenarioId, setExperimentScenarioId] = useState<CuratedScenarioId | null>(null)

  useEffect(persistDisplayPreferences, [])

  useEffect(() => {
    window.scrollTo(0, 0)
    if (activeRun) return
    const target = document.querySelector<HTMLElement>('.game-shell main')
    target?.setAttribute('tabindex', '-1')
    target?.focus({ preventScroll: true })
  }, [view, activeRun])

  function openHomeAction(action: HomeAction) {
    if (action === 'play' || action === 'workshop' || action === 'scenarios' || action === 'sandbox') {
      setSection(action === 'sandbox' ? 'play' : action)
      setSandbox(action === 'sandbox')
      setView('setup')
    } else {
      if (action === 'experiments') {
        setExperimentConfig(null)
        setExperimentScenarioId(null)
      }
      setView(action)
    }
  }

  useEffect(() => {
    if (typeof window === 'undefined') return
    const hash = window.location.hash
    if (!hash || !/(?:^#|&)scenario=/.test(hash)) return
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
      setSandbox(false)
      setSection('play')
      setActiveRun({ ...payload, config, launchId: ++launchIdRef.current })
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
    setExperimentConfig(null)
    setExperimentScenarioId(scenarioId)
    setActiveRun(null)
    setView('experiments')
  }, [])

  if (activeRun) {
    return (
      <>
      <ArenaWorkspace
        key={`${activeRun.launchId}:${activeRun.config.scenario.id}:${activeRun.config.seed}:${activeRun.templateSetLabel}`}
        config={activeRun.config}
        templateSetLabel={activeRun.config.runtime?.policy
          ? `${activeRun.templateSetLabel} · Q-policy ${activeRun.config.runtime.policy.version}` : activeRun.templateSetLabel}
        autoResume={activeRun.autoResume}
        initialSpeed={activeRun.initialSpeed}
        onRematchWithSeed={(nextSeed) => {
          const nextLaunchId = ++launchIdRef.current
          setActiveRun((previous) => previous
            ? { ...previous, launchId: nextLaunchId, config: parseConfiguration({ ...previous.config, seed: nextSeed }) }
            : null)
        }}
        onExit={() => setActiveRun(null)}
      />
      {activeRun.config.runtime?.ruleset && <ModeStandings key={activeRun.launchId} config={activeRun.config} />}
      </>
    )
  }

  const motion = reducedMotion ? 'reduced' : 'full'
  if (view === 'home') {
    return <div className="game-shell" data-motion={motion}><GameHome open={openHomeAction} /></div>
  }

  return (
    <div className="game-shell" data-motion={motion}>
      <header className="game-header">
        <div>
          <button type="button" aria-label="Traitverse home" className="game-brand" onClick={() => setView('home')}>
            Traitverse
          </button>

          <nav aria-label="Primary navigation" className="flex flex-wrap items-center gap-1">
            {NAV_ITEMS.map((item) => {
              const active = view === item.id
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => {
                    setSection('play')
                    setSandbox(false)
                    setView(item.id)
                  }}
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
        {view === 'achievements' && <Achievements />}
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
            <SetupContext.Provider value={{
              launch: handleLaunchScenario, importedTraits, draft: setupDraft,
              initialScenarioId: sandbox ? 'custom-sandbox' : undefined,
              setDraft: setSetupDraft,
              openLab: config => {
                try {
                  setExperimentConfig(withPolicy(config, policy))
                  setNotice(null)
                } catch {
                  setNotice({ kind: 'error', text: 'The active policy does not fit this experiment. Select the heuristic in Settings.' })
                  return
                }
                setExperimentScenarioId(null)
                setSandbox(false)
                setSection('play')
                setView('experiments')
              },
            }}>
              <App section={section} onSection={setSection} />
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
              workshopConfig={experimentConfig}
              onOpenSetup={() => setView('setup')}
            />
          </main>
        )}
      </div>
    </div>
  )
}
