import { AI_LIMITS, canonicalJson, deepFreeze, fingerprint, inspectJsonBoundary, issue, isPlainRecord } from './limits'
import type { ValidationResult } from './limits'
import type { GenerationTask } from './consent'
import { assertNoSecrets } from './secrets'
import { validateMapArtifact, type MapDefinition } from './content'

export const REPLAY_PROVENANCE_VERSION = 1 as const
export const MAX_PROVENANCE_RECORDS = 64
export const MAX_PROVENANCE_SIDECAR_BYTES = 64 * 1024
export const MAX_CONFIG_BYTES = 256 * 1024

export interface ExternalGenerationProvenance {
  readonly version: 1
  readonly task: GenerationTask
  readonly source: 'provider' | 'local-template'
  readonly providerId: string
  readonly model: string | null
  readonly destination: 'local-template' | 'desktop-secret-store' | 'ai-proxy'
  readonly map?: MapDefinition
  readonly fallbackReason: string | null
  readonly payloadFingerprint: string
  readonly outputFingerprint: string
  readonly consentFingerprint: string | null
  readonly configFingerprint: string
  readonly createdAt: string
}

export interface ReplayProvenanceSidecar {
  readonly version: 1
  readonly runId: string
  readonly records: readonly ExternalGenerationProvenance[]
}

export interface ReplayLike {
  readonly runId: string
  readonly initialConfig: unknown
}

type ReplayMapFields = Pick<MapDefinition, 'id' | 'name' | 'width' | 'height' | 'objects' |
  'defaultSpawnSlots' | 'extraSpawnSlots' | 'minParticipants' | 'maxParticipants'>

/** Compare the fields projected by buildObstacleCourseConfiguration. */
export function matchesReplayMap(map: ReplayMapFields, config: unknown): boolean {
  if (!isPlainRecord(config) || !isPlainRecord(config.scenario)) return false
  const { id, name, width, height, objects, starts } = config.scenario
  const slots = [...map.defaultSpawnSlots, ...map.extraSpawnSlots]
  return id === map.id && name === map.name && width === map.width && height === map.height &&
    canonicalJson(objects) === canonicalJson(map.objects) &&
    Array.isArray(starts) && starts.length >= map.minParticipants && starts.length <= map.maxParticipants &&
    starts.every((start, index) => isPlainRecord(start) && slots[index] !== undefined &&
      canonicalJson(start.position) === canonicalJson(slots[index].position))
}

