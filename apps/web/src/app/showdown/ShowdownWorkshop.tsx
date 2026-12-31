import { useMemo, useState } from 'react'
import { BUILTIN_TRAITS, PRESET_CHARACTERS } from '@traitverse/content/characters/index'
import {
  SHOWDOWN_CHARACTERS,
  SHOWDOWN_CHALLENGES,
  SHOWDOWN_TRAIT_BUDGET,
  createDefaultShowdownUncertainty,
  describeStartArrangement,
  getShowdownChallenge,
  getShowdownCuratedScenario,
} from '@traitverse/content/scenarios/showdown/index'
import type {
  ShowdownChallengeId,
  ShowdownStartArrangement,
} from '@traitverse/content/scenarios/showdown/index'
import { CharacterTemplateSchema, TraitDefinitionSchema } from '@traitverse/schema/index'
import type { CharacterTemplate, TraitDefinition } from '@traitverse/schema/index'
import { SPEED_MULTIPLIERS } from '../../worker/scheduler'
import type { SpeedMultiplier } from '../../worker/scheduler'
import type { ActiveRun } from '../launch'
import { ShowdownAdvancedPanel } from './ShowdownAdvancedPanel'
import {
  buildShowdownFromState,
  createDefaultShowdownSetup,
  showdownCharactersForState,
  showdownFairnessReport,
  showdownSetupLabel,
} from './showdownModel'
import type { ShowdownRosterMode, ShowdownSetupState } from './showdownModel'

export interface ShowdownWorkshopProps {
  readonly onLaunch: (payload: ActiveRun) => void
  readonly importedTraits?: readonly TraitDefinition[] | undefined
  readonly defaultChallengeId?: ShowdownChallengeId | undefined
  readonly initialState?: ShowdownSetupState | undefined
}

const ROSTER_LABELS: Readonly<Record<ShowdownRosterMode, string>> = Object.freeze({
  pure: 'Six pure personalities',
  mixed: 'Mixed presets (equal budget)',
  custom: 'Custom or additional characters',
})

function toClonedCharacters(characters: readonly CharacterTemplate[]): CharacterTemplate[] {
  return characters.map(character => CharacterTemplateSchema.parse({
    id: character.id,
    name: character.name,
    color: character.color,
    traits: character.traits.map(entry => ({ traitId: entry.traitId, intensity: entry.intensity })),
  }))
}

