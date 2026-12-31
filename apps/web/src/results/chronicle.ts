import type { AgentId, Configuration, Event, FeatureEvent, Snapshot } from '@traitverse/schema/index'
import type { RunSummary } from '../arena/deriveViewModel'
import type { SimulationTelemetry } from '../worker/index'
import { characterName, readable, traitName } from './story'

export type StoryCategory =
  | 'configuration'
  | 'decision'
  | 'opportunity'
  | 'uncertainty'
  | 'strategy'
  | 'success'
  | 'setback'
  | 'social'
  | 'trait-conflict'
  | 'emergence'
  | 'capability'
  | 'temporary-state'
  | 'learned-preference'
  | 'milestone'
  | 'run-outcome'

export type StoryCertainty = 'observed' | 'associated'

export type StateFactCategory =
  | 'initial-configuration'
  | 'temporary-state'
  | 'learned-preference'
  | 'capability'
  | 'emergent-trait'

export interface EvidenceSource {
  readonly kind: 'event' | 'feature' | 'snapshot' | 'telemetry' | 'config'
  readonly ref: string
  readonly tick: number | null
}

export interface ChronicleClaim {
  readonly id: string
  readonly tick: number
  readonly sequence: number | null
  readonly category: StoryCategory
  readonly agentId: AgentId | null
  readonly title: string
  readonly detail: string
  readonly certainty: StoryCertainty
  readonly interpretation: string
  readonly sources: readonly EvidenceSource[]
  readonly seekTick: number
}

export interface StateFact {
  readonly id: string
  readonly agentId: AgentId | null
  readonly label: string
  readonly value: string
  readonly category: StateFactCategory
  readonly sources: readonly EvidenceSource[]
}

export interface ChronicleCoverage {
  readonly eventCount: number
  readonly featureCount: number
  readonly hasInitialSnapshot: boolean
  readonly hasFinalSnapshot: boolean
  readonly hasTelemetry: boolean
  readonly hasV3History: boolean
  readonly isLegacy: boolean
  readonly isIncomplete: boolean
  readonly fromTick: number | null
  readonly throughTick: number | null
}

export interface Chronicle {
  readonly claims: readonly ChronicleClaim[]
  readonly highlights: readonly ChronicleClaim[]
  readonly stateFacts: readonly StateFact[]
  readonly coverage: ChronicleCoverage
  readonly limitations: readonly string[]
  readonly legend: readonly { readonly certainty: StoryCertainty; readonly text: string }[]
}

export interface ChronicleInput {
  readonly config: Configuration | null
  readonly events: readonly Event[]
  readonly initialSnapshot: Snapshot | null
  readonly finalSnapshot: Snapshot | null
  readonly telemetry: SimulationTelemetry | null
  readonly featureEvents?: readonly FeatureEvent[] | null
  readonly summary?: RunSummary | null
  readonly legacyReason?: string | null
  readonly maxHighlights?: number
}

const MAX_CLAIMS = 320
const MAX_HIGHLIGHTS = 40
const MAX_STATE_FACTS = 160

const CATEGORY_PRIORITY: Readonly<Record<StoryCategory, number>> = {
  'run-outcome': 10,
  milestone: 9,
  emergence: 8,
  capability: 8,
  opportunity: 7,
  success: 7,
  setback: 7,
  strategy: 7,
  social: 7,
  'trait-conflict': 6,
  uncertainty: 6,
  decision: 5,
  'temporary-state': 4,
  'learned-preference': 4,
  configuration: 4,
}

const CATEGORY_LABELS: Readonly<Record<StoryCategory, string>> = {
  configuration: 'Setup',
  decision: 'Decision',
  opportunity: 'Opportunity',
  uncertainty: 'Uncertainty',
  strategy: 'Strategy',
  success: 'Successful plan',
  setback: 'Setback',
  social: 'Social',
  'trait-conflict': 'Trait tension',
  emergence: 'Emergent trait',
  capability: 'Capability',
  'temporary-state': 'Temporary state',
  'learned-preference': 'Learned preference',
  milestone: 'Objective',
  'run-outcome': 'Outcome',
}

export function storyCategoryLabel(category: StoryCategory): string {
  return CATEGORY_LABELS[category]
}

export const STORY_LEGEND: readonly { readonly certainty: StoryCertainty; readonly text: string }[] = [
  { certainty: 'observed', text: 'Observed — stated directly by a recorded event, snapshot, configuration or telemetry value.' },
  { certainty: 'associated', text: 'Association — two or more recorded facts shown in time order; temporal order does not prove causation.' },
]

