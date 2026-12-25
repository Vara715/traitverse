import type { WorldObject } from '@traitverse/schema/content';
import type { CatalogLoadError, CourseRulesetSpec, ObstacleMapDefinition } from './types';
export declare function pointInsideRect(point: {
    readonly x: number;
    readonly y: number;
}, rect: Pick<WorldObject, 'position' | 'width' | 'height'>): boolean;
export declare function validateParticipantCount(count: number, minParticipants?: number, maxParticipants?: number, path?: readonly (string | number)[]): CatalogLoadError | null;
export declare function validateObstacleMapData(raw: unknown): {
    readonly ok: true;
    readonly map: ObstacleMapDefinition;
} | {
    readonly ok: false;
    readonly errors: readonly CatalogLoadError[];
};
export declare function validateCourseRulesetData(raw: unknown, knownObjectIds?: ReadonlySet<string>, knownCharacterIds?: ReadonlySet<string>): {
    readonly ok: true;
    readonly ruleset: CourseRulesetSpec;
} | {
    readonly ok: false;
    readonly errors: readonly CatalogLoadError[];
};
