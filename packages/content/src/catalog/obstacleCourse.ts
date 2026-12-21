import { deepFreeze } from '@traitverse/schema/boundary'
import type {
  ActionDefinition,
  CharacterTemplate,
  Configuration,
  CourseObjectiveSpec,
  CourseRulesetSpec,
  CourseTeamSpec,
  CreateRulesetOptions,
  ObstacleMapDefinition,
  TraitDefinition,
} from './types'

export const DEFAULT_OBSTACLE_SEED = 20261220

export const DEFAULT_TRAITS: readonly TraitDefinition[] = deepFreeze<readonly TraitDefinition[]>([
  {
    id: 'ego',
    name: 'Ego',
    description: 'Drives bold route choices and competitive commitment under pressure.',
    color: '#d55e00',
    modifiers: [
      { dimension: 'competitiveness', value: 0.6 },
      { dimension: 'riskTolerance', value: 0.35 },
    ],
  },
  {
    id: 'discipline',
    name: 'Discipline',
    description: 'Favors structured planning, checkpoint compliance, and impulse control.',
    color: '#0072b2',
    modifiers: [
      { dimension: 'planning', value: 0.65 },
      { dimension: 'selfControl', value: 0.5 },
    ],
  },
  {
    id: 'talent',
    name: 'Talent',
    description: 'Accelerates adaptation and pattern solving on unfamiliar obstacles.',
    color: '#cc79a7',
    modifiers: [
      { dimension: 'learningRate', value: 0.55 },
      { dimension: 'adaptability', value: 0.45 },
    ],
  },
  {
    id: 'hard_work',
    name: 'Hard Work',
    description: 'Sustains persistence and efficient pacing over longer routes.',
    color: '#009e73',
    modifiers: [
      { dimension: 'persistence', value: 0.65 },
      { dimension: 'resourceEfficiency', value: 0.45 },
    ],
  },
  {
    id: 'obsession',
    name: 'Obsession',
    description: 'Locks onto a single line and explores unconventional shortcuts.',
    color: '#6241ae',
    modifiers: [
      { dimension: 'creativity', value: 0.35 },
      { dimension: 'curiosity', value: 0.5 },
      { dimension: 'emotionalStability', value: -0.25 },
    ],
  },
  {
    id: 'motivation',
    name: 'Motivation',
    description: 'Supports morale recovery and cooperative team coordination.',
    color: '#e69f00',
    modifiers: [
      { dimension: 'emotionalStability', value: 0.45 },
      { dimension: 'cooperation', value: 0.35 },
    ],
  },
])

export const DEFAULT_CHARACTERS: readonly CharacterTemplate[] = deepFreeze<readonly CharacterTemplate[]>([
  {
    id: 'ada',
    name: 'Ada',
    color: '#0072b2',
    traits: [
      { traitId: 'ego', intensity: 0.5 },
      { traitId: 'discipline', intensity: 0.85 },
      { traitId: 'talent', intensity: 0.6 },
      { traitId: 'hard_work', intensity: 0.7 },
      { traitId: 'obsession', intensity: 0.35 },
      { traitId: 'motivation', intensity: 0.65 },
    ],
  },
  {
    id: 'sol',
    name: 'Sol',
    color: '#d55e00',
    traits: [
      { traitId: 'ego', intensity: 0.75 },
      { traitId: 'discipline', intensity: 0.45 },
      { traitId: 'talent', intensity: 0.7 },
      { traitId: 'hard_work', intensity: 0.55 },
      { traitId: 'obsession', intensity: 0.6 },
      { traitId: 'motivation', intensity: 0.7 },
    ],
  },
  {
    id: 'mira',
    name: 'Mira',
    color: '#009e73',
    traits: [
      { traitId: 'ego', intensity: 0.4 },
      { traitId: 'discipline', intensity: 0.65 },
      { traitId: 'talent', intensity: 0.55 },
      { traitId: 'hard_work', intensity: 0.85 },
      { traitId: 'obsession', intensity: 0.3 },
      { traitId: 'motivation', intensity: 0.75 },
    ],
  },
  {
    id: 'koda',
    name: 'Koda',
    color: '#cc79a7',
    traits: [
      { traitId: 'ego', intensity: 0.55 },
      { traitId: 'discipline', intensity: 0.55 },
      { traitId: 'talent', intensity: 0.8 },
      { traitId: 'hard_work', intensity: 0.5 },
      { traitId: 'obsession', intensity: 0.65 },
      { traitId: 'motivation', intensity: 0.55 },
    ],
  },
  {
    id: 'lin',
    name: 'Lin',
    color: '#6241ae',
    traits: [
      { traitId: 'ego', intensity: 0.5 },
      { traitId: 'discipline', intensity: 0.6 },
      { traitId: 'talent', intensity: 0.6 },
      { traitId: 'hard_work', intensity: 0.6 },
      { traitId: 'obsession', intensity: 0.5 },
      { traitId: 'motivation', intensity: 0.6 },
    ],
  },
  {
    id: 'vex',
    name: 'Vex',
    color: '#e69f00',
    traits: [
      { traitId: 'ego', intensity: 0.7 },
      { traitId: 'discipline', intensity: 0.4 },
      { traitId: 'talent', intensity: 0.65 },
      { traitId: 'hard_work', intensity: 0.6 },
      { traitId: 'obsession', intensity: 0.8 },
      { traitId: 'motivation', intensity: 0.5 },
    ],
  },
])

