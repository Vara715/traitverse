import { MapPreview } from './MapPreview'
import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import {
  DEFAULT_GENERATION_HEIGHT,
  DEFAULT_GENERATION_WIDTH,
  GENERATION_TEMPLATES,
  generateSeededCourse,
  getGenerationTemplate,
  isGenerationTemplateId,
} from '@traitverse/content/generation/index'
import { LIMITS, parseConfiguration, type Configuration } from '@traitverse/schema/index'
import { DEFAULT_BROWSER_AI_CONFIG, type BrowserAiConfig } from '@traitverse/ai-providers'
import { AiAssistantPanel } from '../ai/AiAssistantPanel'
import { detectDesktopSecretStoreBridge, loadBrowserAiSettings, saveBrowserAiSettings } from '../ai/settings'
import { getStorage } from '../storage/index'
import { parseSeedInput } from './courseCatalog'
import { appliedConfiguration } from './generated'
import type { ActiveRun } from './launch'
import { ShowdownWorkshop } from './showdown/index'

type GeneratorField = 'template' | 'seed' | 'count' | 'width' | 'height'
type GeneratorFieldErrors = Partial<Record<GeneratorField, string | undefined>>

interface PreviewMeta {
  readonly attempts: number
  readonly fingerprint: string
  readonly usedFallback: boolean
  readonly fallbackReason: string | null
}

function parseBoundedInt(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) return null
  const value = Number(trimmed)
  return Number.isSafeInteger(value) && value >= min && value <= max ? value : null
}

