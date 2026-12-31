import { useMemo, useState } from 'react'
import {
  SHOWDOWN_CHARACTERS,
  SHOWDOWN_CHALLENGES,
  SHOWDOWN_LUCK_PRESET_IDS,
  createDefaultShowdownUncertainty,
  describeStartArrangement,
  getShowdownChallenge,
} from '@traitverse/content/scenarios/showdown/index'
import type {
  LuckPresetId,
  ShowdownChallengeId,
  ShowdownStartArrangement,
} from '@traitverse/content/scenarios/showdown/index'
import { requestShowdownLaunch } from './pendingLaunch'
import { buildShowdownFromState, createDefaultShowdownSetup } from './showdownModel'

export interface ShowdownQuickStartProps {
  readonly onOpenPlay: () => void
}

const QUICK_LUCK_LABELS: Readonly<Record<LuckPresetId, string>> = Object.freeze({
  disabled: 'No luck',
  low: 'Gentle luck',
  moderate: 'Balanced luck',
  high: 'Wild luck',
  custom: 'Custom',
})

export function ShowdownQuickStart({ onOpenPlay }: ShowdownQuickStartProps) {
  const [challengeId, setChallengeId] = useState<ShowdownChallengeId>('tri-lane-gauntlet')
  const [seedText, setSeedText] = useState(() => String(getShowdownChallenge('tri-lane-gauntlet').defaultSeed))
  const [startArrangement, setStartArrangement] = useState<ShowdownStartArrangement>('rotate')
  const [rotationOffset, setRotationOffset] = useState(1)
  const [luckPreset, setLuckPreset] = useState<LuckPresetId>('moderate')

  const state = useMemo(() => {
    const base = createDefaultShowdownSetup(challengeId)
    return {
      ...base,
      seedText,
      startArrangement,
      rotationOffset,
      uncertainty: createDefaultShowdownUncertainty(luckPreset),
    }
  }, [challengeId, seedText, startArrangement, rotationOffset, luckPreset])
  const built = useMemo(() => buildShowdownFromState(state), [state])
  const challenge = getShowdownChallenge(challengeId)

  function launch(autoLaunch: boolean) {
    if (autoLaunch && !built.ok) return
    requestShowdownLaunch({ state, autoLaunch, initialSpeed: 1 })
    onOpenPlay()
  }

  return (
    <section className="showdown-quick-start" aria-label="Classic Trait Showdown quick start">
      <div className="showdown-quick-head">
        <p className="showdown-eyebrow">Quick start · Classic Trait Showdown</p>
        <h2>Six pure personalities. Equal starts. No predetermined winner.</h2>
        <p>
          Ego, Discipline, Talent, Hard Work, Obsession and Motivation each begin with the same
          personality budget and identical physical capabilities.
        </p>
        <ul className="showdown-quick-roster" aria-label="Showdown personalities">
          {SHOWDOWN_CHARACTERS.map(character => (
            <li key={character.id}>
              <span className="showdown-swatch" style={{ backgroundColor: character.color }} />
              {character.name}
            </li>
          ))}
        </ul>
      </div>

      <div className="showdown-quick-controls">
        <fieldset className="showdown-quick-challenges">
          <legend>Challenge</legend>
          {SHOWDOWN_CHALLENGES.map(item => (
            <button
              type="button"
              key={item.id}
              aria-pressed={challengeId === item.id}
              className={challengeId === item.id ? 'showdown-challenge is-selected' : 'showdown-challenge'}
              onClick={() => {
                setChallengeId(item.id)
                setSeedText(String(item.defaultSeed))
              }}
            >
              <span className="showdown-eyebrow">{item.eyebrow}</span>
              <strong>{item.name}</strong>
            </button>
          ))}
        </fieldset>
        <div className="showdown-field-grid">
          <label className="showdown-field">
            <span>Seed</span>
            <input
              aria-label="Showdown quick seed"
              type="number"
              min={0}
              max={4294967295}
              value={seedText}
              onChange={event => setSeedText(event.target.value)}
            />
          </label>
          <label className="showdown-field">
            <span>Starting positions</span>
            <select
              aria-label="Showdown quick start arrangement"
              value={startArrangement}
              onChange={event => setStartArrangement(event.target.value as ShowdownStartArrangement)}
            >
              {(['fixed', 'rotate', 'random'] as const).map(mode => (
                <option key={mode} value={mode}>{describeStartArrangement(mode)}</option>
              ))}
            </select>
          </label>
          {startArrangement === 'rotate' && (
            <label className="showdown-field">
              <span>Rotation offset</span>
              <input
                aria-label="Showdown quick rotation offset"
                type="number"
                value={rotationOffset}
                onChange={event => {
                  const raw = Number(event.target.value)
                  setRotationOffset(Number.isFinite(raw) ? Math.trunc(raw) : 0)
                }}
              />
            </label>
          )}
          <label className="showdown-field">
            <span>Luck</span>
            <select
              aria-label="Showdown quick luck preset"
              value={luckPreset}
              onChange={event => setLuckPreset(event.target.value as LuckPresetId)}
            >
              {SHOWDOWN_LUCK_PRESET_IDS.filter(id => id !== 'custom').map(id => (
                <option key={id} value={id}>{QUICK_LUCK_LABELS[id]}</option>
              ))}
            </select>
          </label>
        </div>
        {built.ok ? (
          <p className="showdown-hint" role="status">
            {challenge.name} · {built.config.characters.length} agents · seed {built.config.seed} · {built.startAssignments.length} unique slots
          </p>
        ) : (
          <div className="showdown-errors" role="alert">
            {built.errors.map((error, index) => <p key={index}>{error}</p>)}
          </div>
        )}
        <div className="showdown-quick-actions">
          <button type="button" className="showdown-launch" onClick={() => launch(true)} disabled={!built.ok}>
            Launch Showdown
          </button>
          <button type="button" className="showdown-secondary" onClick={() => launch(false)}>
            Configure advanced settings
          </button>
        </div>
      </div>
    </section>
  )
}