export const RESERVE_CHARACTERS: readonly CharacterTemplate[] = deepFreeze<readonly CharacterTemplate[]>([
  {
    id: 'nova',
    name: 'Nova',
    color: '#56b4e9',
    traits: [
      { traitId: 'ego', intensity: 0.6 },
      { traitId: 'discipline', intensity: 0.7 },
      { traitId: 'talent', intensity: 0.65 },
      { traitId: 'hard_work', intensity: 0.6 },
      { traitId: 'obsession', intensity: 0.45 },
      { traitId: 'motivation', intensity: 0.7 },
    ],
  },
  {
    id: 'ori',
    name: 'Ori',
    color: '#8c564b',
    traits: [
      { traitId: 'ego', intensity: 0.45 },
      { traitId: 'discipline', intensity: 0.75 },
      { traitId: 'talent', intensity: 0.55 },
      { traitId: 'hard_work', intensity: 0.8 },
      { traitId: 'obsession', intensity: 0.4 },
      { traitId: 'motivation', intensity: 0.6 },
    ],
  },
  {
    id: 'pax',
    name: 'Pax',
    color: '#2ca02c',
    traits: [
      { traitId: 'ego', intensity: 0.35 },
      { traitId: 'discipline', intensity: 0.65 },
      { traitId: 'talent', intensity: 0.7 },
      { traitId: 'hard_work', intensity: 0.7 },
      { traitId: 'obsession', intensity: 0.3 },
      { traitId: 'motivation', intensity: 0.85 },
    ],
  },
  {
    id: 'quinn',
    name: 'Quinn',
    color: '#7f7f7f',
    traits: [
      { traitId: 'ego', intensity: 0.65 },
      { traitId: 'discipline', intensity: 0.55 },
      { traitId: 'talent', intensity: 0.75 },
      { traitId: 'hard_work', intensity: 0.65 },
      { traitId: 'obsession', intensity: 0.55 },
      { traitId: 'motivation', intensity: 0.65 },
    ],
  },
])

