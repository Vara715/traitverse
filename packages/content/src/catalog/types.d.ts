import type { ActionDefinition, CharacterTemplate, Configuration, Objective, Scenario, TraitDefinition, WorldObject } from '@traitverse/schema/content';
import type { Predicate } from '@traitverse/schema/rules';
export type { ActionDefinition, CharacterTemplate, Configuration, Objective, Predicate, Scenario, TraitDefinition, WorldObject, };
export declare const MAP_VERSION = 1;
export declare const RULESET_VERSION = 1;
export declare const MIN_PARTICIPANTS = 2;
export declare const MAX_PARTICIPANTS = 10;
export declare const DEFAULT_PARTICIPANT_COUNT = 6;
export type CatalogErrorCode = 'invalidJson' | 'invalidSchema' | 'sizeLimit' | 'duplicateId' | 'unknownReference' | 'invalidParticipantCount' | 'startMismatch' | 'outOfBounds' | 'invalidRoute' | 'invalidGeometry' | 'invalidEndCondition' | 'invalidRuleset' | 'scriptRejected';
export interface CatalogLoadError {
    readonly code: CatalogErrorCode;
    readonly path: readonly (string | number)[];
    readonly message: string;
    readonly hint: string | null;
}
export type CatalogResult<T> = {
    readonly ok: true;
    readonly value: T;
} | {
    readonly ok: false;
    readonly errors: readonly CatalogLoadError[];
};
export interface SpawnSlot {
    readonly slot: number;
    readonly label: string;
    readonly defaultTemplateId: string | null;
    readonly position: {
        readonly x: number;
        readonly y: number;
    };
    readonly defaultTeamId: string | null;
}
export interface RouteDefinition {
    readonly id: string;
    readonly name: string;
    readonly description: string;
    readonly difficulty: 'easy' | 'medium' | 'hard';
    readonly estimatedLength: number;
    readonly requiresSwitchId: string | null;
    readonly checkpointIds: readonly string[];
    readonly objectIds: readonly string[];
    readonly waypoints: readonly {
        readonly x: number;
        readonly y: number;
    }[];
}
export type CatalogObjectiveMode = 'progress' | 'completionOrder' | 'score' | 'teamObjective' | 'lastActive';
export type CatalogCompletionCondition = 'allActiveFinished' | 'firstFinished' | 'teamCompleted' | 'allTeamsCompleted' | 'lastActive' | 'never';
export type CatalogTiePolicy = 'competition' | 'dense';
export interface MapObjectSemantics {
    readonly wall: 'solidWhenActive';
    readonly gate: 'blockingWhenActive';
    readonly switch: 'pressedWhenActive';
    readonly resource: 'availableWhenActive';
    readonly puzzle: 'unsolvedWhenActive';
    readonly rest: 'availableWhenActive';
    readonly checkpoint: 'armedWhenActive';
    readonly goal: 'openWhenActive';
}
export interface MapEndConditionDefaults {
    readonly defaultTickLimit: number | null;
    readonly allowManualStop: boolean;
    readonly allowUnlimited: boolean;
    readonly tiePolicy: CatalogTiePolicy;
    readonly incompleteStatus: 'dnf';
    readonly completionCondition: CatalogCompletionCondition;
}
export interface ObstacleMapDefinition {
    readonly kind: 'map';
    readonly mapVersion: 1;
    readonly id: string;
    readonly name: string;
    readonly description: string;
    readonly width: number;
    readonly height: number;
    readonly minParticipants: number;
    readonly maxParticipants: number;
    readonly defaultParticipantCount: number;
    readonly defaultSpawnSlots: readonly SpawnSlot[];
    readonly extraSpawnSlots: readonly SpawnSlot[];
    readonly objects: readonly WorldObject[];
    readonly checkpointOrder: readonly string[];
    readonly laneCheckpointIds: readonly string[];
    readonly convergenceCheckpointId: string;
    readonly goalObjectId: string;
    readonly routes: readonly RouteDefinition[];
    readonly objectSemantics: MapObjectSemantics;
    readonly endConditions: MapEndConditionDefaults;
}
export interface CourseTeamSpec {
    readonly id: string;
    readonly name: string;
    readonly memberTemplateIds: readonly string[];
}
export interface CourseProgressStageSpec {
    readonly id: string;
    readonly label: string;
    readonly weight: number;
    readonly when: Predicate;
}
export interface CourseObjectiveSpec {
    readonly id: string;
    readonly name: string;
    readonly mode: CatalogObjectiveMode;
    readonly required: boolean;
    readonly terminal: boolean;
    readonly completeWhen: Predicate;
    readonly points: number;
    readonly repeatable: boolean;
    readonly maxCompletionsPerParticipant: number;
    readonly cooldownTicks: number;
    readonly progressStages: readonly CourseProgressStageSpec[];
    readonly teamRule: {
        readonly aggregation: 'allMembers' | 'anyMember' | 'quorum';
        readonly quorumCount: number | null;
        readonly requireActiveOnly: boolean;
    } | null;
    readonly eliminationWhen: Predicate | null;
    readonly lastActiveRule: {
        readonly minSurvivors: number;
        readonly winOnZeroActive: 'draw' | 'latestEliminated';
    } | null;
}
export interface CourseRecoverySpec {
    readonly enabled: boolean;
    readonly maxRecoveriesPerParticipant: number;
    readonly windowTicks: number | null;
    readonly cooldownTicks: number;
    readonly preserveProgress: boolean;
    readonly preserveScore: boolean;
    readonly blocksCompletion: boolean;
    readonly recoverWhen: Predicate | null;
}
export interface CourseRulesetSpec {
    readonly kind: 'ruleset';
    readonly rulesetVersion: 1;
    readonly id: string;
    readonly name: string;
    readonly primaryMode: CatalogObjectiveMode;
    readonly objectives: readonly CourseObjectiveSpec[];
    readonly teams: readonly CourseTeamSpec[];
    readonly recoveryPolicy: CourseRecoverySpec;
    readonly endConditions: {
        readonly tickLimit: number | null;
        readonly allowManualStop: boolean;
        readonly completionCondition: CatalogCompletionCondition;
        readonly tiePolicy: CatalogTiePolicy;
        readonly scoreTieBreaker: 'tie' | 'earlierLastScoreTick' | 'higherProgress';
        readonly progressTieBreaker: 'tie' | 'earlierTick';
    };
}
export interface CourseBundle {
    readonly map: ObstacleMapDefinition;
    readonly configuration: Configuration;
    readonly ruleset: CourseRulesetSpec;
}
export interface BuildConfigurationOptions {
    readonly map?: ObstacleMapDefinition | undefined;
    readonly seed?: number | undefined;
    readonly participantCount?: number | undefined;
    readonly characterIds?: readonly string[] | undefined;
    readonly characters?: readonly CharacterTemplate[] | undefined;
    readonly traits?: readonly TraitDefinition[] | undefined;
    readonly actions?: readonly ActionDefinition[] | undefined;
    readonly objectives?: readonly Objective[] | undefined;
    readonly tickLimit?: number | null | undefined;
}
export interface CreateRulesetOptions {
    readonly mode?: CatalogObjectiveMode | undefined;
    readonly tickLimit?: number | null | undefined;
    readonly allowManualStop?: boolean | undefined;
    readonly completionCondition?: CatalogCompletionCondition | undefined;
    readonly tiePolicy?: CatalogTiePolicy | undefined;
    readonly recoveryEnabled?: boolean | undefined;
    readonly recoveryWindowTicks?: number | null | undefined;
    readonly participantTemplateIds?: readonly string[] | undefined;
    readonly teams?: readonly CourseTeamSpec[] | undefined;
}
