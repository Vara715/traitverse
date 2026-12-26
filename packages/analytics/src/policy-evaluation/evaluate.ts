import type { Configuration, Event, RunId, Snapshot } from '../../../schema/src/index'
import { createSimulation } from '../../../core/src/index'
import {
  HEURISTIC_POLICY_METADATA_REF,
  POLICY_NON_SCIENTIFIC_DISCLAIMER,
  assertDisjointSeedSets,
  createPolicyDecisionHook,
  createPolicyInferenceStats,
  createPolicyRunMetadata,
  hashSeedSet,
  parsePolicyArtifact,
  policyMetadataRefFromArtifact,
  wrapReplayWithPolicyMetadata,
} from '../../../core/src/learning/policies/index'
import type {
  PolicyInferenceStats,
  PolicyMetadataRef,
  PolicyReplayEnvelope,
  TabularQPolicyArtifact,
} from '../../../core/src/learning/policies/types'
import { aggregateExperiment } from '../aggregate'
import { buildExperimentPlan, parseSeedSet } from '../plan'
import { createRunRecord } from '../record'
import type { EndReason, ExperimentJob, RunRecord, RunStatus, TrajectorySample } from '../types'
import { wilsonInterval } from '../uncertainty'
import { computeDistribution, computePairedComparison, normalizeStartAssignmentsKey } from './stats'
import { POLICY_EVALUATION_SCHEMA_VERSION } from './types'
import type {
  BudgetParityChecks,
  PairedMetricSample,
  PolicyConditionSummary,
  PolicyEvaluationPlan,
  PolicyEvaluationReport,
  PolicyEvaluationRequest,
  PolicyEvaluationRunEntry,
  PolicyInferenceCoverage,
  PolicyReplaySummary,
  PolicyStartSlotDistribution,
  RepeatabilityCheck,
  SimulationLike,
} from './types'

const DEFAULT_TICK_LIMIT = 600
const DEFAULT_SAMPLE_INTERVAL = 30