export const DEFAULT_ACTIONS: readonly ActionDefinition[] = deepFreeze<readonly ActionDefinition[]>([
  {
    id: 'walk',
    name: 'Walk',
    handler: 'move',
    durationTicks: 1,
    energyCost: 0.01,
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
    id: 'toggle_north_gate',
    name: 'Press North Switch',
    handler: 'interact',
    durationTicks: 6,
    energyCost: 0.04,
    interruptible: false,
    precondition: {
      op: 'all',
      children: [
        { op: 'atObject', objectId: 'switch_north' },
        { op: 'objectActive', objectId: 'switch_north', value: false },
      ],
    },
    effects: [
      { op: 'setObjectActive', objectId: 'switch_north', value: true },
      { op: 'setObjectActive', objectId: 'gate_north', value: false },
      { op: 'changeStat', stat: 'confidence', delta: 0.1 },
    ],
  },
  {
    id: 'pass_north_gate',
    name: 'Cross North Gate',
    handler: 'move',
    durationTicks: 1,
    energyCost: 0.01,
    interruptible: true,
    precondition: {
      op: 'objectActive',
      objectId: 'gate_north',
      value: false,
    },
    effects: [],
  },
  {
    id: 'collect_north_resource',
    name: 'Collect North Boost',
    handler: 'interact',
    durationTicks: 4,
    energyCost: 0.02,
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
      { op: 'changeStat', stat: 'energy', delta: 0.25 },
      { op: 'changeStat', stat: 'morale', delta: 0.15 },
    ],
  },
  {
    id: 'solve_center_puzzle',
    name: 'Solve Center Puzzle',
    handler: 'interact',
    durationTicks: 12,
    energyCost: 0.06,
    interruptible: true,
    precondition: {
      op: 'all',
      children: [
        { op: 'atObject', objectId: 'puzzle_center' },
        { op: 'objectActive', objectId: 'puzzle_center', value: true },
        { op: 'compareStat', stat: 'focus', cmp: 'gte', value: 0.3 },
      ],
    },
    effects: [
      { op: 'setObjectActive', objectId: 'puzzle_center', value: false },
      { op: 'changeStat', stat: 'confidence', delta: 0.2 },
      { op: 'changeStat', stat: 'morale', delta: 0.1 },
      { op: 'changeStat', stat: 'focus', delta: -0.1 },
    ],
  },
  {
    id: 'rest_south_station',
    name: 'Rest at South Station',
    handler: 'rest',
    durationTicks: 10,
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
      { op: 'changeStat', stat: 'energy', delta: 0.35 },
      { op: 'changeStat', stat: 'focus', delta: 0.2 },
      { op: 'changeStat', stat: 'morale', delta: 0.15 },
    ],
  },
  {
    id: 'collect_south_resource',
    name: 'Collect South Supply',
    handler: 'interact',
    durationTicks: 4,
    energyCost: 0.02,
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
      { op: 'changeStat', stat: 'energy', delta: 0.3 },
      { op: 'changeStat', stat: 'morale', delta: 0.1 },
    ],
  },
  {
    id: 'rest_pre_finish',
    name: 'Recover Before Finish',
    handler: 'rest',
    durationTicks: 6,
    energyCost: 0,
    interruptible: true,
    precondition: {
      op: 'all',
      children: [
        { op: 'atObject', objectId: 'rest_staging' },
        { op: 'objectActive', objectId: 'rest_staging', value: true },
      ],
    },
    effects: [
      { op: 'changeStat', stat: 'energy', delta: 0.2 },
      { op: 'changeStat', stat: 'focus', delta: 0.15 },
    ],
  },
])

