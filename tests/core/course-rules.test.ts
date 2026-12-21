import { expect, it } from 'vitest'
import { BUILTIN_TRAITS, PRESET_CHARACTERS, generateSeededTraitMix, validateCharacterLineup } from '../../packages/content/src/characters/index'
import { believedTruth } from '../../packages/core/src/decision/precondition'
import { planRoute } from '../../packages/core/src/navigation/planner'
import { perceiveWorld } from '../../packages/core/src/perception/sensor'
import { move, solid } from '../../packages/core/src/physics/movement'
import type { Predicate, WorldObject } from '../../packages/schema/src/index'

it('enforces the budget per preset even when opposite errors cancel across the roster', () => {
  expect(validateCharacterLineup(PRESET_CHARACTERS, BUILTIN_TRAITS)).toHaveLength(6)
  const edited = PRESET_CHARACTERS.map((character, i) => ({
    ...character,
    traits: character.traits.map((trait, j) => ({
      ...trait, intensity: trait.intensity + (j === 0 && i < 2 ? [0.1, -0.1][i]! : 0),
    })),
  }))
  expect(() => validateCharacterLineup(edited, BUILTIN_TRAITS)).toThrow(/budget/i)
  expect(validateCharacterLineup(edited, BUILTIN_TRAITS, { mode: 'unrestricted' })).toEqual(edited)
})

const gate: WorldObject = {
  id: 'gate', kind: 'gate', active: true, position: { x: 8, y: 0 }, width: 0.05, height: 16, actionIds: [],
}
const goal: WorldObject = {
  ...gate, id: 'exit', kind: 'goal', position: { x: 12, y: 8 }, width: 1, height: 1,
}
const start = { x: 3, y: 8 }

it.each([0, 0.001, 3, 5.999, 6])('allocates the requested budget of %s within each trait cap', budget => {
  for (const seed of [0, 42, 0xffffffff]) {
    const mix = generateSeededTraitMix(BUILTIN_TRAITS, seed, { mode: 'equal', budget })
    expect(mix.map(entry => entry.traitId)).toEqual(BUILTIN_TRAITS.map(trait => trait.id))
    expect(mix.every(entry => entry.intensity >= 0 && entry.intensity <= 1)).toBe(true)
    expect(mix.reduce((sum, entry) => sum + entry.intensity, 0)).toBeCloseTo(budget, 10)
  }
})

it('requires evidence before treating a negated object condition as feasible', () => {
  const rule: Predicate = { op: 'not', child: { op: 'objectActive', objectId: gate.id, value: true } }
  const stats = { energy: 1, morale: 1, focus: 1, confidence: 1 }
  const known = new Map<string, WorldObject>()
  const check = () => believedTruth(rule, stats, known, () => false)
  expect(check()).toBeUndefined()
  known.set(gate.id, gate)
  expect(check()).toBe(false)
  known.set(gate.id, { ...gate, active: false })
  expect(check()).toBe(true)
})

it('clips a fast approach at the other agent’s radius in either direction', () => {
  const stationary = { position: { x: 8, y: 8 }, radius: 1.25 }
  for (const direction of [-1, 1]) {
    const body = { position: { x: 8 - direction * 4, y: 8 }, radius: 0.5,
      velocity: { x: direction * 240, y: 0 } }
    const target = { x: 8 + direction * 5, y: 8 }
    for (let tick = 0; tick < 3; tick++) {
      const path = move(body, target, 16, 16, [], [body, stationary])
      for (const point of path) {
        expect((stationary.position.x - point.x) * direction).toBeGreaterThanOrEqual(1.75)
      }
      expect(body.position.x).toBeCloseTo(8 - direction * 1.75, 10)
      expect(body.velocity.x).toBe(0)
    }
  }
})

it.each([true, false])('gate active=%s agrees across sensor, planner and movement', (active) => {
  const barrier = { ...gate, active }
  const world = { width: 16, height: 16, objects: [barrier, goal], agents: [] }
  const pose = { id: 'agent:ada' as const, position: start, radius: 0.5, heading: 0 }
  const seen = perceiveWorld(pose, world, 1).observations.map(o => o.subject)
  expect(seen.includes('object:exit')).toBe(!active)
  const map = { ...world, obstacles: [barrier], geometryRevision: 0 }
  const route = planRoute(start, goal.position, map, { clearance: pose.radius, cellSize: 1 })
  if (active) expect(route).toBeNull()
  else expect(route?.waypoints.at(-1)).toEqual(goal.position)

  const body = { position: { ...start }, radius: pose.radius, velocity: { x: 0, y: 0 } }
  const walls = world.objects.filter(solid)
  for (let tick = 0; tick < 100; tick++) {
    move(body, goal.position, world.width, world.height, walls, [])
    if (active) expect(body.position.x + body.radius).toBeLessThanOrEqual(gate.position.x)
  }
  expect(body.position.x).toBeCloseTo(active ? gate.position.x - body.radius : goal.position.x)
})

it('can see a goal through a narrow gap that only a smaller agent can traverse', () => {
  const walls = [
    { ...gate, id: 'upper', height: 7 },
    { ...gate, id: 'lower', position: { x: 8, y: 9 }, height: 7 },
  ]
  const world = { width: 16, height: 16, objects: [...walls, goal], agents: [] }
  const map = { ...world, obstacles: walls, geometryRevision: 0 }
  for (const radius of [0.5, 1.25]) {
    const pose = { id: 'agent:ada' as const, position: start, heading: 0, radius }
    expect(perceiveWorld(pose, world, 1).observations.map(o => o.subject)).toContain('object:exit')
    const route = planRoute(start, goal.position, map, { cellSize: 0.5, clearance: radius })
    expect(route !== null).toBe(radius < 1)
    const body = { position: { ...start }, radius, velocity: { x: 0, y: 0 } }
    for (let tick = 0; tick < 100; tick++) move(body, goal.position, 16, 16, walls, [])
    if (radius < 1) expect(body.position.x).toBeCloseTo(goal.position.x)
    else expect(body.position.x).toBeLessThan(gate.position.x)
  }
})
