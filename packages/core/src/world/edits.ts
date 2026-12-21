import { LIMITS } from '@traitverse/schema/index'
import type { Configuration, SimulationCommand, WorldObject } from '@traitverse/schema/index'
import { distanceToRect } from '../physics/movement'
import type { Circle } from '../physics/movement'
import { references } from './rules'

export function editError(command: SimulationCommand, config: Configuration, objects: ReadonlyMap<string, WorldObject>,
  agents: readonly Circle[]): string | undefined {
  if (command.type === 'stop') return
  if (command.type === 'removeObject') {
    const id = command.objectId.slice('object:'.length)
    if (!objects.has(id)) return 'Unknown object'
    if (config.scenario.objectives.some(o => references(o.completeWhen, id))) return 'Object is required by an objective'
    if (config.actions.some(a => references(a.precondition, id) ||
      a.effects.some(effect => 'objectId' in effect && effect.objectId === id))) return 'Object is referenced by an action'
    return
  }
  const o = command.object
  if (objects.has(o.id)) return 'Duplicate object ID'
  if (objects.size >= LIMITS.objects) return 'Object limit reached'
  if (o.position.x + o.width > config.scenario.width || o.position.y + o.height > config.scenario.height) {
    return 'Object extends beyond the scenario'
  }
  if (o.actionIds.some(id => !config.actions.some(a => a.id === id))) return 'Object references an unknown action'
  if (agents.some(a => distanceToRect(a.position, o) < a.radius)) return 'Object overlaps an agent'
  for (const b of objects.values()) {
    if (o.position.x < b.position.x + b.width && b.position.x < o.position.x + o.width &&
      o.position.y < b.position.y + b.height && b.position.y < o.position.y + o.height) return 'Object overlaps an existing object'
  }
}