export const OBSTACLE_COURSE_MAP: ObstacleMapDefinition = deepFreeze<ObstacleMapDefinition>({
  kind: 'map',
  mapVersion: 1,
  id: 'obstacle-course',
  name: 'Tri-Lane Obstacle Course',
  description:
    'Curated 120x72 obstacle course with six default starting slots, three distinct alternate routes (fast switch-and-gate north lane, puzzle weave center lane, and recovery-friendly south endurance lane), a mid-course cross-junction, lane checkpoints, a shared convergence checkpoint, and a full-width goal zone.',
  width: 120,
  height: 72,
  minParticipants: 2,
  maxParticipants: 10,
  defaultParticipantCount: 6,
  defaultSpawnSlots: [
    { slot: 1, label: 'Lane 1', defaultTemplateId: 'ada', position: { x: 10, y: 11 }, defaultTeamId: 'cobalt' },
    { slot: 2, label: 'Lane 2', defaultTemplateId: 'sol', position: { x: 10, y: 21 }, defaultTeamId: 'amber' },
    { slot: 3, label: 'Lane 3', defaultTemplateId: 'mira', position: { x: 10, y: 31 }, defaultTeamId: 'cobalt' },
    { slot: 4, label: 'Lane 4', defaultTemplateId: 'koda', position: { x: 10, y: 41 }, defaultTeamId: 'amber' },
    { slot: 5, label: 'Lane 5', defaultTemplateId: 'lin', position: { x: 10, y: 51 }, defaultTeamId: 'cobalt' },
    { slot: 6, label: 'Lane 6', defaultTemplateId: 'vex', position: { x: 10, y: 61 }, defaultTeamId: 'amber' },
  ],
  extraSpawnSlots: [
    { slot: 7, label: 'Reserve 7', defaultTemplateId: 'nova', position: { x: 6, y: 16 }, defaultTeamId: 'cobalt' },
    { slot: 8, label: 'Reserve 8', defaultTemplateId: 'ori', position: { x: 6, y: 26 }, defaultTeamId: 'amber' },
    { slot: 9, label: 'Reserve 9', defaultTemplateId: 'pax', position: { x: 6, y: 46 }, defaultTeamId: 'cobalt' },
    { slot: 10, label: 'Reserve 10', defaultTemplateId: 'quinn', position: { x: 6, y: 56 }, defaultTeamId: 'amber' },
  ],
  objects: [
    { id: 'wall_north', kind: 'wall', position: { x: 0, y: 0 }, width: 120, height: 2, active: true, actionIds: [] },
    { id: 'wall_south', kind: 'wall', position: { x: 0, y: 70 }, width: 120, height: 2, active: true, actionIds: [] },
    { id: 'wall_west', kind: 'wall', position: { x: 0, y: 2 }, width: 2, height: 68, active: true, actionIds: [] },
    { id: 'wall_east', kind: 'wall', position: { x: 118, y: 2 }, width: 2, height: 68, active: true, actionIds: [] },
    { id: 'wall_north_west', kind: 'wall', position: { x: 26, y: 20 }, width: 28, height: 2, active: true, actionIds: [] },
    { id: 'wall_north_east', kind: 'wall', position: { x: 66, y: 20 }, width: 24, height: 2, active: true, actionIds: [] },
    { id: 'wall_south_west', kind: 'wall', position: { x: 26, y: 50 }, width: 28, height: 2, active: true, actionIds: [] },
    { id: 'wall_south_east', kind: 'wall', position: { x: 66, y: 50 }, width: 24, height: 2, active: true, actionIds: [] },
    { id: 'wall_center_a', kind: 'wall', position: { x: 36, y: 22 }, width: 3, height: 14, active: true, actionIds: [] },
    { id: 'wall_center_b', kind: 'wall', position: { x: 68, y: 36 }, width: 3, height: 14, active: true, actionIds: [] },
    { id: 'switch_north', kind: 'switch', position: { x: 34, y: 9 }, width: 4, height: 4, active: false, actionIds: ['toggle_north_gate'] },
    { id: 'gate_north', kind: 'gate', position: { x: 46, y: 2 }, width: 3, height: 18, active: true, actionIds: ['pass_north_gate'] },
    { id: 'resource_north', kind: 'resource', position: { x: 70, y: 9 }, width: 4, height: 4, active: true, actionIds: ['collect_north_resource'] },
    { id: 'cp_north', kind: 'checkpoint', position: { x: 80, y: 2 }, width: 4, height: 18, active: true, actionIds: ['walk'] },
    { id: 'puzzle_center', kind: 'puzzle', position: { x: 48, y: 33 }, width: 5, height: 6, active: true, actionIds: ['solve_center_puzzle'] },
    { id: 'cp_center', kind: 'checkpoint', position: { x: 78, y: 22 }, width: 4, height: 28, active: true, actionIds: ['walk'] },
    { id: 'rest_south', kind: 'rest', position: { x: 38, y: 58 }, width: 6, height: 6, active: true, actionIds: ['rest_south_station'] },
    { id: 'resource_south', kind: 'resource', position: { x: 60, y: 59 }, width: 4, height: 4, active: true, actionIds: ['collect_south_resource'] },
    { id: 'cp_south', kind: 'checkpoint', position: { x: 80, y: 52 }, width: 4, height: 18, active: true, actionIds: ['walk'] },
    { id: 'cp_merge', kind: 'checkpoint', position: { x: 96, y: 2 }, width: 4, height: 68, active: true, actionIds: ['walk'] },
    { id: 'rest_staging', kind: 'rest', position: { x: 102, y: 33 }, width: 4, height: 6, active: true, actionIds: ['rest_pre_finish'] },
    { id: 'goal_finish', kind: 'goal', position: { x: 110, y: 2 }, width: 8, height: 68, active: true, actionIds: ['walk'] },
  ],
  checkpointOrder: ['cp_north', 'cp_center', 'cp_south', 'cp_merge'],
  laneCheckpointIds: ['cp_north', 'cp_center', 'cp_south'],
  convergenceCheckpointId: 'cp_merge',
  goalObjectId: 'goal_finish',
  routes: [
    {
      id: 'north_shortcut',
      name: 'North Switch Shortcut',
      description: 'Fastest direct line once switch_north opens gate_north; contains a bonus energy resource before cp_north.',
      difficulty: 'hard',
      estimatedLength: 105,
      requiresSwitchId: 'switch_north',
      checkpointIds: ['cp_north', 'cp_merge'],
      objectIds: ['switch_north', 'gate_north', 'resource_north', 'cp_north', 'cp_merge', 'goal_finish'],
      waypoints: [
        { x: 10, y: 11 },
        { x: 22, y: 11 },
        { x: 36, y: 11 },
        { x: 52, y: 11 },
        { x: 72, y: 11 },
        { x: 82, y: 11 },
        { x: 98, y: 11 },
        { x: 106, y: 18 },
        { x: 114, y: 18 },
      ],
    },
    {
      id: 'center_puzzle',
      name: 'Center Puzzle Slalom',
      description: 'Weaves around two interior baffles with a bypassable focus puzzle in the middle before cp_center and cp_merge.',
      difficulty: 'medium',
      estimatedLength: 114,
      requiresSwitchId: null,
      checkpointIds: ['cp_center', 'cp_merge'],
      objectIds: ['puzzle_center', 'cp_center', 'cp_merge', 'rest_staging', 'goal_finish'],
      waypoints: [
        { x: 10, y: 31 },
        { x: 22, y: 31 },
        { x: 31, y: 43 },
        { x: 43, y: 43 },
        { x: 50.5, y: 36 },
        { x: 60, y: 29 },
        { x: 74, y: 29 },
        { x: 80, y: 29 },
        { x: 98, y: 29 },
        { x: 114, y: 29 },
      ],
    },
    {
      id: 'south_endurance',
      name: 'South Endurance Lane',
      description: 'Open recovery lane with a rest station and supply pickup; no locked gates or baffles.',
      difficulty: 'easy',
      estimatedLength: 108,
      requiresSwitchId: null,
      checkpointIds: ['cp_south', 'cp_merge'],
      objectIds: ['rest_south', 'resource_south', 'cp_south', 'cp_merge', 'goal_finish'],
      waypoints: [
        { x: 10, y: 61 },
        { x: 22, y: 61 },
        { x: 41, y: 61 },
        { x: 62, y: 61 },
        { x: 82, y: 61 },
        { x: 98, y: 61 },
        { x: 106, y: 54 },
        { x: 114, y: 54 },
      ],
    },
    {
      id: 'south_to_center_pivot',
      name: 'South-to-Center Pivot',
      description: 'Recovers at rest_south and uses the mid-course gap between x=54 and x=66 to pivot into the center checkpoint.',
      difficulty: 'medium',
      estimatedLength: 124,
      requiresSwitchId: null,
      checkpointIds: ['cp_center', 'cp_merge'],
      objectIds: ['rest_south', 'cp_center', 'cp_merge', 'goal_finish'],
      waypoints: [
        { x: 10, y: 51 },
        { x: 22, y: 61 },
        { x: 41, y: 61 },
        { x: 58, y: 58 },
        { x: 60, y: 40 },
        { x: 64, y: 29 },
        { x: 80, y: 29 },
        { x: 98, y: 29 },
        { x: 114, y: 29 },
      ],
    },
  ],
  objectSemantics: {
    wall: 'solidWhenActive',
    gate: 'blockingWhenActive',
    switch: 'pressedWhenActive',
    resource: 'availableWhenActive',
    puzzle: 'unsolvedWhenActive',
    rest: 'availableWhenActive',
    checkpoint: 'armedWhenActive',
    goal: 'openWhenActive',
  },
  endConditions: {
    defaultTickLimit: 1800,
    allowManualStop: true,
    allowUnlimited: true,
    tiePolicy: 'competition',
    incompleteStatus: 'dnf',
    completionCondition: 'allActiveFinished',
  },
})

