import { useEffect, useState } from 'react'
import type { SimulationTelemetry } from '../worker/index'
import type { RunSummary } from '../arena/deriveViewModel'
import { earnedMedals, loadCollection, medals, saveCollection, unlock } from './collection'

export function RunAwards({ summary, telemetry }: { summary: RunSummary; telemetry: SimulationTelemetry | null }) {
  const [before] = useState(loadCollection)
  const [failed, setFailed] = useState(false)
  const earned = earnedMedals(summary, telemetry)
  const fresh = medals.filter(medal => earned.includes(medal.id) && !before.unlocked.includes(medal.id))
  useEffect(() => {
    const previous = loadCollection()
    const next = unlock(previous, earnedMedals(summary, telemetry))
    if (previous === next) return
    const saved = saveCollection(next)
    let current = true
    queueMicrotask(() => { if (current) setFailed(!saved) })
    return () => { current = false }
  }, [summary, telemetry])
  if (!before.enabled || !fresh.length) return null
  return (
    <p aria-live="polite" className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm font-bold text-amber-950">
      ★ {fresh.map(medal => medal.title).join(' · ')}
      {failed ? ' — local storage unavailable.' : ' unlocked. Equip a title in Achievements.'}
    </p>
  )
}
