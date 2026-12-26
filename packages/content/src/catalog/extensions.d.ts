import type { Effect, Predicate, TraitDefinition } from '@traitverse/schema/index';
import type { CatalogResult } from './types';
export declare const EXTENSIONS_VERSION = 1;
export declare const SEVEN_MODE_IDS: readonly ['obstacle-course', 'coop-gate', 'maze-puzzle', 'resource-survival', 'resource-competition', 'long-term-progression', 'custom-sandbox'];
export type ScenarioModeId = (typeof SEVEN_MODE_IDS)[number];
export interface ModeMetadata {
    readonly id: ScenarioModeId;
    readonly label: string;
    readonly summary: string;
    readonly primaryRankingMode: 'completionOrder' | 'teamObjective' | 'score' | 'progress' | 'lastActive';
    readonly defaultUnlimited: boolean;
}
export declare const MODE_METADATA: Readonly<Record<ScenarioModeId, ModeMetadata>>;
export type ExtensionTimedObjectKind = 'passage' | 'gate' | 'resource' | 'hazard';
export type ExtensionSocialStrategyId = 'cooperative' | 'balanced' | 'competitive' | 'opportunistic' | 'solo' | 'teamFirst';
export interface TimedObjectSpec {
    readonly objectId: string;
    readonly actionId: string | null;
    readonly kind: ExtensionTimedObjectKind;
    readonly periodTicks: number;
    readonly openTicks: number;
    readonly phaseOffsetTicks: number;
    readonly respawnCooldownTicks: number;
}
export interface ZoneRuleSpec {
    readonly id: string;
    readonly name: string;
    readonly kind: 'effect' | 'eliminate' | 'recover';
    readonly priority: number;
    readonly when: Predicate;
    readonly effects: readonly Effect[];
    readonly targetObjectId: string | null;
    readonly reason: string;
    readonly maxRecoveries: number;
    readonly recoveryWindowTicks: number | null;
    readonly recoveryCooldownTicks: number;
}
export interface TeamStrategySpec {
    readonly id: string;
    readonly name: string;
    readonly teamId: string;
    readonly strategyId: ExtensionSocialStrategyId;
    readonly preferTeamObjectives: boolean;
    readonly shareCluesWithAllies: boolean;
    readonly shareCluesWithRivals: boolean;
    readonly yieldToTeammates: boolean;
    readonly fallbackToSolo: boolean;
    readonly cooperationBias: number;
    readonly rivalryTolerance: number;
}
export interface LongDurationSpec {
    readonly enabled: boolean;
    readonly tickLimit: number | null;
    readonly unlimited: boolean;
    readonly checkpointIntervalTicks: number;
    readonly maxRecordedEvents: number;
    readonly maxCheckpoints: number;
    readonly maxHistoryEntries: number;
    readonly maxMessageHistory: number;
    readonly maxEpisodesPerAgent: number;
    readonly allowManualStop: boolean;
    readonly recoverySummary: string;
}
export interface CustomEmergenceRuleSpec {
    readonly id: string;
    readonly traitId: string;
    readonly name: string;
    readonly description: string;
    readonly enabled: boolean;
    readonly minEpisodeCount: number;
    readonly minDistinctTicks: number;
    readonly minSpanTicks: number;
    readonly activationThreshold: number;
    readonly deactivationThreshold: number;
    readonly evidenceWindowTicks: number;
    readonly cooldownTicks: number;
    readonly stepDelta: number;
    readonly maxIntensity: number;
}
export interface CustomEmergencePack {
    readonly kind: 'emergenceRegistry';
    readonly registryVersion: 1;
    readonly limits: {
        readonly maxEmergentTraitsPerRun: number;
        readonly maxActivationsPerTraitPerRun: number;
        readonly maxTotalActivationsPerRun: number;
        readonly maxTotalIntensityDeltaPerRun: number;
        readonly maxEvidenceRefsPerRule: number;
    };
    readonly traits: readonly TraitDefinition[];
    readonly rules: readonly {
        readonly id: string;
        readonly traitId: string;
        readonly name: string;
        readonly description: string;
        readonly enabled: boolean;
        readonly match: {
            readonly kinds?: readonly string[];
            readonly outcomes?: readonly string[];
            readonly anyTags?: readonly string[];
            readonly minReward?: number;
            readonly minSalience?: number;
            readonly minConfidence?: number;
            readonly requireCounterpart?: boolean;
            readonly evidenceWeight: number;
            readonly useSalienceConfidenceWeight: boolean;
        };
        readonly minEpisodeCount: number;
        readonly minDistinctTicks: number;
        readonly minSpanTicks: number;
        readonly minDistinctCounterparts: number;
        readonly activationThreshold: number;
        readonly deactivationThreshold: number;
        readonly decayPerTick: number;
        readonly evidenceWindowTicks: number;
        readonly cooldownTicks: number;
        readonly stepDelta: number;
        readonly deactivationStepDelta: number;
        readonly maxIntensity: number;
        readonly maxActivationsPerRun: number;
        readonly maxDeactivationsPerRun: number;
    }[];
}
export interface ScenarioAuthoringExtensions {
    readonly kind: 'scenarioExtensions';
    readonly extensionsVersion: typeof EXTENSIONS_VERSION;
    readonly modeId: ScenarioModeId;
    readonly unlimitedRunPolicy: string | null;
    readonly timedObjects: readonly TimedObjectSpec[];
    readonly zoneRules: readonly ZoneRuleSpec[];
    readonly teamStrategies: readonly TeamStrategySpec[];
    readonly customEmergenceRules: readonly CustomEmergenceRuleSpec[];
    readonly longDuration: LongDurationSpec;
}
export declare const DEFAULT_CUSTOM_EMERGENCE_PACK: CustomEmergencePack;
export declare function validateScenarioExtensions(raw: unknown, options?: {
    readonly knownObjectIds?: ReadonlySet<string>;
    readonly knownActionIds?: ReadonlySet<string>;
    readonly knownTeamIds?: ReadonlySet<string>;
}): CatalogResult<ScenarioAuthoringExtensions>;
export declare function createDefaultExtensionsForMode(modeId: ScenarioModeId): ScenarioAuthoringExtensions;
export declare const SCENARIO_EXTENSIONS_BY_ID: Readonly<Record<ScenarioModeId, ScenarioAuthoringExtensions>>;
