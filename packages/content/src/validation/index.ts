export {
  error,
  warning,
  fromCatalogError,
  finishValidation,
  formatValidationIssues,
  mergeValidationResults,
} from './types'
export type {
  ValidationErrorCode,
  ValidationIssue,
  ValidationOptions,
  ValidationOrigin,
  ValidationResult,
  ValidationSeverity,
} from './types'
export {
  computeParticipantRadius,
  distanceToRect,
  isFinitePoint,
  isPositiveFinite,
  pointDistance,
  pointHasClearance,
  pointInsideRect,
  rectInsideBounds,
  rectsOverlapStrict,
  segmentIntersectsRect,
} from './geometry'
export type { Point, Rect } from './geometry'
export {
  buildFreeGrid,
  chooseGridStep,
  computeReachability,
  isCellReachableAt,
  isPointReachable,
  isRectReachable,
} from './grid'
export type { FreeGrid, ReachGrid } from './grid'
export {
  analyzePrerequisites,
  collectPredicateObjectIds,
  evaluatePredicateAbstract,
  findBlockingGates,
  findPrerequisiteCycles,
  predicateContradiction,
  predicateReferencesValue,
  visitRawPredicate,
} from './prerequisites'
export type {
  AbstractAction,
  AbstractObject,
  PredicateTruth,
  UnlockAnalysis,
} from './prerequisites'
export {
  clearPotentialResidue,
  explainBlockers,
  isPlayable,
  summarizeIssuesForPredicate,
  validateConfigurationData,
  validateObjectInsideScenario,
  validateScenario,
  validateScenarioInput,
} from './scenario'
export {
  validateMapDefinition,
  validateMapDefinitionData,
} from './map'
