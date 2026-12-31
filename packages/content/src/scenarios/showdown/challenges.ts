import type { CuratedScenarioId, ScenarioModeId } from '@traitverse/content/catalog/index'
import { getCuratedScenario } from '@traitverse/content/catalog/index'
import type { WorldObject } from '@traitverse/schema/content'
import type { LuckPresetId } from './v3'

export type ShowdownChallengeId =
  | 'tri-lane-gauntlet'
  | 'twin-plate-gate'
  | 'resource-scarcity'
  | 'clue-vault'
  | 'open-sandbox'

export type ShowdownPrimaryMode = 'completionOrder' | 'teamObjective' | 'lastActive' | 'score'

export interface ShowdownChallenge {
  readonly id: ShowdownChallengeId
  readonly name: string
  readonly eyebrow: string
  readonly description: string
  readonly mechanics: readonly string[]
  readonly curatedId: CuratedScenarioId
  readonly modeId: ScenarioModeId
  readonly primaryMode: ShowdownPrimaryMode
  readonly defaultTickLimit: number | null
  readonly defaultSeed: number
  readonly applicableObjectKinds: readonly WorldObject['kind'][]
  readonly defaultLuckPreset: LuckPresetId
}

export const SHOWDOWN_CHALLENGES: readonly ShowdownChallenge[] = Object.freeze([
  {
    id: 'tri-lane-gauntlet',
    name: 'Three-Lane Gauntlet',
    eyebrow: 'Race',
    description: 'Six pure personalities choose between a switch-and-gate sprint, a puzzle weave, and a steady endurance lane.',
    mechanics: ['Parallel routes', 'Switch-activated gate', 'Checkpoint progression', 'First finisher wins'],
    curatedId: 'obstacle-course',
    modeId: 'obstacle-course',
    primaryMode: 'completionOrder',
    defaultTickLimit: 1800,
    defaultSeed: 20250106,
    applicableObjectKinds: ['gate', 'switch', 'puzzle', 'rest', 'checkpoint', 'goal'],
    defaultLuckPreset: 'moderate',
  },
  {
    id: 'twin-plate-gate',
    name: 'Twin-Plate Gate',
    eyebrow: 'Cooperation',
    description: 'Two pressure plates must be held at once to release the central gate; coordination outweighs solo speed.',
    mechanics: ['Simultaneous switches', 'Shared gate objective', 'Team completion', 'Negotiation over speed'],
    curatedId: 'coop-gate',
    modeId: 'coop-gate',
    primaryMode: 'teamObjective',
    defaultTickLimit: 1500,
    defaultSeed: 20250107,
    applicableObjectKinds: ['gate', 'switch', 'resource', 'goal'],
    defaultLuckPreset: 'low',
  },
  {
    id: 'resource-scarcity',
    name: 'Resource Scarcity',
    eyebrow: 'Survival',
    description: 'Finite supplies and elimination pressure force trade-offs between exploration, recovery, and conservation.',
    mechanics: ['Depleting resources', 'Energy elimination', 'Recovery windows', 'Last active survives'],
    curatedId: 'resource-survival',
    modeId: 'resource-survival',
    primaryMode: 'lastActive',
    defaultTickLimit: 2400,
    defaultSeed: 20250108,
    applicableObjectKinds: ['resource', 'rest', 'gate', 'goal'],
    defaultLuckPreset: 'high',
  },
  {
    id: 'clue-vault',
    name: 'Clue Vault',
    eyebrow: 'Investigation',
    description: 'Inspect clue objects, unlock the sequence, and convert information into a route through the vault.',
    mechanics: ['Sequential clues', 'Puzzle gating', 'Information sharing', 'Completion order scoring'],
    curatedId: 'clue-puzzle',
    modeId: 'maze-puzzle',
    primaryMode: 'completionOrder',
    defaultTickLimit: 2100,
    defaultSeed: 20250109,
    applicableObjectKinds: ['puzzle', 'resource', 'gate', 'goal'],
    defaultLuckPreset: 'low',
  },
  {
    id: 'open-sandbox',
    name: 'Open Sandbox',
    eyebrow: 'Unlimited',
    description: 'An untimed arena for mixing personalities, custom traits, and experimental V3 rules.',
    mechanics: ['No tick limit', 'Full object palette', 'Custom traits', 'Flexible rules'],
    curatedId: 'custom-sandbox',
    modeId: 'custom-sandbox',
    primaryMode: 'score',
    defaultTickLimit: null,
    defaultSeed: 20250110,
    applicableObjectKinds: ['wall', 'gate', 'switch', 'resource', 'goal', 'checkpoint', 'rest', 'puzzle'],
    defaultLuckPreset: 'moderate',
  },
])

export const SHOWDOWN_CHALLENGE_IDS: readonly ShowdownChallengeId[] = Object.freeze(
  SHOWDOWN_CHALLENGES.map(challenge => challenge.id),
)

export const SHOWDOWN_CHALLENGE_BY_ID: Readonly<Record<ShowdownChallengeId, ShowdownChallenge>> =
  Object.freeze(Object.fromEntries(SHOWDOWN_CHALLENGES.map(challenge => [challenge.id, challenge])) as
    Record<ShowdownChallengeId, ShowdownChallenge>)

export function getShowdownChallenge(id: ShowdownChallengeId): ShowdownChallenge {
  return SHOWDOWN_CHALLENGE_BY_ID[id]
}

export function getShowdownCuratedScenario(challenge: ShowdownChallenge) {
  return getCuratedScenario(challenge.curatedId)
}

export function showdownChallengesForMode(mode: ShowdownPrimaryMode): readonly ShowdownChallenge[] {
  return SHOWDOWN_CHALLENGES.filter(challenge => challenge.primaryMode === mode)
}