function asArray<T>(value: readonly T[] | null | undefined): readonly T[]
function asArray(value: unknown): readonly unknown[]
function asArray(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

function clampUnit(value: number): number {
  return Math.max(0, Math.min(1, value))
}

function pct(value: number): string {
  return `${(clampUnit(value) * 100).toFixed(1)}%`
}

function signed(value: number, digits = 2): string {
  return `${value >= 0 ? '+' : ''}${value.toFixed(digits)}`
}

function shortText(value: unknown, max = 140): string | null {
  const text = nonEmptyString(value)
  if (!text) return null
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

function tickOf(value: unknown, fallback: number): number {
  const tick = finiteNumber(value)
  if (tick === null || tick < 0) return Math.max(0, Math.trunc(fallback))
  return Math.trunc(tick)
}

function eventSource(event: Event): EvidenceSource {
  return { kind: 'event', ref: `event:t${event.tick}#${event.sequence}:${event.type}`, tick: event.tick }
}

function featureSource(feature: FeatureEvent): EvidenceSource {
  return { kind: 'feature', ref: `feature:t${feature.tick}#${feature.sequence}:${feature.change.type}`, tick: feature.tick }
}

function snapshotSource(tick: number, field: string): EvidenceSource {
  return { kind: 'snapshot', ref: `snapshot:t${tick}:${field}`, tick }
}

function telemetrySource(field: string, tick: number | null): EvidenceSource {
  return { kind: 'telemetry', ref: `telemetry${tick === null ? '' : `:t${tick}`}:${field}`, tick }
}

function configSource(field: string): EvidenceSource {
  return { kind: 'config', ref: `config:${field}`, tick: 0 }
}

class ChronicleBuilder {
  private readonly claims: ChronicleClaim[] = []
  private readonly seenClaims = new Set<string>()
  private readonly facts: StateFact[] = []
  private readonly seenFacts = new Set<string>()
  private readonly eventBySequence: ReadonlyMap<string, Event>
  private readonly featureBySequence: ReadonlyMap<string, FeatureEvent>
  private readonly throughTick: number

  constructor(events: readonly Event[], features: readonly FeatureEvent[], throughTick: number) {
    this.throughTick = throughTick
    this.eventBySequence = new Map(events.map(event => [`${event.tick}:${event.sequence}`, event]))
    this.featureBySequence = new Map(features.map(feature => [`${feature.tick}:${feature.sequence}`, feature]))
  }

  eventEvidence(tick: number, sequences: readonly unknown[]): readonly EvidenceSource[] {
    const sources: EvidenceSource[] = []
    for (const candidate of sequences) {
      const sequence = finiteNumber(candidate)
      if (sequence === null) continue
      const event = this.eventBySequence.get(`${tick}:${sequence}`)
      if (event) sources.push(eventSource(event))
    }
    return sources
  }

  featureEvidence(tick: number, sequences: readonly unknown[]): readonly EvidenceSource[] {
    const sources: EvidenceSource[] = []
    for (const candidate of sequences) {
      const sequence = finiteNumber(candidate)
      if (sequence === null) continue
      const feature = this.featureBySequence.get(`${tick}:${sequence}`)
      if (feature) sources.push(featureSource(feature))
    }
    return sources
  }

  claim(input: {
    readonly tick: number
    readonly sequence?: number | null
    readonly category: StoryCategory
    readonly agentId?: AgentId | null
    readonly title: string
    readonly detail: string
    readonly certainty: StoryCertainty
    readonly sources: readonly EvidenceSource[]
  }): void {
    if (input.sources.length === 0) return
    const tick = tickOf(input.tick, 0)
    const sequence = finiteNumber(input.sequence)
    const dedup = [
      tick,
      sequence ?? '',
      input.category,
      input.agentId ?? '',
      input.sources.map(source => source.ref).join('|'),
    ].join('::')
    if (this.seenClaims.has(dedup)) return
    this.seenClaims.add(dedup)
    this.claims.push({
      id: `claim:${this.claims.length}:${tick}:${input.category}`,
      tick,
      sequence,
      category: input.category,
      agentId: input.agentId ?? null,
      title: input.title,
      detail: input.detail,
      certainty: input.certainty,
      interpretation: input.certainty === 'observed'
        ? STORY_LEGEND[0]!.text
        : STORY_LEGEND[1]!.text,
      sources: [...new Map(input.sources.map(source => [source.ref, source])).values()],
      seekTick: Math.max(0, Math.min(this.throughTick, tick)),
    })
  }

  fact(input: {
    readonly agentId?: AgentId | null
    readonly label: string
    readonly value: string
    readonly category: StateFactCategory
    readonly sources: readonly EvidenceSource[]
  }): void {
    if (input.sources.length === 0 || this.facts.length >= MAX_STATE_FACTS) return
    const dedup = [input.agentId ?? '', input.category, input.label, input.value].join('::')
    if (this.seenFacts.has(dedup)) return
    this.seenFacts.add(dedup)
    this.facts.push({
      id: `fact:${this.facts.length}:${input.category}:${input.agentId ?? 'run'}`,
      agentId: input.agentId ?? null,
      label: input.label,
      value: input.value,
      category: input.category,
      sources: [...new Map(input.sources.map(source => [source.ref, source])).values()],
    })
  }

  build(maxHighlights: number): { claims: readonly ChronicleClaim[]; highlights: readonly ChronicleClaim[]; stateFacts: readonly StateFact[] } {
    const sorted = [...this.claims].sort(compareClaims)
    let claims: readonly ChronicleClaim[]
    if (sorted.length <= MAX_CLAIMS) {
      claims = sorted
    } else {
      const tailCount = Math.min(48, Math.floor(MAX_CLAIMS / 4))
      const headCount = MAX_CLAIMS - tailCount
      claims = [...sorted.slice(0, headCount), ...sorted.slice(-tailCount)]
    }
    const highlights = pickHighlights(claims, maxHighlights)
    return { claims, highlights, stateFacts: this.facts }
  }
}

function compareClaims(a: ChronicleClaim, b: ChronicleClaim): number {
  return a.tick - b.tick
    || (a.sequence ?? 0) - (b.sequence ?? 0)
    || a.id.localeCompare(b.id)
}

function pickHighlights(claims: readonly ChronicleClaim[], limit: number): readonly ChronicleClaim[] {
  const cap = Math.max(1, Math.min(limit, MAX_HIGHLIGHTS))
  const ranked = claims
    .map((claim, index) => ({ claim, index, score: CATEGORY_PRIORITY[claim.category] + (claim.certainty === 'observed' ? 0.5 : 0) }))
    .sort((a, b) => b.score - a.score || b.claim.tick - a.claim.tick || a.index - b.index)
    .slice(0, cap)
  return ranked.map(entry => entry.claim).sort(compareClaims)
}

function actionName(config: Configuration | null, actionId: string | null): string | null {
  if (!actionId) return null
  return asArray(config?.actions).find(action => action.id === actionId)?.name ?? readable(actionId)
}

function agentName(config: Configuration | null, agentId: AgentId | null): string {
  if (!agentId) return 'The run'
  return config ? characterName(config, agentId) : readable(agentId)
}

function traitLabel(config: Configuration | null, traitId: string): string {
  return config ? traitName(config, traitId) : readable(traitId)
}

function deriveSetup(
  builder: ChronicleBuilder,
  config: Configuration | null,
  initialSnapshot: Snapshot | null,
): void {
  const characters = asArray(config?.characters)
  const objectives = asArray(config?.scenario?.objectives)
  const traitCount = characters.reduce((sum, character) => sum + asArray(character.traits).length, 0)
  const setupDetail = config
    ? `${characters.length} agents · ${objectives.length} objective(s) · ${traitCount} authored trait assignment(s)`
      + `${config.scenario.tickLimit !== null && config.scenario.tickLimit !== undefined ? ` · tick limit ${config.scenario.tickLimit}` : ' · no tick limit'}`
    : 'Initial configuration unavailable in this record.'
  builder.claim({
    tick: initialSnapshot?.tick ?? 0,
    category: 'configuration',
    title: config ? 'Starting setup recorded' : 'Starting snapshot recorded',
    detail: setupDetail,
    certainty: 'observed',
    sources: [
      ...(config ? [configSource('characters')] : []),
      ...(initialSnapshot ? [snapshotSource(initialSnapshot.tick, 'status')] : []),
    ],
  })

  if (config?.runtime?.ruleset) {
    const ruleset = config.runtime.ruleset
    const mode = nonEmptyString(ruleset.primaryMode) ?? 'ruleset'
    builder.fact({
      label: 'Scoring mode',
      value: `${readable(mode)}${ruleset.teams?.length ? ` · ${ruleset.teams.length} team(s)` : ''}`,
      category: 'initial-configuration',
      sources: [configSource('runtime.ruleset')],
    })
  }
  if (objectives.length > 0) {
    builder.fact({
      label: 'Authored objectives',
      value: objectives.map(o => o.name ?? o.id).join(', '),
      category: 'initial-configuration',
      sources: [configSource('scenario.objectives')],
    })
  }
  if (config?.seed !== undefined) {
    builder.fact({
      label: 'Seed',
      value: String(config.seed),
      category: 'initial-configuration',
      sources: [configSource('seed')],
    })
  }

  const overrides = config?.runtime?.capabilitiesByCharacterId
  for (const character of characters) {
    const rawId = `agent:${character.id}` as AgentId
    const authored = asArray(character.traits)
    builder.fact({
      agentId: rawId,
      label: 'Authored traits (initial configuration)',
      value: authored.length > 0
        ? authored.map(trait => `${traitLabel(config, trait.traitId)} ${pct(trait.intensity)}`).join(', ')
        : 'None assigned',
      category: 'initial-configuration',
      sources: [configSource(`characters[${character.id}].traits`)],
    })
    const profile = overrides?.[character.id]
    const configuredKeys = profile ? Object.entries(profile).filter(([, value]) => finiteNumber(value) !== null) : []
    builder.fact({
      agentId: rawId,
      label: 'Starting capabilities',
      value: configuredKeys.length > 0
        ? configuredKeys.map(([key, value]) => `${readable(key)} ${pct(value as number)}`).join(', ')
        : 'Default equal profile (no per-character overrides recorded)',
      category: 'initial-configuration',
      sources: [configSource(configuredKeys.length > 0 ? `runtime.capabilitiesByCharacterId[${character.id}]` : 'runtime.capabilitiesByCharacterId')],
    })
  }

  const startAgent = new Map(asArray(initialSnapshot?.agents).map(agent => [agent.id, agent]))
  for (const [agentId, agent] of startAgent) {
    builder.fact({
      agentId,
      label: 'Starting energy (recorded snapshot)',
      value: pct(agent.energy),
      category: 'temporary-state',
      sources: [snapshotSource(initialSnapshot!.tick, `agents[${agentId}].energy`)],
    })
    const transient = asArray(initialSnapshot?.v3?.agents).find(row => row.agentId === agentId)?.transientStates
    if (transient && typeof transient === 'object') {
      builder.fact({
        agentId,
        label: 'Starting temporary state',
        value: Object.entries(transient)
          .filter(([, value]) => finiteNumber(value) !== null)
          .map(([key, value]) => `${readable(key)} ${pct(value as number)}`).join(', '),
        category: 'temporary-state',
        sources: [snapshotSource(initialSnapshot!.tick, `v3.agents[${agentId}].transientStates`)],
      })
    }
  }
}

function deriveEvents(
  builder: ChronicleBuilder,
  events: readonly Event[],
  config: Configuration | null,
  summary: RunSummary | null,
  finalSnapshot: Snapshot | null,
  telemetry: SimulationTelemetry | null,
): void {
  const previousSelection = new Map<AgentId, { readonly actionId: string; readonly tick: number; readonly event: Event }>()
  const socialActions = new Set(
    asArray(config?.actions)
      .filter(action => /social|alliance|propose|accept|offer|request|message|trade|talk|negotiate|clue/i.test(action.id))
      .map(action => action.id),
  )

  for (const event of events) {
    const source = eventSource(event)
    if (event.type === 'goalCrossed') {
      const objectiveName = asArray(config?.scenario.objectives).find(o => o.id === event.objectiveId)?.name ?? readable(event.objectiveId)
      builder.claim({
        tick: event.tick,
        sequence: event.sequence,
        category: 'milestone',
        agentId: event.agentId,
        title: `${agentName(config, event.agentId)} crossed ${objectiveName}`,
        detail: `Objective ${event.objectiveId} recorded at tick ${event.tick}.`,
        certainty: 'observed',
        sources: [source],
      })
      continue
    }
    if (event.type === 'commandApplied') {
      builder.claim({
        tick: event.tick,
        sequence: event.sequence,
        category: 'configuration',
        title: `Live edit #${event.commandSequence} applied`,
        detail: `Recorded command sequence ${event.commandSequence} at tick ${event.tick}; this differs from the starting configuration.`,
        certainty: 'observed',
        sources: [source],
      })
      continue
    }
    if (event.type === 'ended') {
      builder.claim({
        tick: event.tick,
        sequence: event.sequence,
        category: 'run-outcome',
        title: `Run ended (${readable(event.reason)})`,
        detail: event.reason === 'completed'
          ? `Termination event recorded at tick ${event.tick}.`
          : `Termination event recorded at tick ${event.tick}; the run did not complete normally.`,
        certainty: 'observed',
        sources: [source],
      })
      continue
    }
    if (event.type !== 'decision') continue

    const decision = event.decision
    const agentId = decision.agentId
    const alternatives = asArray(decision.alternatives)
    const selectedActionId = nonEmptyString(decision.selected)
    const selectedAlternative = selectedActionId
      ? alternatives.find(alt => alt.actionId === selectedActionId) ?? null
      : null
    const selectedFeasible = selectedAlternative?.feasible && 'factors' in selectedAlternative
      ? selectedAlternative
      : null
    const selectedName = actionName(config, selectedActionId)
    const feasible = alternatives.filter(alt => alt.feasible)
    const strongest = selectedFeasible
      ? Object.entries(selectedFeasible.factors).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))[0]
      : undefined
    const factorNote = strongest && strongest[1] !== 0
      ? ` · largest weight ${readable(strongest[0])} ${signed(strongest[1], 3)}`
      : ''
    const observations = asArray(decision.observations).length

    if (selectedActionId === null) {
      builder.claim({
        tick: event.tick,
        sequence: event.sequence,
        category: 'setback',
        agentId,
        title: `${agentName(config, agentId)} had no feasible action`,
        detail: `${feasible.length} feasible option(s) among ${alternatives.length} alternative(s), from ${observations} observation(s).`,
        certainty: 'observed',
        sources: [source],
      })
      continue
    }

    const selected = { actionId: selectedActionId }
    const previous = previousSelection.get(agentId)
    const switched = previous !== undefined && previous.actionId !== selected.actionId
    const uncertaintyFactor = selectedFeasible ? finiteNumber(selectedFeasible.factors.uncertainty) ?? 0 : 0
    const social = socialActions.has(selected.actionId)
    const meaningful = switched
      || social
      || Math.abs(uncertaintyFactor) >= 0.08
      || strongest?.[0] === 'repeatedFailure'
      || previous === undefined
      || feasible.length === 1

    if (!meaningful) {
      previousSelection.set(agentId, { actionId: selected.actionId, tick: event.tick, event })
      continue
    }

    const baseDetail = selectedFeasible
      ? `Chose ${selectedName ?? readable(selected.actionId)} (utility ${selectedFeasible.utility.toFixed(3)}${factorNote}, ${observations} observation(s)).`
      : selectedAlternative === null
        ? `Chose ${selectedName ?? readable(selected.actionId)}; alternative score detail is unavailable in this record (${observations} observation(s)).`
        : `Chose ${selectedName ?? readable(selected.actionId)}; the selected alternative is recorded as infeasible (${observations} observation(s)).`
    if (switched && previous) {
      builder.claim({
        tick: event.tick,
        sequence: event.sequence,
        category: 'strategy',
        agentId,
        title: `${agentName(config, agentId)} changed course`,
        detail: `After ${actionName(config, previous.actionId) ?? readable(previous.actionId)} at tick ${previous.tick}, chose ${selectedName ?? readable(selected.actionId)} at tick ${event.tick}. Both decisions are recorded; the reason for the change is not proven.`,
        certainty: 'associated',
        sources: [eventSource(previous.event), source],
      })
    } else {
      builder.claim({
        tick: event.tick,
        sequence: event.sequence,
        category: social ? 'social' : Math.abs(uncertaintyFactor) >= 0.08 ? 'uncertainty' : 'decision',
        agentId,
        title: `${agentName(config, agentId)} chose ${selectedName ?? readable(selected.actionId)}`,
        detail: social
          ? `${baseDetail} Social action selection recorded at tick ${event.tick}.`
          : Math.abs(uncertaintyFactor) >= 0.08
            ? `${baseDetail} Uncertainty weight ${signed(uncertaintyFactor, 3)} was recorded in this decision.`
            : baseDetail,
        certainty: 'observed',
        sources: [source],
      })
    }
    previousSelection.set(agentId, { actionId: selected.actionId, tick: event.tick, event })
  }

  if (!events.some(event => event.type === 'ended') && summary?.ended) {
    const sources: EvidenceSource[] = []
    if (finalSnapshot?.status === 'ended') {
      sources.push(snapshotSource(finalSnapshot.tick, 'status'))
    }
    if (telemetry?.rankings?.ended) {
      sources.push(telemetrySource('rankings.ended', tickOf(telemetry.tick, 0)))
    }
    if (sources.length > 0) {
      const tick = Math.max(...sources.map(source => source.tick ?? 0))
      const fromSnapshot = finalSnapshot?.status === 'ended'
      builder.claim({
        tick,
        category: 'run-outcome',
        title: summary.incompleteHeadline ?? (summary.endReason ? `Run ended (${readable(summary.endReason)})` : 'Run ended'),
        detail: fromSnapshot
          ? `Final snapshot at tick ${finalSnapshot!.tick} records status ended; no termination event is present in the event history.`
          : `Rankings report at tick ${tick} records ended=true; no termination event is present in the event history.`,
        certainty: 'observed',
        sources,
      })
    }
  }
}

