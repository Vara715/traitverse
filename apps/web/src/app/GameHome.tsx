import { Island } from './Island'
import { ShowdownQuickStart } from './showdown/index'

const icons = {
  play: 'M6 4.5Q6 2.5 8 3.5L21 11Q22.5 12 21 13L8 20.5Q6 21.5 6 19.5Z',
  workshop: 'M7 19v-2a5 5 0 0 1 10 0v2M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M3 9v6m-3-3h6m15-9v6m-3-3h6',
  scenarios: 'M2 6l7-3 6 3 7-3v15l-7 3-6-3-7 3ZM9 3v15m6-12v15',
  sandbox: 'M2 8l10-5 10 5-10 5ZM2 12l10 5 10-5M2 16l10 5 10-5',
  experiments: 'M8 3h8m-6 0v7L4 19q-1 2 2 2h12q3 0 2-2l-6-9V3M8 14q2-1 4 0t4 0',
  replays: 'M3 10a9 9 0 1 1 1 7M3 4v6h6m2-2 5 4-5 4Z',
  achievements: 'M7 3h10v5q0 7-5 7T7 8ZM7 5H2q0 7 6 7m9-7h5q0 7-6 7M12 15v5m-5 1h10',
  settings: 'M4 6h5m4 0h7M4 18h5m4 0h7M4 12h10m4 0h2M13 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0M13 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0M18 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
}

export type HomeAction = keyof typeof icons

export function GameIcon({ name }: { name: HomeAction }) {
  return (
    <svg aria-hidden="true" width="24" height="24" viewBox="-1 -1 26 26" fill={name === 'play' ? 'currentColor' : 'none'}
      stroke="currentColor" strokeWidth="2.2" strokeLinejoin="round" strokeLinecap="round">
      <path d={icons[name]} />
    </svg>
  )
}

const choices = [
  ['workshop', 'Character Workshop'], ['scenarios', 'Scenario Library'],
  ['sandbox', 'Sandbox'], ['experiments', 'Experiment Lab'],
  ['replays', 'Replay Library'], ['achievements', 'Achievements'],
] as const

export function GameHome({ open }: { open: (action: HomeAction) => void }) {
  return (
    <main className="game-home">
      <div className="home-tools">
        <button type="button" onClick={() => open('settings')}><GameIcon name="settings" />Settings</button>
      </div>
      <div className="home-layout">
        <div className="home-menu">
          <h1>Trait<span>verse</span></h1>
          <p>Build a crew. Set the challenge. Watch them think.</p>
          <nav aria-label="Main menu">
            <button type="button" className="play-game" onClick={() => open('play')}>
              <GameIcon name="play" />Play Simulation
            </button>
            {choices.map(([id, label]) => (
              <button key={id} type="button" className={id} onClick={() => open(id)}>
                <GameIcon name={id} />{label}
              </button>
            ))}
          </nav>
        </div>
        <div className="home-right">
          <ShowdownQuickStart onOpenPlay={() => open('play')} />
          <Island />
        </div>
      </div>
    </main>
  )
}
