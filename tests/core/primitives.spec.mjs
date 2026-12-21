import assert from 'node:assert/strict'
import { test } from 'node:test'
import { overlapsObject } from '../../packages/core/src/interactions/geometry.ts'
import { DeterministicMinHeap } from '../../packages/core/src/navigation/heap.ts'
import { RandomStream } from '../../packages/core/src/random/stream.ts'
import { evaluate } from '../../packages/core/src/world/rules.ts'
import course from '../../content/scenarios/obstacle-course.json' with { type: 'json' }

test('the course puzzle requires contact, an active puzzle and sufficient focus together', () => {
  const rule = course.actions.find(action => action.id === 'solve_center_puzzle').precondition
  const puzzle = course.scenario.objects.find(object => object.id === 'puzzle_center')
  for (const active of [false, true]) {
    const objects = new Map([[puzzle.id, { ...puzzle, active }]])
    for (const focus of [0.299, 0.3]) {
      for (const touching of [false, true]) {
        const position = touching ? puzzle.position : { x: 3, y: 3 }
        const feasible = evaluate(rule, { focus }, objects, object => overlapsObject(position, 1, object))
        assert.equal(feasible, touching && active && focus === 0.3)
      }
    }
  }
})

test('the V1 stream keeps the same uint32 sequence across save formats', () => {
  const stream = new RandomStream(0xffffffff)
  assert.deepEqual(Array.from({ length: 4 }, () => stream.next() * 2 ** 32),
    [3850105811, 813802916, 3073704848, 4054706436])
  assert.equal(stream.serialize(), 3031295955)
  for (const state of [-1, 2 ** 32, 0.5, NaN, '0']) {
    assert.throws(() => new RandomStream(state), RangeError)
  }
})

test('saving a stream after uint32 wrap reproduces every remaining draw', () => {
  for (const seed of [0, 0xffffffff]) {
    const stream = new RandomStream(seed)
    for (let i = 0; i < 7; i++) stream.next()
    const resumed = new RandomStream(JSON.parse(JSON.stringify(stream.serialize())))
    const independent = RandomStream.named(seed, 'agent:sol')
    const draws = new Set()
    for (let i = 0; i < 64; i++) {
      independent.next()
      const draw = stream.next()
      assert.equal(resumed.next(), draw)
      assert.ok(draw >= 0 && draw < 1)
      draws.add(draw)
    }
    assert.ok(draws.size > 1)
    assert.equal(resumed.serialize(), stream.serialize())
  }
})

test('agent streams resume independently when decision order changes', () => {
  const ada = RandomStream.named(course.seed, 'agent:ada')
  const sol = RandomStream.named(course.seed, 'agent:sol')
  assert.notEqual(ada.serialize(), sol.serialize())
  ada.next()
  const saved = JSON.parse(JSON.stringify([ada.serialize(), sol.serialize()]))
  const restoredAda = new RandomStream(saved[0])
  const restoredSol = new RandomStream(saved[1])
  for (let round = 0; round < 12; round++) {
    const first = ada.next()
    const second = sol.next()
    assert.equal(restoredSol.next(), second)
    assert.equal(restoredAda.next(), first)
  }
})

test('navigation expands equal-cost frontier nodes in stable ID order', () => {
  for (const ids of [[4, 3, 2, 1], [2, 4, 1, 3]]) {
    const heap = new DeterministicMinHeap(1e-9)
    for (const id of ids) heap.push({ id, f: 5, h: 2 })
    heap.push({ id: 9, f: 5, h: 1 })
    const order = []
    while (heap.size) order.push(heap.pop().id)
    assert.deepEqual(order, [9, 1, 2, 3, 4])
  }
})

test('circle contact includes an exact corner tangent and excludes a near miss', () => {
  const box = { position: { x: 8, y: 8 }, width: 1, height: 2 }
  assert.equal(overlapsObject({ x: 5, y: 4 }, 5, box), true)
  assert.equal(overlapsObject({ x: 5, y: 4 }, 4.999, box), false)
})
