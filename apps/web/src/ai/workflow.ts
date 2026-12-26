import { loadConfiguration } from '@traitverse/content/catalog/index'
import { validateConfigurationData } from '@traitverse/content/validation/index'
import { recordReplay, type RecordReplayOptions } from '@traitverse/core/replay/index'
import type { Configuration, Replay } from '@traitverse/schema/index'
import {
  DEFAULT_BROWSER_AI_CONFIG,
  DESKTOP_SECRET_STORE_DESTINATION,
  assertNoSecrets,
  attachReplayProvenance,
  buildGenerationPayload,
  canonicalJson,
  validateGenerationPayload,
  validateSecretRef,
  createConsentPromptData,
  createConsentReceipt,
  createExternalGenerationProvenance,
  deepFreeze,
  fingerprint,
  issue,
  matchesReplayMap,
  runGeneration,
  validateBrowserAiConfig,
  verifyReplayProvenance,
  type BrowserAiConfig,
  type ConsentPromptData,
  type ExternalGenerationProvenance,
  type GeneratedArtifact,
  type GenerationTask,
  type ProviderAdapter,
  type ReplayLike,
  type ReplayProvenanceSidecar,
  type ValidationIssue,
  type ValidationResult,
} from '../../../../packages/ai-providers/src/index'
import {
  createLocalValidatedFallback,
  validateGeneratedArtifactForAcceptance,
  type AcceptanceValidationOptions,
  type AcceptanceValidationResult,
  type AcceptedGeneratedBundle,
} from './validation'

export type WorkflowStatus =
  | 'idle'
  | 'awaiting-consent'
  | 'generating'
  | 'awaiting-confirmation'
  | 'applied'
  | 'rejected'
  | 'cancelled'
  | 'failed'

export interface GenerationPreview {
  readonly previewId: string
  readonly task: GenerationTask
  readonly source: 'provider' | 'local-template'
  readonly providerId: string
  readonly model: string | null
  readonly destination: string
  readonly fallbackReason: string | null
  readonly attempts: number
  readonly consentFingerprint: string | null
  readonly payloadFingerprint: string
  readonly rawArtifact: GeneratedArtifact | AcceptedGeneratedBundle
  readonly validation: AcceptanceValidationResult<AcceptedGeneratedBundle>
  readonly canConfirm: boolean
  readonly summary: string
  readonly createdAt: string
}

export interface AppliedGeneration {
  readonly previewId: string
  readonly task: GenerationTask
  readonly source: 'provider' | 'local-template'
  readonly bundle: AcceptedGeneratedBundle
  readonly providerId: string
  readonly model: string | null
  readonly destination: ExternalGenerationProvenance['destination']
  readonly fallbackReason: string | null
  readonly consentFingerprint: string | null
  readonly payloadFingerprint: string
  readonly appliedAt: string
}

export interface PendingConsentRequest {
  readonly task: GenerationTask
  readonly config: BrowserAiConfig
  readonly prompt: string
  readonly input: unknown
  readonly secretRef: string | null
  readonly payload: unknown
  readonly adapter: ProviderAdapter
  readonly destination: string
  readonly promptData: ConsentPromptData
  readonly timeoutMs?: number | undefined
  readonly maxRetries?: number | undefined
  readonly retryDelayMs?: number | undefined
  readonly validationOptions?: AcceptanceValidationOptions | undefined
}

export interface GenerationWorkflowState {
  readonly status: WorkflowStatus
  readonly pendingConsent: ConsentPromptData | null
  readonly preview: GenerationPreview | null
  readonly applied: AppliedGeneration | null
  readonly error: string | null
  readonly issues: readonly ValidationIssue[]
}

export interface WorkflowRequestOptions {
  readonly task: GenerationTask
  readonly config?: BrowserAiConfig | undefined
  readonly prompt?: string | undefined
  readonly input?: unknown
  readonly adapter?: ProviderAdapter | null | undefined
  readonly secretRef?: string | null | undefined
  readonly timeoutMs?: number | undefined
  readonly maxRetries?: number | undefined
  readonly retryDelayMs?: number | undefined
  readonly consentTtlMs?: number | undefined
  readonly validationOptions?: AcceptanceValidationOptions | undefined
}

