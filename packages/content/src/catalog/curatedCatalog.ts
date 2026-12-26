import { deepFreeze } from '@traitverse/schema/boundary'
import {
  DEFAULT_CHARACTERS,
  DEFAULT_OBSTACLE_SEED,
  DEFAULT_TRAITS,
  OBSTACLE_COURSE_CONFIGURATION,
  OBSTACLE_COURSE_MAP,
  OBSTACLE_COURSE_RULESET,
  RESERVE_CHARACTERS,
} from './obstacleCourse'
import {
  CUSTOM_SANDBOX_CONFIGURATION,
  CUSTOM_SANDBOX_MAP,
  CUSTOM_SANDBOX_RULESET,
  LONG_TERM_PROGRESSION_CONFIGURATION,
  LONG_TERM_PROGRESSION_MAP,
  LONG_TERM_PROGRESSION_RULESET,
  MAZE_PUZZLE_CONFIGURATION,
  MAZE_PUZZLE_MAP,
  MAZE_PUZZLE_RULESET,
  RESOURCE_COMPETITION_CONFIGURATION,
  RESOURCE_COMPETITION_MAP,
  RESOURCE_COMPETITION_RULESET,
  RESOURCE_SURVIVAL_CONFIGURATION,
  RESOURCE_SURVIVAL_MAP,
  RESOURCE_SURVIVAL_RULESET,
} from './extendedScenarios'
import type { ScenarioModeId } from './extensions'
import { loadObstacleCourseBundle } from './loader'
import type {
  ActionDefinition,
  BuildConfigurationOptions,
  CatalogResult,
  CharacterTemplate,
  Configuration,
  CourseBundle,
  CourseRulesetSpec,
  Objective,
  ObstacleMapDefinition,
  SpawnSlot,
} from './types'
import { validateParticipantCount } from './validators'

export type CuratedScenarioId =
  | 'obstacle-course'
  | 'coop-gate'
  | 'clue-puzzle'
  | 'incentive-coop'
  | 'incentive-solo'
  | 'maze-puzzle'
  | 'resource-survival'
  | 'resource-competition'
  | 'long-term-progression'
  | 'custom-sandbox'

export interface CuratedScenarioMeta {
  readonly id: CuratedScenarioId
  readonly name: string
  readonly eyebrow: string
  readonly description: string
  readonly mechanics: readonly string[]
  readonly modeId?: ScenarioModeId | undefined
  readonly isSevenModePrimary?: boolean | undefined
  readonly unlimitedPolicy?: string | undefined
  readonly incentivePairGroup?: 'twin-gate' | undefined
  readonly incentiveFocus?: 'cooperation' | 'exploration-persistence' | undefined
  readonly isLegacyDemo?: boolean | undefined
  readonly map: ObstacleMapDefinition
  readonly configuration: Configuration
  readonly ruleset: CourseRulesetSpec
}

function makeSocialActions(options: {
  readonly proposeEnergy: number
  readonly proposeDuration: number
  readonly acceptEnergy: number
  readonly acceptDuration: number
  readonly clueEnergy: number
  readonly clueDuration: number
  readonly baseEnergy?: number
  readonly baseDuration?: number
}): readonly ActionDefinition[] {
  const baseE = options.baseEnergy ?? 0.005
  const baseD = options.baseDuration ?? 1
  return [
    {
      id: 'social_request',
      name: 'Request Help',
      handler: 'wait',
      durationTicks: baseD,
      energyCost: baseE,
      interruptible: true,
      precondition: { op: 'always' },
      effects: [],
    },
    {
      id: 'social_offer',
      name: 'Offer Help',
      handler: 'wait',
      durationTicks: baseD,
      energyCost: baseE,
      interruptible: true,
      precondition: { op: 'always' },
      effects: [],
    },
    {
      id: 'social_share_clue',
      name: 'Share Clue',
      handler: 'wait',
      durationTicks: options.clueDuration,
      energyCost: options.clueEnergy,
      interruptible: true,
      precondition: { op: 'always' },
      effects: [],
    },
    {
      id: 'social_acknowledge',
      name: 'Acknowledge Message',
      handler: 'wait',
      durationTicks: 1,
      energyCost: 0,
      interruptible: true,
      precondition: { op: 'always' },
      effects: [],
    },
    {
      id: 'social_propose_alliance',
      name: 'Propose Alliance',
      handler: 'wait',
      durationTicks: options.proposeDuration,
      energyCost: options.proposeEnergy,
      interruptible: true,
      precondition: { op: 'always' },
      effects: [],
    },
    {
      id: 'social_accept_proposal',
      name: 'Accept Proposal',
      handler: 'wait',
      durationTicks: options.acceptDuration,
      energyCost: options.acceptEnergy,
      interruptible: true,
      precondition: { op: 'always' },
      effects: [],
    },
    {
      id: 'social_refuse_proposal',
      name: 'Refuse Proposal',
      handler: 'wait',
      durationTicks: 1,
      energyCost: 0,
      interruptible: true,
      precondition: { op: 'always' },
      effects: [],
    },
    {
      id: 'social_depart_alliance',
      name: 'Depart Alliance',
      handler: 'wait',
      durationTicks: 1,
      energyCost: 0,
      interruptible: true,
      precondition: { op: 'always' },
      effects: [],
    },
    {
      id: 'social_sync_position',
      name: 'Move to Sync Position',
      handler: 'move',
      durationTicks: 6,
      energyCost: 0.01,
      interruptible: true,
      precondition: { op: 'always' },
      effects: [],
    },
    {
      id: 'social_sync_hold',
      name: 'Hold Sync Position',
      handler: 'wait',
      durationTicks: 1,
      energyCost: 0.002,
      interruptible: true,
      precondition: { op: 'always' },
      effects: [],
    },
  ]
}

const COMPACT_DEFAULT_SLOTS: readonly SpawnSlot[] = [
  { slot: 1, label: 'Slot 1', defaultTemplateId: 'ada', position: { x: 10, y: 10 }, defaultTeamId: 'cobalt' },
  { slot: 2, label: 'Slot 2', defaultTemplateId: 'sol', position: { x: 10, y: 18 }, defaultTeamId: 'amber' },
  { slot: 3, label: 'Slot 3', defaultTemplateId: 'mira', position: { x: 10, y: 26 }, defaultTeamId: 'cobalt' },
  { slot: 4, label: 'Slot 4', defaultTemplateId: 'koda', position: { x: 10, y: 34 }, defaultTeamId: 'amber' },
  { slot: 5, label: 'Slot 5', defaultTemplateId: 'lin', position: { x: 10, y: 42 }, defaultTeamId: 'cobalt' },
  { slot: 6, label: 'Slot 6', defaultTemplateId: 'vex', position: { x: 10, y: 50 }, defaultTeamId: 'amber' },
]