function deriveFeatureEvents(
  builder: ChronicleBuilder,
  features: readonly FeatureEvent[],
  config: Configuration | null,
  includeDecisions: boolean,
): void {
  for (const feature of features) {
    const source = featureSource(feature)
    const name = agentName(config, feature.agentId)
    const change = feature.change
    switch (change.type) {
      case 'uncertaintyLifecycle':
        builder.claim({
          tick: feature.tick,
          sequence: feature.sequence,
          category: 'uncertainty',
          agentId: feature.agentId,
          title: `Uncertainty ${readable(change.kind)} ${change.phase}`,
          detail: `${readable(change.category)} disturbance on ${readable(change.target)} (${change.phase}, probability ${pct(change.probability)}) recorded at tick ${feature.tick}.`,
          certainty: 'observed',
          sources: [source],
        })
        break
      case 'executionFailed':
        builder.claim({
          tick: feature.tick,
          sequence: feature.sequence,
          category: 'setback',
          agentId: feature.agentId,
          title: `${name}'s ${actionName(config, change.actionId) ?? readable(change.actionId)} failed`,
          detail: `Execution failure recorded at tick ${feature.tick} (probability ${pct(change.probability)}, draw ${pct(change.draw)}).`,
          certainty: 'observed',
          sources: [source],
        })
        break
      case 'traitChanged':
        builder.claim({
          tick: feature.tick,
          sequence: feature.sequence,
          category: 'emergence',
          agentId: feature.agentId,
          title: `${name}'s ${traitLabel(config, change.traitId)} shifted`,
          detail: `Intensity ${pct(change.before)} → ${pct(change.after)} (${readable(change.cause)}) recorded at tick ${feature.tick}.`,
          certainty: 'observed',
          sources: [source],
        })
        break
      case 'stateChanged':
        builder.claim({
          tick: feature.tick,
          sequence: feature.sequence,
          category: 'temporary-state',
          agentId: feature.agentId,
          title: `${name}'s ${readable(change.state)} changed`,
          detail: `Temporary state ${readable(change.state)} ${pct(change.before)} → ${pct(change.after)} recorded at tick ${feature.tick}.`,
          certainty: 'observed',
          sources: [source],
        })
        break
      case 'actionLearned':
        builder.claim({
          tick: feature.tick,
          sequence: feature.sequence,
          category: 'learned-preference',
          agentId: feature.agentId,
          title: `${name} updated ${actionName(config, change.actionId) ?? readable(change.actionId)}`,
          detail: `Reward ${signed(change.reward, 3)} and value ${change.value.toFixed(3)} recorded at tick ${feature.tick}.`,
          certainty: 'observed',
          sources: [source],
        })
        break
      case 'knowledgeReceived':
        builder.claim({
          tick: feature.tick,
          sequence: feature.sequence,
          category: 'social',
          agentId: feature.agentId,
          title: `${name} received a report`,
          detail: `Report from ${agentName(config, change.report.from)} about ${readable(change.report.subject)} (${change.report.hops} hop(s), confidence ${pct(change.report.confidence)}) recorded at tick ${feature.tick}.`,
          certainty: 'observed',
          sources: [source],
        })
        break
      case 'worldAction':
        builder.claim({
          tick: feature.tick,
          sequence: feature.sequence,
          category: change.outcome === 'applied' ? 'success' : 'setback',
          agentId: feature.agentId,
          title: `${name}'s ${actionName(config, change.actionId) ?? readable(change.actionId)} ${change.outcome}`,
          detail: `World action on ${readable(change.target)} recorded as ${change.outcome} at tick ${feature.tick}.`,
          certainty: 'observed',
          sources: [source],
        })
        break
      case 'decisionExplained': {
        if (!includeDecisions) break
        const selected = change.explanation.selected
        builder.claim({
          tick: feature.tick,
          sequence: feature.sequence,
          category: 'decision',
          agentId: feature.agentId,
          title: selected
            ? `${name} chose ${actionName(config, selected.actionId) ?? readable(selected.actionId)}`
            : `${name} recorded no feasible action`,
          detail: selected
            ? `Utility ${selected.utility.toFixed(3)} across ${change.explanation.alternativesConsidered} alternative(s) and ${change.explanation.observedSubjects.length} observed subject(s).`
            : `No selected action across ${change.explanation.alternativesConsidered} alternative(s).`,
          certainty: 'observed',
          sources: [source],
        })
        break
      }
      case 'roundCompleted':
        builder.claim({
          tick: feature.tick,
          sequence: feature.sequence,
          category: 'milestone',
          title: `${readable(change.tournamentId)} round ${change.round} completed`,
          detail: `Round completed at tick ${feature.tick}.`,
          certainty: 'observed',
          sources: [source],
        })
        break
      case 'uncertaintySampled':
        break
    }
  }
}