export const DEFAULT_OBSTACLE_OBJECTIVES: Configuration['scenario']['objectives'] = deepFreeze<Configuration['scenario']['objectives']>([
  {
    id: 'lane_checkpoint',
    name: 'Clear an alternate route checkpoint',
    completeWhen: {
      op: 'any',
      children: [
        { op: 'atObject', objectId: 'cp_north' },
        { op: 'atObject', objectId: 'cp_center' },
        { op: 'atObject', objectId: 'cp_south' },
      ],
    },
  },
  {
    id: 'convergence_checkpoint',
    name: 'Reach the convergence checkpoint',
    completeWhen: { op: 'atObject', objectId: 'cp_merge' },
  },
  {
    id: 'unlock_north_gate',
    name: 'Unlock the north shortcut gate',
    completeWhen: {
      op: 'all',
      children: [
        { op: 'objectActive', objectId: 'switch_north', value: true },
        { op: 'objectActive', objectId: 'gate_north', value: false },
      ],
    },
  },
  {
    id: 'solve_puzzle',
    name: 'Solve the center puzzle',
    completeWhen: { op: 'objectActive', objectId: 'puzzle_center', value: false },
  },
  {
    id: 'finish',
    name: 'Cross the obstacle course goal',
    completeWhen: { op: 'atObject', objectId: 'goal_finish' },
  },
])

