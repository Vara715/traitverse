import { parseConfiguration } from '@traitverse/schema/content'
import type { Configuration, TraitDefinition } from '@traitverse/schema/content'
import type { EnvironmentScenario } from '@traitverse/schema/environment/index'
import { projectActionToV1Definition } from '../actions/environment/builders'
import { createObjectRecord, toV1WorldObject } from '../objects/registry'

export {
  auditEnvironmentInvariants,
  createEnvironmentRuntime,
  executeEnvironmentAction,
  getEnvironmentObject,
  restoreEnvironmentState,
  serializeEnvironmentState,
  stepEnvironmentTick,
} from './runtime'
export type { ExecuteEnvironmentActionOptions } from './runtime'
export { perceiveEnvironment } from './perception'
export type { PerceiveEnvironmentOptions } from './perception'
export { categorizeEnvironmentAction, evaluateEnvironmentCandidates } from './selection'
export type { SelectEnvironmentOptions } from './selection'
export { planEnvironmentDecision } from './planner'
export type { PlanEnvironmentOptions } from './planner'
export type {
  AssistanceRequest,
  CandidateCategory,
  CandidateRejectionReason,
  EnvironmentAction,
  EnvironmentAgent,
  EnvironmentCandidate,
  EnvironmentCandidateFactors,
  EnvironmentEvent,
  EnvironmentExecutionResult,
  EnvironmentInvariantAudit,
  EnvironmentPerceptionFact,
  EnvironmentPerceptionFrame,
  EnvironmentPlannedStep,
  EnvironmentPlanResult,
  EnvironmentRuntimeState,
  EnvironmentSelectionResult,
  ExecutionOutcomeKind,
  MovingObstaclePose,
  SerializedEnvironmentState,
} from './types'

const DEFAULT_TRAIT_CATALOG: readonly TraitDefinition[] = [
  { id: 'ego', name: 'Ego', description: 'Bold competitive drive', color: '#d55e00', modifiers: [{ dimension: 'competitiveness', value: 0.5 }] },
  { id: 'discipline', name: 'Discipline', description: 'Structured planning focus', color: '#0072b2', modifiers: [{ dimension: 'planning', value: 0.6 }] },
  { id: 'talent', name: 'Talent', description: 'Rapid pattern solving', color: '#cc79a7', modifiers: [{ dimension: 'learningRate', value: 0.55 }] },
  { id: 'hard_work', name: 'Hard Work', description: 'Persistent effort', color: '#009e73', modifiers: [{ dimension: 'persistence', value: 0.6 }] },
  { id: 'obsession', name: 'Obsession', description: 'Focused exploration', color: '#6241ae', modifiers: [{ dimension: 'curiosity', value: 0.5 }] },
  { id: 'motivation', name: 'Motivation', description: 'Cooperative endurance', color: '#e69f00', modifiers: [{ dimension: 'cooperation', value: 0.45 }] },
]

/**
 * Project a validated V3 EnvironmentScenario onto a real V1 `Configuration`
 * parsed by `parseConfiguration` so it can also run directly in `createSimulation`.
 */
export function projectScenarioToV1Configuration(
  scenario: EnvironmentScenario,
  traits: readonly TraitDefinition[] = DEFAULT_TRAIT_CATALOG,
): Configuration {
  const validActionIds = new Set(scenario.actions.map(a => a.id))
  const projectedObjects = scenario.objects.map(obj => {
    const v1 = toV1WorldObject(createObjectRecord(obj, 0))
    return { ...v1, actionIds: v1.actionIds.filter(id => validActionIds.has(id)) }
  })
  const validObjectIds = new Set(projectedObjects.map(o => o.id))
  // Include dynamic construction result blueprints as inactive placeholders so
  // V1 objectives referencing built structures parse cleanly.
  for (const obj of scenario.objects) {
    if (obj.mechanic?.kind === 'constructionSite' && obj.mechanic.resultObject) {
      const bp = obj.mechanic.resultObject
      if (!validObjectIds.has(bp.id)) {
        projectedObjects.push({
          id: bp.id,
          kind: bp.kind === 'bridge' ? 'checkpoint' : bp.kind === 'shelter' ? 'rest' : 'puzzle',
          position: { x: bp.position.x, y: bp.position.y },
          width: bp.width,
          height: bp.height,
          active: false,
          actionIds: bp.actionIds.filter(id => validActionIds.has(id)),
        })
        validObjectIds.add(bp.id)
      }
    }
  }
  const projectedActions = scenario.actions
    .map(projectActionToV1Definition)
    .map(a => ({
      ...a,
      effects: a.effects.filter(e => e.op !== 'setObjectActive' || validObjectIds.has(e.objectId)),
    }))
  return parseConfiguration({
    kind: 'configuration',
    configVersion: 1,
    seed: scenario.seed,
    scenario: {
      id: scenario.id,
      name: scenario.name,
      width: scenario.width,
      height: scenario.height,
      tickLimit: scenario.tickLimit,
      objects: projectedObjects,
      starts: scenario.starts.map(s => ({
        templateId: s.templateId,
        position: { x: s.position.x, y: s.position.y },
      })),
      objectives: scenario.objectives.map(o => ({
        id: o.id,
        name: o.name,
        completeWhen: o.completeWhen,
      })),
    },
    characters: scenario.starts.map(s => ({
      id: s.templateId,
      name: s.name,
      color: s.color,
      traits: s.traits.map(t => ({ traitId: t.traitId, intensity: t.intensity })),
    })),
    traits: [...traits],
    actions: projectedActions,
  })
}

/** Preserve the complete mechanics and their versioned replay input alongside the renderer projection. */
export function createEnvironmentConfiguration(
  scenario: EnvironmentScenario,
  options: { readonly social?: boolean; readonly traits?: readonly TraitDefinition[] } = {},
): Configuration {
  return parseConfiguration({
    ...projectScenarioToV1Configuration(scenario, options.traits),
    environment: scenario,
    runtime: { version: 1, v3: {
      version: 1,
      experiments: { worldActions: true, socialKnowledge: options.social ?? true, learning: true, explanations: true },
      learning: { rate: 0.2, retention: 0.98 },
    } },
  })
}