export function CreateView({ launch, edit, gallery }: {
  launch: (run: ActiveRun) => void
  edit: (config: Configuration) => void
  gallery: (config: Configuration) => void
}) {
  const [preview, setPreview] = useState<Configuration | null>(null)
  const [previewMeta, setPreviewMeta] = useState<PreviewMeta | null>(null)
  const [statusMessage, setStatusMessage] = useState('')
  const [error, setError] = useState('')
  const [template, setTemplate] = useState<string>(GENERATION_TEMPLATES[0]?.id ?? 'lanes')
  const [seedInput, setSeedInput] = useState('42')
  const [countInput, setCountInput] = useState('6')
  const [widthInput, setWidthInput] = useState(String(DEFAULT_GENERATION_WIDTH))
  const [heightInput, setHeightInput] = useState(String(DEFAULT_GENERATION_HEIGHT))
  const [fieldErrors, setFieldErrors] = useState<GeneratorFieldErrors>({})
  const templateRef = useRef<HTMLSelectElement | null>(null)
  const seedRef = useRef<HTMLInputElement | null>(null)
  const countRef = useRef<HTMLInputElement | null>(null)
  const widthRef = useRef<HTMLInputElement | null>(null)
  const heightRef = useRef<HTMLInputElement | null>(null)
  const mountedRef = useRef(true)
  const [settings, setSettings] = useState<BrowserAiConfig | null>(null)
  const [warning, setWarning] = useState('')
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  useEffect(() => {
    let cancelled = false
    void loadBrowserAiSettings(getStorage()).then(({ config }) => {
      if (!cancelled) setSettings(config)
    }).catch(() => { if (!cancelled) setSettings(DEFAULT_BROWSER_AI_CONFIG) })
    return () => { cancelled = true }
  }, [])

  function show(build: () => { config: Configuration; meta: PreviewMeta | null }) {
    try {
      const built = build()
      setPreview(built.config)
      setPreviewMeta(built.meta)
      setError('')
      setFieldErrors({})
      setStatusMessage(
        `Generated preview for ${built.config.scenario.name} (seed ${built.config.seed}, ${built.config.characters.length} agents).`,
      )
    } catch (reason) {
      setPreview(null)
      setPreviewMeta(null)
      setStatusMessage('')
      setError(reason instanceof Error ? reason.message : 'Unable to validate this course.')
    }
  }

  function handleNextSeed() {
    const current = parseSeedInput(seedInput) ?? 0
    const next = (current + 1) >>> 0
    setSeedInput(String(next))
    setError('')
    setPreview(null)
    setPreviewMeta(null)
    setStatusMessage(`Seed set to ${next}. Generate preview to build this course.`)
    setFieldErrors((prev) => prev.seed ? { ...prev, seed: undefined } : prev)
    seedRef.current?.focus()
  }

  function handleGenerate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const nextErrors: GeneratorFieldErrors = {}
    const seed = parseSeedInput(seedInput)
    const count = parseBoundedInt(countInput, 2, LIMITS.agents)
    const width = parseBoundedInt(widthInput, 1, LIMITS.worldExtent)
    const height = parseBoundedInt(heightInput, 1, LIMITS.worldExtent)
    const validTemplate = isGenerationTemplateId(template)
    if (!validTemplate) nextErrors.template = 'Choose a supported generation template.'
    if (seed === null) nextErrors.seed = 'Seed must be a whole number from 0 to 4294967295.'
    if (count === null) nextErrors.count = `Participants must be a whole number from 2 to ${LIMITS.agents}.`
    if (width === null) nextErrors.width = `Width must be a whole number from 1 to ${LIMITS.worldExtent}.`
    if (height === null) nextErrors.height = `Height must be a whole number from 1 to ${LIMITS.worldExtent}.`
    if (!validTemplate || seed === null || count === null || width === null || height === null) {
      setFieldErrors(nextErrors)
      setError('')
      setPreview(null)
      setPreviewMeta(null)
      setStatusMessage('')
      if (nextErrors.template) templateRef.current?.focus()
      else if (nextErrors.seed) seedRef.current?.focus()
      else if (nextErrors.count) countRef.current?.focus()
      else if (nextErrors.width) widthRef.current?.focus()
      else heightRef.current?.focus()
      return
    }
    setFieldErrors({})
    show(() => {
      const result = generateSeededCourse({ seed, template, participantCount: count, width, height })
      if (!result.ok) throw new Error(result.errors[0]?.message ?? 'Generation failed.')
      const config = parseConfiguration({
        ...result.configuration,
        runtime: {
          version: 1,
          ruleset: result.ruleset,
          procedural: { template, fingerprint: result.fingerprint, usedFallback: result.usedFallback },
        },
      })
      return {
        config,
        meta: {
          attempts: result.attempts,
          fingerprint: result.fingerprint,
          usedFallback: result.usedFallback,
          fallbackReason: result.fallbackReason,
        },
      }
    })
  }

  function handleDiscardPreview() {
    setPreview(null)
    setPreviewMeta(null)
    setStatusMessage('Preview discarded.')
    seedRef.current?.focus()
  }

  const displayedErrors = [
    ...Object.values(fieldErrors).filter((message): message is string => typeof message === 'string' && message.length > 0),
    ...(error ? [error] : []),
  ]
  const selectedDescriptor = isGenerationTemplateId(template) ? getGenerationTemplate(template) : null

  return (
    <div className="mx-auto max-w-4xl space-y-5 px-4 py-6 sm:px-6 sm:py-10">
      <h1 className="font-serif text-3xl sm:text-4xl">Create a course</h1>
      <details className="showdown-disclosure">
        <summary>Classic Trait Showdown · six pure personalities with advanced V3 controls</summary>
        <ShowdownWorkshop onLaunch={launch} />
      </details>
      <form noValidate className="space-y-3 rounded-xl border border-stone-300 bg-white p-4 text-sm sm:p-5"
        onChange={() => { setError(''); setPreview(null); setPreviewMeta(null); setStatusMessage('') }}
        onSubmit={handleGenerate}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold">Procedural generator</h2>
          <p className="text-xs text-stone-500">Same template, seed, count, and size reproduce the same layout.</p>
        </div>
        {selectedDescriptor && (
          <p className="text-xs text-stone-600">{selectedDescriptor.description}</p>
        )}
        <div className="flex flex-wrap items-end gap-3 sm:gap-4">
          <div className="grid min-w-0">
            <label className="grid">Template
              <select
                ref={templateRef}
                className={`rounded border bg-white p-2 ${fieldErrors.template ? 'border-rose-700' : 'border-stone-300'}`}
                name="template"
                value={template}
                aria-invalid={fieldErrors.template !== undefined}
                aria-describedby={fieldErrors.template ? 'generator-template-error' : undefined}
                onChange={(event) => {
                  setTemplate(event.target.value)
                  setFieldErrors((prev) => prev.template ? { ...prev, template: undefined } : prev)
                }}
              >
                {GENERATION_TEMPLATES.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </label>
            {fieldErrors.template && <p id="generator-template-error" className="mt-1 max-w-48 text-xs text-rose-800">{fieldErrors.template}</p>}
          </div>
          <div className="grid min-w-0">
            <label className="grid">Seed
              <input
                ref={seedRef}
                className={`w-36 max-w-full rounded border p-2 font-mono tabular-nums ${fieldErrors.seed ? 'border-rose-700' : 'border-stone-300'}`}
                name="seed"
                value={seedInput}
                inputMode="numeric"
                aria-invalid={fieldErrors.seed !== undefined}
                aria-describedby={fieldErrors.seed ? 'generator-seed-error' : undefined}
                onChange={(event) => {
                  setSeedInput(event.target.value)
                  setFieldErrors((prev) => prev.seed ? { ...prev, seed: undefined } : prev)
                }}
              />
            </label>
            {fieldErrors.seed && <p id="generator-seed-error" className="mt-1 max-w-56 text-xs text-rose-800">{fieldErrors.seed}</p>}
          </div>
          <button
            type="button"
            onClick={handleNextSeed}
            className="rounded border border-stone-300 bg-stone-50 px-3 py-2 text-xs font-semibold text-stone-800 hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700"
          >
            Next seed
          </button>
          <div className="grid min-w-0">
            <label className="grid">Participants
              <input
                ref={countRef}
                className={`w-24 rounded border p-2 font-mono tabular-nums ${fieldErrors.count ? 'border-rose-700' : 'border-stone-300'}`}
                type="number"
                name="count"
                min={2}
                max={LIMITS.agents}
                value={countInput}
                aria-invalid={fieldErrors.count !== undefined}
                aria-describedby={fieldErrors.count ? 'generator-count-error' : undefined}
                onChange={(event) => {
                  setCountInput(event.target.value)
                  setFieldErrors((prev) => prev.count ? { ...prev, count: undefined } : prev)
                }}
              />
            </label>
            {fieldErrors.count && <p id="generator-count-error" className="mt-1 max-w-48 text-xs text-rose-800">{fieldErrors.count}</p>}
          </div>
          <div className="grid min-w-0">
            <label className="grid">Width
              <input
                ref={widthRef}
                className={`w-24 rounded border p-2 font-mono tabular-nums ${fieldErrors.width ? 'border-rose-700' : 'border-stone-300'}`}
                type="number"
                name="width"
                min={1}
                max={LIMITS.worldExtent}
                value={widthInput}
                aria-invalid={fieldErrors.width !== undefined}
                aria-describedby={fieldErrors.width ? 'generator-width-error' : undefined}
                onChange={(event) => {
                  setWidthInput(event.target.value)
                  setFieldErrors((prev) => prev.width ? { ...prev, width: undefined } : prev)
                }}
              />
            </label>
            {fieldErrors.width && <p id="generator-width-error" className="mt-1 max-w-48 text-xs text-rose-800">{fieldErrors.width}</p>}
          </div>
          <div className="grid min-w-0">
            <label className="grid">Height
              <input
                ref={heightRef}
                className={`w-24 rounded border p-2 font-mono tabular-nums ${fieldErrors.height ? 'border-rose-700' : 'border-stone-300'}`}
                type="number"
                name="height"
                min={1}
                max={LIMITS.worldExtent}
                value={heightInput}
                aria-invalid={fieldErrors.height !== undefined}
                aria-describedby={fieldErrors.height ? 'generator-height-error' : undefined}
                onChange={(event) => {
                  setHeightInput(event.target.value)
                  setFieldErrors((prev) => prev.height ? { ...prev, height: undefined } : prev)
                }}
              />
            </label>
            {fieldErrors.height && <p id="generator-height-error" className="mt-1 max-w-48 text-xs text-rose-800">{fieldErrors.height}</p>}
          </div>
          <button type="submit" className="rounded bg-teal-800 px-3 py-2 font-semibold text-white hover:bg-teal-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700">
            Generate preview
          </button>
        </div>
        <p className="text-[11px] text-stone-500">
          Default arena size is {DEFAULT_GENERATION_WIDTH}×{DEFAULT_GENERATION_HEIGHT}. Extremely small sizes fall back to a validated obstacle course.
        </p>
        {displayedErrors.length > 0 && (
          <div role="alert" className="space-y-1 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-rose-900">
            {displayedErrors.map((message, index) => <p key={`${index}-${message}`}>{message}</p>)}
          </div>
        )}
      </form>
      {statusMessage && <p role="status" className="text-xs font-medium text-teal-900">{statusMessage}</p>}
      {preview && (
        <section className="space-y-3 rounded-xl border border-teal-700 bg-white p-4 text-sm sm:p-5" aria-label="Course preview">
          <h2 className="text-lg font-semibold">{preview.scenario.name}</h2>
          <p className="break-words text-stone-700">
            Seed {preview.seed} · {preview.characters.length} agents · {preview.scenario.objects.length} objects · {preview.scenario.width}×{preview.scenario.height}
            {previewMeta && ` · ${previewMeta.attempts} attempt${previewMeta.attempts === 1 ? '' : 's'}`}
            {preview.runtime?.procedural?.usedFallback && ' · Used validated fallback'}
            {preview.runtime?.generation && ` · Confirmed ${preview.runtime.generation.task} · ${preview.runtime.generation.source}`}
          </p>
          {preview.runtime?.procedural && (
            <p className="break-all font-mono text-xs text-stone-600">
              Fingerprint: {preview.runtime.procedural.fingerprint}
            </p>
          )}
          {previewMeta?.usedFallback && previewMeta.fallbackReason && (
            <p role="status" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950">
              {previewMeta.fallbackReason}
            </p>
          )}
          <MapPreview label="Course layout" config={preview} />
          <div className="flex flex-wrap gap-2 sm:gap-3">
            <button type="button" className="rounded bg-teal-800 px-3 py-2 font-semibold text-white hover:bg-teal-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700" onClick={() => launch({ config: preview, templateSetLabel: preview.scenario.name, autoResume: true })}>Play preview</button>
            <button type="button" className="rounded border border-stone-300 px-3 py-2 font-medium hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700" onClick={() => edit(preview)}>Open in editor</button>
            <button type="button" className="rounded border border-stone-300 px-3 py-2 font-medium hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700" onClick={() => gallery(preview)}>Prepare gallery draft</button>
            <button type="button" className="rounded px-3 py-2 text-stone-700 hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700" onClick={handleDiscardPreview}>Discard preview</button>
          </div>
        </section>
      )}
      {warning && <p role="status">{warning}</p>}
      {settings && <AiAssistantPanel initialConfig={settings} desktopBridge={detectDesktopSecretStoreBridge()}
        onConfigChange={config => {
          void saveBrowserAiSettings(getStorage(), config).then(result => {
            if (!mountedRef.current) return
            setWarning(result.ok ? '' : 'Provider settings could not be saved locally.')
          })
        }}
        onApply={applied => show(() => ({ config: appliedConfiguration(applied), meta: null }))} />}
    </div>
  )
}
