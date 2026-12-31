import { deepFreeze, parseBoundary } from '@traitverse/schema/boundary'
import type { Immutable } from '@traitverse/schema/boundary'
import { visitPredicate } from '@traitverse/schema/rules'
import { LIMITS } from '@traitverse/schema/shared'
import { scanForUnsafeContent } from './security'
import type { SecurityIssue } from './security'
import {
  ActionTemplateSchema,
  EnvironmentActionSchema,
  EnvironmentObjectSchema,
  EnvironmentScenarioSchema,
  ObjectTemplateSchema,
} from './types'
import type {
  ActionTemplate,
  EnvironmentEffect,
  EnvironmentObject,
  EnvironmentScenario,
  ObjectTemplate,
} from './types'

export * from './security'
export * from './types'

export interface EnvironmentValidationIssue {
  readonly path: readonly (string | number)[]
  readonly message: string
}

export type EnvironmentValidationResult<T> =
  | { readonly ok: true; readonly value: Immutable<T> }
  | { readonly ok: false; readonly issues: readonly EnvironmentValidationIssue[] }

function hasCycle(graph: ReadonlyMap<string, readonly string[]>): string | null {
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const dfs = (node: string): string | null => {
    if (visiting.has(node)) return node
    if (visited.has(node)) return null
    visiting.add(node)
    for (const next of graph.get(node) ?? []) {
      const cycle = dfs(next)
      if (cycle !== null) return cycle
    }
    visiting.delete(node)
    visited.add(node)
    return null
  }
  for (const node of graph.keys()) {
    const cycle = dfs(node)
    if (cycle !== null) return cycle
  }
  return null
}

function insideWorld(
  rect: { readonly position: { readonly x: number; readonly y: number }; readonly width: number; readonly height: number },
  width: number,
  height: number,
): boolean {
  return (
    rect.position.x >= 0 &&
    rect.position.y >= 0 &&
    rect.position.x + rect.width <= width &&
    rect.position.y + rect.height <= height
  )
}

function rectsOverlap(
  a: { readonly position: { readonly x: number; readonly y: number }; readonly width: number; readonly height: number },
  b: { readonly position: { readonly x: number; readonly y: number }; readonly width: number; readonly height: number },
): boolean {
  return (
    a.position.x < b.position.x + b.width &&
    b.position.x < a.position.x + a.width &&
    a.position.y < b.position.y + b.height &&
    b.position.y < a.position.y + a.height
  )
}

function collectEffectIssues(
  effects: readonly EnvironmentEffect[],
  path: readonly (string | number)[],
  objectIds: ReadonlySet<string>,
  itemIds: ReadonlySet<string>,
  actionIds: ReadonlySet<string>,
  clueIds: ReadonlySet<string>,
  puzzleStepsByObject: ReadonlyMap<string, ReadonlySet<string>>,
  width: number,
  height: number,
  issues: EnvironmentValidationIssue[],
): void {
  effects.forEach((effect, i) => {
    const ep = [...path, i]
    switch (effect.op) {
      case 'setObjectActive':
      case 'openPassage':
      case 'closePassage':
      case 'claimOpportunity':
      case 'removeDynamicObject':
        if (!objectIds.has(effect.objectId)) {
          issues.push({ path: [...ep, 'objectId'], message: `Unknown object '${effect.objectId}'` })
        }
        break
      case 'resetPuzzle':
        if (!objectIds.has(effect.puzzleObjectId)) {
          issues.push({ path: [...ep, 'puzzleObjectId'], message: `Unknown puzzle object '${effect.puzzleObjectId}'` })
        }
        break
      case 'completeConstructionStage':
        if (!objectIds.has(effect.siteObjectId)) {
          issues.push({ path: [...ep, 'siteObjectId'], message: `Unknown construction site '${effect.siteObjectId}'` })
        }
        break
      case 'giveItem':
      case 'consumeItem':
        if (!itemIds.has(effect.itemId)) {
          issues.push({ path: [...ep, 'itemId'], message: `Unknown item '${effect.itemId}'` })
        }
        break
      case 'advancePuzzleStep': {
        const steps = puzzleStepsByObject.get(effect.puzzleObjectId)
        if (!steps) {
          issues.push({ path: [...ep, 'puzzleObjectId'], message: `Unknown puzzle object '${effect.puzzleObjectId}'` })
        } else if (!steps.has(effect.stepId)) {
          issues.push({ path: [...ep, 'stepId'], message: `Unknown puzzle step '${effect.stepId}' on '${effect.puzzleObjectId}'` })
        }
        break
      }
      case 'spawnDynamicObject':
        if (!insideWorld(effect.blueprint, width, height)) {
          issues.push({ path: [...ep, 'blueprint'], message: `Blueprint '${effect.blueprint.id}' extends outside world bounds` })
        }
        for (const aid of effect.blueprint.actionIds) {
          if (!actionIds.has(aid)) {
            issues.push({ path: [...ep, 'blueprint', 'actionIds'], message: `Unknown action '${aid}'` })
          }
        }
        break
      case 'setCooldown':
        if (!actionIds.has(effect.actionId)) {
          issues.push({ path: [...ep, 'actionId'], message: `Unknown action '${effect.actionId}'` })
        }
        break
      case 'revealClue':
        if (effect.revealsObjectId !== null && !objectIds.has(effect.revealsObjectId)) {
          issues.push({ path: [...ep, 'revealsObjectId'], message: `Unknown object '${effect.revealsObjectId}'` })
        }
        // Clue IDs may be introduced dynamically by revealClue effects; format is already validated by schema.
        void clueIds
        break
      case 'changeStat':
      case 'damageTool':
      case 'repairTool':
        break
    }
  })
}