export function createExternalGenerationProvenance(input: {
  readonly task: GenerationTask
  readonly source: 'provider' | 'local-template'
  readonly providerId: string
  readonly model?: string | null
  readonly destination: string
  readonly fallbackReason?: string | null
  readonly output: unknown
  readonly consentFingerprint?: string | null
  readonly acceptedConfig: unknown
  readonly createdAt?: string
} & ({ readonly payloadFingerprint: string } | { readonly payload: unknown })): ValidationResult<ExternalGenerationProvenance> {
  if ('payload' in input) {
    const payloadBoundary = inspectJsonBoundary(input.payload, AI_LIMITS.maxInputBytes)
    if (payloadBoundary.length > 0) return { ok: false, issues: payloadBoundary }
  }
  // A validated bundle includes the derived catalog/configuration in addition
  // to the provider artifact. The wire limit has already been applied.
  const outputBoundary = inspectJsonBoundary(input.output, MAX_CONFIG_BYTES, { ...AI_LIMITS, maxJsonNodes: 24000 })
  if (outputBoundary.length > 0) return { ok: false, issues: outputBoundary }
  if (!assertNoSecrets(input.acceptedConfig) || !assertNoSecrets(input.output) || input.task === 'dialogue-paraphrase') {
    return { ok: false, issues: [issue([], 'Only credential-free simulation inputs may be recorded')] }
  }
  const configBoundary = inspectJsonBoundary(input.acceptedConfig, MAX_CONFIG_BYTES, {
    ...AI_LIMITS, maxJsonNodes: 24000, maxJsonArrayItems: 256, maxJsonDepth: 40,
  })
  if (configBoundary.length > 0) return { ok: false, issues: configBoundary }
  const createdAt = input.createdAt ?? new Date().toISOString()
  if (!Number.isFinite(Date.parse(createdAt))) {
    return { ok: false, issues: [issue(['createdAt'], 'Expected an ISO timestamp')] }
  }
  const map = input.task === 'map' && isPlainRecord(input.output)
    ? validateMapArtifact({ map: input.output['map'] }) : null
  if (map && !map.ok) return map
  const record: ExternalGenerationProvenance = {
    version: REPLAY_PROVENANCE_VERSION,
    task: input.task,
    source: input.source,
    providerId: input.providerId.slice(0, 80),
    model: input.model === undefined || input.model === null ? null : input.model.slice(0, 80),
    destination: input.source === 'local-template' ? 'local-template' :
      input.destination === 'desktop-secret-store' ? 'desktop-secret-store' : 'ai-proxy',
    ...(map ? { map: map.value.map } : {}),
    fallbackReason: input.fallbackReason === undefined || input.fallbackReason === null ? null : input.fallbackReason.slice(0, 80),
    payloadFingerprint: 'payloadFingerprint' in input ? input.payloadFingerprint : fingerprint(input.payload),
    outputFingerprint: fingerprint(map ? map.value : input.output),
    consentFingerprint: input.consentFingerprint ?? null,
    configFingerprint: fingerprint(input.acceptedConfig),
    createdAt,
  }
  if (!assertNoSecrets(record) || !validRecord(record, input.acceptedConfig)) {
    return { ok: false, issues: [issue(['provenance'], 'Invalid provenance metadata')] }
  }
  return { ok: true, value: deepFreeze(JSON.parse(canonicalJson(record)) as ExternalGenerationProvenance) }
}

const recordFields = new Set(['version', 'task', 'source', 'providerId', 'model', 'destination', 'fallbackReason',
  'payloadFingerprint', 'outputFingerprint', 'consentFingerprint', 'configFingerprint', 'createdAt', 'map'])
const digest = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{8}$/.test(value)
const identifier = (value: unknown) => typeof value === 'string' && /^[a-zA-Z0-9._/-]{1,80}$/.test(value)

function validRecord(record: ExternalGenerationProvenance, config: unknown): boolean {
  if (!isPlainRecord(record) || !Object.keys(record).every(key => recordFields.has(key))) return false
  if (record.task === 'map') {
    const checked = validateMapArtifact({ map: record.map })
    if (!checked.ok || fingerprint(checked.value) !== record.outputFingerprint ||
        !matchesReplayMap(checked.value.map, config)) return false
  } else if (record.map !== undefined || !['traits', 'scenario'].includes(record.task)) return false
  return record.version === 1 && identifier(record.providerId) && (record.model === null || identifier(record.model)) &&
    (record.source === 'provider' ? ['desktop-secret-store', 'ai-proxy'].includes(record.destination) :
      record.source === 'local-template' && record.destination === 'local-template') &&
    (record.fallbackReason === null || identifier(record.fallbackReason)) &&
    digest(record.payloadFingerprint) && digest(record.outputFingerprint) && digest(record.configFingerprint) &&
    (record.consentFingerprint === null || digest(record.consentFingerprint)) &&
    typeof record.createdAt === 'string' && Number.isFinite(Date.parse(record.createdAt)) &&
    new Date(record.createdAt).toISOString() === record.createdAt
}

