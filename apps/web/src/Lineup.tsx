import { create } from 'zustand'

const minAgents = 2
const maxAgents = 10

interface SetupState {
  count: number
  setCount: (count: number) => void
}

const useSetup = create<SetupState>((set) => ({
  count: 6,
  setCount: (count) => set({ count }),
}))

export function Lineup() {
  const count = useSetup((state) => state.count)
  const setCount = useSetup((state) => state.setCount)

  return (
    <section aria-labelledby="lineup" className="mt-8 overflow-hidden rounded-2xl border border-stone-300 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-5 p-6 sm:p-8">
        <h2 id="lineup" className="text-xl font-semibold">Starting lineup</h2>
        <label className="flex items-center gap-3 text-sm font-medium">
          Agents
          <select
            className="rounded-md border border-stone-300 bg-white px-3 py-2"
            value={count}
            onChange={(event) => setCount(Number(event.target.value))}
          >
            {Array.from({ length: maxAgents - minAgents + 1 }, (_, i) => (
              <option key={i} value={minAgents + i}>{minAgents + i}</option>
            ))}
          </select>
        </label>
      </div>
      <ol aria-label="Agents in the starting lineup" className="arena flex min-h-56 flex-wrap content-center justify-center gap-3 p-8">
        {Array.from({ length: count }, (_, i) => (
          <li key={i} className="grid size-12 place-items-center rounded-full border-2 border-emerald-950 bg-emerald-200 font-mono font-semibold text-emerald-950">
            <span className="sr-only">Agent </span>{i + 1}
          </li>
        ))}
      </ol>
    </section>
  )
}
