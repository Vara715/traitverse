import type { BuildConfigurationOptions, CatalogResult, Configuration, CourseBundle, CourseRulesetSpec, ObstacleMapDefinition, Scenario } from './types';
/** Load and validate a standalone curated map JSON asset (text or plain object). */
export declare function loadObstacleMap(input: unknown): CatalogResult<ObstacleMapDefinition>;
/** Load and validate a standalone @traitverse/schema Scenario with rich diagnostics. */
export declare function loadScenario(input: unknown): CatalogResult<Scenario>;
/** Load and validate a full @traitverse/schema Configuration with rich diagnostics. */
export declare function loadConfiguration(input: unknown): CatalogResult<Configuration>;
/** Load and validate a declarative CourseRulesetSpec against optional known object/character IDs. */
export declare function loadCourseRuleset(input: unknown, options?: {
    readonly knownObjectIds?: ReadonlySet<string>;
    readonly knownCharacterIds?: ReadonlySet<string>;
}): CatalogResult<CourseRulesetSpec>;
/**
 * Load and cross-validate a map asset, configuration asset, and optional ruleset asset together.
 * Verifies dimensions, object parity, start bounds/wall clearance, participant count (min..max),
 * and every object/character/action/trait reference.
 */
export declare function loadObstacleCourseBundle(mapInput: unknown, configurationInput: unknown, rulesetInput?: unknown): CatalogResult<CourseBundle>;
/**
 * Assemble a validated, deeply frozen obstacle course Configuration from the curated map
 * and configurable participant count (2..10, default 6), character selection, seed, and tickLimit (null = unlimited).
 */
export declare function buildObstacleCourseConfiguration(options?: BuildConfigurationOptions): CatalogResult<Configuration>;
/** Convenience loader returning the validated default 6-participant obstacle course bundle. */
export declare function createDefaultObstacleCourseBundle(): CatalogResult<CourseBundle>;
