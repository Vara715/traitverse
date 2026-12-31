import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { deriveChronicle } from './chronicle'
import { ChronicleView } from './ChronicleView'
import { CasualResults } from './CasualResults'
import { ResultsPanel } from './ResultsPanel'

const config = {
  seed: 1,
  characters: [{ id: 'ada', name: 'Ada', color: '#111111', traits: [{ traitId: 'resolve', intensity: 0.3 }] }],
  traits: [{ id: 'resolve', name: 'Resolve' }],
  actions: [{ id: 'route', name: 'Find a path' }],
  scenario: { name: 'Test course', tickLimit: 20, objectives: [{ id: 'finish', name: 'Finish' }], objects: [] },
  runtime: { ruleset: { primaryMode: 'objective' } },
} as never

const summary = {
  ended: true, isIncomplete: true, endReason: 'stopped', terminalTick: 8, terminalTime: '0.8s',
  finishedCount: 0, dnfCount: 0, activeCount: 1, tiedCount: 0, nonFinalObjectiveCrossings: 0,
  incompleteHeadline: 'Stopped by operator at tick 8.',
  rows: [{ qualifiedKey: 'agent:ada', agentId: 'agent:ada', name: 'Ada', rank: null, tied: false, status: 'active', finishTick: null, finishTime: null, color: '#111111' }],
} as never

describe('storytelling UI', () => {
  const chronicle = deriveChronicle({
    config, events: [
      { runId: 'run-1', tick: 2, sequence: 1, type: 'decision', decision: { tick: 2, agentId: 'agent:ada', observations: [], selected: 'route', alternatives: [{ feasible: true, actionId: 'route', utility: 0.3, factors: { cost: 0, uncertainty: 0.1, social: 0, progress: 0, personality: 0, learned: 0, information: 0, repeatedFailure: 0, noise: 0 } }] } },
      { runId: 'run-1', tick: 8, sequence: 2, type: 'ended', reason: 'stopped' },
    ],
    initialSnapshot: null, finalSnapshot: null, telemetry: null, summary,
    legacyReason: 'Test legacy limitation.',
  } as never)

  it('renders traceable highlights, legend, limitations and state facts', () => {
    const html = renderToStaticMarkup(createElement(ChronicleView, { chronicle }))
    expect(html).toContain('Chronological run story')
    expect(html).toContain('Test legacy limitation.')
    expect(html).toContain('Observed')
    expect(html).toContain('Association')
    expect(html).toContain('event:t2#1:decision')
    expect(html).toContain('Watch t=2')
    expect(html).toContain('Starting configuration')
  })

  it('renders full-screen story with tabs and never claims a winner for incomplete runs', () => {
    const html = renderToStaticMarkup(createElement(CasualResults, {
      chronicle, summary, telemetry: null, config, onClose: () => {},
    }, createElement('p', null, 'Detailed experiment report')))
    expect(html).toContain('role="dialog"')
    expect(html).toContain('aria-modal="true"')
    expect(html).toContain('Detailed experiment report')
    expect(html).toContain('Opening')
    expect(html).toContain('Turning points')
    expect(html).toContain('State at the finish')
    expect(html).toContain('Stopped by operator at tick 8.')
    expect(html).not.toContain('took first place')
  })

  it('renders full-screen fallback story when configuration is unavailable in legacy replays', () => {
    const legacyChronicle = deriveChronicle({
      config: null,
      events: [],
      initialSnapshot: null,
      finalSnapshot: null,
      telemetry: null,
      legacyReason: 'Events are not stored in V1 replays.',
    })
    const html = renderToStaticMarkup(createElement(CasualResults, {
      chronicle: legacyChronicle,
      summary: null,
      telemetry: null,
      config: null,
      scenarioName: 'Legacy Replay Course',
      onClose: () => {},
    }))
    expect(html).toContain('Legacy Replay Course')
    expect(html).toContain('No final standings were recorded for this run.')
    expect(html).toContain('Events are not stored in V1 replays.')
    expect(html).not.toContain('took first place')
  })

  it('keeps the technical report and adds full-screen story plus compact highlights', () => {
    const html = renderToStaticMarkup(createElement(ResultsPanel, {
      snapshot: null, config, telemetry: null, onSaveReplay: async () => {},
      summary, runId: 'run-1' as never, seed: 1, currentTick: 8, currentTime: '0.8s', tickLimit: 20,
      selectedAgentId: null, onSelectAgent: () => {}, onRequestRestart: () => {}, onRequestExit: () => {},
    }))
    expect(html).toContain('Full-screen story')
    expect(html).toContain('Chronological story highlights')
    expect(html).toContain('Individual finish order')
    expect(html).toContain('Back to Setup')
    expect(html).toContain('Live results carry no recorded event history')
  })
})