function collectCrossReferenceIssues(scenario: EnvironmentScenario): EnvironmentValidationIssue[] {
  const issues: EnvironmentValidationIssue[] = []
  const itemIds = new Set(scenario.items.map(i => i.id))
  const itemMap = new Map(scenario.items.map(i => [i.id, i]))
  const objectIds = new Set(scenario.objects.map(o => o.id))
  const objectMap = new Map(scenario.objects.map(o => [o.id, o]))
  const actionIds = new Set(scenario.actions.map(a => a.id))
  const clueIds = new Set<string>()
  const puzzleStepsByObject = new Map<string, Set<string>>()

  // Also allow object IDs spawned dynamically by effects / construction results in downstream object references.
  const spawnableObjectIds = new Set(objectIds)
  for (const obj of scenario.objects) {
    if (obj.mechanic?.kind === 'clue') clueIds.add(obj.mechanic.clueId)
    if (obj.mechanic?.kind === 'puzzle') {
      puzzleStepsByObject.set(obj.id, new Set(obj.mechanic.steps.map(s => s.id)))
    }
    if (obj.mechanic?.kind === 'constructionSite' && obj.mechanic.resultObject) {
      spawnableObjectIds.add(obj.mechanic.resultObject.id)
    }
  }
  for (const action of scenario.actions) {
    for (const eff of [
      ...action.expectedEffects,
      ...action.consequences.onSuccess,
      ...action.consequences.onPartial,
      ...action.consequences.onFailure,
      ...action.consequences.onExpire,
    ]) {
      if (eff.op === 'spawnDynamicObject') spawnableObjectIds.add(eff.blueprint.id)
      if (eff.op === 'revealClue') clueIds.add(eff.clueId)
    }
  }

  // Geometry, bounds, action bindings, and mechanic-specific invariants.
  const supportGraph = new Map<string, string[]>()
  let initialDynamicCount = 0
  scenario.objects.forEach((obj, i) => {
    const base = ['objects', i] as const
    if (obj.dynamic) initialDynamicCount += 1
    if (!insideWorld(obj, scenario.width, scenario.height)) {
      issues.push({ path: [...base, 'position'], message: `Object '${obj.id}' extends beyond world bounds ${scenario.width}x${scenario.height}` })
    }
    obj.actionIds.forEach((aid, j) => {
      if (!actionIds.has(aid)) {
        issues.push({ path: [...base, 'actionIds', j], message: `Object '${obj.id}' references unknown action '${aid}'` })
      }
    })

    const m = obj.mechanic
    if (!m) return
    switch (m.kind) {
      case 'barrier':
        m.solutions.forEach((sol, j) => {
          if (!actionIds.has(sol.actionId)) {
            issues.push({ path: [...base, 'mechanic', 'solutions', j, 'actionId'], message: `Unknown barrier solution action '${sol.actionId}'` })
          }
          sol.routeHintObjectIds.forEach((hid, k) => {
            if (!spawnableObjectIds.has(hid)) {
              issues.push({ path: [...base, 'mechanic', 'solutions', j, 'routeHintObjectIds', k], message: `Unknown route hint object '${hid}'` })
            }
          })
        })
        break
      case 'pickup': {
        const def = itemMap.get(m.itemId)
        if (!def) {
          issues.push({ path: [...base, 'mechanic', 'itemId'], message: `Unknown pickup item '${m.itemId}'` })
        } else {
          if (m.quantity > def.maxStack) {
            issues.push({ path: [...base, 'mechanic', 'quantity'], message: `Pickup quantity ${m.quantity} exceeds maxStack ${def.maxStack}` })
          }
          if (m.durability !== null && m.durability > def.maxDurability) {
            issues.push({ path: [...base, 'mechanic', 'durability'], message: `Pickup durability ${m.durability} exceeds maxDurability ${def.maxDurability}` })
          }
        }
        break
      }
      case 'container':
        m.contents.forEach((entry, j) => {
          if (!itemIds.has(entry.itemId)) {
            issues.push({ path: [...base, 'mechanic', 'contents', j, 'itemId'], message: `Unknown container item '${entry.itemId}'` })
          }
        })
        if (m.unlockActionId !== null && !actionIds.has(m.unlockActionId)) {
          issues.push({ path: [...base, 'mechanic', 'unlockActionId'], message: `Unknown unlockActionId '${m.unlockActionId}'` })
        }
        break
      case 'exchange':
        m.offers.forEach((offer, j) => {
          if (!actionIds.has(offer.actionId)) {
            issues.push({ path: [...base, 'mechanic', 'offers', j, 'actionId'], message: `Unknown exchange action '${offer.actionId}'` })
          }
          offer.giveItems.forEach((item, k) => {
            if (!itemIds.has(item.itemId)) {
              issues.push({ path: [...base, 'mechanic', 'offers', j, 'giveItems', k, 'itemId'], message: `Unknown give item '${item.itemId}'` })
            }
          })
          offer.receiveItems.forEach((item, k) => {
            if (!itemIds.has(item.itemId)) {
              issues.push({ path: [...base, 'mechanic', 'offers', j, 'receiveItems', k, 'itemId'], message: `Unknown receive item '${item.itemId}'` })
            }
          })
          collectEffectIssues(
            offer.receiveEffects,
            [...base, 'mechanic', 'offers', j, 'receiveEffects'],
            spawnableObjectIds,
            itemIds,
            actionIds,
            clueIds,
            puzzleStepsByObject,
            scenario.width,
            scenario.height,
            issues,
          )
        })
        break
      case 'temporaryPassage':
        m.safeExitPoints.forEach((pt, j) => {
          if (pt.x > scenario.width || pt.y > scenario.height) {
            issues.push({ path: [...base, 'mechanic', 'safeExitPoints', j], message: `Safe exit point outside world bounds` })
          }
        })
        break
      case 'movingObstacle':
        m.waypoints.forEach((wp, j) => {
          if (wp.x < 0 || wp.y < 0 || wp.x + obj.width > scenario.width || wp.y + obj.height > scenario.height) {
            issues.push({ path: [...base, 'mechanic', 'waypoints', j], message: `Moving obstacle waypoint ${j} places obstacle outside bounds` })
          }
        })
        break
      case 'puzzle': {
        const stepIds = new Set(m.steps.map(s => s.id))
        const dag = new Map<string, string[]>()
        m.steps.forEach((step, j) => {
          if (!actionIds.has(step.actionId)) {
            issues.push({ path: [...base, 'mechanic', 'steps', j, 'actionId'], message: `Unknown puzzle step action '${step.actionId}'` })
          }
          step.requiredStepIds.forEach((req, k) => {
            if (!stepIds.has(req)) {
              issues.push({ path: [...base, 'mechanic', 'steps', j, 'requiredStepIds', k], message: `Unknown prerequisite step '${req}'` })
            }
          })
          step.requiredItems.forEach((item, k) => {
            if (!itemIds.has(item.itemId)) {
              issues.push({ path: [...base, 'mechanic', 'steps', j, 'requiredItems', k, 'itemId'], message: `Unknown puzzle item '${item.itemId}'` })
            }
          })
          dag.set(step.id, [...step.requiredStepIds])
        })
        const cycle = hasCycle(dag)
        if (cycle !== null) {
          issues.push({ path: [...base, 'mechanic', 'steps'], message: `Circular puzzle step dependency involving '${cycle}'` })
        }
        collectEffectIssues(
          m.completionEffects,
          [...base, 'mechanic', 'completionEffects'],
          spawnableObjectIds,
          itemIds,
          actionIds,
          clueIds,
          puzzleStepsByObject,
          scenario.width,
          scenario.height,
          issues,
        )
        break
      }
      case 'coopSwitch':
        m.plateIds.forEach((pid, j) => {
          if (!objectIds.has(pid)) {
            issues.push({ path: [...base, 'mechanic', 'plateIds', j], message: `Unknown cooperative switch plate '${pid}'` })
          }
        })
        collectEffectIssues(
          m.activationEffects,
          [...base, 'mechanic', 'activationEffects'],
          spawnableObjectIds,
          itemIds,
          actionIds,
          clueIds,
          puzzleStepsByObject,
          scenario.width,
          scenario.height,
          issues,
        )
        break
      case 'timedOpportunity':
        m.rewards.forEach((r, j) => {
          if (!itemIds.has(r.itemId)) {
            issues.push({ path: [...base, 'mechanic', 'rewards', j, 'itemId'], message: `Unknown reward item '${r.itemId}'` })
          }
        })
        collectEffectIssues(
          m.rewardEffects,
          [...base, 'mechanic', 'rewardEffects'],
          spawnableObjectIds,
          itemIds,
          actionIds,
          clueIds,
          puzzleStepsByObject,
          scenario.width,
          scenario.height,
          issues,
        )
        collectEffectIssues(
          m.missedConsequences,
          [...base, 'mechanic', 'missedConsequences'],
          spawnableObjectIds,
          itemIds,
          actionIds,
          clueIds,
          puzzleStepsByObject,
          scenario.width,
          scenario.height,
          issues,
        )
        break
      case 'constructionSite': {
        const deps: string[] = [...m.requiredSupportIds]
        m.requiredSupportIds.forEach((sid, j) => {
          if (!spawnableObjectIds.has(sid)) {
            issues.push({ path: [...base, 'mechanic', 'requiredSupportIds', j], message: `Unknown construction support '${sid}'` })
          }
        })
        m.stages.forEach((stage, j) => {
          if (!actionIds.has(stage.actionId)) {
            issues.push({ path: [...base, 'mechanic', 'stages', j, 'actionId'], message: `Unknown construction stage action '${stage.actionId}'` })
          }
          stage.requiredItems.forEach((item, k) => {
            if (!itemIds.has(item.itemId)) {
              issues.push({ path: [...base, 'mechanic', 'stages', j, 'requiredItems', k, 'itemId'], message: `Unknown construction item '${item.itemId}'` })
            }
          })
          stage.requiredSupportIds.forEach((sid, k) => {
            deps.push(sid)
            if (!spawnableObjectIds.has(sid)) {
              issues.push({ path: [...base, 'mechanic', 'stages', j, 'requiredSupportIds', k], message: `Unknown stage support '${sid}'` })
            }
          })
        })
        m.dismantleRefundItems.forEach((item, j) => {
          if (!itemIds.has(item.itemId)) {
            issues.push({ path: [...base, 'mechanic', 'dismantleRefundItems', j, 'itemId'], message: `Unknown refund item '${item.itemId}'` })
          }
        })
        if (m.resultObject) {
          if (!insideWorld(m.resultObject, scenario.width, scenario.height)) {
            issues.push({ path: [...base, 'mechanic', 'resultObject'], message: `Construction result '${m.resultObject.id}' extends outside world bounds` })
          }
          for (const aid of m.resultObject.actionIds) {
            if (!actionIds.has(aid)) {
              issues.push({ path: [...base, 'mechanic', 'resultObject', 'actionIds'], message: `Unknown action '${aid}'` })
            }
          }
        }
        supportGraph.set(obj.id, deps)
        break
      }
      case 'clue':
        m.revealsObjectIds.forEach((rid, j) => {
          if (!spawnableObjectIds.has(rid)) {
            issues.push({ path: [...base, 'mechanic', 'revealsObjectIds', j], message: `Unknown revealed object '${rid}'` })
          }
        })
        break
      case 'rest':
        break
    }
  })

  if (initialDynamicCount > scenario.retentionLimits.maxDynamicObjects) {
    issues.push({
      path: ['retentionLimits', 'maxDynamicObjects'],
      message: `Initial dynamic objects (${initialDynamicCount}) exceed maxDynamicObjects (${scenario.retentionLimits.maxDynamicObjects})`,
    })
  }

  const supportCycle = hasCycle(supportGraph)
  if (supportCycle !== null) {
    issues.push({ path: ['objects'], message: `Circular construction support dependency involving '${supportCycle}'` })
  }

  // Static solid overlaps are rejected (moving obstacles / passages only checked at initial pose).
  const solids = scenario.objects.filter(o => o.active && o.solid && o.mechanic?.kind !== 'movingObstacle')
  for (let i = 0; i < solids.length; i += 1) {
    for (let j = i + 1; j < solids.length; j += 1) {
      const a = solids[i]!
      const b = solids[j]!
      if (rectsOverlap(a, b)) {
        issues.push({ path: ['objects'], message: `Solid objects '${a.id}' and '${b.id}' overlap` })
      }
    }
  }

  // Action cross-references.
  scenario.actions.forEach((action, i) => {
    const base = ['actions', i] as const
    if (action.targetObjectId !== null && !spawnableObjectIds.has(action.targetObjectId)) {
      issues.push({ path: [...base, 'targetObjectId'], message: `Unknown targetObjectId '${action.targetObjectId}'` })
    }
    action.cost.consumeItems.forEach((item, j) => {
      if (!itemIds.has(item.itemId)) {
        issues.push({ path: [...base, 'cost', 'consumeItems', j, 'itemId'], message: `Unknown consumed item '${item.itemId}'` })
      }
    })
    action.prerequisites.requiredItems.forEach((item, j) => {
      if (!itemIds.has(item.itemId)) {
        issues.push({ path: [...base, 'prerequisites', 'requiredItems', j, 'itemId'], message: `Unknown required item '${item.itemId}'` })
      }
    })
    action.prerequisites.requiredSupports.forEach((sid, j) => {
      if (!spawnableObjectIds.has(sid)) {
        issues.push({ path: [...base, 'prerequisites', 'requiredSupports', j], message: `Unknown support '${sid}'` })
      }
    })
    action.prerequisites.requiredPuzzleSteps.forEach((ps, j) => {
      const steps = puzzleStepsByObject.get(ps.puzzleObjectId)
      if (!steps) {
        issues.push({ path: [...base, 'prerequisites', 'requiredPuzzleSteps', j, 'puzzleObjectId'], message: `Unknown puzzle '${ps.puzzleObjectId}'` })
      } else if (!steps.has(ps.stepId)) {
        issues.push({ path: [...base, 'prerequisites', 'requiredPuzzleSteps', j, 'stepId'], message: `Unknown puzzle step '${ps.stepId}'` })
      }
    })
    visitPredicate(action.prerequisites.predicate, (node, rel) => {
      if ('objectId' in node && !spawnableObjectIds.has(node.objectId)) {
        issues.push({ path: [...base, 'prerequisites', 'predicate', ...rel, 'objectId'], message: `Unknown object '${node.objectId}'` })
      }
    })
    const outcomeLists: readonly (readonly [string, readonly EnvironmentEffect[]])[] = [
      ['expectedEffects', action.expectedEffects],
      ['onSuccess', action.consequences.onSuccess],
      ['onPartial', action.consequences.onPartial],
      ['onFailure', action.consequences.onFailure],
      ['onExpire', action.consequences.onExpire],
    ]
    for (const [label, list] of outcomeLists) {
      collectEffectIssues(
        list,
        label === 'expectedEffects' ? [...base, label] : [...base, 'consequences', label],
        spawnableObjectIds,
        itemIds,
        actionIds,
        clueIds,
        puzzleStepsByObject,
        scenario.width,
        scenario.height,
        issues,
      )
    }
  })

  // Starts bounds, clearance, and initial inventory checks.
  const radius = Math.min(2, scenario.width / 40, scenario.height / 40)
  scenario.starts.forEach((start, i) => {
    const base = ['starts', i] as const
    if (start.position.x < radius || start.position.y < radius ||
        start.position.x > scenario.width - radius || start.position.y > scenario.height - radius) {
      issues.push({ path: [...base, 'position'], message: `Start for '${start.templateId}' lacks boundary clearance` })
    }
    let totalSlots = 0
    let totalWeight = 0
    start.initialItems.forEach((entry, j) => {
      const def = itemMap.get(entry.itemId)
      if (!def) {
        issues.push({ path: [...base, 'initialItems', j, 'itemId'], message: `Unknown initial item '${entry.itemId}'` })
        return
      }
      totalSlots += def.stackable ? Math.ceil(entry.quantity / def.maxStack) : entry.quantity
      totalWeight += def.weight * entry.quantity
    })
    if (totalSlots > scenario.inventoryLimits.maxSlots) {
      issues.push({ path: [...base, 'initialItems'], message: `Initial items exceed maxSlots (${scenario.inventoryLimits.maxSlots})` })
    }
    if (totalWeight > scenario.inventoryLimits.maxWeight + 1e-9) {
      issues.push({ path: [...base, 'initialItems'], message: `Initial items exceed maxWeight (${scenario.inventoryLimits.maxWeight})` })
    }
    for (const solidObj of solids) {
      const nx = Math.max(solidObj.position.x, Math.min(start.position.x, solidObj.position.x + solidObj.width))
      const ny = Math.max(solidObj.position.y, Math.min(start.position.y, solidObj.position.y + solidObj.height))
      if (Math.hypot(start.position.x - nx, start.position.y - ny) < radius) {
        issues.push({ path: [...base, 'position'], message: `Start for '${start.templateId}' overlaps solid object '${solidObj.id}'` })
      }
    }
  })

  // Objectives and solutionPaths references.
  scenario.objectives.forEach((objective, i) => {
    const base = ['objectives', i] as const
    visitPredicate(objective.completeWhen, (node, rel) => {
      if ('objectId' in node && !spawnableObjectIds.has(node.objectId)) {
        issues.push({ path: [...base, 'completeWhen', ...rel, 'objectId'], message: `Unknown object '${node.objectId}'` })
      }
    })
    objective.requiredItems.forEach((item, j) => {
      if (!itemIds.has(item.itemId)) {
        issues.push({ path: [...base, 'requiredItems', j, 'itemId'], message: `Unknown item '${item.itemId}'` })
      }
    })
  })

  scenario.solutionPaths.forEach((sp, i) => {
    const base = ['solutionPaths', i] as const
    const barrier = objectMap.get(sp.barrierObjectId)
    if (!barrier) {
      issues.push({ path: [...base, 'barrierObjectId'], message: `Unknown barrier '${sp.barrierObjectId}'` })
    }
    sp.actionSequence.forEach((aid, j) => {
      if (!actionIds.has(aid)) {
        issues.push({ path: [...base, 'actionSequence', j], message: `Unknown action '${aid}' in solutionPath '${sp.id}'` })
      }
    })
  })

  return issues
}

