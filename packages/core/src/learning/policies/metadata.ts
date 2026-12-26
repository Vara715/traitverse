import type { DecisionRecord, Replay, RunId } from '@traitverse/schema/index'
import type { DecisionEvidence } from '../../decision/evidence'
import { canonicalJson, fnv1a32 } from '../../replay/checksum'
import {
  HEURISTIC_POLICY_ID,
  HEURISTIC_POLICY_METADATA_REF,
  HEURISTIC_POLICY_REF,
  HEURISTIC_POLICY_VERSION,
  POLICY_LIMITS,
  POLICY_NON_SCIENTIFIC_DISCLAIMER,
  POLICY_REPLAY_ENVELOPE_VERSION,
  POLICY_SCHEMA_VERSION,
  TABULAR_Q_POLICY_ID,
} from './types'
import type {
  PolicyInferenceStats,
  PolicyMetadataRef,
  PolicyRef,
  PolicyReplayEnvelope,
  PolicyRunMetadata,
  SeedDisjointnessResult,
  TabularQInferenceOptions,
  TabularQPolicyArtifact,
} from './types'
import {
  clonePolicyInferenceStats,
  createPolicyInferenceStats,
  createTabularQLearningHook,
  hashSeedSet,
  parsePolicyArtifact,
} from './tabular-q'

const CHECKSUM_PATTERN = /^[0-9a-f]{8}$/
const MAX_SEED = 0xffff_ffff

function isPlainObject(input: unknown): input is Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false
  const proto: unknown = Object.getPrototypeOf(input)
  return proto === Object.prototype || proto === null
}

/** Return the default heuristic policy reference; requires no training artifact. */
export function getDefaultPolicyRef(): PolicyRef {
  return HEURISTIC_POLICY_REF
}

/** Convert a validated tabular Q-learning artifact into its metadata reference. */
export function policyMetadataRefFromArtifact(artifact: Readonly<TabularQPolicyArtifact>): PolicyMetadataRef {
  const verified = parsePolicyArtifact(artifact)
  return Object.freeze({
    id: verified.policy.id,
    version: verified.policy.version,
    kind: verified.policy.kind,
    artifactChecksum: verified.checksum,
    observationSchemaVersion: verified.observationSchemaVersion,
    actionSchemaVersion: verified.actionSchemaVersion,
    rewardSchemaVersion: verified.rewardSchemaVersion,
  })
}

/** Check whether training and evaluation seed sets are strictly disjoint. */
export function checkSeedDisjointness(
  trainingSeeds: readonly number[],
  evaluationSeeds: readonly number[],
): SeedDisjointnessResult {
  const trainingSet = new Set<number>()
  for (const seed of trainingSeeds) {
    if (!Number.isInteger(seed) || seed < 0 || seed > MAX_SEED) {
      throw new RangeError(`Invalid training seed: ${String(seed)}`)
    }
    trainingSet.add(seed)
  }
  const evaluationSet = new Set<number>()
  const overlap: number[] = []
  for (const seed of evaluationSeeds) {
    if (!Number.isInteger(seed) || seed < 0 || seed > MAX_SEED) {
      throw new RangeError(`Invalid evaluation seed: ${String(seed)}`)
    }
    if (evaluationSet.has(seed)) continue
    evaluationSet.add(seed)
    if (trainingSet.has(seed)) overlap.push(seed)
  }
  overlap.sort((a, b) => a - b)
  return {
    disjoint: overlap.length === 0,
    trainingCount: trainingSet.size,
    evaluationCount: evaluationSet.size,
    overlap,
    trainingSeedHash: hashSeedSet(trainingSeeds),
    evaluationSeedHash: hashSeedSet(evaluationSeeds),
  }
}

/** Assert that training and evaluation seed sets are strictly disjoint. */
export function assertDisjointSeedSets(
  trainingSeeds: readonly number[],
  evaluationSeeds: readonly number[],
): SeedDisjointnessResult {
  const result = checkSeedDisjointness(trainingSeeds, evaluationSeeds)
  if (!result.disjoint) {
    const sample = result.overlap.slice(0, 8).join(', ')
    const suffix = result.overlap.length > 8 ? ` (+${result.overlap.length - 8} more)` : ''
    throw new Error(`Training and evaluation seed sets must be disjoint; overlap: [${sample}${suffix}]`)
  }
  return result
}