const COMPACT_EXTRA_SLOTS: readonly SpawnSlot[] = [
  { slot: 7, label: 'Reserve 7', defaultTemplateId: 'nova', position: { x: 6, y: 14 }, defaultTeamId: 'cobalt' },
  { slot: 8, label: 'Reserve 8', defaultTemplateId: 'ori', position: { x: 6, y: 22 }, defaultTeamId: 'amber' },
  { slot: 9, label: 'Reserve 9', defaultTemplateId: 'pax', position: { x: 6, y: 38 }, defaultTeamId: 'cobalt' },
  { slot: 10, label: 'Reserve 10', defaultTemplateId: 'quinn', position: { x: 6, y: 46 }, defaultTeamId: 'amber' },
]

const STANDARD_SEMANTICS = {
  wall: 'solidWhenActive',
  gate: 'blockingWhenActive',
  switch: 'pressedWhenActive',
  resource: 'availableWhenActive',
  puzzle: 'unsolvedWhenActive',
  rest: 'availableWhenActive',
  checkpoint: 'armedWhenActive',
  goal: 'openWhenActive',
} as const

function buildRulesetForMap(
  map: ObstacleMapDefinition,
  mode: CourseRulesetSpec['primaryMode'],
  objectives: readonly Objective[],
  options?: { readonly includeTeams?: boolean },
): CourseRulesetSpec {
  const teams = options?.includeTeams
    ? [
        { id: 'cobalt', name: 'Cobalt Squad', memberTemplateIds: ['ada', 'mira', 'lin'] },
        { id: 'amber', name: 'Amber Squad', memberTemplateIds: ['sol', 'koda', 'vex'] },
      ]
    : []
  return deepFreeze<CourseRulesetSpec>({
    kind: 'ruleset',
    rulesetVersion: 1,
    id: `${map.id}-rules`,
    name: `${map.name} Rules`,
    primaryMode: mode,
    teams,
    objectives: objectives.map((obj) => ({
      id: obj.id,
      name: obj.name,
      mode: obj.id === 'finish' ? (mode === 'teamObjective' ? 'teamObjective' : 'completionOrder') : 'progress',
      required: obj.id === 'finish',
      terminal: obj.id === 'finish',
      completeWhen: obj.completeWhen,
      points: obj.id === 'finish' ? 100 : 25,
      repeatable: false,
      maxCompletionsPerParticipant: 1,
      cooldownTicks: 0,
      progressStages: [],
      teamRule:
        obj.id === 'finish' && mode === 'teamObjective'
          ? { aggregation: 'allMembers', quorumCount: null, requireActiveOnly: false }
          : null,
      eliminationWhen: null,
      lastActiveRule: null,
    })),
    recoveryPolicy: {
      enabled: false,
      maxRecoveriesPerParticipant: 0,
      windowTicks: null,
      cooldownTicks: 0,
      preserveProgress: true,
      preserveScore: true,
      blocksCompletion: false,
      recoverWhen: null,
    },
    endConditions: {
      tickLimit: map.endConditions.defaultTickLimit,
      allowManualStop: true,
      completionCondition: 'allActiveFinished',
      tiePolicy: 'competition',
      scoreTieBreaker: 'tie',
      progressTieBreaker: 'earlierTick',
    },
  })
}

// =============================================================================
// 1. Cooperative Gate Arena (real messaging, alliances, synchronized plates)
// =============================================================================

const COOP_GATE_ACTIONS: readonly ActionDefinition[] = deepFreeze<readonly ActionDefinition[]>([
  {
    id: 'walk',
    name: 'Walk',
    handler: 'move',
    durationTicks: 1,
    energyCost: 0.002,
    interruptible: true,
    precondition: { op: 'always' },
    effects: [],
  },
  {
    id: 'wait',
    name: 'Wait',
    handler: 'wait',
    durationTicks: 1,
    energyCost: 0,
    interruptible: true,
    precondition: { op: 'always' },
    effects: [],
  },
  {
    id: 'team-switch--open_coop_gate',
    name: 'Activate Twin Plates',
    handler: 'interact',
    durationTicks: 1,
    energyCost: 0.01,
    interruptible: true,
    precondition: { op: 'objectActive', objectId: 'coop_gate', value: true },
    effects: [{ op: 'setObjectActive', objectId: 'coop_gate', value: false }],
  },
  {
    id: 'collect_shared_supply',
    name: 'Collect Shared Supply',
    handler: 'interact',
    durationTicks: 4,
    energyCost: 0.01,
    interruptible: true,
    precondition: {
      op: 'all',
      children: [
        { op: 'atObject', objectId: 'resource_shared' },
        { op: 'objectActive', objectId: 'resource_shared', value: true },
      ],
    },
    effects: [
      { op: 'setObjectActive', objectId: 'resource_shared', value: false },
      { op: 'changeStat', stat: 'energy', delta: 0.3 },
      { op: 'changeStat', stat: 'morale', delta: 0.2 },
    ],
  },
  {
    id: 'rest_west_hub',
    name: 'Rest at Staging Hub',
    handler: 'rest',
    durationTicks: 8,
    energyCost: 0,
    interruptible: true,
    precondition: {
      op: 'all',
      children: [
        { op: 'atObject', objectId: 'rest_west' },
        { op: 'objectActive', objectId: 'rest_west', value: true },
      ],
    },
    effects: [
      { op: 'changeStat', stat: 'energy', delta: 0.3 },
      { op: 'changeStat', stat: 'focus', delta: 0.15 },
    ],
  },
  ...makeSocialActions({
    proposeEnergy: 0.005,
    proposeDuration: 1,
    acceptEnergy: 0.005,
    acceptDuration: 1,
    clueEnergy: 0.002,
    clueDuration: 1,
  }),
])

const COOP_GATE_OBJECTIVES: readonly Objective[] = deepFreeze<readonly Objective[]>([
  {
    id: 'open_coop_gate',
    name: 'Open the cooperative gate together',
    completeWhen: { op: 'objectActive', objectId: 'coop_gate', value: false },
  },
  {
    id: 'reach_east',
    name: 'Enter the east corridor',
    completeWhen: { op: 'atObject', objectId: 'cp_east' },
  },
  {
    id: 'finish',
    name: 'Cross the Cooperative Gate goal',
    completeWhen: { op: 'atObject', objectId: 'goal_finish' },
  },
])

