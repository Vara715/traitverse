import { deepFreeze, fingerprint } from './limits'
import type { CharacterTemplate, MapArtifact, MapDefinition, Scenario, ScenarioArtifact, TraitDefinition, TraitsArtifact } from './content'
import { validateMapArtifact, validateScenarioArtifact, validateTraitsArtifact } from './content'
import type { GenerationTask } from './consent'
import type { ProviderAdapter, ProviderRequest } from './transport'

export interface LocalTemplateOptions {
  readonly seed?: number
  readonly participantCount?: number
  readonly originalText?: string
}

const LOCAL_TRAITS: readonly TraitDefinition[] = deepFreeze([
  { id: 'ego', name: 'Ego', description: 'Fictional bias favoring bold solo ambition and risk-taking while trading off cooperation and restraint.', color: '#d55e00', modifiers: [{ dimension: 'competitiveness', value: 0.6 }, { dimension: 'riskTolerance', value: 0.35 }] },
  { id: 'discipline', name: 'Discipline', description: 'Fictional bias favoring structured planning, self-control, and efficiency while trading off improvisation.', color: '#0072b2', modifiers: [{ dimension: 'planning', value: 0.65 }, { dimension: 'selfControl', value: 0.5 }] },
  { id: 'talent', name: 'Talent', description: 'Fictional bias favoring fast adaptation and pattern pickup while trading off sustained persistence.', color: '#cc79a7', modifiers: [{ dimension: 'learningRate', value: 0.55 }, { dimension: 'adaptability', value: 0.45 }] },
  { id: 'hard_work', name: 'Hard Work', description: 'Fictional bias favoring steady persistence and frugal execution while trading off rapid pivoting.', color: '#009e73', modifiers: [{ dimension: 'persistence', value: 0.65 }, { dimension: 'resourceEfficiency', value: 0.45 }] },
  { id: 'obsession', name: 'Obsession', description: 'Fictional bias favoring intense persistence and curiosity while trading off steadiness and cooperation.', color: '#6241ae', modifiers: [{ dimension: 'creativity', value: 0.35 }, { dimension: 'curiosity', value: 0.5 }, { dimension: 'emotionalStability', value: -0.25 }] },
  { id: 'motivation', name: 'Motivation', description: 'Fictional bias favoring morale recovery and cooperative coordination.', color: '#e69f00', modifiers: [{ dimension: 'emotionalStability', value: 0.45 }, { dimension: 'cooperation', value: 0.35 }] },
])

const LOCAL_CHARACTERS: readonly CharacterTemplate[] = deepFreeze([
  { id: 'ada', name: 'Ada', color: '#0072b2', traits: [{ traitId: 'ego', intensity: 0.5 }, { traitId: 'discipline', intensity: 0.85 }, { traitId: 'talent', intensity: 0.6 }, { traitId: 'hard_work', intensity: 0.7 }, { traitId: 'obsession', intensity: 0.35 }, { traitId: 'motivation', intensity: 0.65 }] },
  { id: 'sol', name: 'Sol', color: '#d55e00', traits: [{ traitId: 'ego', intensity: 0.75 }, { traitId: 'discipline', intensity: 0.45 }, { traitId: 'talent', intensity: 0.7 }, { traitId: 'hard_work', intensity: 0.55 }, { traitId: 'obsession', intensity: 0.6 }, { traitId: 'motivation', intensity: 0.7 }] },
  { id: 'mira', name: 'Mira', color: '#009e73', traits: [{ traitId: 'ego', intensity: 0.4 }, { traitId: 'discipline', intensity: 0.65 }, { traitId: 'talent', intensity: 0.55 }, { traitId: 'hard_work', intensity: 0.85 }, { traitId: 'obsession', intensity: 0.3 }, { traitId: 'motivation', intensity: 0.75 }] },
  { id: 'koda', name: 'Koda', color: '#cc79a7', traits: [{ traitId: 'ego', intensity: 0.55 }, { traitId: 'discipline', intensity: 0.55 }, { traitId: 'talent', intensity: 0.8 }, { traitId: 'hard_work', intensity: 0.5 }, { traitId: 'obsession', intensity: 0.65 }, { traitId: 'motivation', intensity: 0.55 }] },
  { id: 'lin', name: 'Lin', color: '#e69f00', traits: [{ traitId: 'ego', intensity: 0.35 }, { traitId: 'discipline', intensity: 0.7 }, { traitId: 'talent', intensity: 0.5 }, { traitId: 'hard_work', intensity: 0.8 }, { traitId: 'obsession', intensity: 0.4 }, { traitId: 'motivation', intensity: 0.65 }] },
  { id: 'vex', name: 'Vex', color: '#6241ae', traits: [{ traitId: 'ego', intensity: 0.8 }, { traitId: 'discipline', intensity: 0.35 }, { traitId: 'talent', intensity: 0.65 }, { traitId: 'hard_work', intensity: 0.45 }, { traitId: 'obsession', intensity: 0.75 }, { traitId: 'motivation', intensity: 0.45 }] },
])