function summarizeBundle(
  task: GenerationTask,
  validation: AcceptanceValidationResult<AcceptedGeneratedBundle>,
): string {
  if (!validation.ok) {
    return `Validation failed (${validation.issues.length} issue${validation.issues.length === 1 ? '' : 's'}) — review before retrying.`
  }
  const value = validation.value
  switch (value.kind) {
    case 'traits':
      return `${value.traits.length} trait(s) and ${value.characters.length} character template(s) validated through TraitDefinitionSchema and createTraitCatalog.`
    case 'map':
      return `Map '${value.map.name}' (${value.map.width}x${value.map.height}, ${value.map.objects.length} objects, ${value.map.routes.length} route(s)) passed catalog and reachability checks.`
    case 'scenario':
      return `Scenario '${value.configuration.scenario.name}' (${value.configuration.characters.length} participants, ${value.configuration.scenario.objects.length} objects) passed ConfigurationSchema and semantic checks.`
    case 'dialogue-paraphrase':
      return `Presentation-only paraphrase for ${task} (${value.text.length} chars).`
  }
}

function extractSeed(input: unknown): number | undefined {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return undefined
  const seed = (input as Record<string, unknown>)['seed']
  return typeof seed === 'number' && Number.isInteger(seed) ? seed : undefined
}

function extractParticipantCount(input: unknown): number | undefined {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return undefined
  const count = (input as Record<string, unknown>)['participantCount']
  return typeof count === 'number' && Number.isInteger(count) ? count : undefined
}

function buildLocalPreview(
  options: {
    readonly task: GenerationTask
    readonly fallbackReason: string
    readonly payload: unknown
    readonly input: unknown
    readonly attempts: number
    readonly consentFingerprint: string | null
    readonly validationOptions?: AcceptanceValidationOptions | undefined
    readonly sequence: number
    readonly now: () => number
  },
): GenerationPreview {
  const seed = extractSeed(options.input)
  const participantCount = extractParticipantCount(options.input)
  const validation = createLocalValidatedFallback(options.task, {
    ...options.validationOptions,
    ...(seed !== undefined ? { seed } : {}),
    ...(participantCount !== undefined ? { participantCount } : {}),
  })
  const rawArtifact: GeneratedArtifact | AcceptedGeneratedBundle = validation.ok
    ? validation.value
    : { text: '' }
  const createdAt = new Date(options.now()).toISOString()
  const previewId = `prev:${fingerprint({ task: options.task, source: 'local-template', payload: options.payload, sequence: options.sequence, createdAt })}`
  return deepFreeze<GenerationPreview>({
    previewId,
    task: options.task,
    source: 'local-template',
    providerId: 'local-template',
    model: null,
    destination: 'local-template',
    fallbackReason: options.fallbackReason,
    attempts: options.attempts,
    consentFingerprint: options.consentFingerprint,
    payloadFingerprint: fingerprint(options.payload),
    rawArtifact,
    validation,
    canConfirm: validation.ok,
    summary: summarizeBundle(options.task, validation),
    createdAt,
  })
}

export interface GenerationWorkflowController {
  readonly getState: () => GenerationWorkflowState
  readonly subscribe: (listener: () => void) => () => void
  readonly requestGeneration: (options: WorkflowRequestOptions) => Promise<GenerationWorkflowState>
  readonly confirmConsent: (review?: ConsentPromptData) => Promise<GenerationWorkflowState>
  readonly denyConsent: () => GenerationWorkflowState
  readonly cancel: () => GenerationWorkflowState
  readonly confirmApply: (previewId?: string) => GenerationWorkflowState
  readonly rejectPreview: () => GenerationWorkflowState
  readonly reset: () => GenerationWorkflowState
}

/**
 * State machine enforcing:
 * 1. Opt-in consent before any content is transmitted externally.
 * 2. Cancellation, timeouts, bounded retries, and validated local fallback.
 * 3. Exact hand-authored validation + preview + explicit confirmation before apply.
 */