export const COOP_GATE_MAP: ObstacleMapDefinition = deepFreeze<ObstacleMapDefinition>({
  kind: 'map',
  mapVersion: 1,
  id: 'coop-gate',
  name: 'Cooperative Gate Arena',
  description:
    'Two pressure plates guard a sealed central gate. Agents must exchange messages, form an alliance, and occupy both plates simultaneously to unlock the corridor to the goal.',
  width: 96,
  height: 60,
  minParticipants: 2,
  maxParticipants: 10,
  defaultParticipantCount: 6,
  defaultSpawnSlots: COMPACT_DEFAULT_SLOTS,
  extraSpawnSlots: COMPACT_EXTRA_SLOTS,
  objects: [
    { id: 'wall_north', kind: 'wall', position: { x: 0, y: 0 }, width: 96, height: 2, active: true, actionIds: [] },
    { id: 'wall_south', kind: 'wall', position: { x: 0, y: 58 }, width: 96, height: 2, active: true, actionIds: [] },
    { id: 'wall_west', kind: 'wall', position: { x: 0, y: 2 }, width: 2, height: 56, active: true, actionIds: [] },
    { id: 'wall_east', kind: 'wall', position: { x: 94, y: 2 }, width: 2, height: 56, active: true, actionIds: [] },
    { id: 'wall_div_north', kind: 'wall', position: { x: 50, y: 2 }, width: 3, height: 20, active: true, actionIds: [] },
    { id: 'coop_gate', kind: 'gate', position: { x: 50, y: 22 }, width: 3, height: 16, active: true, actionIds: [] },
    { id: 'wall_div_south', kind: 'wall', position: { x: 50, y: 38 }, width: 3, height: 20, active: true, actionIds: [] },
    { id: 'plate_north', kind: 'switch', position: { x: 34, y: 14 }, width: 6, height: 6, active: false, actionIds: ['team-switch--open_coop_gate'] },
    { id: 'plate_south', kind: 'switch', position: { x: 34, y: 40 }, width: 6, height: 6, active: false, actionIds: ['team-switch--open_coop_gate'] },
    { id: 'rest_west', kind: 'rest', position: { x: 18, y: 27 }, width: 6, height: 6, active: true, actionIds: ['rest_west_hub'] },
    { id: 'cp_west', kind: 'checkpoint', position: { x: 26, y: 2 }, width: 3, height: 56, active: true, actionIds: ['walk'] },
    { id: 'resource_shared', kind: 'resource', position: { x: 62, y: 12 }, width: 4, height: 4, active: true, actionIds: ['collect_shared_supply'] },
    { id: 'cp_east', kind: 'checkpoint', position: { x: 70, y: 2 }, width: 3, height: 56, active: true, actionIds: ['walk'] },
    { id: 'goal_finish', kind: 'goal', position: { x: 84, y: 2 }, width: 10, height: 56, active: true, actionIds: ['walk'] },
  ],
  checkpointOrder: ['cp_west', 'cp_east'],
  laneCheckpointIds: ['cp_west'],
  convergenceCheckpointId: 'cp_east',
  goalObjectId: 'goal_finish',
  routes: [
    {
      id: 'north_plate_sync',
      name: 'North Plate Sync',
      description: 'Hold the north pressure plate until a partner occupies the south plate, then cross the gate.',
      difficulty: 'medium',
      estimatedLength: 82,
      requiresSwitchId: 'plate_north',
      checkpointIds: ['cp_west', 'cp_east'],
      objectIds: ['plate_north', 'coop_gate', 'cp_east', 'goal_finish'],
      waypoints: [
        { x: 10, y: 18 },
        { x: 27, y: 17 },
        { x: 37, y: 17 },
        { x: 51.5, y: 30 },
        { x: 71.5, y: 30 },
        { x: 89, y: 30 },
      ],
    },
    {
      id: 'south_plate_sync',
      name: 'South Plate Sync',
      description: 'Hold the south pressure plate until a partner occupies the north plate, then cross the gate.',
      difficulty: 'medium',
      estimatedLength: 82,
      requiresSwitchId: 'plate_south',
      checkpointIds: ['cp_west', 'cp_east'],
      objectIds: ['plate_south', 'coop_gate', 'cp_east', 'goal_finish'],
      waypoints: [
        { x: 10, y: 42 },
        { x: 27, y: 43 },
        { x: 37, y: 43 },
        { x: 51.5, y: 30 },
        { x: 71.5, y: 30 },
        { x: 89, y: 30 },
      ],
    },
  ],
  objectSemantics: STANDARD_SEMANTICS,
  endConditions: {
    defaultTickLimit: 1800,
    allowManualStop: true,
    allowUnlimited: true,
    tiePolicy: 'competition',
    incompleteStatus: 'dnf',
    completionCondition: 'allActiveFinished',
  },
})

export const COOP_GATE_CONFIGURATION: Configuration = deepFreeze<Configuration>({
  kind: 'configuration',
  configVersion: 1,
  seed: DEFAULT_OBSTACLE_SEED,
  traits: DEFAULT_TRAITS,
  characters: DEFAULT_CHARACTERS,
  actions: COOP_GATE_ACTIONS,
  scenario: {
    id: COOP_GATE_MAP.id,
    name: COOP_GATE_MAP.name,
    width: COOP_GATE_MAP.width,
    height: COOP_GATE_MAP.height,
    tickLimit: COOP_GATE_MAP.endConditions.defaultTickLimit,
    starts: COOP_GATE_MAP.defaultSpawnSlots.map((slot) => ({
      templateId: slot.defaultTemplateId ?? 'ada',
      position: { x: slot.position.x, y: slot.position.y },
    })),
    objects: COOP_GATE_MAP.objects,
    objectives: COOP_GATE_OBJECTIVES,
  },
})

export const COOP_GATE_RULESET: CourseRulesetSpec = buildRulesetForMap(
  COOP_GATE_MAP,
  'teamObjective',
  COOP_GATE_OBJECTIVES,
  { includeTeams: true },
)

// =============================================================================
// 2. Clue & Key Vault (multi-step planning, clues, key gate, timed passage)
// =============================================================================