function parseJsonString(input: string, maxBytes: number): { ok: true; value: unknown } | { ok: false; issue: EnvironmentValidationIssue } {
  if (input.length > maxBytes) {
    return { ok: false, issue: { path: [], message: `Input exceeds ${maxBytes} byte limit` } }
  }
  try {
    return { ok: true, value: JSON.parse(input) as unknown }
  } catch (error) {
    return { ok: false, issue: { path: [], message: `Invalid JSON: ${error instanceof Error ? error.message : 'syntax error'}` } }
  }
}

export function validateEnvironmentScenario(input: unknown): EnvironmentValidationResult<EnvironmentScenario> {
  let raw = input
  if (typeof raw === 'string') {
    const decoded = parseJsonString(raw, LIMITS.configBytes)
    if (!decoded.ok) return { ok: false, issues: [decoded.issue] }
    raw = decoded.value
  }
  const securityIssues: readonly SecurityIssue[] = scanForUnsafeContent(raw, LIMITS.configBytes)
  if (securityIssues.length > 0) {
    return { ok: false, issues: securityIssues }
  }
  let parsed: EnvironmentScenario
  try {
    parsed = parseBoundary(EnvironmentScenarioSchema, raw, LIMITS.configBytes)
  } catch (error) {
    if (error && typeof error === 'object' && 'issues' in error && Array.isArray((error as { issues: unknown }).issues)) {
      const zodIssues = (error as { issues: readonly { path: readonly (string | number)[]; message: string }[] }).issues
      return { ok: false, issues: zodIssues.map(i => ({ path: i.path, message: i.message })) }
    }
    return { ok: false, issues: [{ path: [], message: error instanceof Error ? error.message : 'Validation failed' }] }
  }
  const refIssues = collectCrossReferenceIssues(parsed)
  if (refIssues.length > 0) return { ok: false, issues: refIssues }
  return { ok: true, value: deepFreeze(parsed) }
}