function deriveTelemetry(
  builder: ChronicleBuilder,
  telemetry: SimulationTelemetry,
  config: Configuration | null,
): void {
  const tick = tickOf(telemetry.tick, 0)
  const social = telemetry.socialSummary

  for (const dialogue of asArray(telemetry.dialogueHistory)) {
    const speaker = agentName(config, dialogue.speakerId)
    const recipient = dialogue.recipientId ? agentName(config, dialogue.recipientId) : null
    const text = shortText(dialogue.text, 110)
    builder.claim({
      tick: tickOf(dialogue.tick, tick),
      sequence: finiteNumber(dialogue.sequence),
      category: 'social',
      agentId: dialogue.speakerId,
      title: `${speaker} sent ${readable(dialogue.speechKind)}`,
      detail: `${recipient ? `To ${recipient}` : 'Broadcast'}${text ? ` · "${text}"` : ''}.`,
      certainty: 'observed',
      sources: [telemetrySource(`dialogueHistory[${dialogue.sequence}]`, tickOf(dialogue.tick, tick))],
    })
  }

  for (const alliance of asArray(social?.activeAlliances)) {
    const members = asArray(alliance.memberIds).map(id => agentName(config, id))
    if (members.length === 0) continue
    const createdTick = tickOf(alliance.createdTick, tick)
    builder.claim({
      tick: createdTick,
      category: 'social',
      title: `${members.join(' + ')} formed an alliance`,
      detail: `Active alliance ${alliance.id} recorded with createdTick ${alliance.createdTick}.`,
      certainty: 'observed',
      sources: [telemetrySource(`socialSummary.activeAlliances[${alliance.id}]`, createdTick)],
    })
  }

  if (social && typeof social === 'object') {
    builder.fact({
      label: 'Social messaging',
      value: `${social.messagesSent ?? 0} sent · ${social.messagesDelivered ?? 0} delivered · ${social.messagesRejected ?? 0} rejected · ${social.clueProvenanceCount ?? 0} clue provenance entries`,
      category: 'learned-preference',
      sources: [telemetrySource('socialSummary', tick)],
    })
  }

  for (const edge of asArray(social?.relationships)) {
    if ((edge.positiveCount ?? 0) + (edge.negativeCount ?? 0) === 0) continue
    const lastTick = tickOf(edge.lastUpdateTick, tick)
    builder.fact({
      agentId: edge.from,
      label: `Relationship toward ${agentName(config, edge.to)}`,
      value: `trust ${edge.trust.toFixed(2)} · ${edge.positiveCount} positive / ${edge.negativeCount} negative · ${edge.keptCommitments ?? 0} kept / ${edge.brokenCommitments ?? 0} broken commitments`,
      category: 'learned-preference',
      sources: [telemetrySource(`socialSummary.relationships[${edge.from}->${edge.to}]`, lastTick)],
    })
  }

  const planningByAgent = telemetry.planningByAgent ?? {}
  for (const [agentId, plan] of Object.entries(planningByAgent)) {
    if (!plan || typeof plan !== 'object') continue
    const typedAgentId = agentId as AgentId
    const name = agentName(config, typedAgentId)
    const steps = asArray(plan.steps)
    const goalId = nonEmptyString(plan.goalId)
    const goal = goalId
      ? asArray(config?.scenario.objectives).find(objective => objective.id === goalId)?.name ?? readable(goalId)
      : null
    const status = readable(nonEmptyString(plan.status) ?? 'unknown')
    const nodes = finiteNumber(plan.nodes) ?? 0
    const source = telemetrySource(`planningByAgent[${agentId}]`, tick)
    builder.fact({
      agentId: typedAgentId,
      label: 'Latest recorded planning search',
      value: `${status}${goal ? ` · goal ${goal}` : ''} · ${steps.length} step(s) · ${nodes} node(s)`,
      category: 'learned-preference',
      sources: [source],
    })
    if (plan.status === 'found' && steps.length > 0) {
      const first = steps[0]!
      const firstActionId = nonEmptyString(first.actionId) ?? 'unknown'
      const firstTargetId = nonEmptyString(first.targetId)
      builder.claim({
        tick,
        category: 'success',
        agentId: typedAgentId,
        title: `${name} recorded a plan toward ${goal ?? 'its goal'}`,
        detail: `Planning search found ${steps.length} step(s) in ${nodes} node(s) by tick ${tick}; first step ${actionName(config, firstActionId) ?? readable(firstActionId)}${firstTargetId ? ` on ${readable(firstTargetId)}` : ''}.`,
        certainty: 'observed',
        sources: [source],
      })
    } else if (plan.status === 'noGoal') {
      const selected = nonEmptyString(plan.selected)
      builder.claim({
        tick,
        category: 'uncertainty',
        agentId: typedAgentId,
        title: `${name} had no planning goal`,
        detail: `Planning search recorded status noGoal in ${nodes} node(s) by tick ${tick}${selected ? `; selected fallback ${actionName(config, selected) ?? readable(selected)}` : ''}.`,
        certainty: 'observed',
        sources: [source],
      })
    } else if (plan.status !== 'found') {
      builder.claim({
        tick,
        category: 'setback',
        agentId: typedAgentId,
        title: `${name}'s plan search did not find a path (${status})`,
        detail: `Planning search recorded status ${status} in ${nodes} node(s) by tick ${tick}${goal ? ` for goal ${goal}` : ''}. This records the search result, not the reason a later action was chosen.`,
        certainty: 'observed',
        sources: [source],
      })
    }
  }

  const learningByAgent = telemetry.learningByAgent ?? {}
  for (const [agentId, learning] of Object.entries(learningByAgent)) {
    if (!learning || typeof learning !== 'object') continue
    const typedAgentId = agentId as AgentId
    const name = learning.originalTemplate?.name ?? agentName(config, typedAgentId)
    const agentTelemetry = `learningByAgent[${agentId}]`

    const temporary = learning.temporaryState
    if (temporary && typeof temporary === 'object') {
      const values = Object.entries(temporary).filter(([, value]) => finiteNumber(value) !== null)
      if (values.length > 0) {
        builder.fact({
          agentId: typedAgentId,
          label: 'Temporary state at finish (volatile, not learned)',
          value: values.map(([key, value]) => `${readable(key)} ${pct(value as number)}`).join(', '),
          category: 'temporary-state',
          sources: [telemetrySource(`${agentTelemetry}.temporaryState`, tick)],
        })
      }
    }

    const summary = learning.episodicMemory?.summary
    if (learning.episodicMemory) {
      builder.fact({
        agentId: typedAgentId,
        label: 'Retained episodic memory',
        value: `${learning.episodicMemory.count ?? 0} of ${learning.episodicMemory.totalRecorded ?? 0} episodes retained`
          + (summary ? ` · ${summary.totalEvicted ?? 0} evicted, ${summary.totalDecayed ?? 0} decayed, mean reward ${(summary.averageReward ?? 0).toFixed(3)}` : ''),
        category: 'learned-preference',
        sources: [telemetrySource(`${agentTelemetry}.episodicMemory`, tick)],
      })
    }

    const episodes = asArray(learning.episodicMemory?.episodes)
      .filter(episode => episode && typeof episode === 'object')
      .sort((a, b) => (b.salience ?? 0) - (a.salience ?? 0) || a.tick - b.tick)
      .slice(0, 24)
    for (const episode of episodes) {
      const episodeTick = tickOf(episode.tick, tick)
      const eventEvidence = builder.eventEvidence(episodeTick, [episode.evidenceRef?.eventSequence])
      const sources: EvidenceSource[] = [
        telemetrySource(`${agentTelemetry}.episodicMemory.episodes[${episode.id}]`, episodeTick),
        ...eventEvidence,
      ]
      const action = actionName(config, episode.actionId)
      const reward = finiteNumber(episode.reward)
      const rewardNote = reward !== null ? ` · reward ${signed(reward, 3)}` : ''
      const counterpart = episode.counterpartAgentId ? ` with ${agentName(config, episode.counterpartAgentId)}` : ''
      const detail = shortText(episode.detail, 120)
      const suffix = detail ? ` · ${detail}` : ''
      const ref = `at tick ${episodeTick}${rewardNote}${counterpart}${suffix}`

      if (episode.kind === 'discovery') {
        builder.claim({
          tick: episodeTick,
          category: 'opportunity',
          agentId: typedAgentId,
          title: `${name} recorded a discovery${action ? ` · ${action}` : ''}`,
          detail: `Discovery recorded ${ref}.`,
          certainty: 'observed',
          sources,
        })
      } else if (episode.kind === 'setback' || episode.outcome === 'failure') {
        builder.claim({
          tick: episodeTick,
          category: 'setback',
          agentId: typedAgentId,
          title: `${name} recorded a setback${action ? ` · ${action}` : ''}`,
          detail: `Setback recorded ${ref}.`,
          certainty: 'observed',
          sources,
        })
      } else if (episode.kind === 'social') {
        builder.claim({
          tick: episodeTick,
          category: 'social',
          agentId: typedAgentId,
          title: `${name} recorded a social interaction${counterpart}`,
          detail: `Social episode (${episode.outcome}) recorded ${ref}.`,
          certainty: 'observed',
          sources,
        })
      } else if (episode.kind === 'milestone') {
        builder.claim({
          tick: episodeTick,
          category: 'milestone',
          agentId: typedAgentId,
          title: `${name} recorded a milestone${action ? ` · ${action}` : ''}`,
          detail: `Milestone recorded ${ref}.`,
          certainty: 'observed',
          sources,
        })
      } else if (episode.outcome === 'success') {
        builder.claim({
          tick: episodeTick,
          category: 'success',
          agentId: typedAgentId,
          title: `${name} recorded a successful action${action ? ` · ${action}` : ''}`,
          detail: `Outcome ${episode.outcome} recorded ${ref}.`,
          certainty: 'observed',
          sources,
        })
      }
    }

    for (const aggregate of asArray(learning.actionStats?.aggregates)) {
      if ((aggregate.totalCount ?? 0) <= 0) continue
      builder.fact({
        agentId: typedAgentId,
        label: `Learned preference · ${actionName(config, aggregate.actionId) ?? readable(aggregate.actionId)}`,
        value: `${aggregate.successCount} successes, ${aggregate.failureCount} failures in ${aggregate.totalCount} outcomes · value ${(aggregate.estimatedValue ?? 0).toFixed(3)} · uncertainty ${(aggregate.uncertainty ?? 0).toFixed(3)}`,
        category: 'learned-preference',
        sources: [telemetrySource(`${agentTelemetry}.actionStats.aggregates[${aggregate.actionId}]`, tick)],
      })
    }

    const strategies = learning.strategyMemory
    if (strategies) {
      builder.fact({
        agentId: typedAgentId,
        label: 'Strategy memory summary',
        value: `${strategies.successfulCount} successful, ${strategies.unsuccessfulCount} unsuccessful, ${strategies.mixedCount} mixed · ${strategies.totalInvalidations ?? 0} invalidation(s)`,
        category: 'learned-preference',
        sources: [telemetrySource(`${agentTelemetry}.strategyMemory`, tick)],
      })
      const notable = [
        ...asArray(strategies.successful).map(record => ({ record, kind: 'successful' as const })),
        ...asArray(strategies.unsuccessful).map(record => ({ record, kind: 'unsuccessful' as const })),
        ...asArray(strategies.mixed).map(record => ({ record, kind: 'mixed' as const })),
      ].sort((a, b) => b.record.attempts - a.record.attempts).slice(0, 8)
      for (const { record, kind } of notable) {
        const strategyTick = tickOf(record.lastTick, tick)
        const label = actionName(config, record.actionId) ?? readable(record.actionId)
        const reasons = asArray(record.failureReasons).slice(0, 3).map(reason => reason.reason).join(', ')
        builder.fact({
          agentId: typedAgentId,
          label: `Strategy · ${label}`,
          value: `${record.successCount} success / ${record.failureCount} failure / ${record.partialCount} partial of ${record.attempts} attempt(s) · value ${(record.smoothedValue ?? 0).toFixed(3)}${reasons ? ` · failure reasons: ${reasons}` : ''}`,
          category: 'learned-preference',
          sources: [telemetrySource(`${agentTelemetry}.strategyMemory.${kind}[${record.strategyKey}]`, strategyTick)],
        })
        if (record.attempts < 2 && kind === 'mixed') continue
        builder.claim({
          tick: strategyTick,
          category: kind === 'successful' ? 'success' : kind === 'unsuccessful' ? 'setback' : 'strategy',
          agentId: typedAgentId,
          title: `${name} recorded a ${kind} strategy · ${label}`,
          detail: `${record.successCount} success / ${record.failureCount} failure across ${record.attempts} attempt(s) through tick ${strategyTick}${reasons ? ` · recorded failure reasons: ${reasons}` : ''}.`,
          certainty: 'observed',
          sources: [telemetrySource(`${agentTelemetry}.strategyMemory.${kind}[${record.strategyKey}]`, strategyTick)],
        })
        const invalidationTick = finiteNumber(record.reconsideration?.lastInvalidationTick)
        if (invalidationTick !== null || record.reconsideration?.status === 'reconsiderReady') {
          const atTick = tickOf(invalidationTick, strategyTick)
          const reason = record.reconsideration?.lastInvalidationReason
          builder.claim({
            tick: atTick,
            category: 'strategy',
            agentId: typedAgentId,
            title: `${name} became ready to reconsider ${label}`,
            detail: `Reconsideration status ${record.reconsideration?.status} recorded${reason ? ` with invalidation reason ${readable(reason)}` : ''} at tick ${atTick}; a later change of plan is not proven by this status alone.`,
            certainty: 'associated',
            sources: [telemetrySource(`${agentTelemetry}.strategyMemory.${kind}[${record.strategyKey}].reconsideration`, atTick)],
          })
        }
      }
    }

    const evidence = learning.evidenceIngestion
    if (evidence) {
      builder.fact({
        agentId: typedAgentId,
        label: 'Evidence ingestion',
        value: `${evidence.ingestedCount ?? 0} ingested · ${evidence.deduplicatedCount ?? 0} duplicates · ${evidence.rejectedCount ?? 0} rejected · ${evidence.invalidatedStrategyCount ?? 0} strategy invalidations`,
        category: 'learned-preference',
        sources: [telemetrySource(`${agentTelemetry}.evidenceIngestion`, tick)],
      })
      for (const record of asArray(evidence.recentProvenance)) {
        const recordTick = tickOf(record.tick, tick)
        const source = telemetrySource(`${agentTelemetry}.evidenceIngestion.recentProvenance[${record.dedupKey}]`, recordTick)
        const origin = `${record.source} ${record.eventType}${record.reporterId ? ` from ${agentName(config, record.reporterId as AgentId)}` : ''}`
        if (record.eventType === 'discovery' || record.eventType === 'obstacleCleared') {
          builder.claim({
            tick: recordTick,
            category: 'opportunity',
            agentId: typedAgentId,
            title: `${name} ingested ${readable(record.eventType)} evidence`,
            detail: `${origin} ingested at tick ${recordTick} (effective confidence ${pct(record.effectiveConfidence)}).`,
            certainty: 'observed',
            sources: [source],
          })
        }
        if (record.shouldInvalidateFailures && record.invalidationReason) {
          builder.claim({
            tick: recordTick,
            category: 'strategy',
            agentId: typedAgentId,
            title: `${name} invalidated a prior failure assumption`,
            detail: `${origin} (${readable(record.invalidationReason)}) recorded at tick ${recordTick}; the invalidation is recorded, not the agent's private reasoning.`,
            certainty: 'associated',
            sources: [source],
          })
        }
        if (record.eventType === 'contradiction') {
          builder.claim({
            tick: recordTick,
            category: 'uncertainty',
            agentId: typedAgentId,
            title: `${name} ingested contradictory evidence`,
            detail: `${origin} ingested at tick ${recordTick} (effective confidence ${pct(record.effectiveConfidence)}).`,
            certainty: 'observed',
            sources: [source],
          })
        }
      }
    }

    for (const relation of asArray(learning.alliances?.relations)) {
      const counterpart = agentName(config, relation.counterpartAgentId)
      const source = telemetrySource(`${agentTelemetry}.alliances.relations[${relation.counterpartAgentId}]`, tick)
      builder.fact({
        agentId: typedAgentId,
        label: `Alliance relation · ${counterpart}`,
        value: `trust ${(relation.trust ?? 0).toFixed(2)} · ${relation.cooperationCount ?? 0} cooperation / ${relation.conflictCount ?? 0} conflict · ${relation.allied ? 'allied' : 'not allied'}`,
        category: 'learned-preference',
        sources: [source],
      })
      const formedTick = finiteNumber(relation.formedAtTick)
      if (formedTick !== null) {
        builder.claim({
          tick: formedTick,
          category: 'social',
          agentId: typedAgentId,
          title: `${name} formed an alliance with ${counterpart}`,
          detail: `Alliance formation recorded at tick ${formedTick}.`,
          certainty: 'observed',
          sources: [telemetrySource(`${agentTelemetry}.alliances.relations[${relation.counterpartAgentId}].formedAtTick`, formedTick)],
        })
      }
      const brokenTick = finiteNumber(relation.brokenAtTick)
      if (brokenTick !== null) {
        builder.claim({
          tick: brokenTick,
          category: 'social',
          agentId: typedAgentId,
          title: `${name} broke an alliance with ${counterpart}`,
          detail: `Alliance break recorded at tick ${brokenTick} (trust ${(relation.trust ?? 0).toFixed(2)}).`,
          certainty: 'observed',
          sources: [telemetrySource(`${agentTelemetry}.alliances.relations[${relation.counterpartAgentId}].brokenAtTick`, brokenTick)],
        })
      }
    }

    const emergence = learning.emergence
    if (emergence) {
      builder.fact({
        agentId: typedAgentId,
        label: 'Emergent trait summary',
        value: `${emergence.activeTraitCount ?? 0} active · ${emergence.everActivatedTraitCount ?? 0} ever activated · ${emergence.totalActivations ?? 0} activation(s)`,
        category: 'emergent-trait',
        sources: [telemetrySource(`${agentTelemetry}.emergence`, tick)],
      })
      for (const [index, record] of asArray(emergence.provenance).entries()) {
        const provenanceTick = tickOf(record.tick, tick)
        const featureEvidence = builder.featureEvidence(provenanceTick, asArray(record.eventSequences))
        const sources: EvidenceSource[] = [
          telemetrySource(`${agentTelemetry}.emergence.provenance[${index}]`, provenanceTick),
          ...featureEvidence,
        ]
        builder.claim({
          tick: provenanceTick,
          category: 'emergence',
          agentId: typedAgentId,
          title: `${name}'s ${traitLabel(config, record.traitId)} ${readable(record.transition)}`,
          detail: `Rule ${record.ruleId} recorded ${signed(record.delta, 3)} intensity (${pct(record.nextIntensity)}, score ${(record.score ?? 0).toFixed(2)} / threshold ${(record.threshold ?? 0).toFixed(2)}) at tick ${provenanceTick}.`,
          certainty: 'observed',
          sources,
        })
      }
      for (const rule of asArray(emergence.rules)) {
        const blocked = asArray(rule.blockedReasons)
        if (blocked.length === 0) continue
        builder.claim({
          tick,
          category: 'trait-conflict',
          agentId: typedAgentId,
          title: `${name}'s ${traitLabel(config, rule.traitId)} emergence stayed blocked`,
          detail: `By tick ${tick}, rule ${rule.ruleId} was blocked (${blocked.map(readable).join(', ')}; score ${(rule.score ?? 0).toFixed(2)} / activation threshold ${(rule.activationThreshold ?? 0).toFixed(2)}).`,
          certainty: 'observed',
          sources: [telemetrySource(`${agentTelemetry}.emergence.rules[${rule.ruleId}]`, tick)],
        })
      }
    }

    for (const progress of asArray(learning.traitDrift?.traits)) {
      const blocked = asArray(progress.blockedReasons)
      if (blocked.length === 0) continue
      builder.claim({
        tick,
        category: 'trait-conflict',
        agentId: typedAgentId,
        title: `${name}'s ${traitLabel(config, progress.traitId)} drift was blocked`,
        detail: `By tick ${tick}, drift was blocked (${blocked.map(readable).join(', ')}; net score ${(progress.netScore ?? 0).toFixed(2)} / threshold ${(progress.driftThreshold ?? 0).toFixed(2)}, ${progress.driftCount ?? 0} changes).`,
        certainty: 'observed',
        sources: [telemetrySource(`${agentTelemetry}.traitDrift.traits[${progress.traitId}]`, tick)],
      })
    }

    const history = asArray(learning.traitChanges?.history)
    type TraitChangeEntry = (typeof history)[number]
    const byTick = new Map<number, TraitChangeEntry[]>()
    for (const entry of history) {
      const entryTick = tickOf(entry.tick, tick)
      const bucket = byTick.get(entryTick) ?? []
      bucket.push(entry)
      byTick.set(entryTick, bucket)
    }
    for (const [entryTick, entries] of byTick) {
      const positive = entries.filter(entry => (entry.delta ?? 0) > 0)
      const negative = entries.filter(entry => (entry.delta ?? 0) < 0)
      if (positive.length > 0 && negative.length > 0) {
        const summaryText = entries
          .map(entry => `${traitLabel(config, entry.traitId)} ${signed(entry.delta ?? 0, 3)}`)
          .join(', ')
        builder.claim({
          tick: entryTick,
          category: 'trait-conflict',
          agentId: typedAgentId,
          title: `${name} recorded opposing trait shifts`,
          detail: `At tick ${entryTick}: ${summaryText}. Simultaneous opposing changes are observed; a motive is not proven.`,
          certainty: 'associated',
          sources: [telemetrySource(`${agentTelemetry}.traitChanges.history`, entryTick)],
        })
      } else {
        for (const entry of entries) {
          builder.claim({
            tick: entryTick,
            category: 'emergence',
            agentId: typedAgentId,
            title: `${name}'s ${traitLabel(config, entry.traitId)} changed`,
            detail: `Recorded ${signed(entry.delta ?? 0, 3)} (${readable(entry.reason ?? 'unspecified reason')}) at tick ${entryTick}.`,
            certainty: 'observed',
            sources: [telemetrySource(`${agentTelemetry}.traitChanges.history`, entryTick)],
          })
        }
      }
    }

    for (const effective of asArray(learning.effectiveTraits)) {
      if (effective.source !== 'runtime' || (effective.effectiveIntensity ?? 0) <= 0) continue
      builder.fact({
        agentId: typedAgentId,
        label: `Emergent trait · ${traitLabel(config, effective.traitId)}`,
        value: `configured ${pct(effective.configuredIntensity)} · runtime delta ${signed(effective.runtimeDelta, 3)} → effective ${pct(effective.effectiveIntensity)}`,
        category: 'emergent-trait',
        sources: [telemetrySource(`${agentTelemetry}.effectiveTraits[${effective.traitId}]`, tick)],
      })
    }

    for (const capability of asArray(learning.practice?.capabilities)) {
      if ((capability.cumulativeGain ?? 0) <= 0) continue
      const capabilityTick = tickOf(capability.lastTick, tick)
      const label = readable(capability.capability)
      const source = telemetrySource(`${agentTelemetry}.practice.capabilities[${capability.capability}]`, capabilityTick)
      builder.fact({
        agentId: typedAgentId,
        label: `Practiced capability · ${label}`,
        value: `${pct(capability.baseValue)} → ${pct(capability.effectiveValue)} (+${pct(capability.cumulativeGain)} across ${capability.practiceCount ?? 0} practice event(s))`,
        category: 'capability',
        sources: [source],
      })
      builder.claim({
        tick: capabilityTick,
        category: 'capability',
        agentId: typedAgentId,
        title: `${name}'s ${label} capability rose`,
        detail: capability.lastTick === null || capability.lastTick === undefined
          ? `Practice record by tick ${tick} shows ${label} at ${pct(capability.baseValue)} → ${pct(capability.effectiveValue)} (recorded cumulative gain +${pct(capability.cumulativeGain)}).`
          : `Practice record at tick ${capabilityTick} shows ${label} at ${pct(capability.baseValue)} → ${pct(capability.effectiveValue)} (recorded cumulative gain +${pct(capability.cumulativeGain)} across ${capability.practiceCount ?? 0} practice event(s)).`,
        certainty: 'observed',
        sources: [source],
      })
    }
  }
}

