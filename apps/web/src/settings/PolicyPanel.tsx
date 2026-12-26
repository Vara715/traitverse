import { useEffect, useRef, useState } from 'react'
import { LIMITS, type Configuration } from '@traitverse/schema/index'
import { parsePolicyArtifact, serializePolicyArtifact } from '@traitverse/core/learning/policies/tabular-q'
import { POLICY_NON_SCIENTIFIC_DISCLAIMER } from '@traitverse/core/learning/policies/types'

export type Policy = NonNullable<Configuration['runtime']>['policy']

export function policySelection(input: unknown): NonNullable<Policy> {
  const verified = parsePolicyArtifact(input)
  const artifact = serializePolicyArtifact(verified)
  if (artifact.length > LIMITS.configBytes) throw new Error('Policy exceeds the configuration size limit.')
  return {
    id: verified.policy.id, version: verified.policy.version, artifactChecksum: verified.checksum,
    baseline: 'heuristic-utility@1.0.0', artifact,
  }
}

export function PolicyPanel({ value, onChange }: {
  value: Policy
  onChange: (policy: Policy) => void
}) {
  const worker = useRef<Worker | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => () => worker.current?.terminate(), [])

  function finish(input: unknown) {
    worker.current?.terminate()
    worker.current = null
    setBusy(false)
    try {
      onChange(policySelection(input))
      setError('')
    } catch {
      setError('Cannot use this policy. Check the artifact version, size and checksum.')
    }
  }

  function train() {
    try {
      const next = new Worker(new URL('../worker/policy.worker.ts', import.meta.url), { type: 'module' })
      worker.current = next
      setBusy(true)
      next.onmessage = event => finish(event.data)
      next.onerror = () => finish(null)
      next.postMessage('train')
    } catch { finish(null) }
  }

  return (
    <section className="space-y-3 rounded-xl border border-stone-300 bg-white p-5 text-sm">
      <h2 className="font-semibold">Decision policy</h2>
      <p role="status">{value ? `Tabular Q-learning ${value.version} · ${value.artifactChecksum}` : 'Heuristic utility 1.0.0 (default)'}</p>
      <p>Applies to new arena runs this session. The one-click demo stays heuristic. Replays keep their recorded policy. Shared runs include the full selected artifact.</p>
      <div className="flex flex-wrap gap-3">
        <button type="button" className="rounded border p-2" disabled={busy} onClick={() => { onChange(undefined); setError('') }}>Use heuristic</button>
        <button type="button" className="rounded bg-teal-800 p-2 text-white" disabled={busy} onClick={train}>
          {busy ? 'Preparing policy…' : 'Train and select sample Q-policy'}
        </button>
        <label className="flex flex-col">Import Q-policy JSON
          <input type="file" accept="application/json,.json" disabled={busy} onChange={event => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (!file) return
            if (file.size > LIMITS.configBytes) return finish(null)
            setBusy(true)
            void file.text().then(text => finish(JSON.parse(text))).catch(() => finish(null))
          }} />
        </label>
      </div>
      {error && <p role="alert">{error}</p>}
      <p className="text-xs text-stone-600">{POLICY_NON_SCIENTIFIC_DISCLAIMER}</p>
    </section>
  )
}