export function attachReplayProvenance<T extends ReplayLike>(
  replay: T,
  acceptedConfig: unknown,
  provenance: ExternalGenerationProvenance,
  existing: ReplayProvenanceSidecar | null = null,
): ValidationResult<{ readonly replay: T; readonly sidecar: ReplayProvenanceSidecar }> {
  if (!assertNoSecrets(replay)) {
    return { ok: false, issues: [issue(['replay'], 'Replay contains a credential pattern')] }
  }
  if (!assertNoSecrets(provenance) || !validRecord(provenance, replay.initialConfig)) {
    return { ok: false, issues: [issue(['provenance'], 'Invalid provenance for this replay')] }
  }
  if (existing !== null) {
    const check = verifyReplayProvenance(replay, existing)
    if (!check.ok) return check
  }
  const initialFingerprint = fingerprint(replay.initialConfig)
  if (initialFingerprint !== provenance.configFingerprint || !assertNoSecrets(acceptedConfig) || canonicalJson(acceptedConfig) !== canonicalJson(replay.initialConfig)) {
    return { ok: false, issues: [issue(['replay', 'initialConfig'], 'Replay initialConfig does not match the accepted generated input')] }
  }
  const nextRecords = [...(existing?.records ?? []), provenance]
  if (nextRecords.length > MAX_PROVENANCE_RECORDS) {
    return { ok: false, issues: [issue(['sidecar', 'records'], `Sidecar exceeds ${MAX_PROVENANCE_RECORDS} provenance records`)] }
  }
  const sidecar: ReplayProvenanceSidecar = {
    version: REPLAY_PROVENANCE_VERSION,
    runId: replay.runId,
    records: nextRecords,
  }
  const boundary = inspectJsonBoundary(sidecar, MAX_PROVENANCE_SIDECAR_BYTES)
  if (boundary.length > 0) return { ok: false, issues: boundary }
  return { ok: true, value: { replay, sidecar: deepFreeze(JSON.parse(canonicalJson(sidecar)) as ReplayProvenanceSidecar) } }
}

export function verifyReplayProvenance<T extends ReplayLike>(
  replay: T,
  sidecar: ReplayProvenanceSidecar,
): ValidationResult<true> {
  if (!assertNoSecrets(replay)) {
    return { ok: false, issues: [issue(['replay'], 'Replay contains a credential pattern')] }
  }
  const boundary = inspectJsonBoundary(sidecar, MAX_PROVENANCE_SIDECAR_BYTES)
  if (boundary.length > 0) return { ok: false, issues: boundary }
  if (!assertNoSecrets(sidecar)) {
    return { ok: false, issues: [issue(['sidecar'], 'Provenance sidecar contains a credential pattern')] }
  }
  if (!isPlainRecord(sidecar) || Object.keys(sidecar).length !== 3 || !Array.isArray(sidecar.records) || sidecar.version !== REPLAY_PROVENANCE_VERSION) {
    return { ok: false, issues: [issue(['sidecar', 'version'], 'Unsupported provenance sidecar version')] }
  }
  if (sidecar.runId !== replay.runId) {
    return { ok: false, issues: [issue(['sidecar', 'runId'], 'Provenance sidecar belongs to a different run')] }
  }
  if (sidecar.records.length > MAX_PROVENANCE_RECORDS) {
    return { ok: false, issues: [issue(['sidecar', 'records'], `Sidecar exceeds ${MAX_PROVENANCE_RECORDS} provenance records`)] }
  }
  const configFp = fingerprint(replay.initialConfig)
  for (let i = 0; i < sidecar.records.length; i += 1) {
    const rec = sidecar.records[i]!
    if (!validRecord(rec, replay.initialConfig)) {
      return { ok: false, issues: [issue(['sidecar', 'records', i, 'version'], 'Unsupported provenance record version')] }
    }
    if (rec.configFingerprint !== configFp) {
      return { ok: false, issues: [issue(['sidecar', 'records', i, 'configFingerprint'], 'Replay initialConfig no longer matches the recorded generated input')] }
    }
  }
  return { ok: true, value: true }
}

export function extractReplayGenerationInput<T extends ReplayLike>(replay: T): unknown {
  if (!isPlainRecord(replay.initialConfig) || !assertNoSecrets(replay.initialConfig)) return null
  return deepFreeze(JSON.parse(canonicalJson(replay.initialConfig)) as unknown)
}