function deriveFinalSnapshot(
  builder: ChronicleBuilder,
  snapshot: Snapshot,
  config: Configuration | null,
): void {
  const tick = tickOf(snapshot.tick, 0)
  for (const agent of asArray(snapshot.agents)) {
    const name = agentName(config, agent.id)
    builder.fact({
      agentId: agent.id,
      label: 'Energy at final snapshot (temporary state)',
      value: pct(agent.energy),
      category: 'temporary-state',
      sources: [snapshotSource(tick, `agents[${agent.id}].energy`)],
    })
    if (agent.result.status === 'finished') {
      const finishTick = tickOf(agent.result.finishTick, tick)
      builder.claim({
        tick,
        category: 'milestone',
        agentId: agent.id,
        title: `${name} finished`,
        detail: `Snapshot at tick ${tick} records status finished with finishTick ${finishTick}.`,
        certainty: 'observed',
        sources: [snapshotSource(tick, `agents[${agent.id}].result`)],
      })
    }
    const featureAgent = asArray(snapshot.v3?.agents).find(row => row.agentId === agent.id)
    if (!featureAgent) continue
    const transient = featureAgent.transientStates
    if (transient && typeof transient === 'object') {
      const entries = Object.entries(transient).filter(([, value]) => finiteNumber(value) !== null)
      if (entries.length > 0) {
        builder.fact({
          agentId: agent.id,
          label: 'V3 temporary state at final snapshot',
          value: entries.map(([key, value]) => `${readable(key)} ${pct(value as number)}`).join(', '),
          category: 'temporary-state',
          sources: [snapshotSource(tick, `v3.agents[${agent.id}].transientStates`)],
        })
      }
    }
    if (featureAgent.learning && featureAgent.learning.length > 0) {
      builder.fact({
        agentId: agent.id,
        label: 'Recorded action knowledge',
        value: featureAgent.learning
          .map(row => `${actionName(config, row.actionId) ?? readable(row.actionId)} ${row.value.toFixed(3)} (confidence ${pct(row.confidence)}, ${row.samples} sample(s))`)
          .join(', '),
        category: 'learned-preference',
        sources: [snapshotSource(tick, `v3.agents[${agent.id}].learning`)],
      })
    }
    if (featureAgent.traits && featureAgent.traits.length > 0 && config) {
      const character = asArray(config.characters).find(entry => `agent:${entry.id}` === agent.id)
      const authored = new Map(asArray(character?.traits).map(row => [row.traitId, row.intensity]))
      for (const row of featureAgent.traits) {
        const configured = authored.get(row.traitId)
        if (configured === undefined && row.intensity <= 0) continue
        const matchesAuthored = configured !== undefined && Math.abs(configured - row.intensity) < 0.0005
        builder.fact({
          agentId: agent.id,
          label: matchesAuthored
            ? `Trait at final snapshot matches authored configuration · ${traitLabel(config, row.traitId)}`
            : `Trait at final snapshot differs from authored configuration · ${traitLabel(config, row.traitId)}`,
          value: matchesAuthored
            ? `${pct(configured)} (authored ${pct(configured)})`
            : configured !== undefined
              ? `authored ${pct(configured)} → final ${pct(row.intensity)}`
              : `not authored initially → final ${pct(row.intensity)}`,
          category: matchesAuthored ? 'initial-configuration' : 'emergent-trait',
          sources: [
            snapshotSource(tick, `v3.agents[${agent.id}].traits[${row.traitId}]`),
            ...(configured !== undefined
              ? [configSource(`characters[${character!.id}].traits[${row.traitId}]`)]
              : []),
          ],
        })
      }
    }
  }
}

