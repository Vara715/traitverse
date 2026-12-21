import { useState } from 'react'
import { Bar, BarChart, ResponsiveContainer, XAxis, YAxis } from 'recharts'
import type { Configuration } from '@traitverse/schema/index'
import { Lineup } from './Lineup'
import { QuickStartCard } from './app/QuickStartCard'
import { ArenaWorkspace } from './arena/ArenaWorkspace'
import { chooseProfile, usePreference } from './preferences'
import { profileNames, traitMix } from './profiles'

interface ActiveRun {
  readonly config: Configuration
  readonly templateSetLabel: string
  readonly autoResume: boolean
}

export function App() {
  const { profile, status } = usePreference()
  const [activeRun, setActiveRun] = useState<ActiveRun | null>(null)
  const mix = traitMix(profile)

  if (activeRun) {
    return (
      <ArenaWorkspace
        config={activeRun.config}
        templateSetLabel={activeRun.templateSetLabel}
        autoResume={activeRun.autoResume}
        onExit={() => setActiveRun(null)}
      />
    )
  }

  return (
    <main className="mx-auto max-w-4xl px-6 py-12 sm:py-16">
      <header className="mb-10 border-b border-stone-300 pb-5 text-lg font-bold">Traitverse</header>
      <h1 className="font-serif text-5xl tracking-tight">Sandbox setup</h1>
      <p className="mt-3 text-stone-600">
        Launch the obstacle course right away or explore a profile and starting lineup below.
      </p>

      <QuickStartCard onLaunch={(payload) => setActiveRun(payload)} />

      <Lineup />

      <fieldset className="mt-8" disabled={status === 'Loading' || status === 'Saving'}>
        <legend className="mb-2 font-semibold">Profile</legend>
        <div className="flex gap-2">
          {profileNames.map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={profile === name}
              className="rounded-md border border-stone-400 px-4 py-2 aria-pressed:border-teal-800 aria-pressed:bg-teal-800 aria-pressed:text-white"
              onClick={() => void chooseProfile(name)}
            >
              {name}
            </button>
          ))}
        </div>
      </fieldset>

      <section className="mt-8 rounded-xl border border-stone-300 bg-white p-5">
        <h2 className="mb-4 text-xl font-semibold">{profile} trait weights</h2>
        <div aria-hidden="true" className="h-56">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={mix} layout="vertical" accessibilityLayer={false}>
              <XAxis type="number" domain={[0, 4]} allowDecimals={false} />
              <YAxis type="category" dataKey="trait" width={86} axisLine={false} tickLine={false} />
              <Bar dataKey="weight" fill="#0f766e" barSize={14} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <ul className="sr-only">
          {mix.map(({ trait, weight }) => (
            <li key={trait}>{trait} {weight}</li>
          ))}
        </ul>
      </section>

      <p role="status" className="mt-3 min-h-6 text-sm text-stone-600">
        {status === 'Ready' ? '' : status}
      </p>
    </main>
  )
}