export function ShowdownWorkshop({ onLaunch, importedTraits, defaultChallengeId, initialState }: ShowdownWorkshopProps) {
  const [state, setState] = useState<ShowdownSetupState>(() =>
    initialState ?? createDefaultShowdownSetup(defaultChallengeId ?? 'tri-lane-gauntlet'))
  const [initialSpeed, setInitialSpeed] = useState<SpeedMultiplier>(1)
  const [customTraits, setCustomTraits] = useState<readonly TraitDefinition[]>(importedTraits ?? [])
  const [newTraitId, setNewTraitId] = useState('')
  const [newTraitName, setNewTraitName] = useState('')
  const [newCharName, setNewCharName] = useState('')
  const [newCharColor, setNewCharColor] = useState('#0f766e')
  const [newCharTraitId, setNewCharTraitId] = useState('motivation')
  const [rosterError, setRosterError] = useState<string | null>(null)

  const challenge = getShowdownChallenge(state.challengeId)
  const curated = useMemo(() => getShowdownCuratedScenario(challenge), [challenge])
  const traits = useMemo(() => {
    const seen = new Set(BUILTIN_TRAITS.map(trait => trait.id))
    return [...BUILTIN_TRAITS, ...customTraits.filter(trait => {
      if (seen.has(trait.id)) return false
      seen.add(trait.id)
      return true
    })]
  }, [customTraits])
  const built = useMemo(() => buildShowdownFromState(state, { traits }), [state, traits])
  const fairness = useMemo(() =>
    built.ok ? showdownFairnessReport(built.config, state) : [], [built, state])
  const previewRoster = showdownCharactersForState(state, traits)
  const availableCharacters = useMemo(() => {
    const byId = new Map<string, CharacterTemplate>()
    for (const character of [...SHOWDOWN_CHARACTERS, ...PRESET_CHARACTERS]) {
      byId.set(character.id, character)
    }
    return [...byId.values()]
  }, [])

  function update(patch: Partial<ShowdownSetupState>) {
    setState(previous => ({ ...previous, ...patch }))
  }
  function selectChallenge(id: ShowdownChallengeId) {
    const next = getShowdownChallenge(id)
    setState(previous => ({
      ...previous,
      challengeId: id,
      seedText: String(next.defaultSeed),
      tickLimit: next.defaultTickLimit,
      uncertainty: createDefaultShowdownUncertainty(next.defaultLuckPreset),
      extensions: null,
    }))
  }
  function setRosterMode(mode: ShowdownRosterMode) {
    setState(previous => ({
      ...previous,
      rosterMode: mode,
      characters: mode === 'custom' && previous.characters.length === SHOWDOWN_CHARACTERS.length
        ? toClonedCharacters(previous.characters)
        : previous.characters,
    }))
  }
  function addCustomTrait() {
    const id = newTraitId.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '-')
    const name = newTraitName.trim()
    if (!id || !name) {
      setRosterError('Enter both a custom trait ID and name.')
      return
    }
    if (traits.some(trait => trait.id === id)) {
      setRosterError(`Trait ID "${id}" already exists.`)
      return
    }
    const parsed = TraitDefinitionSchema.safeParse({
      id, name, description: `Custom showdown trait ${name}`, color: '#0f766e', modifiers: [],
    })
    if (!parsed.success) {
      setRosterError(parsed.error.issues[0]?.message ?? 'Invalid custom trait definition.')
      return
    }
    setCustomTraits(previous => [...previous, parsed.data])
    setNewTraitId('')
    setNewTraitName('')
    setRosterError(null)
  }
  function addCustomCharacter() {
    const name = newCharName.trim()
    const rawSlug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48)
    const id = rawSlug ? (/^[a-z]/.test(rawSlug) ? rawSlug : `agent-${rawSlug}`).slice(0, 48) : ''
    if (!name || !id) {
      setRosterError('Enter a name for the custom character.')
      return
    }
    if (state.characters.length >= 10) {
      setRosterError('Roster already has the maximum of 10 characters.')
      return
    }
    if (state.characters.some(character => character.id === id)) {
      setRosterError(`Character ID "${id}" is already in the roster.`)
      return
    }
    const traitId = traits.some(trait => trait.id === newCharTraitId) ? newCharTraitId : traits[0]!.id
    const parsed = CharacterTemplateSchema.safeParse({
      id,
      name,
      color: newCharColor,
      traits: [{ traitId, intensity: SHOWDOWN_TRAIT_BUDGET }],
    })
    if (!parsed.success) {
      setRosterError(parsed.error.issues[0]?.message ?? 'Invalid custom character.')
      return
    }
    update({ rosterMode: 'custom', characters: [...toClonedCharacters(state.characters), parsed.data] })
    setNewCharName('')
    setRosterError(null)
  }
  function addCharacter(template: CharacterTemplate) {
    if (state.characters.some(character => character.id === template.id)) return
    if (state.characters.length >= 10) return
    update({ rosterMode: 'custom', characters: [...toClonedCharacters(state.characters), template] })
    setRosterError(null)
  }
  function removeCharacter(id: string) {
    if (state.characters.length <= 2) return
    update({ characters: state.characters.filter(character => character.id !== id) })
    setRosterError(null)
  }
  function updateTrait(characterId: string, traitId: string, intensity: number) {
    const clamped = Number.isFinite(intensity) ? Math.min(1, Math.max(0, intensity)) : 0
    update({
      characters: state.characters.map(character => character.id !== characterId
        ? character
        : CharacterTemplateSchema.parse({
          id: character.id,
          name: character.name,
          color: character.color,
          traits: character.traits.map(entry => entry.traitId === traitId
            ? { traitId, intensity: clamped }
            : entry),
        })),
    })
  }
  function addTrait(characterId: string, traitId: string) {
    update({
      characters: state.characters.map(character => {
        if (character.id !== characterId || character.traits.some(entry => entry.traitId === traitId)) return character
        return CharacterTemplateSchema.parse({
          id: character.id,
          name: character.name,
          color: character.color,
          traits: [...character.traits, { traitId, intensity: 0 }],
        })
      }),
    })
  }
  function handleLaunch() {
    if (!built.ok) return
    onLaunch({
      config: built.config,
      templateSetLabel: showdownSetupLabel(state),
      autoResume: true,
      initialSpeed,
    })
  }

  return (
    <section className="showdown-workshop" aria-label="Classic Trait Showdown workshop">
      <div className="showdown-header">
        <div>
          <p className="showdown-eyebrow">Classic Trait Showdown</p>
          <h2>Six pure personalities, one fair arena</h2>
          <p className="showdown-hint">
            {`Ego, Discipline, Talent, Hard Work, Obsession and Motivation each start with an equal ${SHOWDOWN_TRAIT_BUDGET}-point budget and identical physical capabilities. No outcome is predetermined.`}
          </p>
        </div>
        <div className="showdown-launch-bar">
          <label className="showdown-field">
            <span>Speed</span>
            <select
              aria-label="Showdown speed"
              value={initialSpeed}
              onChange={event => setInitialSpeed(Number(event.target.value) as SpeedMultiplier)}
            >
              {SPEED_MULTIPLIERS.map(speed => <option key={speed} value={speed}>{speed}×</option>)}
            </select>
          </label>
          <button
            type="button"
            className="showdown-launch"
            onClick={handleLaunch}
            disabled={!built.ok}
          >
            Launch Showdown
          </button>
        </div>
      </div>

      <fieldset className="showdown-section">
        <legend>Choose a challenge</legend>
        <div className="showdown-challenge-grid">
          {SHOWDOWN_CHALLENGES.map(item => (
            <button
              type="button"
              key={item.id}
              aria-pressed={state.challengeId === item.id}
              className={state.challengeId === item.id ? 'showdown-challenge is-selected' : 'showdown-challenge'}
              onClick={() => selectChallenge(item.id)}
            >
              <span className="showdown-eyebrow">{item.eyebrow}</span>
              <strong>{item.name}</strong>
              <span>{item.description}</span>
              <span className="showdown-mechanics">{item.mechanics.join(' · ')}</span>
            </button>
          ))}
        </div>
      </fieldset>

      <fieldset className="showdown-section">
        <legend>Seed and starting positions</legend>
        <div className="showdown-field-grid">
          <label className="showdown-field">
            <span>Seed</span>
            <input
              aria-label="Showdown seed"
              type="number"
              min={0}
              max={4294967295}
              value={state.seedText}
              onChange={event => update({ seedText: event.target.value })}
            />
          </label>
          <label className="showdown-field">
            <span>Start arrangement</span>
            <select
              aria-label="Start arrangement"
              value={state.startArrangement}
              onChange={event => update({ startArrangement: event.target.value as ShowdownStartArrangement })}
            >
              {(['fixed', 'rotate', 'random'] as const).map(mode => (
                <option key={mode} value={mode}>{describeStartArrangement(mode)}</option>
              ))}
            </select>
          </label>
          {state.startArrangement === 'rotate' && (
            <label className="showdown-field">
              <span>Rotation offset</span>
              <input
                aria-label="Rotation offset"
                type="number"
                value={state.rotationOffset}
                onChange={event => {
                  const raw = Number(event.target.value)
                  update({ rotationOffset: Number.isFinite(raw) ? Math.trunc(raw) : 0 })
                }}
              />
            </label>
          )}
          <label className="showdown-field">
            <span>Tick limit</span>
            <select
              aria-label="Showdown tick limit"
              value={state.tickLimit === null ? 'unlimited' : String(state.tickLimit)}
              onChange={event => update({
                tickLimit: event.target.value === 'unlimited' ? null : Number(event.target.value),
              })}
            >
              {state.tickLimit !== null && !['600', '1500', '1800', '2400'].includes(String(state.tickLimit)) && (
                <option value={String(state.tickLimit)}>{state.tickLimit} ticks</option>
              )}
              <option value="600">600 ticks</option>
              <option value="1500">1500 ticks</option>
              <option value="1800">1800 ticks</option>
              <option value="2400">2400 ticks</option>
              <option value="unlimited">Unlimited</option>
            </select>
          </label>
          <button
            type="button"
            className="showdown-secondary"
            onClick={() => update({ seedText: String(Math.floor(Math.random() * 0x1_0000_0000)) })}
          >
            New random seed
          </button>
        </div>
        {built.ok && (
          <ul className="showdown-slots" aria-label="Assigned starting slots">
            {built.startAssignments.map(assignment => {
              const member = built.config.characters.find(character => character.id === assignment.templateId)
              return (
                <li key={`${assignment.slotIndex}-${assignment.templateId}`}>
                  <span className="showdown-swatch" style={{ backgroundColor: member?.color ?? '#64748b' }} />
                  <span>Slot {assignment.slotIndex + 1}: {member?.name ?? assignment.templateId}</span>
                </li>
              )
            })}
          </ul>
        )}
      </fieldset>

      <fieldset className="showdown-section">
        <legend>Roster and personalities</legend>
        <div className="showdown-field-grid">
          {(['pure', 'mixed', 'custom'] as const).map(mode => (
            <label className="showdown-check" key={mode}>
              <input
                type="radio"
                name="showdown-roster-mode"
                checked={state.rosterMode === mode}
                onChange={() => setRosterMode(mode)}
              />
              <span>{ROSTER_LABELS[mode]}</span>
            </label>
          ))}
          <label className="showdown-check">
            <input
              aria-label="Equalize trait budgets"
              type="checkbox"
              checked={state.equalizeBudgets}
              onChange={event => update({ equalizeBudgets: event.target.checked })}
            />
            <span>Normalize mixed/custom characters to the same budget</span>
          </label>
        </div>
        <ul className="showdown-roster" aria-label="Showdown characters">
          {previewRoster.map(character => (
            <li key={character.id}>
              <span className="showdown-swatch" style={{ backgroundColor: character.color }} />
              <strong>{character.name}</strong>
              <span>{character.traits.map(entry => `${entry.traitId} ${Math.round(entry.intensity * 100)}%`).join(', ')}</span>
              {state.rosterMode === 'custom' && (
                <button type="button" aria-label={`Remove ${character.name}`} onClick={() => removeCharacter(character.id)}>
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
        {state.rosterMode === 'custom' && (
          <div className="showdown-custom-editor">
            <div className="showdown-field-grid">
              <label className="showdown-field">
                <span>Add character from pool</span>
                <select
                  aria-label="Add character from pool"
                  defaultValue=""
                  onChange={event => {
                    const template = availableCharacters.find(item => item.id === event.target.value)
                    if (template) addCharacter(template)
                    event.target.value = ''
                  }}
                >
                  <option value="">Select character…</option>
                  {availableCharacters.map(template => (
                    <option key={template.id} value={template.id}>{template.name}</option>
                  ))}
                </select>
              </label>
              <label className="showdown-field">
                <span>New custom trait ID</span>
                <input
                  aria-label="New custom trait ID"
                  value={newTraitId}
                  onChange={event => setNewTraitId(event.target.value)}
                  placeholder="curiosity"
                />
              </label>
              <label className="showdown-field">
                <span>New custom trait name</span>
                <input
                  aria-label="New custom trait name"
                  value={newTraitName}
                  onChange={event => setNewTraitName(event.target.value)}
                  placeholder="Curiosity"
                />
              </label>
              <button type="button" className="showdown-secondary" onClick={addCustomTrait}>
                Add custom trait
              </button>
            </div>
            <div className="showdown-field-grid">
              <label className="showdown-field">
                <span>Custom character name</span>
                <input
                  aria-label="Custom character name"
                  value={newCharName}
                  onChange={event => setNewCharName(event.target.value)}
                  placeholder="Strategist"
                />
              </label>
              <label className="showdown-field">
                <span>Character color</span>
                <input
                  aria-label="Custom character color"
                  type="color"
                  value={newCharColor}
                  onChange={event => setNewCharColor(event.target.value)}
                />
              </label>
              <label className="showdown-field">
                <span>Starting trait</span>
                <select
                  aria-label="Custom character starting trait"
                  value={newCharTraitId}
                  onChange={event => setNewCharTraitId(event.target.value)}
                >
                  {traits.map(trait => (
                    <option key={trait.id} value={trait.id}>{trait.name}</option>
                  ))}
                </select>
              </label>
              <button type="button" className="showdown-secondary" onClick={addCustomCharacter}>
                Add custom character
              </button>
            </div>
            {rosterError && <p className="showdown-errors" role="alert">{rosterError}</p>}
            <div className="showdown-trait-editor">
              {state.characters.map(character => (
                <div key={character.id} className="showdown-trait-row">
                  <strong>{character.name}</strong>
                  {character.traits.map(entry => (
                    <label className="showdown-field" key={entry.traitId}>
                      <span>{entry.traitId}</span>
                      <input
                        aria-label={`${character.name} ${entry.traitId} intensity`}
                        type="number"
                        min={0}
                        max={1}
                        step={0.05}
                        value={entry.intensity}
                        onChange={event => updateTrait(character.id, entry.traitId, Number(event.target.value))}
                      />
                    </label>
                  ))}
                  <label className="showdown-field">
                    <span>Add trait</span>
                    <select
                      aria-label={`Add trait to ${character.name}`}
                      defaultValue=""
                      onChange={event => {
                        if (event.target.value) addTrait(character.id, event.target.value)
                        event.target.value = ''
                      }}
                    >
                      <option value="">Select trait…</option>
                      {traits.map(trait => (
                        <option key={trait.id} value={trait.id}>{trait.name}</option>
                      ))}
                    </select>
                  </label>
                </div>
              ))}
            </div>
          </div>
        )}
      </fieldset>

      <ShowdownAdvancedPanel
        state={state}
        onChange={setState}
        challenge={challenge}
        objects={curated.configuration.scenario.objects}
        characters={previewRoster}
      />

      {built.ok ? (
        <div className="showdown-fairness" aria-label="Showdown fairness checks">
          {fairness.map(indicator => (
            <p key={indicator.id} data-status={indicator.status}>
              <strong>{indicator.label}</strong> · {indicator.detail}
            </p>
          ))}
        </div>
      ) : (
        <div className="showdown-errors" role="alert">
          {built.errors.map((error, index) => <p key={index}>{error}</p>)}
        </div>
      )}
    </section>
  )
}