const CLUE_PUZZLE_ACTIONS: readonly ActionDefinition[] = deepFreeze<readonly ActionDefinition[]>([
  {
    id: 'walk',
    name: 'Walk',
    handler: 'move',
    durationTicks: 1,
    energyCost: 0.005,
    interruptible: true,
    precondition: { op: 'always' },
    effects: [],
  },
  {
    id: 'wait',
    name: 'Wait',
    handler: 'wait',
    durationTicks: 1,
    energyCost: 0,
    interruptible: true,
    precondition: { op: 'always' },
    effects: [],
  },
  {
    id: 'read_clue',
    name: 'Inspect Clue Board',
    handler: 'interact',
    durationTicks: 3,
    energyCost: 0.01,
    interruptible: true,
    precondition: {
      op: 'all',
      children: [
        { op: 'atObject', objectId: 'clue_board' },
        { op: 'objectActive', objectId: 'clue_board', value: true },
        { op: 'objectActive', objectId: 'clue_fact', value: false },
      ],
    },
    effects: [
      { op: 'setObjectActive', objectId: 'clue_fact', value: true },
      { op: 'changeStat', stat: 'confidence', delta: 0.15 },
    ],
  },
  {
    id: 'take_key',
    name: 'Claim Vault Key',
    handler: 'interact',
    durationTicks: 3,
    energyCost: 0.01,
    interruptible: true,
    precondition: {
      op: 'all',
      children: [
        { op: 'atObject', objectId: 'key_pedestal' },
        { op: 'objectActive', objectId: 'key_pedestal', value: true },
        { op: 'objectActive', objectId: 'key_item', value: false },
        { op: 'objectActive', objectId: 'clue_fact', value: true },
      ],
    },
    effects: [
      { op: 'setObjectActive', objectId: 'key_pedestal', value: false },
      { op: 'setObjectActive', objectId: 'key_item', value: true },
      { op: 'changeStat', stat: 'morale', delta: 0.1 },
    ],
  },
  {
    id: 'unlock_exit',
    name: 'Unlock Vault Gate',
    handler: 'interact',
    durationTicks: 3,
    energyCost: 0.01,
    interruptible: true,
    precondition: {
      op: 'all',
      children: [
        { op: 'atObject', objectId: 'gate_lock' },
        { op: 'objectActive', objectId: 'exit_gate', value: true },
        { op: 'objectActive', objectId: 'key_item', value: true },
      ],
    },
    effects: [
      { op: 'setObjectActive', objectId: 'key_item', value: false },
      { op: 'setObjectActive', objectId: 'exit_gate', value: false },
      { op: 'changeStat', stat: 'confidence', delta: 0.2 },
    ],
  },
  {
    id: 'timed-passage--60--30--north_window',
    name: 'Read Timed Seal',
    handler: 'interact',
    durationTicks: 1,
    energyCost: 0.005,
    interruptible: true,
    precondition: {
      op: 'all',
      children: [
        { op: 'atObject', objectId: 'timed_arch' },
        { op: 'objectActive', objectId: 'timed_arch', value: true },
        { op: 'objectActive', objectId: 'timed_token', value: false },
      ],
    },
    effects: [
      { op: 'setObjectActive', objectId: 'timed_token', value: true },
      { op: 'changeStat', stat: 'focus', delta: 0.15 },
    ],
  },
  {
    id: 'rest_vault_pad',
    name: 'Rest at Atrium Pad',
    handler: 'rest',
    durationTicks: 6,
    energyCost: 0,
    interruptible: true,
    precondition: {
      op: 'all',
      children: [
        { op: 'atObject', objectId: 'rest_vault' },
        { op: 'objectActive', objectId: 'rest_vault', value: true },
      ],
    },
    effects: [
      { op: 'changeStat', stat: 'energy', delta: 0.3 },
      { op: 'changeStat', stat: 'focus', delta: 0.2 },
    ],
  },
  ...makeSocialActions({
    proposeEnergy: 0.05,
    proposeDuration: 4,
    acceptEnergy: 0.05,
    acceptDuration: 4,
    clueEnergy: 0.002,
    clueDuration: 1,
  }).filter((a) =>
    a.id === 'social_share_clue' ||
    a.id === 'social_request' ||
    a.id === 'social_offer' ||
    a.id === 'social_acknowledge',
  ),
])

const CLUE_PUZZLE_OBJECTIVES: readonly Objective[] = deepFreeze<readonly Objective[]>([
  {
    id: 'discover_clue',
    name: 'Inspect the clue board',
    completeWhen: { op: 'objectActive', objectId: 'clue_fact', value: true },
  },
  {
    id: 'acquire_key',
    name: 'Retrieve the vault key',
    completeWhen: { op: 'objectActive', objectId: 'key_item', value: true },
  },
  {
    id: 'unlock_exit',
    name: 'Unlock the vault exit gate',
    completeWhen: { op: 'objectActive', objectId: 'exit_gate', value: false },
  },
  {
    id: 'finish',
    name: 'Reach the vault exit goal',
    completeWhen: { op: 'atObject', objectId: 'goal_finish' },
  },
])

export const CLUE_PUZZLE_MAP: ObstacleMapDefinition = deepFreeze<ObstacleMapDefinition>({
  kind: 'map',
  mapVersion: 1,
  id: 'clue-puzzle',
  name: 'Clue & Key Vault',
  description:
    'Multi-step puzzle vault combining clue inspection, key acquisition, timed seal observation, clue-sharing messages, and a locked exit gate.',
  width: 96,
  height: 60,
  minParticipants: 2,
  maxParticipants: 10,
  defaultParticipantCount: 6,
  defaultSpawnSlots: COMPACT_DEFAULT_SLOTS,
  extraSpawnSlots: COMPACT_EXTRA_SLOTS,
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
      id: 'clue_key_sequence',
      name: 'Clue -> Key -> Vault Lock',
      description: 'Inspect the north clue board, collect the south key pedestal, unlock the central gate, and finish.',
      difficulty: 'hard',
      estimatedLength: 108,
      requiresSwitchId: 'gate_lock',
      checkpointIds: ['cp_atrium', 'cp_vault'],
      objectIds: ['clue_board', 'key_pedestal', 'gate_lock', 'exit_gate', 'cp_vault', 'goal_finish'],
      waypoints: [
        { x: 10, y: 18 },
        { x: 25, y: 13 },
        { x: 37, y: 18 },
        { x: 43, y: 47 },
        { x: 57, y: 30 },
        { x: 73.5, y: 30 },
        { x: 89, y: 30 },
      ],
    },
    {
      id: 'atrium_timed_sweep',
      name: 'Atrium Timed Window Sweep',
      description: 'Swing north to inspect the clue board and timed seal before assisting at the lock.',
      difficulty: 'medium',
      estimatedLength: 94,
      requiresSwitchId: null,
      checkpointIds: ['cp_atrium', 'cp_vault'],
      objectIds: ['clue_board', 'timed_arch', 'cp_atrium', 'cp_vault', 'goal_finish'],
      waypoints: [
        { x: 10, y: 10 },
        { x: 25, y: 13 },
        { x: 43, y: 13 },
        { x: 57, y: 30 },
        { x: 73.5, y: 30 },
        { x: 89, y: 30 },
      ],
    },
  ],
  objectSemantics: STANDARD_SEMANTICS,
  endConditions: {
    defaultTickLimit: 1800,
    allowManualStop: true,
    allowUnlimited: true,
    tiePolicy: 'competition',
    incompleteStatus: 'dnf',
    completionCondition: 'allActiveFinished',
  },
})

export const CLUE_PUZZLE_CONFIGURATION: Configuration = deepFreeze<Configuration>({
  kind: 'configuration',
  configVersion: 1,
  seed: DEFAULT_OBSTACLE_SEED,
  traits: DEFAULT_TRAITS,
  characters: DEFAULT_CHARACTERS,
  actions: CLUE_PUZZLE_ACTIONS,
  scenario: {
    id: CLUE_PUZZLE_MAP.id,
    name: CLUE_PUZZLE_MAP.name,
    width: CLUE_PUZZLE_MAP.width,
    height: CLUE_PUZZLE_MAP.height,
    tickLimit: CLUE_PUZZLE_MAP.endConditions.defaultTickLimit,
    starts: CLUE_PUZZLE_MAP.defaultSpawnSlots.map((slot) => ({
      templateId: slot.defaultTemplateId ?? 'ada',
      position: { x: slot.position.x, y: slot.position.y },
    })),
    objects: CLUE_PUZZLE_MAP.objects,
    objectives: CLUE_PUZZLE_OBJECTIVES,
  },
})