function sameNumberArray(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function prefixRunId(baseRunId: string, prefix: 'base' | 'pol'): RunId {
  const suffix = baseRunId.startsWith('run:') ? baseRunId.slice('run:'.length) : baseRunId
  return `run:${prefix}-${suffix}`.slice(0, 68) as RunId
}

/** Build matched baseline and policy evaluation plans with enforced disjoint seed sets and budget parity. */
export function buildPolicyEvaluationPlan(request: PolicyEvaluationRequest): PolicyEvaluationPlan {
  const verifiedArtifact = parsePolicyArtifact(request.artifact)
  const trainingSeeds =
    request.trainingSeeds !== undefined
      ? parseSeedSet(request.trainingSeeds)
      : [...verifiedArtifact.training.trainingSeeds]
  if (request.trainingSeeds !== undefined) {
    const providedSet = new Set(trainingSeeds)
    const missing = verifiedArtifact.training.trainingSeeds.filter(seed => !providedSet.has(seed))
    if (missing.length > 0) {
      const sample = missing.slice(0, 8).join(', ')
      const suffix = missing.length > 8 ? ` (+${missing.length - 8} more)` : ''
      throw new Error(`Provided trainingSeeds must include all artifact training seeds; missing: [${sample}${suffix}]`)
    }
  }
  const evaluationSeeds = parseSeedSet(request.evaluationSeeds)
  assertDisjointSeedSets(verifiedArtifact.training.trainingSeeds, evaluationSeeds)
  const disjointness = assertDisjointSeedSets(trainingSeeds, evaluationSeeds)

  const tickLimit = request.tickLimit ?? request.config.scenario.tickLimit ?? DEFAULT_TICK_LIMIT
  if (!Number.isInteger(tickLimit) || tickLimit < 1 || tickLimit > 108_000) {
    throw new RangeError(`Evaluation tickLimit must be an integer in [1, 108000]; received ${String(tickLimit)}`)
  }
  const sampleInterval = request.sampleInterval ?? DEFAULT_SAMPLE_INTERVAL
  if (!Number.isInteger(sampleInterval) || sampleInterval < 1 || sampleInterval > tickLimit) {
    throw new RangeError(`Evaluation sampleInterval must be an integer in [1, ${tickLimit}]`)
  }

  const boundedConfig: Configuration = {
    ...request.config,
    scenario: {
      ...request.config.scenario,
      tickLimit,
    },
  }
  const basePlan = buildExperimentPlan({
    config: boundedConfig,
    seeds: evaluationSeeds,
    rotations: request.rotations ?? null,
    rotationCount: request.rotationCount ?? null,
  })
  const baselineRuns: ExperimentJob[] = basePlan.runs.map(job => ({
    ...job,
    runId: prefixRunId(job.runId, 'base'),
  }))
  const policyRuns: ExperimentJob[] = basePlan.runs.map(job => ({
    ...job,
    runId: prefixRunId(job.runId, 'pol'),
  }))
  const baselinePlan = { ...basePlan, runs: baselineRuns }
  const policyPlan = { ...basePlan, runs: policyRuns }

  const sameEvaluationSeeds = sameNumberArray(baselinePlan.seedSet, policyPlan.seedSet)
  const sameRotations = sameNumberArray(baselinePlan.rotations, policyPlan.rotations)
  const sameRunCount = baselinePlan.runCount === policyPlan.runCount
  let sameStartAssignments = sameRunCount
  if (sameStartAssignments) {
    for (let i = 0; i < baselinePlan.runs.length; i += 1) {
      const bJob = baselinePlan.runs[i]
      const pJob = policyPlan.runs[i]
      if (!bJob || !pJob) {
        sameStartAssignments = false
        break
      }
      if (
        bJob.seed !== pJob.seed ||
        bJob.rotation !== pJob.rotation ||
        normalizeStartAssignmentsKey(bJob.startAssignments) !== normalizeStartAssignmentsKey(pJob.startAssignments)
      ) {
        sameStartAssignments = false
        break
      }
    }
  }
  const parityChecks: BudgetParityChecks = {
    sameEvaluationSeeds,
    sameRotations,
    sameRunCount,
    sameTickLimit: true,
    sameSampleInterval: true,
    sameStartAssignments,
    allMatch: sameEvaluationSeeds && sameRotations && sameRunCount && sameStartAssignments,
  }
  if (!parityChecks.allMatch) {
    throw new Error('Policy evaluation budget parity check failed')
  }

  return {
    scenarioId: boundedConfig.scenario.id,
    scenarioName: boundedConfig.scenario.name,
    tickLimit,
    sampleInterval,
    trainingSeeds,
    evaluationSeeds,
    trainingSeedHash: disjointness.trainingSeedHash,
    evaluationSeedHash: disjointness.evaluationSeedHash,
    disjoint: true,
    rotations: [...basePlan.rotations],
    baselinePlan,
    policyPlan,
    parityChecks,
  }
}

function captureTrajectorySample(snapshot: Snapshot): TrajectorySample {
  return {
    tick: snapshot.tick,
    agents: snapshot.agents.map(agent => ({
      agentId: agent.id,
      x: agent.position.x,
      y: agent.position.y,
      energy: agent.energy,
      status: agent.result.status,
    })),
  }
}

function runSingleEvaluatedJob(params: {
  readonly condition: 'baseline' | 'policy'
  readonly job: ExperimentJob
  readonly tickLimit: number
  readonly sampleInterval: number
  readonly artifact: Readonly<TabularQPolicyArtifact> | null
  readonly trainingSeeds: readonly number[] | null
  readonly evaluationSeedHash: string
  readonly captureReplay: boolean
  readonly includeFullEnvelope: boolean
  readonly inferenceOptions: PolicyEvaluationRequest['inferenceOptions']
}): PolicyEvaluationRunEntry {
  const { condition, job, tickLimit, sampleInterval, artifact } = params
  const resolved = createPolicyDecisionHook(condition === 'policy' ? artifact : null, params.inferenceOptions)
  const sim: SimulationLike = createSimulation(job.config, job.runId as RunId, resolved.hook)

  const events: Event[] = []
  const trajectory: TrajectorySample[] = []
  let finalSnapshot: Snapshot = sim.snapshot()
  trajectory.push(captureTrajectorySample(finalSnapshot))

  let endReason: EndReason | null = null
  let ticks = 0
  while (ticks < tickLimit) {
    sim.step()
    ticks += 1
    const batch = sim.events()
    for (const event of batch) {
      if (event.type === 'commandRejected') continue
      events.push(event)
      if (event.type === 'ended') {
        endReason = event.reason
      }
    }
    if (ticks % sampleInterval === 0 || endReason !== null || ticks === tickLimit) {
      finalSnapshot = sim.snapshot()
      trajectory.push(captureTrajectorySample(finalSnapshot))
    }
    if (endReason !== null) break
  }

  const status: RunStatus = endReason === 'completed' ? 'completed' : 'incomplete'
  const record: RunRecord = createRunRecord({
    runId: job.runId,
    index: job.index,
    seed: job.seed,
    rotation: job.rotation,
    startAssignments: job.startAssignments,
    config: job.config,
    events,
    finalSnapshot,
    trajectory,
    status,
    started: true,
    endReason: endReason ?? 'tickLimit',
    terminalTick: endReason !== null ? ticks : null,
    ticksSimulated: ticks,
    durationMs: 0,
    startedAtMs: 0,
    finishedAtMs: 0,
    createdAtMs: 0,
  })

  const inference: PolicyInferenceStats = resolved.stats ?? createPolicyInferenceStats()
  const metadata = createPolicyRunMetadata({
    runId: job.runId as RunId,
    seed: job.seed,
    rotation: job.rotation,
    tickLimit,
    policy: resolved.policy,
    baseline: HEURISTIC_POLICY_METADATA_REF,
    trainingSeeds: condition === 'policy' ? params.trainingSeeds : null,
    evaluationSeedHash: params.evaluationSeedHash,
    inference,
  })

  let replaySummary: PolicyReplaySummary | null = null
  let replayEnvelope: PolicyReplayEnvelope | null = null
  if (params.captureReplay) {
    const replay = sim.serializeReplay()
    const envelope = wrapReplayWithPolicyMetadata(replay, metadata)
    replaySummary = {
      condition,
      runId: job.runId as RunId,
      seed: job.seed,
      rotation: job.rotation,
      throughTick: replay.throughTick,
      policy: metadata.policy,
      baseline: metadata.baseline,
      replayChecksum: envelope.replayChecksum,
      envelopeChecksum: envelope.envelopeChecksum,
    }
    if (params.includeFullEnvelope) replayEnvelope = envelope
  }

  return {
    condition,
    record,
    metadata,
    inference: metadata.inference,
    replaySummary,
    replayEnvelope,
  }
}

function summarizeInferenceCoverage(
  entries: readonly PolicyEvaluationRunEntry[],
  confidence: number,
): PolicyInferenceCoverage {
  let totalDecisions = 0
  let seenStateDecisions = 0
  let unseenStateDecisions = 0
  let policySelections = 0
  let fallbackSelections = 0
  let nullSelections = 0
  const actionClassCounts: Record<string, number> = {}

  for (const entry of entries) {
    const stats = entry.inference
    totalDecisions += stats.decisions
    seenStateDecisions += stats.seenStateDecisions
    unseenStateDecisions += stats.unseenStateDecisions
    policySelections += stats.policySelections
    fallbackSelections += stats.fallbackSelections
    nullSelections += stats.nullSelections
    for (const [key, count] of Object.entries(stats.actionClassCounts)) {
      actionClassCounts[key] = (actionClassCounts[key] ?? 0) + count
    }
  }

  return {
    totalDecisions,
    seenStateDecisions,
    unseenStateDecisions,
    seenStateRate: wilsonInterval(seenStateDecisions, totalDecisions, confidence, 'policyDecisions'),
    policySelections,
    policySelectionRate: wilsonInterval(policySelections, totalDecisions, confidence, 'policyDecisions'),
    fallbackSelections,
    fallbackRate: wilsonInterval(fallbackSelections, totalDecisions, confidence, 'policyDecisions'),
    nullSelections,
    rngDraws: 0,
    actionClassCounts,
  }
}

function summarizeStartSlots(
  records: readonly RunRecord[],
  confidence: number,
): PolicyStartSlotDistribution[] {
  const bySlot = new Map<
    number,
    {
      terminalRuns: number
      completedRuns: number
      wins: number
      finishTicks: number[]
      progressFinals: number[]
    }
  >()
  for (const record of records) {
    if (!record.terminal) continue
    for (const agent of record.agents) {
      let bucket = bySlot.get(agent.startIndex)
      if (!bucket) {
        bucket = { terminalRuns: 0, completedRuns: 0, wins: 0, finishTicks: [], progressFinals: [] }
        bySlot.set(agent.startIndex, bucket)
      }
      bucket.terminalRuns += 1
      if (record.completed) bucket.completedRuns += 1
      if (record.completed && agent.rank === 1) bucket.wins += 1
      if (agent.finishTick !== null) bucket.finishTicks.push(agent.finishTick)
      if (agent.progressFinal !== null) bucket.progressFinals.push(agent.progressFinal)
    }
  }
  return [...bySlot.entries()]
    .sort(([a], [b]) => a - b)
    .map(([startIndex, bucket]) => ({
      startIndex,
      terminalRuns: bucket.terminalRuns,
      completedRuns: bucket.completedRuns,
      finishCount: bucket.finishTicks.length,
      wins: bucket.wins,
      winRate: wilsonInterval(bucket.wins, bucket.completedRuns, confidence, 'completedAgentStarts'),
      finishTick: computeDistribution(bucket.finishTicks, confidence),
      progressFinal: computeDistribution(bucket.progressFinals, confidence),
    }))
}

function summarizeCondition(
  condition: 'baseline' | 'policy',
  policy: PolicyMetadataRef,
  entries: readonly PolicyEvaluationRunEntry[],
  planned: number,
  confidence: number,
): PolicyConditionSummary {
  const records = entries.map(entry => entry.record)
  const aggregate = aggregateExperiment({ records, planned }, { generatedAtMs: 0, confidence })
  const completedRecords = records.filter(record => record.completed)
  const terminalRecords = records.filter(record => record.terminal)
  const finishedAgents = terminalRecords.reduce((sum, record) => sum + record.finishedCount, 0)
  const totalAgentAppearances = terminalRecords.reduce((sum, record) => sum + record.agents.length, 0)

  const completionTicks = completedRecords
    .map(record => record.terminalTick)
    .filter((value): value is number => value !== null)
  const finishTicks: number[] = []
  for (const record of terminalRecords) {
    for (const agent of record.agents) {
      if (agent.finishTick !== null) finishTicks.push(agent.finishTick)
    }
  }
  const progressFinal = terminalRecords
    .map(record => record.metrics.progressFinalMean)
    .filter((value): value is number => value !== null)
  const progressArea = terminalRecords
    .map(record => record.metrics.progressAreaMean)
    .filter((value): value is number => value !== null)
  const energyFinal = terminalRecords
    .map(record => record.metrics.energyFinalMean)
    .filter((value): value is number => value !== null)
  const energyDelta = terminalRecords
    .map(record => record.metrics.energyDeltaMean)
    .filter((value): value is number => value !== null)
  const decisionsPerRun = terminalRecords.map(record => record.actions.decisions)
  const resourcesConsumed = terminalRecords.map(record => record.metrics.resourcesConsumed)

  return {
    condition,
    policy,
    aggregate,
    rates: {
      completed: wilsonInterval(completedRecords.length, planned, confidence, 'plannedRuns'),
      incomplete: wilsonInterval(
        records.filter(record => record.incomplete).length,
        planned,
        confidence,
        'plannedRuns',
      ),
      completedRunTopTie: wilsonInterval(
        completedRecords.filter(record => record.topTie).length,
        completedRecords.length,
        confidence,
        'completedRuns',
      ),
      finishAcrossAgentRuns: wilsonInterval(
        finishedAgents,
        totalAgentAppearances,
        confidence,
        'agentAppearances',
      ),
    },
    distributions: {
      completionTime: computeDistribution(completionTicks, confidence),
      finishTick: computeDistribution(finishTicks, confidence),
      progressFinal: computeDistribution(progressFinal, confidence),
      progressArea: computeDistribution(progressArea, confidence),
      energyFinal: computeDistribution(energyFinal, confidence),
      energyDelta: computeDistribution(energyDelta, confidence),
      decisionsPerRun: computeDistribution(decisionsPerRun, confidence),
      resourcesConsumed: computeDistribution(resourcesConsumed, confidence),
    },
    startSlots: summarizeStartSlots(records, confidence),
    inference: summarizeInferenceCoverage(entries, confidence),
  }
}

function buildPairedSamples(
  baselineEntries: readonly PolicyEvaluationRunEntry[],
  policyEntries: readonly PolicyEvaluationRunEntry[],
  extract: (record: RunRecord) => number | null,
): PairedMetricSample[] {
  const byKey = new Map<string, { seed: number; rotation: number; baseline: number | null; policy: number | null }>()
  for (const entry of baselineEntries) {
    const key = `${entry.record.seed}:${entry.record.rotation}`
    byKey.set(key, {
      seed: entry.record.seed,
      rotation: entry.record.rotation,
      baseline: extract(entry.record),
      policy: null,
    })
  }
  for (const entry of policyEntries) {
    const key = `${entry.record.seed}:${entry.record.rotation}`
    const existing = byKey.get(key)
    if (existing) {
      existing.policy = extract(entry.record)
    } else {
      byKey.set(key, {
        seed: entry.record.seed,
        rotation: entry.record.rotation,
        baseline: null,
        policy: extract(entry.record),
      })
    }
  }
  return [...byKey.values()].sort((a, b) => a.seed - b.seed || a.rotation - b.rotation)
}

function buildLimitations(
  plan: PolicyEvaluationPlan,
  artifact: TabularQPolicyArtifact,
  policySummary: PolicyConditionSummary,
  confidence: number,
): string[] {
  const notes: string[] = [
    `Continuous and paired-difference ${Math.round(confidence * 100)}% confidence intervals use a normal (z) approximation rather than Student's t distribution; interpret intervals cautiously when n < 30.`,
    `The tabular Q-learning policy observes a compact discrete local state (energy bucket, relative goal distance bucket, interactable/rest/blocked/crowded flags, incumbent category) and cannot represent full spatial geometry, multi-step routes, or social history.`,
    `Training budget was capped at ${artifact.training.budgetSummary.maxEpisodes} episodes, ${artifact.training.budgetSummary.maxTicksPerEpisode} ticks/episode, ${artifact.training.budgetSummary.maxDecisionUpdates} decision updates, and ${artifact.training.budgetSummary.maxStates} states (${artifact.training.statesDiscovered} discovered, ${artifact.training.stateUpdatesDropped} updates dropped). Unseen states fall back deterministically to the heuristic proposal.`,
    `Results reflect a single trained policy artifact (${artifact.policy.id}@${artifact.policy.version}, checksum ${artifact.checksum}) on scenario "${plan.scenarioName}" (${plan.scenarioId}) with fictional game reward weights; they do not capture variance across multiple training seed sets or hyperparameters.`,
    `Physical start slots can be asymmetric across lanes; start-slot rotation and paired (seed, rotation) comparisons control for position bias, and slot-level distributions are reported separately.`,
    POLICY_NON_SCIENTIFIC_DISCLAIMER,
  ]
  if (plan.baselinePlan.runCount < 30) {
    notes.unshift(`Evaluation sample size is small (n = ${plan.baselinePlan.runCount} matched (seed, rotation) pairs across ${plan.evaluationSeeds.length} evaluation seeds); statistical uncertainty is wide.`)
  }
  if (policySummary.inference.fallbackSelections > 0 && policySummary.inference.totalDecisions > 0) {
    const rate = ((policySummary.inference.fallbackSelections / policySummary.inference.totalDecisions) * 100).toFixed(1)
    notes.push(`During evaluation, ${policySummary.inference.fallbackSelections}/${policySummary.inference.totalDecisions} (${rate}%) policy decisions used deterministic fallback, and ${policySummary.inference.unseenStateDecisions}/${policySummary.inference.totalDecisions} hit unseen states.`)
  } else if (policySummary.inference.unseenStateDecisions > 0 && policySummary.inference.totalDecisions > 0) {
    notes.push(`During evaluation, ${policySummary.inference.unseenStateDecisions}/${policySummary.inference.totalDecisions} policy decisions hit unseen states.`)
  }
  return notes
}

/**
 * Execute a reproducible paired evaluation comparing an optional trained tabular Q-learning policy
 * against the existing heuristic baseline across disjoint seeds, rotated starts, and equal budgets.
 */
export function runPolicyEvaluation(request: PolicyEvaluationRequest): PolicyEvaluationReport {
  const artifact = parsePolicyArtifact(request.artifact)
  const plan = buildPolicyEvaluationPlan(request)
  const confidence = request.confidence ?? 0.95
  const captureReplays = request.captureReplays ?? true
  const includeFullEnvelope = request.includeFullReplayEnvelopes ?? false
  const verifyRepeatability = request.verifyRepeatability ?? true
  const policyRef = policyMetadataRefFromArtifact(artifact)

  const baselineEntries: PolicyEvaluationRunEntry[] = []
  const policyEntries: PolicyEvaluationRunEntry[] = []
  const replayRecords: PolicyReplaySummary[] = []

  for (const job of plan.baselinePlan.runs) {
    const entry = runSingleEvaluatedJob({
      condition: 'baseline',
      job,
      tickLimit: plan.tickLimit,
      sampleInterval: plan.sampleInterval,
      artifact: null,
      trainingSeeds: null,
      evaluationSeedHash: plan.evaluationSeedHash,
      captureReplay: captureReplays,
      includeFullEnvelope,
      inferenceOptions: request.inferenceOptions,
    })
    baselineEntries.push(entry)
    if (entry.replaySummary) replayRecords.push(entry.replaySummary)
  }

  for (const job of plan.policyPlan.runs) {
    const entry = runSingleEvaluatedJob({
      condition: 'policy',
      job,
      tickLimit: plan.tickLimit,
      sampleInterval: plan.sampleInterval,
      artifact,
      trainingSeeds: plan.trainingSeeds,
      evaluationSeedHash: plan.evaluationSeedHash,
      captureReplay: captureReplays,
      includeFullEnvelope,
      inferenceOptions: request.inferenceOptions,
    })
    policyEntries.push(entry)
    if (entry.replaySummary) replayRecords.push(entry.replaySummary)
  }

  let repeatability: RepeatabilityCheck = {
    checked: false,
    seed: null,
    rotation: null,
    baselineMatch: null,
    policyMatch: null,
    baselineChecksum: null,
    policyChecksum: null,
  }
  const firstBaseJob = plan.baselinePlan.runs[0]
  const firstPolicyJob = plan.policyPlan.runs[0]
  const firstBaseEntry = baselineEntries[0]
  const firstPolicyEntry = policyEntries[0]
  if (verifyRepeatability && captureReplays && firstBaseJob && firstPolicyJob && firstBaseEntry && firstPolicyEntry) {
    const baseRepeat = runSingleEvaluatedJob({
      condition: 'baseline',
      job: firstBaseJob,
      tickLimit: plan.tickLimit,
      sampleInterval: plan.sampleInterval,
      artifact: null,
      trainingSeeds: null,
      evaluationSeedHash: plan.evaluationSeedHash,
      captureReplay: true,
      includeFullEnvelope: false,
      inferenceOptions: request.inferenceOptions,
    })
    const policyRepeat = runSingleEvaluatedJob({
      condition: 'policy',
      job: firstPolicyJob,
      tickLimit: plan.tickLimit,
      sampleInterval: plan.sampleInterval,
      artifact,
      trainingSeeds: plan.trainingSeeds,
      evaluationSeedHash: plan.evaluationSeedHash,
      captureReplay: true,
      includeFullEnvelope: false,
      inferenceOptions: request.inferenceOptions,
    })
    repeatability = {
      checked: true,
      seed: firstBaseJob.seed,
      rotation: firstBaseJob.rotation,
      baselineMatch:
        baseRepeat.replaySummary !== null &&
        firstBaseEntry.replaySummary !== null &&
        baseRepeat.replaySummary.replayChecksum === firstBaseEntry.replaySummary.replayChecksum,
      policyMatch:
        policyRepeat.replaySummary !== null &&
        firstPolicyEntry.replaySummary !== null &&
        policyRepeat.replaySummary.replayChecksum === firstPolicyEntry.replaySummary.replayChecksum,
      baselineChecksum: baseRepeat.replaySummary?.replayChecksum ?? null,
      policyChecksum: policyRepeat.replaySummary?.replayChecksum ?? null,
    }
  }

  const baselineSummary = summarizeCondition(
    'baseline',
    HEURISTIC_POLICY_METADATA_REF,
    baselineEntries,
    plan.baselinePlan.runCount,
    confidence,
  )
  const policySummary = summarizeCondition(
    'policy',
    policyRef,
    policyEntries,
    plan.policyPlan.runCount,
    confidence,
  )

  const completedRateDelta =
    policySummary.rates.completed.value !== null && baselineSummary.rates.completed.value !== null
      ? policySummary.rates.completed.value - baselineSummary.rates.completed.value
      : null

  const report: PolicyEvaluationReport = {
    kind: 'policyEvaluationReport',
    schemaVersion: POLICY_EVALUATION_SCHEMA_VERSION,
    generatedAt: request.generatedAt ?? null,
    confidence,
    scenario: {
      id: request.config.scenario.id,
      name: request.config.scenario.name,
      width: request.config.scenario.width,
      height: request.config.scenario.height,
      participantCount: request.config.characters.length,
      startCount: request.config.scenario.starts.length,
      tickLimit: plan.tickLimit,
    },
    policy: policyRef,
    baseline: HEURISTIC_POLICY_METADATA_REF,
    seeds: {
      trainingSeeds: [...plan.trainingSeeds],
      evaluationSeeds: [...plan.evaluationSeeds],
      trainingSeedHash: plan.trainingSeedHash,
      evaluationSeedHash: plan.evaluationSeedHash,
      disjoint: true,
      overlap: [],
    },
    rotations: [...plan.rotations],
    budgets: {
      training: artifact.training.budgetSummary,
      baselineEvaluation: {
        runCount: plan.baselinePlan.runCount,
        seedCount: plan.evaluationSeeds.length,
        rotationCount: plan.rotations.length,
        tickLimit: plan.tickLimit,
        sampleInterval: plan.sampleInterval,
        inferenceDeterministic: true,
        rngDrawsDuringInference: 0,
      },
      policyEvaluation: {
        runCount: plan.policyPlan.runCount,
        seedCount: plan.evaluationSeeds.length,
        rotationCount: plan.rotations.length,
        tickLimit: plan.tickLimit,
        sampleInterval: plan.sampleInterval,
        inferenceDeterministic: true,
        rngDrawsDuringInference: 0,
      },
      parityChecks: plan.parityChecks,
    },
    baselineSummary,
    policySummary,
    comparison: {
      completedRateDelta,
      metrics: {
        completedRun: computePairedComparison(
          buildPairedSamples(baselineEntries, policyEntries, record => (record.completed ? 1 : 0)),
          'completedRun',
          'higherIsBetter',
          confidence,
        ),
        terminalTick: computePairedComparison(
          buildPairedSamples(baselineEntries, policyEntries, record => record.terminalTick),
          'terminalTick',
          'lowerIsBetter',
          confidence,
        ),
        progressFinalMean: computePairedComparison(
          buildPairedSamples(baselineEntries, policyEntries, record => record.metrics.progressFinalMean),
          'progressFinalMean',
          'higherIsBetter',
          confidence,
        ),
        progressAreaMean: computePairedComparison(
          buildPairedSamples(baselineEntries, policyEntries, record => record.metrics.progressAreaMean),
          'progressAreaMean',
          'higherIsBetter',
          confidence,
        ),
        energyFinalMean: computePairedComparison(
          buildPairedSamples(baselineEntries, policyEntries, record => record.metrics.energyFinalMean),
          'energyFinalMean',
          'higherIsBetter',
          confidence,
        ),
        decisionsPerRun: computePairedComparison(
          buildPairedSamples(baselineEntries, policyEntries, record => record.actions.decisions),
          'decisionsPerRun',
          'lowerIsBetter',
          confidence,
        ),
        finishRate: computePairedComparison(
          buildPairedSamples(baselineEntries, policyEntries, record => record.metrics.finishRate),
          'finishRate',
          'higherIsBetter',
          confidence,
        ),
      },
      repeatability,
    },
    runs: {
      baseline: baselineEntries,
      policy: policyEntries,
    },
    replayRecords,
    limitations: buildLimitations(plan, artifact, policySummary, confidence),
    disclaimer: POLICY_NON_SCIENTIFIC_DISCLAIMER,
  }

  // Keep seed hash helper referenced cleanly for strict artifact traceability.
  if (report.seeds.trainingSeedHash !== hashSeedSet(report.seeds.trainingSeeds)) {
    throw new Error('Internal seed hash consistency error')
  }
  return report
}
