import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const hooks = registerHooks({
  resolve(specifier, context, next) {
    return next(specifier.startsWith('.') && !specifier.endsWith('.ts') ? specifier + '.ts' : specifier, context)
  },
})
const { CaptureCompositor } = await import('./compositor.ts')
hooks.deregister()

function render(viewMode, selectedAgentId) {
  const text = []
  const trails = []
  const ctx = new Proxy({
    fillText: label => text.push(label),
    measureText: label => ({ width: label.length * 7 }),
  }, { get: (obj, key) => obj[key] ?? (() => {}) })
  const compositor = new CaptureCompositor({ width: 300, height: 150, getContext: () => ctx })
  const characters = [{ id: 'ada', name: 'Ada', color: '#ea521b' }, { id: 'sol', name: 'Sol', color: '#3142ea' }]
  const agents = characters.map((character, index) => ({
    id: 'agent:' + character.id, x: 10 + index * 80, y: 15, radius: 2, energy: 1, result: { status: 'active' },
  }))
  const frame = { tick: 12, agents, objects: [] }
  const before = JSON.stringify(frame)
  compositor.render({
    viewMode, selectedAgentId, frame, layoutId: 'cinematic', sourceKind: 'live', reducedMotion: true,
    latestSnapshot: frame, metadata: { worldWidth: 120, worldHeight: 72, characters },
    showLabels: true, showBubbles: true, showTrails: true, showGrid: false, highContrastLabels: false,
    statusLabel: 'Live', actionOverlay: selectedAgentId ? null : { title: 'Automatic leader', actionLabel: 'Overview', energy: null, accentColor: '#123456' },
    getTrail: id => { trails.push(id); return [] },
    dialogueBubbles: [{ id: 'speech', speakerId: 'agent:sol', recipientId: null, text: 'Unseen speech', tone: 'neutral', tick: 3, expiresAtTick: 20 }],
  }, 100)
  const focus = compositor.getLastFocusTarget()
  compositor.destroy()
  assert.equal(JSON.stringify(frame), before)
  return { text: text.join(' '), trails, focus }
}

test('knowledge capture without selection suppresses all trails, overview, text and camera hints', () => {
  const result = render('knowledge', null)
  assert.deepEqual(result.trails, [])
  assert.equal(result.focus.reason, 'world-center')
  assert.doesNotMatch(result.text, /Unseen speech|Automatic leader|Sol|Ada/)
})

test('knowledge capture follows one agent without disclosing unseen speaker coordinates', () => {
  const result = render('knowledge', 'agent:ada')
  assert.deepEqual(result.trails, ['agent:ada'])
  assert.equal(result.focus.focusAgentId, 'agent:ada')
  assert.match(result.text, /Ada/)
  assert.doesNotMatch(result.text, /Unseen speech|Sol/)
})

test('spectator capture retains bubbles, all trails and focus', () => {
  const result = render('spectator', null)
  assert.deepEqual(result.trails, ['agent:ada', 'agent:sol'])
  assert.match(result.text, /Unseen speech/)
  assert.match(result.text, /Automatic leader/)
})
