import type { CatalogLoadError } from './types';
export type PlainJsonResult = {
    readonly ok: true;
    readonly value: unknown;
} | {
    readonly ok: false;
    readonly errors: readonly CatalogLoadError[];
};
/**
 * Pure-ES2022 JSON boundary parser and safety inspector.
 * Rejects oversized UTF-8 inputs before JSON.parse, rejects getters/accessors/symbols/cycles,
 * rejects reserved prototype keys and script-bearing properties, and returns a detached clone.
 */
export declare function parsePlainJsonBoundary(input: unknown, byteLimit?: number): PlainJsonResult;
