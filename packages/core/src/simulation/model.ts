import type { ActionDefinition, AgentId, Configuration, DecisionRecord, RunId, Snapshot, WorldObject } from '@traitverse/schema/index'
import type { DecisionEvidence } from '../decision/evidence'
import { createAgentLearningState, DEFAULT_EMERGENCE_REGISTRY, parseEmergenceRegistry } from '../learning'
import type { AgentLearningState } from '../learning'
import { createBeliefState, defaultBeliefConfig } from '../memory/beliefs'
import type { BeliefState } from '../memory/beliefs'
import type { PlannedRoute, StuckState } from '../navigation'
import { createStuckState } from '../navigation/stuck'
import { createPersonalityConfig } from '../personality/config'
import { computeEffectiveDimensionsFromTraits } from '../personality/formula'
import type { CapabilityValues, CharacterPersonalityConfig, DimensionVector } from '../personality/types'
import type { PlanningDecision } from '../planning'
import { distanceToRect, solid } from '../physics/movement'
import type { Body } from '../physics/movement'
import { NamedStreams } from '../random/named'
import type { RandomStream } from '../random/stream'
import type { Stats } from '../world/rules'
import type { ActorState, WorldObjectState } from '../interactions/types'

export const byId = (a: {id: string}, b: {id: string}) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0
export function copy<T>(data: T): T { return JSON.parse(JSON.stringify(data)) as T }

export interface Actor extends Body {
  id: AgentId
  stats: Stats
  dimensions: DimensionVector
  abilities: CapabilityValues
  personalityConfig: CharacterPersonalityConfig
  learning: AgentLearningState
  sightScale: number
  random: RandomStream
  streams: NamedStreams
  memory: BeliefState
  remaining: number
  route: PlannedRoute | null
  stuck: StuckState
  lastFailure: { tick: number; actionId: string; reason: string; targetId?: string | null } | null
  failedAction: string | null
  failures: Map<string, number>
  cooldown: Map<string, number>
  experience: Map<string, number>
  inspected: Map<string, boolean>
  visited: Set<string>
  lastAction: ActionDefinition | null
  lastActionTargetId: string | null
  lastDecision: DecisionRecord | null
  lastEvidence: DecisionEvidence | null
  lastPlanning: PlanningDecision | null
  result: Snapshot['agents'][number]['result']
}

export function actorState(a: Actor): ActorState {
  return { agentId: a.id, position: a.position, radius: a.radius, stats: a.stats, status: a.result.status,
    teamId: null, eliminatedAtTick: null, recoveryCount: 0 }
}
export function objectState(o: WorldObject): WorldObjectState {
  return { ...o, contentId: o.id, id: `object:${o.id}` }
}

function runRegistry(config: Configuration) {
  const base = DEFAULT_EMERGENCE_REGISTRY
  const overrides = config.runtime?.extensions?.customEmergenceRules ?? []
  if (!overrides.length) return base
  const pack = config.runtime?.emergence ?? []
  const seenTraitIds = new Set(base.traits.map(t => t.id))
  const extraTraits: Configuration['traits'][number][] = []
  for (const entry of pack) {
    if (seenTraitIds.has(entry.trait.id)) continue
    seenTraitIds.add(entry.trait.id)
    extraTraits.push(entry.trait)
  }
  const overrideByTrait = new Map<string, (typeof overrides)[number]>()
  for (const rule of overrides) overrideByTrait.set(rule.traitId, rule)
  const rules = [...overrideByTrait.values()].flatMap<unknown>(rule => {
    const existing = base.rules.find(r => r.traitId === rule.traitId)
    if (existing) return [{ ...existing, ...rule }]
    const item = pack.find(p => p.trait.id === rule.traitId)
    if (!item || !rule.enabled) return []
    const { trait, ...criteria } = item
    return [{ ...criteria, ...rule, traitId: trait.id }]
  })
  return parseEmergenceRegistry({
    ...base,
    traits: [...base.traits, ...extraTraits],
    rules: [...base.rules.filter(r => !overrideByTrait.has(r.traitId)), ...rules],
  })
}

export function spawn(config: Configuration, runId: RunId = 'run:local'): Actor[] {
  const { width, height, objects, starts } = config.scenario
  const radius = Math.min(2, width / 40, height / 40)
  if (!radius) throw new RangeError('Scenario is too small for a circle')
  const actors: Actor[] = []
  const emergenceRegistry = runRegistry(config)
  const bounds = config.runtime?.extensions?.longDuration
  const v3 = config.runtime?.v3
  const learningOptions = v3?.experiments?.learning && v3.learning?.rate ? v3.learning : null
  for (const character of [...config.characters].sort(byId)) {
    const { position } = starts.find(s => s.templateId === character.id)!
    if (position.x < radius || position.y < radius || position.x > width - radius || position.y > height - radius ||
      objects.some(o => solid(o) && distanceToRect(position, o) < radius) ||
      actors.some(a => Math.hypot(position.x - a.position.x, position.y - a.position.y) < 2 * radius)) {
      throw new RangeError('Insufficient start clearance for ' + character.id)
    }
    const id: AgentId = `agent:${character.id}`
    const profiles = config.runtime?.capabilitiesByCharacterId
    const personalityConfig = createPersonalityConfig({
      template: character,
      catalog: config.traits,
      ...(profiles && Object.hasOwn(profiles, character.id) ? { capabilities: profiles[character.id]! } : {}),
      budgetMode: { mode: 'unrestricted' },
    })
    const learning = createAgentLearningState(personalityConfig, runId, {
      emergenceRegistry,
      config: {
        ...(learningOptions ? {
          actionStats: { baseAlpha: learningOptions.rate, alphaMin: Math.min(0.02, learningOptions.rate),
            alphaMax: Math.max(0.35, learningOptions.rate), retention: learningOptions.retention },
          evolutionPacing: learningOptions.pacing,
        } : {}),
        ...(bounds?.enabled ? {
          episodic: {
            maxCapacity: bounds.maxEpisodesPerAgent,
            maxEventBuffer: Math.min(256, bounds.maxHistoryEntries),
          },
          maxEventBuffer: Math.min(512, bounds.maxHistoryEntries),
        } : {}),
      },
    })
    const dimensions = computeEffectiveDimensionsFromTraits({ assignments: character.traits, catalog: config.traits }).values
    const retention = 0.5 + personalityConfig.capabilities.values.memoryCapacity
    const memory = defaultBeliefConfig({ maxGridCells: 1024 })
    const streams = new NamedStreams(config.seed, id)
    actors.push({ id, position: { ...position }, radius, velocity: { x: 0, y: 0 },
      stats: { energy: 1, morale: 0.5, focus: 0.5, confidence: 0.5 }, dimensions,
      personalityConfig, learning, abilities: personalityConfig.capabilities.values,
      sightScale: 1, streams, random: streams.get('decision'),
      memory: createBeliefState(id, width, height, {
        ...memory,
        objectHalfLifeTicks: Math.round(memory.objectHalfLifeTicks * retention),
        cellHalfLifeTicks: Math.round(memory.cellHalfLifeTicks * retention),
        agentHalfLifeTicks: Math.round(memory.agentHalfLifeTicks * retention),
      }),
      remaining: 0, route: null, stuck: createStuckState(), failedAction: null, lastFailure: null, failures: new Map(),
      cooldown: new Map(), experience: new Map(), inspected: new Map(), visited: new Set(), lastAction: null,
      lastActionTargetId: null, lastDecision: null, lastEvidence: null, lastPlanning: null, result: { status: 'active' } })
  }
  return actors
}
