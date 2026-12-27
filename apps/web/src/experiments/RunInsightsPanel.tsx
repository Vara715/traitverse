import { useState } from 'react'
import { parseConfiguration } from '@traitverse/schema/index'
import { EQUAL_DEFAULT_CAPABILITIES, CAPABILITY_KEYS, type CapabilityKey } from '@traitverse/content/characters/index'
import type { ExperimentBatchResult } from '@traitverse/analytics/types'
import { CAPABILITY_LABELS } from '../setup/setupModel'
import { useExperimentRunner } from './useExperimentRunner'
import { pairedOutcomes } from './paired'
import { buildExportFilename, triggerTextDownload } from './download'

export function RunInsightsPanel({ baseline }: { baseline: ExperimentBatchResult }) {
  const config = baseline.plan.runs[0]!.config
  const [id, setId] = useState(config.characters[0]!.id)
  const [key, setKey] = useState<CapabilityKey>('perceptionRange')
  const [value, setValue] = useState(0.75)
  const [error, setError] = useState('')
  const comparison = useExperimentRunner()
  const busy = comparison.status === 'running' || comparison.status === 'cancelling'
  const profile = config.runtime?.capabilitiesByCharacterId?.[id] ?? EQUAL_DEFAULT_CAPABILITIES
  const result = comparison.result
  const pairs = result ? pairedOutcomes(baseline.orderedRecords, result.orderedRecords, `agent:${id}`) : null
  const observed = baseline.orderedRecords.flatMap(row => row.insights && row.terminal ? [row.insights] : [])
  const leaders = new Map<string, number>()
  for (const row of observed) {
    for (const leader of row.leaders) leaders.set(leader, (leaders.get(leader) ?? 0) + 1)
  }
  const ranking = observed[0]?.mode
  function compare() {
    try {
      setError('')
      const runs = baseline.plan.runs.map(run => ({
        ...run,
        config: parseConfiguration({
          ...run.config,
          runtime: {
            version: 1,
            ...run.config.runtime,
            capabilitiesByCharacterId: {
              ...run.config.runtime?.capabilitiesByCharacterId,
              [id]: { ...profile, [key]: value },
            },
          },
        }),
      }))
      comparison.start({ ...baseline.plan, runs }, { mode: 'auto', maxWorkers: 2 })
    } catch {
      setError('The variant could not be validated. Try a smaller configuration.')
    }
  }
  function clear() {
    comparison.reset()
    setError('')
  }
  return (
    <section className="space-y-3 rounded-2xl border border-teal-800 bg-teal-50 p-4 text-sm">
      <h2 className="text-lg font-bold">Learning across {observed.length} terminal runs</h2>
      <p>Includes time limits. Failed and cancelled runs are excluded.</p>
      <p>
        {observed.reduce((n, a) => n + a.traitChanges, 0)} trait adjustments ·{' '}
        {observed.reduce((n, a) => n + a.activations, 0)} emergent trait activations ·{' '}
        {observed.reduce((n, a) => n + a.practiceGain, 0).toFixed(3)} total capability gain
      </p>
      {ranking && ranking !== 'completionOrder' && (
        <p><strong>{ranking} leaders including ties</strong> · {[...leaders].map(([name, count]) =>
          `${name} ${count}/${observed.length}`).join(' · ') || 'No ranked finish'}
          . The charts below compare individual finish order only.</p>
      )}
      <details>
        <summary className="cursor-pointer font-bold">Sensitivity analysis</summary>
        <p className="my-3">Change one starting capability for a separate experiment with matching seeds and starts. This leaves your saved builds and game rules untouched.</p>
        <div className="flex flex-wrap items-end gap-4">
          <label>Character
            <select className="block rounded border bg-white p-2" disabled={busy} value={id} onChange={event => { clear(); setId(event.target.value) }}>
              {config.characters.map(c => <option key={c.id} value={c.id}>{c.name} · {c.id}</option>)}
            </select>
          </label>
          <label>Capability
            <select className="block rounded border bg-white p-2" disabled={busy} value={key} onChange={event => { clear(); setKey(event.target.value as CapabilityKey) }}>
              {CAPABILITY_KEYS.map(k => <option key={k} value={k}>{CAPABILITY_LABELS[k]}</option>)}
            </select>
          </label>
          <label>{Math.round(profile[key] * 100)}% → {Math.round(value * 100)}%
            <input className="block" aria-label="Variant capability" disabled={busy} type="range" min="0" max="1" step="0.01" value={value}
              onChange={event => { clear(); setValue(Number(event.target.value)) }} />
          </label>
          {busy ? <button type="button" className="rounded bg-rose-800 p-2 text-white" onClick={comparison.cancel}>Cancel comparison</button>
            : <button type="button" className="rounded bg-teal-800 p-2 text-white disabled:opacity-50" disabled={value === profile[key]} onClick={compare}>Run matched variant</button>}
        </div>
        {busy && comparison.progress && <p role="status">{comparison.progress.terminal} of {comparison.progress.total} finished</p>}
        {(error || comparison.error) && <p role="alert">{error || comparison.error}</p>}
        {pairs && result && <div className="mt-3 space-y-2">
          <p>{result.cancelled && 'Cancelled · '}{pairs.pairs} terminal pairs · {pairs.baseFinishes} baseline finishes → {pairs.testFinishes} variant finishes.</p>
          <p>{pairs.meanTickDelta === null ? 'No paired finish times.' :
            `Mean change ${pairs.meanTickDelta.toFixed(2)} ticks across ${pairs.matchedFinishes} paired finishes. Negative means faster.`}</p>
          <button type="button" className="underline" onClick={() => triggerTextDownload(JSON.stringify({
            version: 1, config, id, key, value, pairs, baseline: baseline.orderedRecords, variant: result.orderedRecords,
          }), buildExportFilename(config.scenario.id, 'sensitivity', 'json'), 'application/json')}>Export comparison</button>
        </div>}
      </details>
    </section>
  )
}