export function createGenerationWorkflow(
  deps: { readonly now?: (() => number) | undefined } = {},
): GenerationWorkflowController {
  const nowFn = deps.now ?? Date.now
  let sequence = 0
  const listeners = new Set<() => void>()
  let pending: PendingConsentRequest | null = null
  let activeAbort: AbortController | null = null

  let state: GenerationWorkflowState = deepFreeze<GenerationWorkflowState>({
    status: 'idle',
    pendingConsent: null,
    preview: null,
    applied: null,
    error: null,
    issues: [],
  })

  const update = (next: GenerationWorkflowState): GenerationWorkflowState => {
    state = deepFreeze(next)
    for (const listener of listeners) listener()
    return state
  }

  const runValidatedLocal = (
    options: WorkflowRequestOptions,
    fallbackReason: string,
    payload: unknown,
    attempts = 0,
    consentFingerprint: string | null = null,
  ): GenerationWorkflowState => {
    const preview = buildLocalPreview({
      task: options.task,
      fallbackReason,
      payload,
      input: options.input ?? {},
      attempts,
      consentFingerprint,
      ...(options.validationOptions !== undefined ? { validationOptions: options.validationOptions } : {}),
      sequence,
      now: nowFn,
    })
    return update({
      status: preview.canConfirm ? 'awaiting-confirmation' : 'failed',
      pendingConsent: null,
      preview,
      applied: null,
      error: preview.canConfirm ? null : preview.summary,
      issues: preview.validation.ok ? [] : preview.validation.issues,
    })
  }

  return {
    getState: () => state,
    subscribe(listener: () => void): () => void {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },

    async requestGeneration(options: WorkflowRequestOptions): Promise<GenerationWorkflowState> {
      activeAbort?.abort(new Error('superseded'))
      activeAbort = null
      pending = null

      const validatedConfig = validateBrowserAiConfig(options.config ?? DEFAULT_BROWSER_AI_CONFIG)
      if (!validatedConfig.ok) {
        return update({
          status: 'failed',
          pendingConsent: null,
          preview: null,
          applied: null,
          error: validatedConfig.issues[0]?.message ?? 'Invalid AI provider settings',
          issues: validatedConfig.issues,
        })
      }

      const config = validatedConfig.value
      const prompt = config.enabled ? options.prompt ?? '' : ''
      const candidate = buildGenerationPayload(options.task, config, prompt, options.input ?? {})
      const checked = validateGenerationPayload(candidate)
      const ref = validateSecretRef(options.secretRef)
      if (!checked.ok || !ref.ok || options.task === 'dialogue-paraphrase') {
        const issues = !checked.ok ? checked.issues : !ref.ok ? ref.issues :
          [issue(['task'], 'Use the dialogue preview with a matching social message')]
        return update({
          status: 'failed', pendingConsent: null, preview: null, applied: null,
          error: issues[0]?.message ?? 'Invalid request', issues,
        })
      }
      // Detach from mutable editor data before showing the consent screen.
      const input: unknown = deepFreeze(JSON.parse(canonicalJson(candidate.input)))
      const payload = deepFreeze({ ...candidate, input })
      sequence += 1

      if (!config.enabled) {
        return runValidatedLocal({ ...options, input }, 'providers-disabled', payload)
      }

      const adapter = options.adapter ?? null
      if (adapter === null || adapter.id === 'local-template') {
        return runValidatedLocal({ ...options, input }, adapter === null ? 'no-adapter' : 'local-template', payload)
      }

      const destination = config.useDesktopSecretStore
        ? DESKTOP_SECRET_STORE_DESTINATION
        : config.proxyUrl
      if (destination === null || adapter.destination !== destination) {
        return update({
          status: 'failed',
          pendingConsent: null,
          preview: null,
          applied: null,
          error: 'Configured adapter destination does not match browser AI settings.',
          issues: [issue(['adapter', 'destination'], 'Destination mismatch')],
        })
      }

      const promptData = createConsentPromptData(
        [options.task],
        destination,
        payload,
        options.consentTtlMs,
        nowFn(),
      )
      if (promptData === null) {
        return update({
          status: 'failed',
          pendingConsent: null,
          preview: null,
          applied: null,
          error: 'Generation input exceeds configured limits or targets an invalid destination.',
          issues: [issue(['input'], 'Unable to construct consent prompt data')],
        })
      }

      pending = {
        task: options.task,
        config,
        prompt,
        input,
        secretRef: options.secretRef ?? null,
        payload,
        adapter,
        destination,
        promptData,
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
        ...(options.maxRetries !== undefined ? { maxRetries: options.maxRetries } : {}),
        ...(options.retryDelayMs !== undefined ? { retryDelayMs: options.retryDelayMs } : {}),
        ...(options.validationOptions !== undefined ? { validationOptions: options.validationOptions } : {}),
      }

      return update({
        status: 'awaiting-consent',
        pendingConsent: promptData,
        preview: null,
        applied: null,
        error: promptData.hasDetectedSecrets
          ? 'Possible credentials were detected in the outbound payload. Transmission is blocked until removed.'
          : null,
        issues: promptData.hasDetectedSecrets
          ? [issue(['payload'], 'Remove credential-like text before transmitting')]
          : [],
      })
    },

    async confirmConsent(review?: ConsentPromptData): Promise<GenerationWorkflowState> {
      const request = pending
      if (review && review !== request?.promptData) return state
      if (state.status === 'generating') return state
      if (!request || state.status !== 'awaiting-consent') {
        return update({
          status: 'failed',
          pendingConsent: null,
          preview: null,
          applied: null,
          error: 'No pending consent request to approve.',
          issues: [issue(['consent'], 'Nothing awaiting consent')],
        })
      }

      if (request.promptData.hasDetectedSecrets || !assertNoSecrets(request.payload)) {
        pending = null
        return update({
          status: 'failed',
          pendingConsent: null,
          preview: null,
          applied: null,
          error: 'Refusing to transmit content that appears to contain credentials.',
          issues: [issue(['payload'], 'Remove credential-like values before transmitting')],
        })
      }

      const now = nowFn()
      const ttlMs = Date.parse(request.promptData.expiresAt) - now
      if (ttlMs <= 0 || canonicalJson(request.payload) !== request.promptData.preview) {
        pending = null
        return update({
          status: 'failed', pendingConsent: null, preview: null, applied: null,
          error: 'The review expired or changed. Review the content again before sending.',
          issues: [issue(['consent'], 'A new review is required')],
        })
      }
      const receiptResult = createConsentReceipt({
        ttlMs,
        tasks: [request.task],
        destination: request.destination,
        payload: request.payload,
        now,
      })
      if (!receiptResult.ok) {
        pending = null
        return update({
          status: 'failed',
          pendingConsent: null,
          preview: null,
          applied: null,
          error: receiptResult.issues[0]?.message ?? 'Consent failed',
          issues: receiptResult.issues,
        })
      }

      pending = null
      const abort = new AbortController()
      activeAbort = abort
      update({
        status: 'generating',
        pendingConsent: null,
        preview: null,
        applied: null,
        error: null,
        issues: [],
      })

      try {
        const result = await runGeneration({
          task: request.task,
          config: request.config,
          input: request.input,
          prompt: request.prompt,
          adapter: request.adapter,
          secretRef: request.secretRef,
          consentReceipt: receiptResult.value,
          signal: abort.signal,
          now: nowFn,
          ...(request.timeoutMs !== undefined ? { timeoutMs: request.timeoutMs } : {}),
          ...(request.maxRetries !== undefined ? { maxRetries: request.maxRetries } : {}),
          ...(request.retryDelayMs !== undefined ? { retryDelayMs: request.retryDelayMs } : {}),
        })

        if (activeAbort !== abort) return state
        activeAbort = null

        if (!result.ok) {
          return update({
            status: result.code === 'cancelled' ? 'cancelled' : 'failed',
            pendingConsent: null,
            preview: null,
            applied: null,
            error: result.message,
            issues: result.issues,
          })
        }

        if (result.source === 'local-template') {
          return runValidatedLocal(request, result.fallbackReason ?? 'provider-fallback', request.payload,
            result.attempts, result.consentFingerprint)
        }

        const validationOptions: AcceptanceValidationOptions = {
          ...(request.validationOptions ?? {}),
          ...(extractSeed(request.input) !== undefined ? { seed: extractSeed(request.input) } : {}),
        }
        const validation = validateGeneratedArtifactForAcceptance(
          request.task,
          result.artifact,
          validationOptions,
        )
        if (!validation.ok) {
          return runValidatedLocal(request, 'invalid-content', request.payload, result.attempts, result.consentFingerprint)
        }
        const createdAt = new Date(nowFn()).toISOString()
        const preview: GenerationPreview = deepFreeze<GenerationPreview>({
          previewId: `prev:${fingerprint({ task: request.task, output: result.outputFingerprint, sequence, createdAt })}`,
          task: request.task,
          source: 'provider',
          providerId: result.providerId,
          model: request.config.model,
          destination: result.destination,
          fallbackReason: null,
          attempts: result.attempts,
          consentFingerprint: result.consentFingerprint,
          payloadFingerprint: result.payloadFingerprint,
          rawArtifact: result.artifact,
          validation,
          canConfirm: validation.ok,
          summary: summarizeBundle(request.task, validation),
          createdAt,
        })

        return update({
          status: 'awaiting-confirmation',
          pendingConsent: null,
          preview,
          applied: null,
          error: null,
          issues: [],
        })
      } catch {
        if (abort.signal.aborted) return state
        activeAbort = null
        return update({
          status: 'failed', pendingConsent: null, preview: null, applied: null,
          error: 'Generation could not be completed.', issues: [],
        })
      }
    },

    denyConsent(): GenerationWorkflowState {
      pending = null
      if (state.status !== 'awaiting-consent') return state
      return update({
        status: 'rejected',
        pendingConsent: null,
        preview: null,
        applied: null,
        error: null,
        issues: [],
      })
    },

    cancel(): GenerationWorkflowState {
      pending = null
      if (activeAbort) {
        const abort = activeAbort
        activeAbort = null
        abort.abort(new Error('cancelled'))
      }
      return update({
        status: 'cancelled',
        pendingConsent: null,
        preview: null,
        applied: null,
        error: 'Generation was cancelled.',
        issues: [],
      })
    },

    confirmApply(previewId?: string): GenerationWorkflowState {
      const preview = state.preview
      if (state.status !== 'awaiting-confirmation' || preview === null) {
        return update({
          ...state,
          error: 'No validated preview is waiting for confirmation.',
          issues: [issue(['preview'], 'Preview required before applying generated content')],
        })
      }
      if (preview.previewId !== previewId) {
        return update({
          ...state,
          error: 'Preview identifier mismatch; review the latest preview before applying.',
          issues: [issue(['previewId'], 'Preview mismatch')],
        })
      }
      if (!preview.canConfirm || !preview.validation.ok) {
        return update({
          ...state,
          error: 'Cannot apply generated content until it passes all hand-authored validation checks.',
          issues: preview.validation.ok ? [] : preview.validation.issues,
        })
      }
      const applied: AppliedGeneration = deepFreeze<AppliedGeneration>({
        previewId: preview.previewId,
        task: preview.task,
        source: preview.source,
        bundle: preview.validation.value,
        providerId: preview.providerId,
        model: preview.model,
        destination: preview.source === 'local-template' ? 'local-template' :
          preview.destination === DESKTOP_SECRET_STORE_DESTINATION ? DESKTOP_SECRET_STORE_DESTINATION : 'ai-proxy',
        fallbackReason: preview.fallbackReason,
        consentFingerprint: preview.consentFingerprint,
        payloadFingerprint: preview.payloadFingerprint,
        appliedAt: new Date(nowFn()).toISOString(),
      })
      return update({
        status: 'applied',
        pendingConsent: null,
        preview,
        applied,
        error: null,
        issues: [],
      })
    },

    rejectPreview(): GenerationWorkflowState {
      if (state.status !== 'awaiting-confirmation') return state
      return update({
        status: 'rejected',
        pendingConsent: null,
        preview: null,
        applied: null,
        error: null,
        issues: [],
      })
    },

    reset(): GenerationWorkflowState {
      pending = null
      activeAbort?.abort(new Error('reset'))
      activeAbort = null
      return update({
        status: 'idle',
        pendingConsent: null,
        preview: null,
        applied: null,
        error: null,
        issues: [],
      })
    },
  }
}

