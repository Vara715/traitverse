import type {
  CourseObjectiveSpec,
  CourseRulesetSpec,
  CourseTeamSpec,
} from '../catalog/types'

export interface GeneratedRulesetInput {
  readonly mapId: string
  readonly mapName: string
  readonly goalObjectId: string
  readonly checkpointObjectId: string
  readonly participantTemplateIds: readonly string[]
  readonly tickLimit: number | null
}

export function createGeneratedRuleset(input: GeneratedRulesetInput): CourseRulesetSpec {
  const teams: CourseTeamSpec[] = [
    {
      id: 'team_alpha',
      name: 'Alpha Team',
      memberTemplateIds: input.participantTemplateIds.filter((_, index) => index % 2 === 0),
    },
    {
      id: 'team_beta',
      name: 'Beta Team',
      memberTemplateIds: input.participantTemplateIds.filter((_, index) => index % 2 === 1),
    },
  ].filter(team => team.memberTemplateIds.length > 0)
  const objectives: CourseObjectiveSpec[] = [
    {
      id: 'course_progress',
      name: 'Advance through checkpoints to the goal',
      mode: 'progress',
      required: false,
      terminal: false,
      completeWhen: { op: 'atObject', objectId: input.goalObjectId },
      points: 20,
      repeatable: false,
      maxCompletionsPerParticipant: 1,
      cooldownTicks: 0,
      progressStages: [
        {
          id: 'checkpoint_stage',
          label: 'Reach the checkpoint',
          weight: 40,
          when: { op: 'atObject', objectId: input.checkpointObjectId },
        },
        {
          id: 'goal_stage',
          label: 'Reach the goal',
          weight: 60,
          when: { op: 'atObject', objectId: input.goalObjectId },
        },
      ],
      teamRule: null,
      eliminationWhen: null,
      lastActiveRule: null,
    },
    {
      id: 'finish',
      name: 'Reach the goal',
      mode: 'completionOrder',
      required: true,
      terminal: true,
      completeWhen: { op: 'atObject', objectId: input.goalObjectId },
      points: 100,
      repeatable: false,
      maxCompletionsPerParticipant: 1,
      cooldownTicks: 0,
      progressStages: [],
      teamRule: null,
      eliminationWhen: null,
      lastActiveRule: null,
    },
  ]
  const ruleset: CourseRulesetSpec = {
    kind: 'ruleset',
    rulesetVersion: 1,
    id: `${input.mapId}-completion_order`,
    name: `${input.mapName} (Completion Order)`,
    primaryMode: 'completionOrder',
    objectives,
    teams,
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
      tickLimit: input.tickLimit,
      allowManualStop: true,
      completionCondition: 'allActiveFinished',
      tiePolicy: 'competition',
      scoreTieBreaker: 'tie',
      progressTieBreaker: 'earlierTick',
    },
  }
  return ruleset
}
