import { curatedConfig } from './launch'
import { useEffect, useRef, useState } from 'react'
import { CURATED_SCENARIOS } from '@traitverse/content/catalog/index'
import type { CuratedScenarioId } from '@traitverse/content/catalog/index'
import type { Configuration } from '@traitverse/schema/index'
import { importReplayIntoLibrary } from '../replays/index'
import {
  createScenarioShareUrl,
  exportConfiguration,
  importConfiguration,
  isRecord,
  MAX_REPLAY_IMPORT_BYTES,
  parseJsonText,
  parseScenarioFragment,
} from '../sharing/index'
import { getStorage } from '../storage/index'

export interface SharingViewProps {
  readonly initialImportedConfig?: Configuration | null | undefined
  readonly onLaunchScenario: (payload: {
    readonly config: Configuration
    readonly templateSetLabel: string
    readonly autoResume: boolean
  }) => void
  readonly onEditScenario: (config: Configuration, name: string) => void
  readonly onOpenReplays: () => void
}

export function SharingView({
  initialImportedConfig = null,
  onLaunchScenario,
  onEditScenario,
  onOpenReplays,
}: SharingViewProps) {
  const [selectedId, setSelectedId] = useState<CuratedScenarioId>('coop-gate')
  const [generatedUrl, setGeneratedUrl] = useState<string>('')
  const [generatedJson, setGeneratedJson] = useState<string>('')
  const [importInput, setImportInput] = useState<string>('')
  const [importedConfig, setImportedConfig] = useState<Configuration | null>(initialImportedConfig)
  const [statusMessage, setStatusMessage] = useState<string | null>(null)
  const [errorMessage, setErrorMessage] = useState<string | null>(null)

  const importRequest = useRef({ id: 0 })
  const initialConfigRef = useRef(initialImportedConfig)
  useEffect(() => {
    let cancelled = false
    const pending = importRequest.current
    const readLink = async (clearBeforeParse: boolean) => {
      const request = ++pending.id
      const hash = window.location.hash
      if (clearBeforeParse) setImportedConfig(null)
      setErrorMessage(null)
      setStatusMessage(null)
      if (!/(?:^#|&)scenario=/.test(hash)) {
        setImportedConfig(null)
        return
      }
      try {
        const config = await parseScenarioFragment(hash)
        if (!cancelled && request === pending.id) setImportedConfig(config)
      } catch (error) {
        if (!cancelled && request === pending.id) {
          setImportedConfig(null)
          setErrorMessage(error instanceof Error ? error.message : 'Unable to open shared scenario.')
        }
      }
    }
    const onHashChange = () => void readLink(true)
    window.addEventListener('hashchange', onHashChange)
    if (/(?:^#|&)scenario=/.test(window.location.hash)) {
      void readLink(initialConfigRef.current === null)
    }
    return () => {
      cancelled = true
      pending.id++
      window.removeEventListener('hashchange', onHashChange)
    }
  }, [])

  const selectedScenario = CURATED_SCENARIOS.find((s) => s.id === selectedId) ?? CURATED_SCENARIOS[0]!

  const handleGenerateLink = async () => {
    setErrorMessage(null)
    setStatusMessage(null)
    setGeneratedUrl('')
    setGeneratedJson('')
    try {
      const config = curatedConfig(selectedScenario)
      setGeneratedJson(exportConfiguration(config))
      setGeneratedUrl(await createScenarioShareUrl(config))
      setStatusMessage(`Generated share link & JSON envelope for "${selectedScenario.name}".`)
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Unable to generate share link.')
    }
  }

  const handleImport = async () => {
    const request = ++importRequest.current.id
    setImportedConfig(null)
    setErrorMessage(null)
    setStatusMessage(null)
    const trimmed = importInput.trim()
    if (!trimmed) {
      setErrorMessage('Paste a Traitverse share URL/fragment or exported JSON envelope.')
      return
    }
    try {
      if (!trimmed.startsWith('{') && /(?:^|[#&])scenario=/.test(trimmed)) {
        const config = await parseScenarioFragment(trimmed)
        if (request !== importRequest.current.id) return
        setImportedConfig(config)
        setStatusMessage(`Imported scenario "${config.scenario.name}" from share link.`)
        return
      }
      const value = parseJsonText(importInput, MAX_REPLAY_IMPORT_BYTES, 'Share import')
      if (isRecord(value) && value.kind === 'replay') {
        const res = await importReplayIntoLibrary(getStorage(), value)
        if (request !== importRequest.current.id) return
        if (!res.ok) {
          setErrorMessage(res.error.message)
          return
        }
        setStatusMessage(res.warning
          ? `Imported replay "${res.value.name}" into the Replay library. ${res.warning}`
          : `Imported replay "${res.value.name}" into the Replay library.`)
        return
      }
      const config = importConfiguration(importInput)
      setImportedConfig(config)
      setStatusMessage(`Imported scenario "${config.scenario.name}" from JSON envelope.`)
    } catch (error) {
      if (request === importRequest.current.id) setErrorMessage(error instanceof Error ? error.message : 'Import failed.')
    }
  }

  return (
    <main className="mx-auto flex max-w-5xl flex-col gap-6 px-6 py-8">
      <div className="border-b border-stone-300 pb-4">
        <p className="text-xs font-semibold uppercase tracking-wider text-teal-800">Portable links & envelopes</p>
        <h1 className="mt-1 font-serif text-4xl tracking-tight text-stone-900">Sharing</h1>
        <p className="mt-1 text-sm text-stone-600">
          Export validated scenarios as compressed URL links or JSON envelopes, and import shared scenarios or replays locally.
        </p>
      </div>

      {statusMessage && (
        <div role="status" className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-950">
          {statusMessage}
          {statusMessage.includes('Replay library') && (
            <button
              type="button"
              onClick={onOpenReplays}
              className="ml-3 rounded border border-emerald-400 bg-white px-2 py-0.5 text-[11px] font-semibold text-emerald-900"
            >
              Open Replays
            </button>
          )}
        </div>
      )}
      {errorMessage && (
        <div role="alert" className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-900">
          {errorMessage}
        </div>
      )}

      <div className="grid gap-6 md:grid-cols-2">
        <section className="flex flex-col gap-3 rounded-2xl border border-stone-300 bg-white p-5 shadow-xs">
          <h2 className="text-lg font-semibold text-stone-900">Export curated scenario</h2>
          <label className="flex flex-col gap-1 text-xs font-medium text-stone-700">
            Scenario
            <select
              value={selectedId}
              onChange={(event) => setSelectedId(event.target.value as CuratedScenarioId)}
              className="rounded-lg border border-stone-300 bg-white px-3 py-2 text-xs text-stone-900"
            >
              {CURATED_SCENARIOS.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name} ({entry.eyebrow})
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            onClick={() => void handleGenerateLink()}
            className="self-start rounded-lg border border-teal-800 bg-teal-800 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-900"
          >
            Generate Share Link & JSON
          </button>

          {generatedUrl && (
            <label className="flex flex-col gap-1 text-xs font-medium text-stone-700">
              Shareable URL fragment
              <input
                type="text"
                readOnly
                value={generatedUrl}
                onFocus={(event) => event.currentTarget.select()}
                className="rounded-lg border border-stone-300 bg-stone-50 px-3 py-2 font-mono text-[11px] text-stone-900"
              />
            </label>
          )}
          {generatedJson && (
            <label className="flex flex-col gap-1 text-xs font-medium text-stone-700">
              Exported JSON envelope
              <textarea
                readOnly
                rows={7}
                value={generatedJson}
                className="rounded-lg border border-stone-300 bg-stone-50 p-2 font-mono text-[11px] text-stone-900"
              />
            </label>
          )}
        </section>

        <section className="flex flex-col gap-3 rounded-2xl border border-stone-300 bg-white p-5 shadow-xs">
          <h2 className="text-lg font-semibold text-stone-900">Import scenario link or JSON</h2>
          <label className="flex flex-col gap-1 text-xs font-medium text-stone-700">
            Paste share URL, <code className="font-mono">#scenario=v1...</code>, or exported JSON
            <textarea
              rows={6}
              value={importInput}
              onChange={(event) => setImportInput(event.target.value)}
              placeholder="#scenario=v1.... or { &quot;format&quot;: &quot;traitverse-share&quot;, ... }"
              className="rounded-lg border border-stone-300 bg-white p-2 font-mono text-[11px] text-stone-900"
            />
          </label>
          <button
            type="button"
            onClick={() => void handleImport()}
            className="self-start rounded-lg border border-stone-800 bg-stone-800 px-4 py-2 text-xs font-semibold text-white hover:bg-stone-900"
          >
            Validate & Import
          </button>

          {importedConfig && (
            <div className="mt-2 rounded-xl border border-teal-200 bg-teal-50 p-4 text-xs text-teal-950">
              <p className="font-semibold">{importedConfig.scenario.name}</p>
              <p className="mt-0.5 font-mono text-[11px] text-teal-800">
                {importedConfig.scenario.width}×{importedConfig.scenario.height} · seed {importedConfig.seed} · {importedConfig.characters.length} agents
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() =>
                    onLaunchScenario({
                      config: importedConfig,
                      templateSetLabel: `Shared: ${importedConfig.scenario.name}`,
                      autoResume: true,
                    })
                  }
                  className="rounded-lg border border-teal-800 bg-teal-800 px-3 py-1.5 font-semibold text-white hover:bg-teal-900"
                >
                  Launch Imported Scenario
                </button>
                <button
                  type="button"
                  onClick={() => onEditScenario(importedConfig, importedConfig.scenario.name)}
                  className="rounded-lg border border-teal-300 bg-white px-3 py-1.5 font-medium text-teal-900 hover:bg-teal-100"
                >
                  Open in Editor
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </main>
  )
}
