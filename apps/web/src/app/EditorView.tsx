import { curatedConfig, withRules } from './launch'
import { parseConfiguration } from '@traitverse/schema/index'
import { useMemo, useState } from 'react'
import { CURATED_SCENARIOS } from '@traitverse/content/catalog/index'
import type { CuratedScenarioId } from '@traitverse/content/catalog/index'
import type { Configuration } from '@traitverse/schema/index'
import {
  EditorWorkspace,
  configurationFromEditorDraft,
  createEditorStore,
  editorDraftFromConfiguration,
} from '../editor/index'
import { createScenarioShareUrl, exportConfiguration } from '../sharing/index'

export interface EditorViewProps {
  readonly onPrepareGallery?: (config: Configuration) => void
  readonly initialConfig?: Configuration | null | undefined
  readonly onLaunchConfig: (payload: {
    readonly config: Configuration
    readonly templateSetLabel: string
    readonly autoResume: boolean
  }) => void
}

export function EditorView({ initialConfig, onLaunchConfig, onPrepareGallery }: EditorViewProps) {
  const [seedId, setSeedId] = useState<string>('initial')
  const [notice, setNotice] = useState<string | null>(null)
  const [shareUrl, setShareUrl] = useState<string | null>(null)

  const base = useMemo(() => {
    if (seedId === 'initial' && initialConfig) return initialConfig
    return curatedConfig(CURATED_SCENARIOS.find(s => s.id === seedId) ?? CURATED_SCENARIOS[0]!)
  }, [initialConfig, seedId])

  const store = useMemo(() => {
    const { ruleset, extensions } = base.runtime ?? {}
    return createEditorStore(editorDraftFromConfiguration(base, {
      ...(ruleset ? { ruleset, teams: ruleset.teams } : {}), ...(extensions ? { extensions } : {}),
    }))
  }, [base])

  const draftConfig = () => {
    const draft = store.getState().present
    // Retain confirmed provenance only while its underlying configuration is unchanged.
    const config = parseConfiguration(configurationFromEditorDraft(draft))
    const original = editorDraftFromConfiguration(base)
    const unchanged = JSON.stringify(config) === JSON.stringify(parseConfiguration(configurationFromEditorDraft(original)))
    const runtime = unchanged ? base.runtime : undefined
    const source = runtime ? { ...config, runtime } : config
    return withRules(source, draft.ruleset, draft.extensions)
  }

  const useDraft = (apply: (config: Configuration) => void, onError?: () => void) => {
    try {
      if (!store.getValidation().playable) throw new Error('Resolve the editor validation issues first.')
      apply(draftConfig())
    } catch (error) {
      onError?.()
      setNotice(error instanceof Error ? error.message : 'Invalid draft.')
    }
  }

  const handleLoadCurated = (id: CuratedScenarioId) => {
    setSeedId(id)
    setNotice(`Loaded "${CURATED_SCENARIOS.find((s) => s.id === id)?.name ?? id}" into the editor.`)
    setShareUrl(null)
  }

  const handleShareDraft = async () => {
    setNotice(null)
    try {
      const config = draftConfig()
      const url = await createScenarioShareUrl(config)
      setShareUrl(url)
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url).then(
          () => setNotice('Copied editor draft share link to clipboard.'),
          () => setNotice('Editor draft share link ready below.'),
        )
      } else {
        setNotice('Editor draft share link ready below.')
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Unable to share draft.')
    }
  }

  const handleExportDraftJson = () => {
    setNotice(null)
    try {
      const config = draftConfig()
      const json = exportConfiguration(config)
      const blob = new Blob([json], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${config.scenario.id}.traitverse.json`
      a.click()
      URL.revokeObjectURL(url)
      setNotice(`Exported "${config.scenario.name}" as JSON.`)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'Unable to export draft JSON.')
    }
  }

  return (
    <div className="flex flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stone-300 bg-stone-50 px-4 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-stone-700">Load curated map:</span>
          {CURATED_SCENARIOS.map((entry) => (
            <button
              key={entry.id}
              type="button"
              onClick={() => handleLoadCurated(entry.id)}
              className="rounded-md border border-stone-300 bg-white px-2.5 py-1 font-medium text-stone-800 hover:bg-stone-100"
            >
              {entry.name}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onPrepareGallery && <button type="button" className="rounded-md border bg-white px-2.5 py-1"
            onClick={() => useDraft(onPrepareGallery)}>Prepare gallery draft</button>}
          <button
            type="button"
            onClick={() => void handleShareDraft()}
            className="rounded-md border border-teal-700 bg-white px-2.5 py-1 font-medium text-teal-900 hover:bg-teal-50"
          >
            Share Draft Link
          </button>
          <button
            type="button"
            onClick={handleExportDraftJson}
            className="rounded-md border border-stone-300 bg-white px-2.5 py-1 font-medium text-stone-800 hover:bg-stone-100"
          >
            Export JSON
          </button>
        </div>
      </div>

      {(notice || shareUrl) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-teal-200 bg-teal-50 px-4 py-2 text-xs text-teal-950">
          <div className="min-w-0 flex-1">
            {notice && <p className="font-medium">{notice}</p>}
            {shareUrl && (
              <input
                type="text"
                readOnly
                aria-label="Draft share URL"
                value={shareUrl}
                onFocus={(event) => event.currentTarget.select()}
                className="mt-1 w-full rounded border border-teal-300 bg-white px-2 py-1 font-mono text-[11px] text-stone-900"
              />
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              setNotice(null)
              setShareUrl(null)
            }}
            className="rounded border border-teal-300 bg-white px-2 py-1 text-teal-900"
          >
            Dismiss
          </button>
        </div>
      )}

      <EditorWorkspace
        store={store}
        onTestPlay={() => useDraft(config =>
          onLaunchConfig({
            config,
            templateSetLabel: `Editor: ${config.scenario.name}`,
            autoResume: true,
          }), () => store.dispatch({ type: 'stop-test-play' }))
        }
      />
    </div>
  )
}