/**
 * Optional passthrough hook for the default heuristic baseline when callers want
 * decision counts without changing any action choice or requiring training artifacts.
 */
export function createHeuristicDecisionHook(): {
  readonly policy: PolicyMetadataRef
  readonly stats: PolicyInferenceStats
  readonly hook: (record: Readonly<DecisionRecord>, _evidence: Readonly<DecisionEvidence>) => string | null
} {
  const stats = createPolicyInferenceStats()
  const hook = (record: Readonly<DecisionRecord>, _evidence: Readonly<DecisionEvidence>): string | null => {
    stats.decisions += 1
    if (record.selected === null) stats.nullSelections += 1
    return record.selected
  }
  return { policy: HEURISTIC_POLICY_METADATA_REF, stats, hook }
}

/**
 * Resolve an optional policy artifact to a simulation DecisionHook.
 * Passing null or undefined preserves the heuristic default (hook = undefined) with zero artifacts required.
 */
export function createPolicyDecisionHook(
  artifact: Readonly<TabularQPolicyArtifact> | null | undefined,
  options?: TabularQInferenceOptions | undefined,
): {
  readonly policy: PolicyMetadataRef
  readonly hook: ((record: Readonly<DecisionRecord>, evidence: Readonly<DecisionEvidence>) => string | null) | undefined
  readonly stats: PolicyInferenceStats | null
} {
  if (!artifact) {
    return {
      policy: HEURISTIC_POLICY_METADATA_REF,
      hook: undefined,
      stats: null,
    }
  }
  const runner = createTabularQLearningHook(artifact, options)
  return {
    policy: policyMetadataRefFromArtifact(runner.index.artifact),
    hook: runner.hook,
    stats: runner.stats,
  }
}

export interface CreatePolicyRunMetadataOptions {
  readonly runId: RunId
  readonly seed: number
  readonly rotation: number
  readonly tickLimit: number | null
  readonly policy?: PolicyMetadataRef | undefined
  readonly baseline?: PolicyMetadataRef | undefined
  readonly trainingSeeds?: readonly number[] | null | undefined
  readonly evaluationSeedHash?: string | null | undefined
  readonly inference?: Readonly<PolicyInferenceStats> | null | undefined
}

export function createPolicyRunMetadata(options: CreatePolicyRunMetadataOptions): PolicyRunMetadata {
  const policy = options.policy ?? HEURISTIC_POLICY_METADATA_REF
  const baseline = options.baseline ?? HEURISTIC_POLICY_METADATA_REF
  const trainingSeeds = options.trainingSeeds ? [...options.trainingSeeds] : null
  if (trainingSeeds && trainingSeeds.length > POLICY_LIMITS.maxSeeds) {
    throw new Error(`trainingSeeds exceeds ${POLICY_LIMITS.maxSeeds}`)
  }
  return {
    schemaVersion: POLICY_SCHEMA_VERSION,
    policy,
    baseline,
    runId: options.runId,
    seed: options.seed,
    rotation: options.rotation,
    tickLimit: options.tickLimit,
    trainingSeeds,
    trainingSeedHash: trainingSeeds ? hashSeedSet(trainingSeeds) : null,
    evaluationSeedHash: options.evaluationSeedHash ?? null,
    inference: options.inference ? clonePolicyInferenceStats(options.inference) : createPolicyInferenceStats(),
    disclaimer: POLICY_NON_SCIENTIFIC_DISCLAIMER,
  }
}

export function computeReplayChecksum(replay: Readonly<Replay>): string {
  return fnv1a32(canonicalJson(replay))
}

export function computePolicyEnvelopeChecksum(
  envelope: Omit<PolicyReplayEnvelope, 'envelopeChecksum'>,
): string {
  return fnv1a32(canonicalJson(envelope))
}

/**
 * Wrap an unmodified V1 Replay with explicit policy and baseline metadata.
 * Preserves strict V1 ReplaySchema compatibility while recording selected policy versions.
 */