export const OBSTACLE_COURSE_CONFIGURATION: Configuration = deepFreeze<Configuration>({
  kind: 'configuration',
  configVersion: 1,
  seed: DEFAULT_OBSTACLE_SEED,
  traits: DEFAULT_TRAITS,
  characters: DEFAULT_CHARACTERS,
  actions: DEFAULT_ACTIONS,
  scenario: {
    id: OBSTACLE_COURSE_MAP.id,
    name: OBSTACLE_COURSE_MAP.name,
    width: OBSTACLE_COURSE_MAP.width,
    height: OBSTACLE_COURSE_MAP.height,
    tickLimit: 1800,
    starts: OBSTACLE_COURSE_MAP.defaultSpawnSlots.map(slot => ({
      templateId: slot.defaultTemplateId ?? 'ada',
      position: { x: slot.position.x, y: slot.position.y },
    })),
    objects: OBSTACLE_COURSE_MAP.objects,
    objectives: DEFAULT_OBSTACLE_OBJECTIVES,
  },
})

export const OBSTACLE_COURSE_TEAMS: readonly CourseTeamSpec[] = deepFreeze<readonly CourseTeamSpec[]>([
  { id: 'cobalt', name: 'Cobalt Squad', memberTemplateIds: ['ada', 'mira', 'lin'] },
  { id: 'amber', name: 'Amber Squad', memberTemplateIds: ['sol', 'koda', 'vex'] },
])

