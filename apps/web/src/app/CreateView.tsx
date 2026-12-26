import { useEffect, useState } from 'react'
import { generateSeededCourse, GENERATION_TEMPLATES, isGenerationTemplateId } from '@traitverse/content/generation/index'
import { parseConfiguration, type Configuration } from '@traitverse/schema/index'
import { DEFAULT_BROWSER_AI_CONFIG, type BrowserAiConfig } from '@traitverse/ai-providers'
import { AiAssistantPanel } from '../ai/AiAssistantPanel'
import { detectDesktopSecretStoreBridge, loadBrowserAiSettings, saveBrowserAiSettings } from '../ai/settings'
import { getStorage } from '../storage/index'
import { parseSeedInput } from './courseCatalog'
import { appliedConfiguration } from './generated'
import type { ActiveRun } from './launch'

export function CreateView({ launch, edit, gallery }: {
  launch: (run: ActiveRun) => void
  edit: (config: Configuration) => void
  gallery: (config: Configuration) => void
}) {
  const [preview, setPreview] = useState<Configuration | null>(null)
  const [error, setError] = useState('')
  const [settings, setSettings] = useState<BrowserAiConfig | null>(null)
  const [warning, setWarning] = useState('')
  useEffect(() => {
    let cancelled = false
    void loadBrowserAiSettings(getStorage()).then(({ config }) => {
      if (!cancelled) setSettings(config)
    }).catch(() => { if (!cancelled) setSettings(DEFAULT_BROWSER_AI_CONFIG) })
    return () => { cancelled = true }
  }, [])

  function show(build: () => Configuration) {
    try {
      setPreview(build())
      setError('')
    } catch (reason) {
      setPreview(null)
      setError(reason instanceof Error ? reason.message : 'Unable to validate this course.')
    }
  }

  return (
    <div className="mx-auto max-w-4xl space-y-5 px-6 py-10">
      <h1 className="font-serif text-4xl">Create a course</h1>
      <form className="space-y-3 rounded-xl border border-stone-300 bg-white p-5 text-sm"
        onChange={() => { setError(''); setPreview(null) }}
        onSubmit={event => {
          event.preventDefault()
          const data = new FormData(event.currentTarget)
          show(() => {
            const seed = parseSeedInput(String(data.get('seed')))
            const template = data.get('template')
            if (seed === null || !isGenerationTemplateId(template)) throw new Error('Choose a template and a valid seed.')
            const result = generateSeededCourse({ seed, template, participantCount: Number(data.get('count')) })
            if (!result.ok) throw new Error(result.errors[0]?.message ?? 'Generation failed.')
            return parseConfiguration({ ...result.configuration, runtime: {
              version: 1, ruleset: result.ruleset,
              procedural: { template, fingerprint: result.fingerprint, usedFallback: result.usedFallback },
            } })
          })
        }}>
        <h2 className="text-lg font-semibold">Procedural generator</h2>
        <div className="flex flex-wrap items-end gap-4">
          <label className="grid">Template
            <select className="rounded border p-2" name="template">
              {GENERATION_TEMPLATES.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          <label className="grid">Seed
            <input className="w-36 rounded border p-2" name="seed" defaultValue="42" required inputMode="numeric" />
          </label>
          <label className="grid">Participants
            <input className="w-24 rounded border p-2" type="number" name="count" min={2} max={10} defaultValue={6} required />
          </label>
          <button className="rounded bg-teal-800 p-2 text-white">Generate preview</button>
        </div>
      </form>
      {error && <p role="alert" className="text-rose-800">{error}</p>}
      {preview && (
        <section className="space-y-3 rounded-xl border border-teal-700 bg-white p-5 text-sm" aria-label="Course preview">
          <h2 className="text-lg font-semibold">{preview.scenario.name}</h2>
          <p>Seed {preview.seed} · {preview.characters.length} agents · {preview.scenario.objects.length} objects
            {preview.runtime?.procedural?.usedFallback && ' · Used validated fallback'}
            {preview.runtime?.generation && ` · Confirmed ${preview.runtime.generation.task} · ${preview.runtime.generation.source}`}
          </p>
          <svg className="h-60 w-full rounded bg-stone-100" viewBox={`0 0 ${preview.scenario.width} ${preview.scenario.height}`} aria-label="Course layout">
            {preview.scenario.objects.map(o => <rect key={o.id} x={o.position.x} y={o.position.y} width={o.width} height={o.height}
              fill={
                o.kind === 'wall' ? '#334155'
                  : o.kind === 'goal' ? '#16a34a'
                    : o.kind === 'gate' ? (o.active ? '#d97706' : '#bbf7d0')
                      : o.kind === 'switch' ? (o.active ? '#16a34a' : '#7c3aed')
                        : o.kind === 'resource' ? '#0d9488'
                          : o.kind === 'puzzle' ? '#6366f1'
                            : o.kind === 'rest' ? '#0284c7'
                              : '#14b8a6'
              }
              opacity={o.active || o.kind === 'gate' || o.kind === 'switch' ? 0.9 : 0.35}><title>{o.id}</title></rect>)}
            {preview.scenario.starts.map(s => <circle key={s.templateId} cx={s.position.x} cy={s.position.y} r={1.4}
              fill={preview.characters.find(c => c.id === s.templateId)?.color}><title>{s.templateId}</title></circle>)}
          </svg>
          <div className="flex flex-wrap gap-3">
            <button className="rounded bg-teal-800 p-2 text-white" onClick={() => launch({ config: preview, templateSetLabel: preview.scenario.name, autoResume: true })}>Play preview</button>
            <button className="rounded border p-2" onClick={() => edit(preview)}>Open in editor</button>
            <button className="rounded border p-2" onClick={() => gallery(preview)}>Prepare gallery draft</button>
            <button className="p-2" onClick={() => setPreview(null)}>Discard preview</button>
          </div>
        </section>
      )}
      {warning && <p role="status">{warning}</p>}
      {settings && <AiAssistantPanel initialConfig={settings} desktopBridge={detectDesktopSecretStoreBridge()}
        onConfigChange={config => {
          void saveBrowserAiSettings(getStorage(), config).then(result =>
            setWarning(result.ok ? '' : 'Provider settings could not be saved locally.'))
        }}
        onApply={applied => show(() => appliedConfiguration(applied))} />}
    </div>
  )
}
