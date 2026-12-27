import { useState } from 'react'
import { emptyCollection, loadCollection, medals, saveCollection, type Collection } from './collection'

export function Achievements() {
  const [collection, setCollection] = useState(loadCollection)
  const [error, setError] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)
  const update = (next: Collection) => {
    const saved = saveCollection(next)
    setError(!saved)
    if (saved) setCollection(next)
  }

  return (
    <main className="mx-auto max-w-5xl space-y-6 px-5 py-10 text-teal-950">
      <header className="space-y-3">
        <p className="text-xs font-extrabold uppercase tracking-widest text-teal-800">Field collection · {collection.unlocked.length}/{medals.length} unlocked</p>
        <h1 className="text-4xl font-black tracking-tight">Achievements</h1>
        <p className="max-w-xl text-sm leading-relaxed">Watch a run through its final tick to collect titles. Equip one to give your selected character a title and a colored glow in the rankings. Abilities and results stay the same.</p>
        <label className="flex items-center gap-2 text-sm font-bold">
          <input type="checkbox" className="size-4 accent-teal-800" checked={collection.enabled}
            onChange={event => update({ ...collection, enabled: event.target.checked })} />
          Collect and display titles on this device
        </label>
        {error && <p role="alert">This browser couldn’t save the change. Allow local storage to keep your collection.</p>}
      </header>
      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {medals.map(medal => {
          const earned = collection.unlocked.includes(medal.id)
          const equipped = collection.equipped === medal.id
          return (
            <li key={medal.id} className="flex flex-col items-start gap-2 rounded-3xl border border-teal-900/15 bg-white p-5 shadow-sm">
              <div className="flex w-full items-center justify-between gap-3">
                <span className="medal-seal" style={{ color: earned ? medal.color : '#737373' }} aria-hidden="true">{earned ? '★' : '◇'}</span>
                <span className="text-xs font-semibold uppercase tracking-wide">{earned ? 'Unlocked' : 'Locked'}</span>
              </div>
              <h2 className="text-xl font-black">{medal.title}</h2>
              <p className="mb-2 flex-1 text-sm text-stone-700">{medal.goal}</p>
              {earned && <button type="button" disabled={!collection.enabled} aria-pressed={equipped}
                className="rounded-xl bg-teal-900 px-4 py-2 text-sm font-bold text-white hover:bg-teal-800 disabled:opacity-50"
                onClick={() => update({ ...collection, equipped: equipped ? null : medal.id })}>
                {equipped ? 'Remove' : 'Equip'} {medal.title}
              </button>}
            </li>
          )
        })}
      </ul>
      {collection.unlocked.length > 0 && (
        <div className="flex flex-wrap items-center gap-4 text-sm">
          {confirmReset ? <>
            <span>Erase every unlocked title on this device?</span>
            <button type="button" className="font-bold underline" onClick={() => setConfirmReset(false)}>Cancel</button>
            <button type="button" className="font-bold text-rose-800 underline" onClick={() => {
              update({ ...emptyCollection, enabled: collection.enabled })
              setConfirmReset(false)
            }}>Erase titles</button>
          </> : <button type="button" className="underline" onClick={() => setConfirmReset(true)}>Reset collection</button>}
        </div>
      )}
    </main>
  )
}