export const CLUE_PUZZLE_RULESET: CourseRulesetSpec = buildRulesetForMap(
  CLUE_PUZZLE_MAP,
  'completionOrder',
  CLUE_PUZZLE_OBJECTIVES,
)

// =============================================================================
// 3 & 4. Scenario Pair: Twin-Gate Arena with Different Strategy Incentives
//    (Identical geometry, roster, and goal rules — NO assigned winner!)
// =============================================================================

const TWIN_GATE_OBJECTS: ObstacleMapDefinition['objects'] = [
  { id: 'wall_north', kind: 'wall', position: { x: 0, y: 0 }, width: 120, height: 2, active: true, actionIds: [] },
  { id: 'wall_south', kind: 'wall', position: { x: 0, y: 70 }, width: 120, height: 2, active: true, actionIds: [] },
  { id: 'wall_west', kind: 'wall', position: { x: 0, y: 2 }, width: 2, height: 68, active: true, actionIds: [] },
  { id: 'wall_east', kind: 'wall', position: { x: 118, y: 2 }, width: 2, height: 68, active: true, actionIds: [] },
  { id: 'wall_sep_n', kind: 'wall', position: { x: 26, y: 21 }, width: 58, height: 2, active: true, actionIds: [] },
  { id: 'wall_sep_s', kind: 'wall', position: { x: 26, y: 49 }, width: 58, height: 2, active: true, actionIds: [] },
  { id: 'wall_mid_top', kind: 'wall', position: { x: 58, y: 23 }, width: 3, height: 7, active: true, actionIds: [] },
  { id: 'coop_gate', kind: 'gate', position: { x: 58, y: 30 }, width: 3, height: 12, active: true, actionIds: [] },
  { id: 'wall_mid_bot', kind: 'wall', position: { x: 58, y: 42 }, width: 3, height: 7, active: true, actionIds: [] },
  { id: 'wall_n_baffle', kind: 'wall', position: { x: 58, y: 2 }, width: 3, height: 8, active: true, actionIds: [] },
  { id: 'wall_s_baffle', kind: 'wall', position: { x: 58, y: 62 }, width: 3, height: 8, active: true, actionIds: [] },
  { id: 'plate_north', kind: 'switch', position: { x: 38, y: 26 }, width: 5, height: 5, active: false, actionIds: ['team-switch--open_coop_gate'] },
  { id: 'plate_south', kind: 'switch', position: { x: 38, y: 41 }, width: 5, height: 5, active: false, actionIds: ['team-switch--open_coop_gate'] },
  { id: 'resource_center', kind: 'resource', position: { x: 70, y: 26 }, width: 4, height: 4, active: true, actionIds: ['collect_center_supply'] },
  { id: 'puzzle_north', kind: 'puzzle', position: { x: 42, y: 10 }, width: 5, height: 5, active: true, actionIds: ['solve_north_puzzle'] },
  { id: 'resource_north', kind: 'resource', position: { x: 72, y: 9 }, width: 4, height: 4, active: true, actionIds: ['collect_north_supply'] },
  { id: 'cp_north', kind: 'checkpoint', position: { x: 88, y: 2 }, width: 3, height: 20, active: true, actionIds: ['walk'] },
  { id: 'rest_south', kind: 'rest', position: { x: 42, y: 56 }, width: 6, height: 6, active: true, actionIds: ['rest_south_hub'] },
  { id: 'resource_south', kind: 'resource', position: { x: 72, y: 58 }, width: 4, height: 4, active: true, actionIds: ['collect_south_supply'] },
  { id: 'cp_south', kind: 'checkpoint', position: { x: 88, y: 50 }, width: 3, height: 20, active: true, actionIds: ['walk'] },
  { id: 'cp_merge', kind: 'checkpoint', position: { x: 98, y: 2 }, width: 3, height: 68, active: true, actionIds: ['walk'] },
  { id: 'goal_finish', kind: 'goal', position: { x: 108, y: 2 }, width: 10, height: 68, active: true, actionIds: ['walk'] },
]

const TWIN_GATE_OBJECTIVES: readonly Objective[] = deepFreeze<readonly Objective[]>([
  {
    id: 'lane_or_gate',
    name: 'Open the twin gate or clear a flank checkpoint',
    completeWhen: {
      op: 'any',
      children: [
        { op: 'objectActive', objectId: 'coop_gate', value: false },
        { op: 'atObject', objectId: 'cp_north' },
        { op: 'atObject', objectId: 'cp_south' },
      ],
    },
  },
  {
    id: 'convergence',
    name: 'Reach the convergence checkpoint',
    completeWhen: { op: 'atObject', objectId: 'cp_merge' },
  },
  {
    id: 'finish',
    name: 'Cross the Twin-Gate finish goal',
    completeWhen: { op: 'atObject', objectId: 'goal_finish' },
  },
])

