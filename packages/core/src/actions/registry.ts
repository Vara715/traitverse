import { LIMITS } from '@traitverse/schema/shared'
import type { ActionDefinition, WorldObject } from '@traitverse/schema/content'

export type ActionKind = 'explore' | 'navigate' | 'inspect' | 'collect' | 'rest' | 'wait' | 'replan'
export interface RegisteredAction {
  readonly definition: ActionDefinition
  readonly kind: ActionKind
  readonly inferInteractionKind?: boolean
}

const handlers = {
  explore: 'move', navigate: 'move', inspect: 'interact', collect: 'interact',
  rest: 'rest', wait: 'wait', replan: 'wait',
} as const satisfies Record<ActionKind, ActionDefinition['handler']>

type ActionOptions = Partial<Omit<ActionDefinition, 'handler'>> & { targetId?: string }

/** Build V1 content for a primitive. A targeted pickup consumes its resource
 * atomically. Authors may replace the defaults with their own declarative rules. */
export function defineAction(kind: ActionKind, options: ActionOptions = {}): RegisteredAction {
  const { targetId, ...authored } = options
  const effects: ActionDefinition['effects'] = kind === 'collect' && targetId
    ? [{ op: 'setObjectActive', objectId: targetId, value: false }]
    : kind === 'rest' ? [{ op: 'changeStat', stat: 'energy', delta: 0.15 }] : []
  const precondition: ActionDefinition['precondition'] = targetId && handlers[kind] !== 'move'
    ? { op: 'atObject', objectId: targetId } : { op: 'always' }
  return { kind, definition: { id: kind, name: kind, precondition, effects,
    energyCost: 0, durationTicks: kind === 'rest' ? 12 : 1, interruptible: true, ...authored, handler: handlers[kind] } }
}

/** Preserve authored IDs, costs and predicates in decision records and replays. */
export function createActionRegistry(definitions: readonly ActionDefinition[],
  overrides: ReadonlyMap<string, ActionKind> = new Map()): readonly RegisteredAction[] {
  if (definitions.length > LIMITS.actions) throw new RangeError('Too many action definitions')
  const entries = new Map<string, RegisteredAction>()
  for (const definition of definitions) {
    const { id, handler } = definition
    const canonical = Object.hasOwn(handlers, id) ? id as ActionKind : undefined
    const kind = overrides.get(id) ?? (canonical && handlers[canonical] === handler ? canonical :
      handler === 'move' ? 'navigate' : handler === 'interact' ? 'inspect' : handler)
    if (entries.has(id) || handlers[kind] !== handler) throw new RangeError('Invalid action registration: ' + id)
    entries.set(id, { definition, kind, inferInteractionKind: handler === 'interact' && !overrides.has(id) && !canonical })
  }
  // Legacy courses use "walk" for both purposeful travel and exploration.
  // Inherit every authored constraint; a second movement ID cannot grant free travel.
  const walk = entries.get('walk')
  if (walk?.kind === 'navigate' && entries.size < LIMITS.actions && !entries.has('explore')) {
    entries.set('explore', defineAction('explore', { ...walk.definition, id: 'explore', name: 'Explore' }))
  }
  if ([...entries.values()].some(a => handlers[a.kind] === 'move') && entries.size < LIMITS.actions && !entries.has('replan')) {
    entries.set('replan', defineAction('replan'))
  }
  return [...entries.values()].sort((a, b) => a.definition.id < b.definition.id ? -1 : 1)
}

export function interactionKind(entry: RegisteredAction, target: WorldObject | null): ActionKind {
  return entry.inferInteractionKind && target?.kind === 'resource' ? 'collect' : entry.kind
}