const LOCAL_MAP: MapDefinition = deepFreeze({
  kind: 'map',
  mapVersion: 1,
  id: 'clue-puzzle',
  name: 'Clue & Key Vault',
  description: 'Multi-step puzzle vault combining clue inspection, key acquisition, timed seal observation, clue-sharing messages, and a locked exit gate.',
  width: 96,
  height: 60,
  minParticipants: 2,
  maxParticipants: 10,
  defaultParticipantCount: 6,
  defaultSpawnSlots: [
    { slot: 1, label: 'Slot 1', defaultTemplateId: 'ada', position: { x: 10, y: 10 }, defaultTeamId: 'cobalt' },
    { slot: 2, label: 'Slot 2', defaultTemplateId: 'sol', position: { x: 10, y: 18 }, defaultTeamId: 'amber' },
    { slot: 3, label: 'Slot 3', defaultTemplateId: 'mira', position: { x: 10, y: 26 }, defaultTeamId: 'cobalt' },
    { slot: 4, label: 'Slot 4', defaultTemplateId: 'koda', position: { x: 10, y: 34 }, defaultTeamId: 'amber' },
    { slot: 5, label: 'Slot 5', defaultTemplateId: 'lin', position: { x: 10, y: 42 }, defaultTeamId: 'cobalt' },
    { slot: 6, label: 'Slot 6', defaultTemplateId: 'vex', position: { x: 10, y: 50 }, defaultTeamId: 'amber' },
  ],
  extraSpawnSlots: [
    { slot: 7, label: 'Reserve 7', defaultTemplateId: 'ada', position: { x: 6, y: 14 }, defaultTeamId: 'cobalt' },
    { slot: 8, label: 'Reserve 8', defaultTemplateId: 'sol', position: { x: 6, y: 22 }, defaultTeamId: 'amber' },
    { slot: 9, label: 'Reserve 9', defaultTemplateId: 'mira', position: { x: 6, y: 38 }, defaultTeamId: 'cobalt' },
    { slot: 10, label: 'Reserve 10', defaultTemplateId: 'koda', position: { x: 6, y: 46 }, defaultTeamId: 'amber' },
  ],
  objects: [
    { id: 'wall_north', kind: 'wall', position: { x: 0, y: 0 }, width: 96, height: 2, active: true, actionIds: [] },
    { id: 'wall_south', kind: 'wall', position: { x: 0, y: 58 }, width: 96, height: 2, active: true, actionIds: [] },
    { id: 'wall_west', kind: 'wall', position: { x: 0, y: 2 }, width: 2, height: 56, active: true, actionIds: [] },
    { id: 'wall_east', kind: 'wall', position: { x: 94, y: 2 }, width: 2, height: 56, active: true, actionIds: [] },
    { id: 'wall_baffle_a', kind: 'wall', position: { x: 30, y: 22 }, width: 3, height: 16, active: true, actionIds: [] },
    { id: 'wall_vault_north', kind: 'wall', position: { x: 64, y: 2 }, width: 3, height: 20, active: true, actionIds: [] },
    { id: 'exit_gate', kind: 'gate', position: { x: 64, y: 22 }, width: 3, height: 16, active: true, actionIds: [] },
    { id: 'wall_vault_south', kind: 'wall', position: { x: 64, y: 38 }, width: 3, height: 20, active: true, actionIds: [] },
    { id: 'clue_board', kind: 'puzzle', position: { x: 22, y: 10 }, width: 6, height: 6, active: true, actionIds: ['read_clue'] },
    { id: 'clue_fact', kind: 'checkpoint', position: { x: 22, y: 4 }, width: 2, height: 2, active: false, actionIds: [] },
    { id: 'timed_arch', kind: 'puzzle', position: { x: 40, y: 10 }, width: 6, height: 6, active: true, actionIds: ['timed-passage--60--30--north_window'] },
    { id: 'timed_token', kind: 'checkpoint', position: { x: 42, y: 4 }, width: 2, height: 2, active: false, actionIds: [] },
    { id: 'rest_vault', kind: 'rest', position: { x: 16, y: 44 }, width: 6, height: 6, active: true, actionIds: ['rest_vault_pad'] },
    { id: 'key_pedestal', kind: 'resource', position: { x: 40, y: 44 }, width: 6, height: 6, active: true, actionIds: ['take_key'] },
    { id: 'key_item', kind: 'checkpoint', position: { x: 42, y: 52 }, width: 2, height: 2, active: false, actionIds: [] },
    { id: 'gate_lock', kind: 'switch', position: { x: 54, y: 27 }, width: 6, height: 6, active: false, actionIds: ['unlock_exit'] },
    { id: 'cp_atrium', kind: 'checkpoint', position: { x: 48, y: 2 }, width: 3, height: 56, active: true, actionIds: ['walk'] },
    { id: 'cp_vault', kind: 'checkpoint', position: { x: 72, y: 2 }, width: 3, height: 56, active: true, actionIds: ['walk'] },
    { id: 'goal_finish', kind: 'goal', position: { x: 84, y: 2 }, width: 10, height: 56, active: true, actionIds: ['walk'] },
  ],
  checkpointOrder: ['cp_atrium', 'cp_vault'],
  laneCheckpointIds: ['cp_atrium'],
  convergenceCheckpointId: 'cp_vault',
  goalObjectId: 'goal_finish',
  routes: [
    {
      id: 'clue_key_sequence', name: 'Clue -> Key -> Vault Lock',
      description: 'Inspect the north clue board, collect the south key pedestal, unlock the central gate, and finish.',
      difficulty: 'hard', estimatedLength: 108, requiresSwitchId: 'gate_lock',
      checkpointIds: ['cp_atrium', 'cp_vault'],
      objectIds: ['clue_board', 'key_pedestal', 'gate_lock', 'exit_gate', 'cp_vault', 'goal_finish'],
      waypoints: [{ x: 10, y: 18 }, { x: 25, y: 13 }, { x: 37, y: 18 }, { x: 43, y: 47 }, { x: 57, y: 30 }, { x: 73.5, y: 30 }, { x: 89, y: 30 }],
    },
    {
      id: 'atrium_timed_sweep', name: 'Atrium Timed Window Sweep',
      description: 'Swing north to inspect the clue board and timed seal before assisting at the lock.',
      difficulty: 'medium', estimatedLength: 94, requiresSwitchId: null,
      checkpointIds: ['cp_atrium', 'cp_vault'],
      objectIds: ['clue_board', 'timed_arch', 'cp_atrium', 'cp_vault', 'goal_finish'],
      waypoints: [{ x: 10, y: 10 }, { x: 25, y: 13 }, { x: 43, y: 13 }, { x: 57, y: 30 }, { x: 73.5, y: 30 }, { x: 89, y: 30 }],
    },
  ],
  objectSemantics: {
    wall: 'solidWhenActive', gate: 'blockingWhenActive', switch: 'pressedWhenActive',
    resource: 'availableWhenActive', puzzle: 'unsolvedWhenActive', rest: 'availableWhenActive',
    checkpoint: 'armedWhenActive', goal: 'openWhenActive',
  },
  endConditions: {
    defaultTickLimit: 1800, allowManualStop: true, allowUnlimited: true,
    tiePolicy: 'competition', incompleteStatus: 'dnf', completionCondition: 'allActiveFinished',
  },
})

