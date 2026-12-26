import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import {
  AI_LIMITS,
  DEFAULT_BROWSER_AI_CONFIG,
  validateBrowserAiConfig,
  type BrowserAiConfig,
  type GenerationTask,
} from '../../../../packages/ai-providers/src/index'
import {
  detectDesktopSecretStoreBridge,
  resolveConfiguredAdapter,
  type DesktopAiBridge,
} from './settings'
import type { AcceptanceValidationOptions } from './validation'
import {
  createGenerationWorkflow,
  type AppliedGeneration,
  type GenerationWorkflowState,
} from './workflow'

export interface AiAssistantPanelProps {
  readonly initialConfig?: BrowserAiConfig | undefined
  readonly desktopBridge?: DesktopAiBridge | null | undefined
  readonly validationOptions?: AcceptanceValidationOptions | undefined
  readonly onApply: (applied: AppliedGeneration) => void
  readonly onConfigChange?: ((config: BrowserAiConfig) => void) | undefined
}

const GENERATION_CONTENT_TASKS: readonly Exclude<GenerationTask, 'dialogue-paraphrase'>[] = [
  'scenario',
  'map',
  'traits',
]

export function AiAssistantPanel({
  initialConfig = DEFAULT_BROWSER_AI_CONFIG,
  desktopBridge,
  validationOptions,
  onApply,
  onConfigChange,
}: AiAssistantPanelProps) {
  const [workflow] = useState(() => createGenerationWorkflow())
  const workflowState: GenerationWorkflowState = useSyncExternalStore(
    workflow.subscribe,
    workflow.getState,
    workflow.getState,
  )

  useEffect(() => () => { workflow.reset() }, [workflow])

  const resolvedDesktopBridge = useMemo(
    () => (desktopBridge !== undefined ? desktopBridge : detectDesktopSecretStoreBridge()),
    [desktopBridge],
  )

  const [enabled, setEnabled] = useState(initialConfig.enabled)
  const [proxyUrl, setProxyUrl] = useState(initialConfig.proxyUrl ?? '')
  const [providerId, setProviderId] = useState(initialConfig.providerId ?? '')
  const [model, setModel] = useState(initialConfig.model ?? '')
  const [secretRef, setSecretRef] = useState('')
  const [useDesktopSecretStore, setUseDesktopSecretStore] = useState(initialConfig.useDesktopSecretStore)
  const [configError, setConfigError] = useState<string | null>(null)

  const [task, setTask] = useState<Exclude<GenerationTask, 'dialogue-paraphrase'>>('scenario')
  const [seedText, setSeedText] = useState('20261220')
  const [participantCount, setParticipantCount] = useState(6)
  const [prompt, setPrompt] = useState('')
  const seed = Number(seedText)
  const validSeed = /^\d{1,10}$/.test(seedText) && seed <= 0xffff_ffff

  const buildConfig = useCallback((): BrowserAiConfig | null => {
    const candidate = {
      enabled,
      proxyUrl: proxyUrl.trim() === '' ? null : proxyUrl.trim(),
      providerId: providerId.trim() === '' ? null : providerId.trim(),
      model: model.trim() === '' ? null : model.trim(),
      useDesktopSecretStore,
      consentRequired: true as const,
    }
    const validated = validateBrowserAiConfig(candidate)
    if (!validated.ok) {
      setConfigError(validated.issues[0]?.message ?? 'Invalid AI provider settings.')
      return null
    }
    setConfigError(null)
    return validated.value
  }, [enabled, model, providerId, proxyUrl, useDesktopSecretStore])

  const handleGenerateLocal = useCallback(() => {
    if (!validSeed) return
    setConfigError(null)
    void workflow.requestGeneration({
      task,
      config: DEFAULT_BROWSER_AI_CONFIG,
      prompt: '',
      input: { seed, participantCount },
      validationOptions,
    })
  }, [participantCount, seed, validSeed, task, workflow, validationOptions])

  const handleGenerate = useCallback(() => {
    if (!enabled || !validSeed) return
    const config = buildConfig()
    if (config === null) return
    const adapterResult = resolveConfiguredAdapter(config, {
      secretRef: secretRef.trim() === '' ? null : secretRef.trim(),
      desktopBridge: resolvedDesktopBridge,
    })
    if (!adapterResult.ok) {
      setConfigError(adapterResult.issues[0]?.message ?? 'Unable to initialize configured provider adapter.')
      return
    }
    onConfigChange?.(config)
    void workflow.requestGeneration({
      task,
      config,
      prompt,
      input: { seed, participantCount },
      validationOptions,
      adapter: adapterResult.value,
      secretRef: secretRef.trim() === '' ? null : secretRef.trim(),
    })
  }, [buildConfig, enabled, onConfigChange, participantCount, prompt, resolvedDesktopBridge, secretRef, seed, validSeed, task, workflow, validationOptions])

  const handleApply = useCallback(() => {
    if (workflow.getState().status !== 'awaiting-confirmation') return
    const next = workflow.confirmApply(workflowState.preview?.previewId)
    if (next.status === 'applied' && next.applied !== null) {
      onApply(next.applied)
    }
  }, [onApply, workflow, workflowState.preview?.previewId])

  const busy = workflowState.status === 'generating'
  const consent = workflowState.pendingConsent
  const preview = workflowState.preview

  return (
    <section
      onChangeCapture={() => {
        if (workflow.getState().status !== 'idle') workflow.reset()
      }}
      aria-label="Optional natural-language creation assistant"
      className="flex flex-col gap-4 rounded-xl border border-stone-300 bg-white p-4 text-xs text-stone-800"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-stone-900">Optional AI Creation Assistant</h3>
          <p className="text-[11px] text-stone-600">
            Disabled by default. Local play and deterministic template creation always work offline without external providers.
          </p>
        </div>
        <span
          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
            enabled
              ? 'border-amber-300 bg-amber-50 text-amber-900'
              : 'border-emerald-300 bg-emerald-50 text-emerald-900'
          }`}
        >
          {enabled ? 'External opt-in' : 'Local-only'}
        </span>
      </div>

      <fieldset className="flex flex-col gap-2 rounded-lg border border-stone-200 bg-stone-50 p-3">
        <legend className="px-1 text-[11px] font-semibold text-stone-700">Provider Settings (No Secrets in Browser)</legend>
        <label className="flex items-center gap-2 font-medium text-stone-800">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(event) => {
              setEnabled(event.target.checked)
              if (!event.target.checked) {
                setSecretRef('')
                setConfigError(null)
                onConfigChange?.(DEFAULT_BROWSER_AI_CONFIG)
              }
            }}
          />
          Enable opt-in external generation (explicit consent required before every transmission)
        </label>

        {enabled && (
          <div className="mt-1 grid gap-2 sm:grid-cols-2">
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-stone-700">Proxy URL (HTTPS or loopback HTTP)</span>
              <input
                type="url"
                value={proxyUrl}
                onChange={(event) => setProxyUrl(event.target.value)}
                placeholder="http://127.0.0.1:8787/v1/generate"
                className="rounded-md border border-stone-300 bg-white px-2 py-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-stone-700">Secret Reference ID (not an API key)</span>
              <input
                type="text"
                autoComplete="off"
                maxLength={64}
                value={secretRef}
                onChange={(event) => setSecretRef(event.target.value)}
                placeholder="default"
                className="rounded-md border border-stone-300 bg-white px-2 py-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-stone-700">Provider ID (optional)</span>
              <input
                type="text"
                value={providerId}
                onChange={(event) => setProviderId(event.target.value)}
                placeholder="openai-compatible"
                className="rounded-md border border-stone-300 bg-white px-2 py-1.5 font-mono text-[11px]"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] font-medium text-stone-700">Model ID (optional)</span>
              <input
                type="text"
                value={model}
                onChange={(event) => setModel(event.target.value)}
                placeholder="configured-by-proxy"
                className="rounded-md border border-stone-300 bg-white px-2 py-1.5 font-mono text-[11px]"
              />
            </label>
            {resolvedDesktopBridge && (
              <label className="flex items-center gap-2 sm:col-span-2">
                <input
                  type="checkbox"
                  checked={useDesktopSecretStore}
                  onChange={(event) => setUseDesktopSecretStore(event.target.checked)}
                />
                Use desktop secret store bridge instead of HTTP proxy
              </label>
            )}
          </div>
        )}

        {configError && (
          <p role="alert" className="rounded-md border border-rose-300 bg-rose-50 px-2 py-1.5 text-[11px] text-rose-900">
            {configError}
          </p>
        )}
      </fieldset>

      <div className="grid gap-2 sm:grid-cols-3">
        <label className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-stone-700">Task</span>
          <select
            value={task}
            onChange={(event) => setTask(event.target.value as Exclude<GenerationTask, 'dialogue-paraphrase'>)}
            className="rounded-md border border-stone-300 bg-white px-2 py-1.5 text-[11px]"
          >
            {GENERATION_CONTENT_TASKS.map((option) => (
              <option key={option} value={option}>{option}</option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-stone-700">Seed</span>
          <input
            type="text"
            inputMode="numeric"
            aria-invalid={!validSeed}
            value={seedText}
            onChange={(event) => setSeedText(event.target.value)}
            className="rounded-md border border-stone-300 bg-white px-2 py-1.5 font-mono text-[11px]"
          />
          {!validSeed && <span role="alert">Enter a whole number from 0 to 4294967295.</span>}
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-[11px] font-medium text-stone-700">Participants (2–10)</span>
          <select
            value={participantCount}
            onChange={(event) => setParticipantCount(Number(event.target.value))}
            className="rounded-md border border-stone-300 bg-white px-2 py-1.5 font-mono text-[11px]"
          >
            {Array.from({ length: 9 }, (_, i) => <option key={i} value={i + 2}>{i + 2}</option>)}
          </select>
        </label>
      </div>

      {enabled && <label className="flex flex-col gap-1">
        <span className="text-[11px] font-medium text-stone-700">Description for the external provider. Leave out credentials.</span>
        <textarea
          rows={3}
          maxLength={AI_LIMITS.maxPromptChars}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          placeholder="Describe a fictional obstacle course, map layout, or balanced trait set."
          className="rounded-md border border-stone-300 bg-white p-2 text-[11px]"
        />
      </label>}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={handleGenerateLocal}
          disabled={busy || !validSeed}
          className="rounded-lg border border-stone-300 bg-stone-100 px-3 py-1.5 font-semibold text-stone-900 hover:bg-stone-200 disabled:opacity-50"
        >
          Generate Local Template
        </button>
        {enabled && <button
          type="button"
          onClick={handleGenerate}
          disabled={busy || !validSeed}
          className="rounded-lg bg-teal-800 px-3 py-1.5 font-semibold text-white hover:bg-teal-900 disabled:opacity-50"
        >
          Review before sending
        </button>}
        {busy && (
          <button
            type="button"
            onClick={() => workflow.cancel()}
            className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-1.5 font-semibold text-rose-900 hover:bg-rose-100"
          >
            Cancel
          </button>
        )}
      </div>

      {workflowState.status === 'awaiting-consent' && consent && (
        <div role="dialog" aria-label="Confirm content transmission" className="flex flex-col gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3">
          <h4 className="font-semibold text-amber-950">Consent required before transmitting content</h4>
          <p>Approval covers this request and one retry if the connection fails.</p>
          <dl className="grid grid-cols-2 gap-1 text-[11px] text-amber-950">
            <dt className="font-medium">Destination</dt>
            <dd className="break-all font-mono">{consent.destination}</dd>
            <dt className="font-medium">Task</dt>
            <dd className="font-mono">{consent.tasks.join(', ')}</dd>
            <dt className="font-medium">Size / Fingerprint</dt>
            <dd className="font-mono">{consent.payloadBytes} bytes · {consent.payloadFingerprint}</dd>
            <dt className="font-medium">Expires</dt>
            <dd className="font-mono">{consent.expiresAt}</dd>
          </dl>
          <pre className="max-h-32 overflow-auto whitespace-pre-wrap break-all rounded border border-amber-200 bg-white p-2 font-mono text-[10px] text-stone-800">
            {consent.preview}
          </pre>
          {consent.hasDetectedSecrets && (
            <p role="alert" className="rounded border border-rose-300 bg-rose-50 px-2 py-1 text-[11px] text-rose-900">
              Possible credentials were detected in the outbound payload. Remove them before transmitting.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={consent.hasDetectedSecrets}
              onClick={() => void workflow.confirmConsent(consent)}
              className="rounded-lg bg-amber-800 px-3 py-1.5 font-semibold text-white hover:bg-amber-900 disabled:opacity-50"
            >
              Approve & Transmit
            </button>
            <button
              type="button"
              onClick={() => workflow.denyConsent()}
              className="rounded-lg border border-amber-400 bg-white px-3 py-1.5 font-semibold text-amber-950 hover:bg-amber-100"
            >
              Decline
            </button>
          </div>
        </div>
      )}

      {preview && (
        <div aria-label="Generated content preview" className="flex flex-col gap-2 rounded-lg border border-stone-300 bg-stone-50 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-semibold text-stone-900">Preview & Confirmation</h4>
            <span className="rounded-full border border-stone-300 bg-white px-2 py-0.5 font-mono text-[10px]">
              {preview.source}{preview.fallbackReason ? ` · fallback: ${preview.fallbackReason}` : ''}
            </span>
          </div>
          <p className="text-[11px] text-stone-700">{preview.summary}</p>
          {!preview.validation.ok && (
            <ul role="alert" className="list-disc space-y-0.5 rounded border border-rose-300 bg-rose-50 py-1.5 pr-2 pl-6 text-[11px] text-rose-900">
              {preview.validation.issues.map((entry, idx) => (
                <li key={`${entry.path.join('.')}-${idx}`}>
                  {entry.path.length > 0 ? `${entry.path.join('.')}: ` : ''}{entry.message}
                </li>
              ))}
            </ul>
          )}
          <pre className="max-h-48 overflow-auto rounded border border-stone-200 bg-white p-2 font-mono text-[10px] text-stone-800">
            {JSON.stringify(preview.validation.ok ? preview.validation.value : preview.rawArtifact, null, 2)}
          </pre>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={!preview.canConfirm || workflowState.status === 'applied'}
              onClick={handleApply}
              className="rounded-lg bg-emerald-800 px-3 py-1.5 font-semibold text-white hover:bg-emerald-900 disabled:opacity-50"
            >
              {workflowState.status === 'applied' ? 'Applied' : 'Confirm & Apply'}
            </button>
            <button
              type="button"
              onClick={() => workflowState.status === 'applied' ? workflow.reset() : workflow.rejectPreview()}
              className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 font-semibold text-stone-800 hover:bg-stone-100"
            >
              {workflowState.status === 'applied' ? 'Close' : 'Discard'}
            </button>
          </div>
        </div>
      )}

      {workflowState.error && workflowState.status !== 'awaiting-consent' && !preview && (
        <p role="alert" className="rounded-md border border-rose-300 bg-rose-50 px-2 py-1.5 text-[11px] text-rose-900">
          {workflowState.error}
        </p>
      )}
    </section>
  )
}