export function parseEnvironmentScenario(input: unknown): Immutable<EnvironmentScenario> {
  const result = validateEnvironmentScenario(input)
  if (!result.ok) {
    const first = result.issues[0]
    const pathLabel = first && first.path.length > 0 ? first.path.join('.') + ': ' : ''
    throw new Error(`Invalid environment scenario: ${pathLabel}${first?.message ?? 'unknown error'}`)
  }
  return result.value
}

export function parseObjectTemplate(input: unknown): Immutable<ObjectTemplate> {
  const sec = scanForUnsafeContent(input, 32 * 1024)
  if (sec.length > 0) throw new Error(`Rejected unsafe object template: ${sec[0]?.message ?? 'unsafe'}`)
  return deepFreeze(parseBoundary(ObjectTemplateSchema, input, 32 * 1024))
}

export function parseActionTemplate(input: unknown): Immutable<ActionTemplate> {
  const sec = scanForUnsafeContent(input, 32 * 1024)
  if (sec.length > 0) throw new Error(`Rejected unsafe action template: ${sec[0]?.message ?? 'unsafe'}`)
  return deepFreeze(parseBoundary(ActionTemplateSchema, input, 32 * 1024))
}

export function instantiateObjectFromTemplate(
  template: Immutable<ObjectTemplate>,
  overrides: {
    readonly id: string
    readonly position: { readonly x: number; readonly y: number }
    readonly active?: boolean
    readonly dynamic?: boolean
    readonly permanent?: boolean
    readonly actionIds?: readonly string[]
    readonly expiresAtTick?: number | null
  },
): Immutable<EnvironmentObject> {
  const candidate = {
    id: overrides.id,
    name: template.name,
    kind: template.kind,
    v1Kind: template.v1Kind,
    position: { x: overrides.position.x, y: overrides.position.y },
    width: template.width,
    height: template.height,
    active: overrides.active ?? true,
    solid: template.solid,
    occludes: template.occludes,
    dynamic: overrides.dynamic ?? false,
    permanent: overrides.permanent ?? !(overrides.dynamic ?? false),
    actionIds: [...(overrides.actionIds ?? [])],
    tags: [...template.tags],
    mechanic: template.mechanic,
    expiresAtTick: overrides.expiresAtTick ?? null,
  }
  const sec = scanForUnsafeContent(candidate, 32 * 1024)
  if (sec.length > 0) throw new Error(`Rejected unsafe object instance: ${sec[0]?.message ?? 'unsafe'}`)
  return deepFreeze(parseBoundary(EnvironmentObjectSchema, candidate, 32 * 1024))
}

export function validateEnvironmentAction(input: unknown): EnvironmentValidationResult<ReturnType<typeof EnvironmentActionSchema.parse>> {
  const sec = scanForUnsafeContent(input, 32 * 1024)
  if (sec.length > 0) return { ok: false, issues: sec }
  const parsed = EnvironmentActionSchema.safeParse(input)
  if (!parsed.success) {
    return { ok: false, issues: parsed.error.issues.map(i => ({ path: i.path, message: i.message })) }
  }
  return { ok: true, value: deepFreeze(parsed.data) }
}