function makeTwinGateMap(id: 'incentive-coop' | 'incentive-solo', name: string, description: string): ObstacleMapDefinition {
  return deepFreeze<ObstacleMapDefinition>({
    kind: 'map',
    mapVersion: 1,
    id,
    name,
    description,
    width: 120,
    height: 72,
    minParticipants: 2,
    maxParticipants: 10,
    defaultParticipantCount: 6,
    defaultSpawnSlots: OBSTACLE_COURSE_MAP.defaultSpawnSlots,
    extraSpawnSlots: OBSTACLE_COURSE_MAP.extraSpawnSlots,
    objects: TWIN_GATE_OBJECTS,
    checkpointOrder: ['cp_north', 'cp_south', 'cp_merge'],
    laneCheckpointIds: ['cp_north', 'cp_south'],
    convergenceCheckpointId: 'cp_merge',
    goalObjectId: 'goal_finish',
    routes: [
      {
        id: 'center_coop_shortcut',
        name: 'Center Cooperative Shortcut',
        description: 'Open coop_gate using both center pressure plates for the shortest line to the finish.',
        difficulty: 'medium',
        estimatedLength: 102,
        requiresSwitchId: 'plate_north',
        checkpointIds: ['cp_merge'],
        objectIds: ['plate_north', 'plate_south', 'coop_gate', 'resource_center', 'cp_merge', 'goal_finish'],
        waypoints: [
          { x: 10, y: 31 },
          { x: 24, y: 36 },
          { x: 40.5, y: 28.5 },
          { x: 59.5, y: 36 },
          { x: 72, y: 36 },
          { x: 99.5, y: 36 },
          { x: 113, y: 36 },
        ],
      },
      {
        id: 'north_exploration_flank',
        name: 'North Exploration Flank',
        description: 'Independent north corridor bypassing the baffle and puzzle before rejoining cp_merge.',
        difficulty: 'medium',
        estimatedLength: 118,
        requiresSwitchId: null,
        checkpointIds: ['cp_north', 'cp_merge'],
        objectIds: ['puzzle_north', 'resource_north', 'cp_north', 'cp_merge', 'goal_finish'],
        waypoints: [
          { x: 10, y: 11 },
          { x: 22, y: 15 },
          { x: 44, y: 16 },
          { x: 64, y: 15 },
          { x: 89.5, y: 12 },
          { x: 99.5, y: 22 },
          { x: 113, y: 22 },
        ],
      },
      {
        id: 'south_persistence_flank',
        name: 'South Persistence Flank',
        description: 'Independent endurance lane with rest recovery and supply pickup around the south baffle.',
        difficulty: 'easy',
        estimatedLength: 118,
        requiresSwitchId: null,
        checkpointIds: ['cp_south', 'cp_merge'],
        objectIds: ['rest_south', 'resource_south', 'cp_south', 'cp_merge', 'goal_finish'],
        waypoints: [
          { x: 10, y: 61 },
          { x: 22, y: 55 },
          { x: 45, y: 55 },
          { x: 64, y: 55 },
          { x: 89.5, y: 58 },
          { x: 99.5, y: 48 },
          { x: 113, y: 48 },
        ],
      },
    ],
    objectSemantics: STANDARD_SEMANTICS,
    endConditions: {
      defaultTickLimit: 1800,
      allowManualStop: true,
      allowUnlimited: true,
      tiePolicy: 'competition',
      incompleteStatus: 'dnf',
      completionCondition: 'allActiveFinished',
    },
  })
}

function makeTwinGateActions(profile: 'coop' | 'solo'): readonly ActionDefinition[] {
  const isCoop = profile === 'coop'
  return deepFreeze<readonly ActionDefinition[]>([
    {
      id: 'walk',
      name: 'Walk',
      handler: 'move',
      durationTicks: 1,
      energyCost: isCoop ? 0.002 : 0.002,
      interruptible: true,
      precondition: { op: 'always' },
      effects: [],
    },
    {
      id: 'wait',
      name: 'Wait',
      handler: 'wait',
      durationTicks: 1,
      energyCost: 0,
      interruptible: true,
      precondition: { op: 'always' },
      effects: [],
    },
    {
      id: 'team-switch--open_coop_gate',
      name: 'Activate Twin Plates',
      handler: 'interact',
      durationTicks: isCoop ? 1 : 10,
      energyCost: isCoop ? 0.01 : 0.12,
      interruptible: true,
      precondition: { op: 'objectActive', objectId: 'coop_gate', value: true },
      effects: [{ op: 'setObjectActive', objectId: 'coop_gate', value: false }],
    },
    {
      id: 'collect_center_supply',
      name: 'Collect Center Supply',
      handler: 'interact',
      durationTicks: isCoop ? 3 : 8,
      energyCost: isCoop ? 0.01 : 0.05,
      interruptible: true,
      precondition: {
        op: 'all',
        children: [
          { op: 'atObject', objectId: 'resource_center' },
          { op: 'objectActive', objectId: 'resource_center', value: true },
          { op: 'objectActive', objectId: 'coop_gate', value: false },
        ],
      },
      effects: [
        { op: 'setObjectActive', objectId: 'resource_center', value: false },
        { op: 'changeStat', stat: 'energy', delta: isCoop ? 0.35 : 0.08 },
        { op: 'changeStat', stat: 'morale', delta: isCoop ? 0.2 : 0.04 },
      ],
    },
    {
      id: 'solve_north_puzzle',
      name: 'Solve North Puzzle',
      handler: 'interact',
      durationTicks: isCoop ? 16 : 4,
      energyCost: isCoop ? 0.09 : 0.01,
      interruptible: true,
      precondition: {
        op: 'all',
        children: [
          { op: 'atObject', objectId: 'puzzle_north' },
          { op: 'objectActive', objectId: 'puzzle_north', value: true },
        ],
      },
      effects: [
        { op: 'setObjectActive', objectId: 'puzzle_north', value: false },
        { op: 'changeStat', stat: 'confidence', delta: isCoop ? 0.05 : 0.25 },
        { op: 'changeStat', stat: 'morale', delta: isCoop ? 0.05 : 0.15 },
      ],
    },
    {
      id: 'collect_north_supply',
      name: 'Collect North Supply',
      handler: 'interact',
      durationTicks: isCoop ? 10 : 2,
      energyCost: isCoop ? 0.06 : 0.01,
      interruptible: true,
      precondition: {
        op: 'all',
        children: [
          { op: 'atObject', objectId: 'resource_north' },
          { op: 'objectActive', objectId: 'resource_north', value: true },
        ],
      },
      effects: [
        { op: 'setObjectActive', objectId: 'resource_north', value: false },
        { op: 'changeStat', stat: 'energy', delta: isCoop ? 0.1 : 0.4 },
        { op: 'changeStat', stat: 'morale', delta: isCoop ? 0.04 : 0.15 },
      ],
    },
    {
      id: 'rest_south_hub',
      name: 'Rest at South Hub',
      handler: 'rest',
      durationTicks: isCoop ? 14 : 4,
      energyCost: 0,
      interruptible: true,
      precondition: {
        op: 'all',
        children: [
          { op: 'atObject', objectId: 'rest_south' },
          { op: 'objectActive', objectId: 'rest_south', value: true },
        ],
      },
      effects: [
        { op: 'changeStat', stat: 'energy', delta: isCoop ? 0.12 : 0.4 },
        { op: 'changeStat', stat: 'focus', delta: isCoop ? 0.05 : 0.2 },
      ],
    },
    {
      id: 'collect_south_supply',
      name: 'Collect South Supply',
      handler: 'interact',
      durationTicks: isCoop ? 10 : 2,
      energyCost: isCoop ? 0.06 : 0.01,
      interruptible: true,
      precondition: {
        op: 'all',
        children: [
          { op: 'atObject', objectId: 'resource_south' },
          { op: 'objectActive', objectId: 'resource_south', value: true },
        ],
      },
      effects: [
        { op: 'setObjectActive', objectId: 'resource_south', value: false },
        { op: 'changeStat', stat: 'energy', delta: isCoop ? 0.1 : 0.4 },
        { op: 'changeStat', stat: 'morale', delta: isCoop ? 0.04 : 0.15 },
      ],
    },
    ...makeSocialActions(
      isCoop
        ? {
            proposeEnergy: 0.005,
            proposeDuration: 1,
            acceptEnergy: 0.005,
            acceptDuration: 1,
            clueEnergy: 0.002,
            clueDuration: 1,
          }
        : {
            proposeEnergy: 0.26,
            proposeDuration: 24,
            acceptEnergy: 0.26,
            acceptDuration: 24,
            clueEnergy: 0.16,
            clueDuration: 14,
            baseEnergy: 0.15,
            baseDuration: 12,
          },
    ),
  ])
}