export function wrapReplayWithPolicyMetadata(
  replay: Replay,
  metadata: PolicyRunMetadata,
): PolicyReplayEnvelope {
  if (replay.runId !== metadata.runId) {
    throw new Error(`Replay runId (${replay.runId}) does not match metadata runId (${metadata.runId})`)
  }
  const replayChecksum = computeReplayChecksum(replay)
  const body: Omit<PolicyReplayEnvelope, 'envelopeChecksum'> = {
    kind: 'policyReplayEnvelope',
    envelopeVersion: POLICY_REPLAY_ENVELOPE_VERSION,
    metadata,
    replay,
    replayChecksum,
  }
  return {
    ...body,
    envelopeChecksum: computePolicyEnvelopeChecksum(body),
  }
}

/** Validate a PolicyReplayEnvelope and verify both the replay and envelope checksums. */
export function verifyPolicyReplayEnvelope(input: unknown): {
  readonly ok: boolean
  readonly reason: string | null
  readonly envelope: PolicyReplayEnvelope | null
} {
  if (!isPlainObject(input)) return { ok: false, reason: 'Envelope must be a plain object', envelope: null }
  if (input['kind'] !== 'policyReplayEnvelope') {
    return { ok: false, reason: 'Expected kind "policyReplayEnvelope"', envelope: null }
  }
  if (input['envelopeVersion'] !== POLICY_REPLAY_ENVELOPE_VERSION) {
    return { ok: false, reason: `Unsupported envelopeVersion: ${String(input['envelopeVersion'])}`, envelope: null }
  }
  const metadata = input['metadata']
  if (!isPlainObject(metadata) || metadata['schemaVersion'] !== POLICY_SCHEMA_VERSION) {
    return { ok: false, reason: 'Invalid policy run metadata', envelope: null }
  }
  const policy = metadata['policy']
  const baseline = metadata['baseline']
  if (!isPlainObject(policy) || !isPlainObject(baseline)) {
    return { ok: false, reason: 'Metadata must include policy and baseline references', envelope: null }
  }
  if (
    (policy['id'] !== HEURISTIC_POLICY_ID && policy['id'] !== TABULAR_Q_POLICY_ID) ||
    typeof policy['version'] !== 'string' ||
    policy['version'].length === 0
  ) {
    return { ok: false, reason: 'Invalid metadata.policy reference', envelope: null }
  }
  if (
    baseline['id'] !== HEURISTIC_POLICY_ID ||
    baseline['version'] !== HEURISTIC_POLICY_VERSION
  ) {
    return { ok: false, reason: 'Invalid metadata.baseline reference', envelope: null }
  }
  const replay = input['replay']
  if (!isPlainObject(replay) || replay['kind'] !== 'replay') {
    return { ok: false, reason: 'Embedded replay is missing or invalid', envelope: null }
  }
  if (replay['runId'] !== metadata['runId']) {
    return { ok: false, reason: 'Embedded replay runId does not match metadata runId', envelope: null }
  }
  const replayChecksum = input['replayChecksum']
  const envelopeChecksum = input['envelopeChecksum']
  if (typeof replayChecksum !== 'string' || !CHECKSUM_PATTERN.test(replayChecksum)) {
    return { ok: false, reason: 'Invalid replayChecksum', envelope: null }
  }
  if (typeof envelopeChecksum !== 'string' || !CHECKSUM_PATTERN.test(envelopeChecksum)) {
    return { ok: false, reason: 'Invalid envelopeChecksum', envelope: null }
  }
  const typed = input as unknown as PolicyReplayEnvelope
  if (computeReplayChecksum(typed.replay) !== replayChecksum) {
    return { ok: false, reason: 'Embedded replay checksum mismatch', envelope: null }
  }
  const { envelopeChecksum: recordedChecksum, ...body } = typed
  if (computePolicyEnvelopeChecksum(body) !== recordedChecksum) {
    return { ok: false, reason: 'Envelope checksum mismatch', envelope: null }
  }
  return { ok: true, reason: null, envelope: typed }
}