function configurationForApplied(applied: AppliedGeneration, raw: unknown): ValidationResult<Configuration> {
  const loaded = loadConfiguration(raw)
  if (!loaded.ok || !assertNoSecrets(loaded.value) || !validateConfigurationData(loaded.value).ok) {
    return { ok: false, issues: [issue(['initialConfig'], 'A valid, credential-free configuration is required')] }
  }
  const config = loaded.value
  const bundle = applied.bundle
  const equals = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b)
  // Match the accepted content itself. A checksum of a caller-supplied
  // configuration alone cannot establish that the generated input was used.
  const matches = bundle.kind === 'scenario' ? equals(config, bundle.configuration)
    : bundle.kind === 'map' ? matchesReplayMap(bundle.map, config)
    : bundle.kind === 'traits' && bundle.traits.every(trait => config.traits.some(item => equals(item, trait))) &&
      bundle.characters.every(character => config.characters.some(item => equals(item, character)))
  if (!matches || bundle.kind !== applied.task) {
    return { ok: false, issues: [issue(['initialConfig'], 'The configuration does not contain the confirmed generation')] }
  }
  return { ok: true, value: config }
}

/** Record only the accepted configuration and simulation commands, never a prompt or a provider call. */
export function recordAppliedReplay(
  applied: AppliedGeneration,
  options: Omit<RecordReplayOptions, 'seed'>,
  configuration?: Configuration,
): ValidationResult<{ readonly replay: Replay; readonly sidecar: ReplayProvenanceSidecar }> {
  const candidate = configuration ?? (applied.bundle.kind === 'scenario' ? applied.bundle.configuration : null)
  const checked = configurationForApplied(applied, candidate)
  if (!checked.ok) return checked
  try {
    const replay = recordReplay(checked.value, { ...options, seed: checked.value.seed })
    return attachAppliedProvenanceToReplay(replay, applied, checked.value)
  } catch {
    return { ok: false, issues: [issue(['replay'], 'The requested recording could not be created')] }
  }
}

