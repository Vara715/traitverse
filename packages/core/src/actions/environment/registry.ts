import type { ActionDefinition } from '@traitverse/schema/content'
import type { ActionTemplate, EnvironmentAction } from '@traitverse/schema/environment/index'
import { LIMITS } from '@traitverse/schema/shared'
import { createActionRegistry } from '../registry'
import type { ActionKind, RegisteredAction } from '../registry'
import { projectActionToV1Definition } from './builders'

export interface EnvironmentActionRegistry {
  readonly byId: ReadonlyMap<string, EnvironmentAction>
  readonly ordered: readonly EnvironmentAction[]
  readonly templates: ReadonlyMap<string, ActionTemplate>
  readonly v1Definitions: readonly ActionDefinition[]
  readonly v1Registry: readonly RegisteredAction[]
}

function toBaseActionKind(action: EnvironmentAction): ActionKind {
  switch (action.v1Handler) {
    case 'move': return action.kind === 'explore' ? 'explore' : 'navigate'
    case 'rest': return 'rest'
    case 'wait': return action.kind === 'replan' ? 'replan' : 'wait'
    case 'interact':
      return action.kind === 'pickup' || action.kind === 'claimOpportunity' ? 'collect' : 'inspect'
  }
}

/**
 * Compile validated declarative environment actions while preserving full
 * compatibility with the existing V1 `createActionRegistry`.
 */
export function createEnvironmentActionRegistry(
  actions: readonly EnvironmentAction[],
  templates: readonly ActionTemplate[] = [],
): EnvironmentActionRegistry {
  if (actions.length > LIMITS.actions) {
    throw new RangeError(`Too many environment actions (${actions.length} > ${LIMITS.actions})`)
  }
  const byId = new Map<string, EnvironmentAction>()
  const sorted = [...actions].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  for (const action of sorted) {
    if (byId.has(action.id)) throw new RangeError(`Duplicate action ID '${action.id}'`)
    byId.set(action.id, action)
  }
  const templateMap = new Map<string, ActionTemplate>()
  for (const tpl of templates) {
    if (templateMap.has(tpl.id)) throw new RangeError(`Duplicate action template '${tpl.id}'`)
    templateMap.set(tpl.id, tpl)
  }
  const v1Definitions = sorted.map(projectActionToV1Definition)
  const overrides = new Map<string, ActionKind>()
  for (const action of sorted) {
    overrides.set(action.id, toBaseActionKind(action))
  }
  const v1Registry = createActionRegistry(v1Definitions, overrides)
  return {
    byId,
    ordered: sorted,
    templates: templateMap,
    v1Definitions,
    v1Registry,
  }
}

export function getEnvironmentAction(
  registry: EnvironmentActionRegistry,
  actionId: string,
): EnvironmentAction | null {
  return registry.byId.get(actionId) ?? null
}

export function getActionsForObject(
  registry: EnvironmentActionRegistry,
  objectId: string,
  actionIds: readonly string[],
): readonly EnvironmentAction[] {
  const result: EnvironmentAction[] = []
  const seen = new Set<string>()
  for (const id of actionIds) {
    const action = registry.byId.get(id)
    if (action && !seen.has(id)) {
      seen.add(id)
      result.push(action)
    }
  }
  for (const action of registry.ordered) {
    if (action.targetObjectId === objectId && !seen.has(action.id)) {
      seen.add(action.id)
      result.push(action)
    }
  }
  return result.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}