export const INCENTIVE_COOP_MAP = makeTwinGateMap(
  'incentive-coop',
  'Twin-Gate Relay (Cooperative Incentives)',
  'Scenario pair A: identical Twin-Gate arena with low communication costs, rewarding cooperative gate synchronization and shared supply bonuses. Solo flanks remain open.',
)

export const INCENTIVE_COOP_CONFIGURATION: Configuration = deepFreeze<Configuration>({
  kind: 'configuration',
  configVersion: 1,
  seed: DEFAULT_OBSTACLE_SEED,
  traits: DEFAULT_TRAITS,
  characters: DEFAULT_CHARACTERS,
  actions: makeTwinGateActions('coop'),
  scenario: {
    id: INCENTIVE_COOP_MAP.id,
    name: INCENTIVE_COOP_MAP.name,
    width: INCENTIVE_COOP_MAP.width,
    height: INCENTIVE_COOP_MAP.height,
    tickLimit: INCENTIVE_COOP_MAP.endConditions.defaultTickLimit,
    starts: OBSTACLE_COURSE_MAP.defaultSpawnSlots.map((slot) => ({
      templateId: slot.defaultTemplateId ?? 'ada',
      position: { x: slot.position.x, y: slot.position.y },
    })),
    objects: INCENTIVE_COOP_MAP.objects,
    objectives: TWIN_GATE_OBJECTIVES,
  },
})

export const INCENTIVE_COOP_RULESET: CourseRulesetSpec = buildRulesetForMap(
  INCENTIVE_COOP_MAP,
  'teamObjective',
  TWIN_GATE_OBJECTIVES,
  { includeTeams: true },
)

export const INCENTIVE_SOLO_MAP = makeTwinGateMap(
  'incentive-solo',
  'Twin-Gate Trials (Exploration & Persistence)',
  'Scenario pair B: identical Twin-Gate arena and roster with costly coordination rules and stronger solo flank exploration, puzzle, and persistence rewards. Cooperation remains legal.',
)

export const INCENTIVE_SOLO_CONFIGURATION: Configuration = deepFreeze<Configuration>({
  kind: 'configuration',
  configVersion: 1,
  seed: DEFAULT_OBSTACLE_SEED,
  traits: DEFAULT_TRAITS,
  characters: DEFAULT_CHARACTERS,
  actions: makeTwinGateActions('solo'),
  scenario: {
    id: INCENTIVE_SOLO_MAP.id,
    name: INCENTIVE_SOLO_MAP.name,
    width: INCENTIVE_SOLO_MAP.width,
    height: INCENTIVE_SOLO_MAP.height,
    tickLimit: INCENTIVE_SOLO_MAP.endConditions.defaultTickLimit,
    starts: OBSTACLE_COURSE_MAP.defaultSpawnSlots.map((slot) => ({
      templateId: slot.defaultTemplateId ?? 'ada',
      position: { x: slot.position.x, y: slot.position.y },
    })),
    objects: INCENTIVE_SOLO_MAP.objects,
    objectives: TWIN_GATE_OBJECTIVES,
  },
})

export const INCENTIVE_SOLO_RULESET: CourseRulesetSpec = buildRulesetForMap(
  INCENTIVE_SOLO_MAP,
  'completionOrder',
  TWIN_GATE_OBJECTIVES,
)