export function createObstacleCourseRulesetSpec(options?: CreateRulesetOptions): CourseRulesetSpec {
  const mode = options?.mode ?? 'completionOrder'
  const tickLimit = options?.tickLimit !== undefined ? options.tickLimit : OBSTACLE_COURSE_MAP.endConditions.defaultTickLimit
  const allowManualStop = options?.allowManualStop ?? OBSTACLE_COURSE_MAP.endConditions.allowManualStop
  const tiePolicy = options?.tiePolicy ?? OBSTACLE_COURSE_MAP.endConditions.tiePolicy
  const recoveryEnabled = options?.recoveryEnabled ?? false
  const recoveryWindowTicks = options?.recoveryWindowTicks !== undefined ? options.recoveryWindowTicks : 90
  const completionCondition =
    options?.completionCondition ??
    (mode === 'teamObjective' ? 'teamCompleted' : mode === 'lastActive' ? 'lastActive' : OBSTACLE_COURSE_MAP.endConditions.completionCondition)

  const teams: readonly CourseTeamSpec[] = options?.teams ?? (options?.participantTemplateIds
    ? [
        {
          id: 'cobalt',
          name: 'Cobalt Squad',
          memberTemplateIds: options.participantTemplateIds.filter((_, idx) => idx % 2 === 0),
        },
        {
          id: 'amber',
          name: 'Amber Squad',
          memberTemplateIds: options.participantTemplateIds.filter((_, idx) => idx % 2 === 1),
        },
      ].filter(team => team.memberTemplateIds.length > 0)
    : OBSTACLE_COURSE_TEAMS)

  const objectives: CourseObjectiveSpec[] = [
    {
      id: 'course_progress',
      name: 'Advance through course checkpoints',
      mode: 'progress',
      required: false,
      terminal: false,
      completeWhen: { op: 'atObject', objectId: 'goal_finish' },
      points: 20,
      repeatable: false,
      maxCompletionsPerParticipant: 1,
      cooldownTicks: 0,
      progressStages: [
        {
          id: 'lane_cp',
          label: 'Lane Checkpoint',
          weight: 40,
          when: {
            op: 'any',
            children: [
              { op: 'atObject', objectId: 'cp_north' },
              { op: 'atObject', objectId: 'cp_center' },
              { op: 'atObject', objectId: 'cp_south' },
            ],
          },
        },
        {
          id: 'merge_cp',
          label: 'Convergence Checkpoint',
          weight: 30,
          when: { op: 'atObject', objectId: 'cp_merge' },
        },
        {
          id: 'goal',
          label: 'Finish Goal',
          weight: 30,
          when: { op: 'atObject', objectId: 'goal_finish' },
        },
      ],
      teamRule: null,
      eliminationWhen: null,
      lastActiveRule: null,
    },
    {
      id: 'unlock_north_gate',
      name: 'Unlock the north shortcut gate',
      mode: 'score',
      required: false,
      terminal: false,
      completeWhen: {
        op: 'all',
        children: [
          { op: 'objectActive', objectId: 'switch_north', value: true },
          { op: 'objectActive', objectId: 'gate_north', value: false },
        ],
      },
      points: 30,
      repeatable: false,
      maxCompletionsPerParticipant: 1,
      cooldownTicks: 0,
      progressStages: [],
      teamRule: null,
      eliminationWhen: null,
      lastActiveRule: null,
    },
    {
      id: 'solve_puzzle',
      name: 'Solve the center puzzle',
      mode: 'score',
      required: false,
      terminal: false,
      completeWhen: { op: 'objectActive', objectId: 'puzzle_center', value: false },
      points: 40,
      repeatable: false,
      maxCompletionsPerParticipant: 1,
      cooldownTicks: 0,
      progressStages: [],
      teamRule: null,
      eliminationWhen: null,
      lastActiveRule: null,
    },
    {
      id: 'finish',
      name: 'Cross the obstacle course goal',
      mode: mode === 'teamObjective' ? 'teamObjective' : 'completionOrder',
      required: mode !== 'lastActive',
      terminal: mode !== 'lastActive',
      completeWhen: { op: 'atObject', objectId: 'goal_finish' },
      points: 100,
      repeatable: false,
      maxCompletionsPerParticipant: 1,
      cooldownTicks: 0,
      progressStages: [],
      teamRule:
        mode === 'teamObjective'
          ? { aggregation: 'allMembers', quorumCount: null, requireActiveOnly: false }
          : null,
      eliminationWhen: null,
      lastActiveRule: null,
    },
  ]

  if (mode === 'lastActive') {
    objectives.push({
      id: 'last_active',
      name: 'Be the last active participant',
      mode: 'lastActive',
      required: true,
      terminal: false,
      completeWhen: { op: 'always' },
      points: 100,
      repeatable: false,
      maxCompletionsPerParticipant: 1,
      cooldownTicks: 0,
      progressStages: [],
      teamRule: null,
      eliminationWhen: { op: 'compareStat', stat: 'energy', cmp: 'eq', value: 0 },
      lastActiveRule: { minSurvivors: 1, winOnZeroActive: 'latestEliminated' },
    })
  }

  return deepFreeze<CourseRulesetSpec>({
    kind: 'ruleset',
    rulesetVersion: 1,
    id: `${OBSTACLE_COURSE_MAP.id}-${mode.toLowerCase()}`,
    name: `${OBSTACLE_COURSE_MAP.name} (${mode})`,
    primaryMode: mode,
    objectives,
    teams,
    recoveryPolicy: {
      enabled: recoveryEnabled,
      maxRecoveriesPerParticipant: recoveryEnabled ? 1 : 0,
      windowTicks: recoveryEnabled ? recoveryWindowTicks : null,
      cooldownTicks: recoveryEnabled ? 15 : 0,
      preserveProgress: true,
      preserveScore: true,
      blocksCompletion: recoveryEnabled,
      recoverWhen: recoveryEnabled
        ? {
            op: 'any',
            children: [
              { op: 'atObject', objectId: 'rest_south' },
              { op: 'atObject', objectId: 'rest_staging' },
            ],
          }
        : null,
    },
    endConditions: {
      tickLimit,
      allowManualStop,
      completionCondition,
      tiePolicy,
      scoreTieBreaker: 'tie',
      progressTieBreaker: 'earlierTick',
    },
  })
}

export const OBSTACLE_COURSE_RULESET: CourseRulesetSpec = createObstacleCourseRulesetSpec()