export function deriveChronicle(input: ChronicleInput): Chronicle {
  const events = asArray<Event>(input.events)
  const config = input.config ?? null
  const initialSnapshot = input.initialSnapshot ?? null
  const finalSnapshot = input.finalSnapshot ?? null
  const telemetry = input.telemetry ?? null
  const summary = input.summary ?? null
  const features = input.featureEvents !== undefined && input.featureEvents !== null
    ? asArray<FeatureEvent>(input.featureEvents)
    : asArray<FeatureEvent>(finalSnapshot?.v3?.history)
  const allTicks = [
    ...events.map(event => event.tick),
    ...features.map(feature => feature.tick),
    ...(initialSnapshot ? [initialSnapshot.tick] : []),
    ...(finalSnapshot ? [finalSnapshot.tick] : []),
    ...(telemetry ? [telemetry.tick] : []),
  ].filter(tick => Number.isFinite(tick))
  const throughTick = Math.max(0, ...(allTicks.length > 0 ? allTicks : [summary?.terminalTick ?? 0]))
  const builder = new ChronicleBuilder(events, features, throughTick)

  const orderedEvents = [...events].sort((a, b) => a.tick - b.tick || a.sequence - b.sequence)
  deriveSetup(builder, config, initialSnapshot)
  deriveEvents(builder, orderedEvents, config, summary, finalSnapshot, telemetry)
  deriveFeatureEvents(builder, features, config, orderedEvents.length === 0)
  if (telemetry) deriveTelemetry(builder, telemetry, config)
  if (finalSnapshot) deriveFinalSnapshot(builder, finalSnapshot, config)

  const hasV3History = features.length > 0 || Boolean(finalSnapshot?.v3) || Boolean(initialSnapshot?.v3)
  const isLegacy = !telemetry && !hasV3History
  const isIncomplete = summary?.isIncomplete
    || orderedEvents.some(event => event.type === 'ended' && event.reason !== 'completed')
    || (finalSnapshot?.status === 'ended' && Boolean(summary && summary.finishedCount < summary.totalAgents))
    || (finalSnapshot?.status === 'ended' && !summary && asArray(finalSnapshot.agents).some(agent => agent.result.status !== 'finished'))
  const limitations: string[] = []
  if (input.legacyReason) limitations.push(input.legacyReason)
  if (events.length === 0) {
    limitations.push('No event history is available for this recording; highlights come only from recorded snapshots and feature history.')
  }
  if (!telemetry) {
    limitations.push('Learning, social and capability telemetry is unavailable; no traits, strategies or practice gains are inferred.')
  }
  if (!hasV3History) {
    limitations.push('Legacy V1 record: only starting configuration, events and snapshot state are available.')
  }
  if (!initialSnapshot) limitations.push('Tick-0 snapshot is absent; starting state is described from configuration only.')
  if (!finalSnapshot) limitations.push('Final snapshot is absent; final-state comparisons are omitted.')
  if (!config && asArray(finalSnapshot?.v3?.agents).some(row => asArray(row.traits).length > 0)) {
    limitations.push('Starting configuration is unavailable; final trait values are omitted because they cannot be classified as authored or emergent without it.')
  }
  if (isIncomplete) {
    limitations.push(summary?.incompleteHeadline ?? 'The run ended before every agent finished; no finish narrative is inferred for unfinished agents.')
  }

  const { claims, highlights, stateFacts } = builder.build(input.maxHighlights ?? MAX_HIGHLIGHTS)
  return {
    claims,
    highlights,
    stateFacts,
    coverage: {
      eventCount: events.length,
      featureCount: features.length,
      hasInitialSnapshot: initialSnapshot !== null,
      hasFinalSnapshot: finalSnapshot !== null,
      hasTelemetry: telemetry !== null,
      hasV3History,
      isLegacy,
      isIncomplete: Boolean(isIncomplete),
      fromTick: allTicks.length > 0 ? Math.min(...allTicks) : null,
      throughTick,
    },
    limitations: [...new Set(limitations)],
    legend: STORY_LEGEND,
  }
}