export const CURATED_SCENARIOS: readonly CuratedScenarioMeta[] = deepFreeze<readonly CuratedScenarioMeta[]>([
  {
    id: 'obstacle-course',
    name: OBSTACLE_COURSE_MAP.name,
    eyebrow: 'Earlier obstacle demo',
    description:
      'Preserved Tri-Lane Obstacle Course demo featuring switch-and-gate shortcut, center puzzle weave, and endurance recovery lane.',
    mechanics: ['Switch & gate', 'Puzzle', 'Rest lane'],
    modeId: 'obstacle-course',
    isSevenModePrimary: true,
    isLegacyDemo: true,
    map: OBSTACLE_COURSE_MAP,
    configuration: OBSTACLE_COURSE_CONFIGURATION,
    ruleset: OBSTACLE_COURSE_RULESET,
  },
  {
    id: 'coop-gate',
    name: COOP_GATE_MAP.name,
    eyebrow: 'Cooperative gate',
    description:
      'Agents exchange real messages, negotiate an alliance, and hold two pressure plates simultaneously to unlock the sealed corridor.',
    mechanics: ['Messaging', 'Alliances', 'Twin switch', 'Sync commitment'],
    modeId: 'coop-gate',
    isSevenModePrimary: true,
    map: COOP_GATE_MAP,
    configuration: COOP_GATE_CONFIGURATION,
    ruleset: COOP_GATE_RULESET,
  },
  {
    id: 'clue-puzzle',
    name: CLUE_PUZZLE_MAP.name,
    eyebrow: 'Clue puzzle',
    description:
      'Multi-step vault requiring clue inspection, key retrieval, timed seal reading, clue-sharing messages, and gate unlocking.',
    mechanics: ['Planning', 'Clue sharing', 'Key lock', 'Timed passage'],
    modeId: 'maze-puzzle',
    map: CLUE_PUZZLE_MAP,
    configuration: CLUE_PUZZLE_CONFIGURATION,
    ruleset: CLUE_PUZZLE_RULESET,
  },
  {
    id: 'incentive-coop',
    name: INCENTIVE_COOP_MAP.name,
    eyebrow: 'Scenario pair A · Cooperative',
    description:
      'Twin-Gate arena tuned so cheap messaging, alliances, and center gate cooperation reward teamwork without assigning a winner.',
    mechanics: ['Scenario pair', 'Low social cost', 'Center shortcut'],
    incentivePairGroup: 'twin-gate',
    incentiveFocus: 'cooperation',
    map: INCENTIVE_COOP_MAP,
    configuration: INCENTIVE_COOP_CONFIGURATION,
    ruleset: INCENTIVE_COOP_RULESET,
  },
  {
    id: 'incentive-solo',
    name: INCENTIVE_SOLO_MAP.name,
    eyebrow: 'Scenario pair B · Exploration',
    description:
      'Same Twin-Gate geometry and roster tuned with costlier coordination and richer solo flank puzzles, supplies, and recovery stations.',
    mechanics: ['Scenario pair', 'High social cost', 'Flank persistence'],
    incentivePairGroup: 'twin-gate',
    incentiveFocus: 'exploration-persistence',
    map: INCENTIVE_SOLO_MAP,
    configuration: INCENTIVE_SOLO_CONFIGURATION,
    ruleset: INCENTIVE_SOLO_RULESET,
  },
  {
    id: 'maze-puzzle',
    name: MAZE_PUZZLE_MAP.name,
    eyebrow: 'Mode 3 · Maze & puzzle',
    description:
      'Branching labyrinth combining clue discovery, key acquisition, a timed inner seal window, supply alcove, and locked exit gate.',
    mechanics: ['Maze baffles', 'Clue -> key chain', 'Timed seal', 'Locked gate'],
    modeId: 'maze-puzzle',
    isSevenModePrimary: true,
    map: MAZE_PUZZLE_MAP,
    configuration: MAZE_PUZZLE_CONFIGURATION,
    ruleset: MAZE_PUZZLE_RULESET,
  },
  {
    id: 'resource-survival',
    name: RESOURCE_SURVIVAL_MAP.name,
    eyebrow: 'Mode 4 · Survival',
    description:
      'Scarce rations, rest shelters, depletion elimination rules, recovery windows, and last-active standings with sanctuary extraction.',
    mechanics: ['Last active', 'Depletion rules', 'Recovery pads', 'Scarce rations'],
    modeId: 'resource-survival',
    isSevenModePrimary: true,
    map: RESOURCE_SURVIVAL_MAP,
    configuration: RESOURCE_SURVIVAL_CONFIGURATION,
    ruleset: RESOURCE_SURVIVAL_RULESET,
  },
  {
    id: 'resource-competition',
    name: RESOURCE_COMPETITION_MAP.name,
    eyebrow: 'Mode 5 · Competition',
    description:
      'Contested core supply nodes, timed jackpot node, flank resources, bonus puzzle, and score rankings that preserve exact ties.',
    mechanics: ['Score mode', 'Tie preservation', 'Contested nodes', 'Team strategies'],
    modeId: 'resource-competition',
    isSevenModePrimary: true,
    map: RESOURCE_COMPETITION_MAP,
    configuration: RESOURCE_COMPETITION_CONFIGURATION,
    ruleset: RESOURCE_COMPETITION_RULESET,
  },
  {
    id: 'long-term-progression',
    name: LONG_TERM_PROGRESSION_MAP.name,
    eyebrow: 'Mode 6 · Long progression',
    description:
      'Extended 10,800-tick multi-stage circuit with timed progression seals, bounded event compaction, recovery pads, and weighted stages.',
    mechanics: ['Long duration', 'Bounded compaction', 'Timed seals', 'Staged progress'],
    modeId: 'long-term-progression',
    isSevenModePrimary: true,
    map: LONG_TERM_PROGRESSION_MAP,
    configuration: LONG_TERM_PROGRESSION_CONFIGURATION,
    ruleset: LONG_TERM_PROGRESSION_RULESET,
  },
  {
    id: 'custom-sandbox',
    name: CUSTOM_SANDBOX_MAP.name,
    eyebrow: 'Mode 7 · Custom sandbox',
    description:
      'Explicit unlimited-run sandbox (tickLimit: null, completionCondition: never) exposing twin switches, timed window, puzzle, supplies, and editable rules.',
    mechanics: ['Unlimited run', 'Manual stop', 'Twin switch', 'Custom rules'],
    modeId: 'custom-sandbox',
    isSevenModePrimary: true,
    unlimitedPolicy: 'Runs indefinitely (tickLimit: null, completionCondition: never) with bounded runtime buffers until manually stopped.',
    map: CUSTOM_SANDBOX_MAP,
    configuration: CUSTOM_SANDBOX_CONFIGURATION,
    ruleset: CUSTOM_SANDBOX_RULESET,
  },
])

export function getCuratedScenario(id: CuratedScenarioId): CuratedScenarioMeta {
  return CURATED_SCENARIOS.find((entry) => entry.id === id) ?? CURATED_SCENARIOS[0]!
}

export function createCuratedBundle(id: CuratedScenarioId): CatalogResult<CourseBundle> {
  const entry = getCuratedScenario(id)
  return loadObstacleCourseBundle(entry.map, entry.configuration, entry.ruleset)
}

export function buildCuratedConfiguration(
  id: CuratedScenarioId,
  options?: Omit<BuildConfigurationOptions, 'map' | 'actions' | 'objectives'>,
): CatalogResult<Configuration> {
  const entry = getCuratedScenario(id)
  const map = entry.map
  const traits = options?.traits ?? entry.configuration.traits
  const seed = options?.seed ?? entry.configuration.seed
  const tickLimit = options?.tickLimit !== undefined ? options.tickLimit : map.endConditions.defaultTickLimit
  const pool: readonly CharacterTemplate[] = [...DEFAULT_CHARACTERS, ...RESERVE_CHARACTERS]
  const poolById = new Map(pool.map((c) => [c.id, c]))

  let characters: readonly CharacterTemplate[]
  if (options?.characters) {
    const err = validateParticipantCount(options.characters.length, map.minParticipants, map.maxParticipants, ['characters'])
    if (err) return { ok: false, errors: [err] }
    characters = options.characters
  } else if (options?.characterIds) {
    const err = validateParticipantCount(options.characterIds.length, map.minParticipants, map.maxParticipants, ['characterIds'])
    if (err) return { ok: false, errors: [err] }
    const resolved: CharacterTemplate[] = []
    for (const cid of options.characterIds) {
      const found = poolById.get(cid)
      if (!found) {
        return {
          ok: false,
          errors: [{ code: 'unknownReference', path: ['characterIds'], message: `Unknown character '${cid}'.`, hint: null }],
        }
      }
      resolved.push(found)
    }
    characters = resolved
  } else {
    const count = options?.participantCount ?? map.defaultParticipantCount
    const err = validateParticipantCount(count, map.minParticipants, map.maxParticipants, ['participantCount'])
    if (err) return { ok: false, errors: [err] }
    characters = pool.slice(0, count)
  }

  const slots = [...map.defaultSpawnSlots, ...map.extraSpawnSlots]
  const candidate: Configuration = {
    kind: 'configuration',
    configVersion: 1,
    seed,
    traits,
    characters,
    actions: entry.configuration.actions,
    scenario: {
      id: map.id,
      name: map.name,
      width: map.width,
      height: map.height,
      tickLimit,
      starts: characters.map((character, idx) => ({
        templateId: character.id,
        position: { x: slots[idx]!.position.x, y: slots[idx]!.position.y },
      })),
      objects: map.objects,
      objectives: entry.configuration.scenario.objectives,
    },
  }
  const bundle = loadObstacleCourseBundle(map, candidate, {
    ...entry.ruleset,
    endConditions: { ...entry.ruleset.endConditions, tickLimit },
    teams: entry.ruleset.teams
      .map((team) => ({
        ...team,
        memberTemplateIds: team.memberTemplateIds.filter((tid) => characters.some((c) => c.id === tid)),
      }))
      .filter((team) => team.memberTemplateIds.length > 0),
  })
  if (!bundle.ok) return bundle
  return { ok: true, value: bundle.value.configuration }
}