export function createSeededRng(seed: number): () => number {
  let state = (seed >>> 0) || 0x9e3779b9
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function normalizeSeed(seed: number | undefined): number {
  return typeof seed === 'number' && Number.isInteger(seed) && seed >= 0 && seed <= 0xffff_ffff ? seed : 20261220
}

function participantCount(options: LocalTemplateOptions): number {
  const count = options.participantCount ?? 6
  return Number.isInteger(count) && count >= 2 && count <= 10 ? count : 6
}

function localRoster(count: number): CharacterTemplate[] {
  return Array.from({ length: count }, (_, index) => {
    const template = LOCAL_CHARACTERS[index % LOCAL_CHARACTERS.length]!
    return index < LOCAL_CHARACTERS.length ? template :
      { ...template, id: 'reserve_' + index, name: 'Reserve ' + (index + 1) }
  })
}

export function createLocalTraitsArtifact(options: LocalTemplateOptions = {}): TraitsArtifact {
  const rng = createSeededRng(normalizeSeed(options.seed))
  const characters = localRoster(participantCount(options)).map(character => ({
    ...character,
    traits: character.traits.map(assignment => ({
      traitId: assignment.traitId,
      intensity: Math.round(Math.min(1, Math.max(0.1, assignment.intensity + (rng() - 0.5) * 0.2)) * 100) / 100,
    })),
  }))
  const result = validateTraitsArtifact({ traits: LOCAL_TRAITS, characters })
  if (!result.ok) throw new Error(`Local trait template failed validation: ${result.issues[0]?.message ?? 'unknown'}`)
  return deepFreeze(result.value)
}

export function createLocalMapArtifact(options: LocalTemplateOptions = {}): MapArtifact {
  const seed = normalizeSeed(options.seed)
  const suffix = fingerprint(seed).slice(0, 6)
  const count = participantCount(options)
  const slots = [...LOCAL_MAP.defaultSpawnSlots, ...LOCAL_MAP.extraSpawnSlots]
  const roster = localRoster(10)
  const map: MapDefinition = {
    ...LOCAL_MAP,
    defaultParticipantCount: count,
    defaultSpawnSlots: slots.slice(0, count).map((slot, i) => ({ ...slot, defaultTemplateId: roster[i]!.id })),
    extraSpawnSlots: slots.slice(count),
    id: `local-vault-${suffix}`,
    name: `Local Vault ${suffix}`,
    description: 'Deterministic local fallback vault generated without any external provider.',
  }
  const result = validateMapArtifact({ map })
  if (!result.ok) throw new Error(`Local map template failed validation: ${result.issues[0]?.message ?? 'unknown'}`)
  return deepFreeze(result.value)
}

export function createLocalScenarioArtifact(options: LocalTemplateOptions = {}): ScenarioArtifact {
  const seed = normalizeSeed(options.seed)
  const count = participantCount(options)
  const characters = localRoster(count)
  const slots = [...LOCAL_MAP.defaultSpawnSlots, ...LOCAL_MAP.extraSpawnSlots]
  const suffix = fingerprint(seed).slice(0, 6)
  const scenario: Scenario = {
    id: `local-scenario-${suffix}`,
    name: `Local Vault ${suffix}`,
    width: LOCAL_MAP.width,
    height: LOCAL_MAP.height,
    tickLimit: 1800,
    objects: [
      { id: 'wall_north', kind: 'wall', position: { x: 0, y: 0 }, width: 96, height: 2, active: true, actionIds: [] },
      { id: 'wall_south', kind: 'wall', position: { x: 0, y: 58 }, width: 96, height: 2, active: true, actionIds: [] },
      { id: 'wall_west', kind: 'wall', position: { x: 0, y: 2 }, width: 2, height: 56, active: true, actionIds: [] },
      { id: 'wall_east', kind: 'wall', position: { x: 94, y: 2 }, width: 2, height: 56, active: true, actionIds: [] },
      { id: 'wall_baffle_a', kind: 'wall', position: { x: 30, y: 22 }, width: 3, height: 16, active: true, actionIds: [] },
      { id: 'cp_atrium', kind: 'checkpoint', position: { x: 48, y: 2 }, width: 3, height: 56, active: true, actionIds: [] },
      { id: 'goal_finish', kind: 'goal', position: { x: 84, y: 2 }, width: 10, height: 56, active: true, actionIds: [] },
    ],
    starts: characters.map((character, index) => ({
      templateId: character.id,
      position: { ...slots[index]!.position },
    })),
    objectives: [
      { id: 'reach_checkpoint', name: 'Reach the atrium checkpoint', completeWhen: { op: 'atObject', objectId: 'cp_atrium' } },
      { id: 'finish', name: 'Reach the vault goal', completeWhen: { op: 'atObject', objectId: 'goal_finish' } },
    ],
  }
  const result = validateScenarioArtifact({
    scenario,
    traits: LOCAL_TRAITS,
    characters,
  })
  if (!result.ok) throw new Error(`Local scenario template failed validation: ${result.issues[0]?.message ?? 'unknown'}`)
  return deepFreeze(result.value)
}

export function createLocalTemplateProvider(): ProviderAdapter {
  return {
    id: 'local-template',
    destination: 'local-template',
    async send(request: ProviderRequest): Promise<string> {
      const numericSeed = Number.parseInt(fingerprint(request.input ?? request.prompt), 16) >>> 0
      const rawInput = request.input !== null && typeof request.input === 'object' && !Array.isArray(request.input)
        ? request.input as Record<string, unknown>
        : null
      const participantCount = typeof rawInput?.['participantCount'] === 'number'
        ? rawInput['participantCount']
        : undefined
      const originalText = typeof rawInput?.['text'] === 'string'
        ? rawInput['text']
        : undefined
      const options: LocalTemplateOptions = {
        seed: typeof rawInput?.['seed'] === 'number' ? rawInput['seed'] : numericSeed,
        ...(participantCount !== undefined ? { participantCount } : {}),
        ...(originalText !== undefined ? { originalText } : {}),
      }
      const artifact: unknown = localArtifactForTask(request.task, options)
      return JSON.stringify(artifact)
    },
  }
}

export function localArtifactForTask(task: GenerationTask, options: LocalTemplateOptions = {}): unknown {
  switch (task) {
    case 'traits': return createLocalTraitsArtifact(options)
    case 'scenario': return createLocalScenarioArtifact(options)
    case 'map': return createLocalMapArtifact(options)
    case 'dialogue-paraphrase': {
      return { text: options.originalText ?? '' }
    }
  }
}
