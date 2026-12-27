import { useEffect, useState } from 'react'
import { Bar, BarChart, ResponsiveContainer, XAxis, YAxis } from 'recharts'
import type { Configuration } from '@traitverse/schema/index'
import { GameIcon } from './app/GameHome'
import { QuickStartCard } from './app/QuickStartCard'
import { ArenaWorkspace } from './arena/ArenaWorkspace'
import { chooseProfile, usePreference } from './preferences'
import { profileNames, traitMix } from './profiles'

interface ActiveRun {
  readonly config: Configuration
  readonly templateSetLabel: string
  readonly autoResume: boolean
}

export type SetupSection = 'play' | 'workshop' | 'scenarios'

function reveal(section: SetupSection) {
  const target = document.getElementById(section)
  target?.focus({ preventScroll: true })
  target?.scrollIntoView({ block: 'start' })
}

export function App({ section = 'play', onSection }: {
  section?: SetupSection
  onSection?: (section: SetupSection) => void
}) {
  useEffect(() => {
    if (section === 'play') return
    const frame = requestAnimationFrame(() => reveal(section))
    return () => cancelAnimationFrame(frame)
  }, [section])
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
    <main id="play" tabIndex={-1} className="mx-auto max-w-6xl px-3 py-6 sm:px-6">
      <h1 className="mb-4 font-serif text-4xl">Prepare your simulation</h1>
      <nav className="setup-nav" aria-label="Simulation setup">
        {(['play', 'workshop', 'scenarios'] as const).map(key => (
          <button type="button" key={key} aria-current={section === key ? 'location' : undefined}
            onClick={() => { onSection?.(key); reveal(key) }}>
            <GameIcon name={key} />
            {key === 'play' ? 'Launch' : key === 'workshop' ? 'Workshop' : 'Scenarios'}
          </button>
        ))}
      </nav>

      <QuickStartCard onLaunch={(payload) => setActiveRun(payload)} />

      <h2 className="mt-10 text-xl font-bold">Profile explorer</h2>
      <p className="text-sm">Compare example trait weights here. The workshop controls the characters in your run.</p>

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