export function createReplayProvenanceForApplied(
  applied: AppliedGeneration,
  acceptedConfig: unknown,
): ValidationResult<ExternalGenerationProvenance> {
  const config = configurationForApplied(applied, acceptedConfig)
  if (!config.ok) return config
  return createExternalGenerationProvenance({
    task: applied.task,
    source: applied.source,
    providerId: applied.providerId,
    model: applied.model,
    destination: applied.destination,
    fallbackReason: applied.fallbackReason,
    payloadFingerprint: applied.payloadFingerprint,
    output: applied.bundle,
    consentFingerprint: applied.consentFingerprint,
    acceptedConfig: config.value,
    createdAt: applied.appliedAt,
  })
}

export function attachAppliedProvenanceToReplay<T extends ReplayLike>(
  replay: T,
  applied: AppliedGeneration,
  acceptedConfig: unknown,
  existing: ReplayProvenanceSidecar | null = null,
): ValidationResult<{ readonly replay: T; readonly sidecar: ReplayProvenanceSidecar }> {
  const provenance = createReplayProvenanceForApplied(applied, acceptedConfig)
  if (!provenance.ok) return provenance
  const attached = attachReplayProvenance(replay, acceptedConfig, provenance.value, existing)
  if (!attached.ok) return attached
  const verified = verifyReplayProvenance(attached.value.replay, attached.value.sidecar)
  if (!verified.ok) return verified
  return attached
}
