import { useMemo, useState } from 'react'
import {
  LUCK_PRESET_PROFILES,
  SHOWDOWN_EVOLUTION_PACING_LABELS,
  SHOWDOWN_EVOLUTION_PACING_MODES,
  SHOWDOWN_LUCK_PRESET_IDS,
  UNCERTAINTY_KINDS,
  applicableShowdownPreset,
  defaultUncertaintyProbabilities,
} from '@traitverse/content/scenarios/showdown/index'
import type {
  LuckPresetId,
  ShowdownChallenge,
  ShowdownEvolutionPacingMode,
  ShowdownEvolutionSettings,
  ShowdownUncertaintySettings,
  ShowdownWorldObjectSettings,
} from '@traitverse/content/scenarios/showdown/index'
import type { CharacterTemplate, WorldObject } from '@traitverse/schema/index'
import { showdownWorldObjectFields } from './showdownModel'
import type { ShowdownSetupState } from './showdownModel'

export interface ShowdownAdvancedPanelProps {
  readonly state: ShowdownSetupState
  readonly onChange: (next: ShowdownSetupState) => void
  readonly challenge: ShowdownChallenge
  readonly objects: readonly WorldObject[]
  readonly characters?: readonly CharacterTemplate[] | undefined
}

const LUCK_LABELS: Readonly<Record<LuckPresetId, string>> = Object.freeze({
  disabled: 'No luck (deterministic)',
  low: 'Gentle luck',
  moderate: 'Balanced luck',
  high: 'Wild luck',
  custom: 'Custom probabilities',
})

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

function percent(value: number): string {
  return `${Math.round(value * 100)}%`
}

export function ShowdownAdvancedPanel({
  state,
  onChange,
  challenge,
  objects,
  characters,
}: ShowdownAdvancedPanelProps) {
  const [showCustomLuck, setShowCustomLuck] = useState(false)
  const [showNoise, setShowNoise] = useState(false)
  const [showEvolution, setShowEvolution] = useState(false)
  const [showWorldObjects, setShowWorldObjects] = useState(false)
  const activeCharacters = characters ?? state.characters
  const fields = useMemo(() => showdownWorldObjectFields(challenge.id, objects), [challenge.id, objects])
  const applicability = useMemo(
    () => applicableShowdownPreset(state.uncertainty.preset, objects),
    [state.uncertainty.preset, objects],
  )
  const applicableKinds = new Set(challenge.applicableObjectKinds)
  const visibleFields = fields.filter(field => applicableKinds.has(field.kind))
  const interactive = visibleFields.filter(field => field.actionIds.some(id => id !== 'walk' && id !== 'wait'))

  function patchUncertainty(patch: Partial<ShowdownUncertaintySettings>) {
    onChange({ ...state, uncertainty: { ...state.uncertainty, ...patch } })
  }
  function patchEvolution(patch: Partial<ShowdownEvolutionSettings>) {
    onChange({ ...state, evolution: { ...state.evolution, ...patch } })
  }
  function patchWorldObjects(patch: Partial<ShowdownWorldObjectSettings>) {
    onChange({ ...state, worldObjects: { ...state.worldObjects, ...patch } })
  }
  function selectPreset(preset: LuckPresetId) {
    const profile = LUCK_PRESET_PROFILES[preset === 'custom' ? 'moderate' : preset]
    patchUncertainty({
      preset,
      probabilities: defaultUncertaintyProbabilities(profile.probability),
      severity: profile.severity,
      durationTicks: profile.durationTicks > 0 ? profile.durationTicks : 180,
      cooldownTicks: profile.cooldownTicks,
      environmentVariability: preset === 'disabled' ? 0 : 1,
      ...(preset === 'disabled'
        ? { perceptionNoise: 0, choiceNoise: 0, executionFailure: 0 }
        : {}),
    })
    if (preset === 'custom') setShowCustomLuck(true)
  }
  function toggleEligibleObject(objectId: string) {
    const current = new Set(state.worldObjects.eligibleObjectIds)
    if (current.has(objectId)) current.delete(objectId)
    else current.add(objectId)
    patchWorldObjects({ eligibleObjectIds: [...current] })
  }
  function toggleTargetedObject(objectId: string) {
    const current = new Set(state.worldObjects.targetedObjectIds)
    if (current.has(objectId)) current.delete(objectId)
    else current.add(objectId)
    patchWorldObjects({ targetedObjectIds: [...current] })
  }

  return (
    <div className="showdown-advanced" aria-label="Advanced showdown settings">
      <details className="showdown-disclosure" open={showCustomLuck} onToggle={event => setShowCustomLuck(event.currentTarget.open)}>
        <summary>
          Luck and uncertainty presets
        </summary>
        <div className="showdown-field-grid">
          <label className="showdown-field">
            <span>Luck preset</span>
            <select
              aria-label="Luck preset"
              value={state.uncertainty.preset}
              onChange={event => selectPreset(event.target.value as LuckPresetId)}
            >
              {SHOWDOWN_LUCK_PRESET_IDS.map(id => (
                <option key={id} value={id}>{LUCK_LABELS[id]}</option>
              ))}
            </select>
          </label>
          <p className="showdown-hint" role="status">
            {state.uncertainty.preset === 'disabled'
              ? LUCK_PRESET_PROFILES.disabled.description
              : state.uncertainty.preset === 'custom'
                ? 'Set each event probability, severity, duration and cooldown below.'
                : `${LUCK_PRESET_PROFILES[state.uncertainty.preset].description} · ${applicability.relevantKinds.length} event kinds apply to this map.`}
          </p>
        </div>

        {state.uncertainty.preset === 'custom' && (
          <div className="showdown-subgrid" aria-label="Custom uncertainty probabilities">
            {UNCERTAINTY_KINDS.map(kind => (
              <label className="showdown-field" key={kind.id}>
                <span>{kind.label} probability</span>
                <input
                  aria-label={`${kind.label} probability`}
                  type="number"
                  min={0}
                  max={1}
                  step={0.01}
                  value={state.uncertainty.probabilities[kind.id]}
                  onChange={event => patchUncertainty({
                    probabilities: {
                      ...state.uncertainty.probabilities,
                      [kind.id]: clampUnit(Number(event.target.value)),
                    },
                  })}
                />
              </label>
            ))}
            <label className="showdown-field">
              <span>Event severity</span>
              <input
                aria-label="Event severity"
                type="number"
                min={0}
                max={1}
                step={0.05}
                value={state.uncertainty.severity}
                onChange={event => patchUncertainty({ severity: clampUnit(Number(event.target.value)) })}
              />
            </label>
            <label className="showdown-field">
              <span>Event duration (ticks)</span>
              <input
                aria-label="Event duration"
                type="number"
                min={1}
                max={1800}
                step={10}
                value={state.uncertainty.durationTicks}
                onChange={event => patchUncertainty({ durationTicks: Number(event.target.value) })}
              />
            </label>
            <label className="showdown-field">
              <span>Event cooldown (ticks)</span>
              <input
                aria-label="Event cooldown"
                type="number"
                min={0}
                max={3600}
                step={10}
                value={state.uncertainty.cooldownTicks}
                onChange={event => patchUncertainty({ cooldownTicks: Number(event.target.value) })}
              />
            </label>
          </div>
        )}

        {state.uncertainty.preset !== 'disabled' && (
          <details className="showdown-disclosure" open={showNoise} onToggle={event => setShowNoise(event.currentTarget.open)}>
            <summary>
              Advanced uncertainty channels
            </summary>
            <div className="showdown-subgrid">
              {([
                ['Environment variability', 'environmentVariability'],
                ['Perception noise', 'perceptionNoise'],
                ['Choice noise', 'choiceNoise'],
                ['Execution failure', 'executionFailure'],
              ] as const).map(([label, key]) => (
                <label className="showdown-field" key={key}>
                  <span>{label}</span>
                  <input
                    aria-label={label}
                    type="number"
                    min={0}
                    max={1}
                    step={0.05}
                    value={state.uncertainty[key]}
                    onChange={event => {
                      const value = clampUnit(Number(event.target.value))
                      if (key === 'environmentVariability') patchUncertainty({ environmentVariability: value })
                      else if (key === 'perceptionNoise') patchUncertainty({ perceptionNoise: value })
                      else if (key === 'choiceNoise') patchUncertainty({ choiceNoise: value })
                      else patchUncertainty({ executionFailure: value })
                    }}
                  />
                </label>
              ))}
              <label className="showdown-check">
                <input
                  aria-label="Enable individual luck modifiers"
                  type="checkbox"
                  checked={state.uncertainty.individualModifiersEnabled}
                  onChange={event => patchUncertainty({ individualModifiersEnabled: event.target.checked })}
                />
                <span>Individual luck modifiers</span>
              </label>
              {state.uncertainty.individualModifiersEnabled && activeCharacters.length > 0 && (
                <div className="showdown-subgrid" aria-label="Individual luck adjustments">
                  {activeCharacters.map(character => (
                    <label className="showdown-field" key={character.id}>
                      <span>{character.name} luck adjustment</span>
                      <input
                        aria-label={`${character.name} luck adjustment`}
                        type="number"
                        min={-0.5}
                        max={0.5}
                        step={0.05}
                        value={state.uncertainty.individualModifiers[character.id] ?? 0}
                        onChange={event => {
                          const raw = Number(event.target.value)
                          const clamped = Number.isFinite(raw) ? Math.min(0.5, Math.max(-0.5, raw)) : 0
                          patchUncertainty({
                            individualModifiers: {
                              ...state.uncertainty.individualModifiers,
                              [character.id]: clamped,
                            },
                          })
                        }}
                      />
                    </label>
                  ))}
                </div>
              )}
            </div>
          </details>
        )}
      </details>

      <details className="showdown-disclosure" open={showEvolution} onToggle={event => setShowEvolution(event.currentTarget.open)}>
        <summary>
          Learning and evolution pacing
        </summary>
        <div className="showdown-field-grid">
          <label className="showdown-check">
            <input
              aria-label="Enable learning"
              type="checkbox"
              checked={state.evolution.learningEnabled}
              onChange={event => patchEvolution({ learningEnabled: event.target.checked })}
            />
            <span>Adaptive learning</span>
          </label>
          <label className="showdown-check">
            <input
              aria-label="Enable evolution"
              type="checkbox"
              checked={state.evolution.evolutionEnabled}
              onChange={event => patchEvolution({ evolutionEnabled: event.target.checked })}
            />
            <span>Runtime evolution</span>
          </label>
          <label className="showdown-field">
            <span>Evolution pacing</span>
            <select
              aria-label="Evolution pacing"
              value={state.evolution.evolutionPacing}
              onChange={event => patchEvolution({
                evolutionPacing: event.target.value as ShowdownEvolutionPacingMode,
              })}
            >
              {SHOWDOWN_EVOLUTION_PACING_MODES.map(mode => (
                <option key={mode} value={mode}>{SHOWDOWN_EVOLUTION_PACING_LABELS[mode]}</option>
              ))}
            </select>
          </label>
          <label className="showdown-field">
            <span>Learning rate ({percent(state.evolution.learningRate)})</span>
            <input
              aria-label="Learning rate"
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={state.evolution.learningRate}
              onChange={event => patchEvolution({ learningRate: clampUnit(Number(event.target.value)) })}
            />
          </label>
          <label className="showdown-field">
            <span>Learning retention ({percent(state.evolution.learningRetention)})</span>
            <input
              aria-label="Learning retention"
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={state.evolution.learningRetention}
              onChange={event => patchEvolution({ learningRetention: clampUnit(Number(event.target.value)) })}
            />
          </label>
        </div>
        {state.evolution.evolutionEnabled && state.evolution.evolutionPacing !== 'disabled' && (
          <div className="showdown-subgrid">
            <label className="showdown-field">
              <span>Minimum evidence</span>
              <input
                aria-label="Minimum evidence"
                type="number"
                min={1}
                max={112}
                value={state.evolution.minEvidence}
                onChange={event => patchEvolution({ minEvidence: Number(event.target.value) })}
              />
            </label>
            <label className="showdown-field">
              <span>Evolution cooldown (ticks)</span>
              <input
                aria-label="Evolution cooldown"
                type="number"
                min={1}
                value={state.evolution.cooldownTicks}
                onChange={event => patchEvolution({ cooldownTicks: Number(event.target.value) })}
              />
            </label>
            <label className="showdown-field">
              <span>Maximum trait delta</span>
              <input
                aria-label="Maximum trait delta"
                type="number"
                min={0}
                max={1}
                step={0.01}
                value={state.evolution.maxDelta}
                onChange={event => patchEvolution({ maxDelta: clampUnit(Number(event.target.value)) })}
              />
            </label>
          </div>
        )}
      </details>

      <details className="showdown-disclosure" open={showWorldObjects} onToggle={event => setShowWorldObjects(event.currentTarget.open)}>
        <summary>
          Applicable world-object settings ({visibleFields.length})
        </summary>
        {visibleFields.length > 0 ? (
          <>
            <ul className="showdown-object-list" aria-label="Applicable world objects">
              {visibleFields.map(field => (
                <li key={field.objectId}>
                  <strong>{field.label}</strong> · {field.kind}
                  {field.timed ? ' · timed' : ''}{field.zoned ? ' · zoned' : ''}
                  {field.actionIds.length > 0 ? ` · actions: ${field.actionIds.join(', ')}` : ''}
                </li>
              ))}
            </ul>
            <div className="showdown-field-grid">
              <label className="showdown-check">
                <input
                  aria-label="Limit luck to selected objects"
                  type="checkbox"
                  checked={state.worldObjects.eligibilityEnabled}
                  onChange={event => patchWorldObjects({ eligibilityEnabled: event.target.checked })}
                />
                <span>Limit luck events to selected objects</span>
              </label>
              <label className="showdown-check">
                <input
                  aria-label="Enable V3 world actions"
                  type="checkbox"
                  checked={state.worldObjects.worldActionsEnabled}
                  onChange={event => patchWorldObjects({ worldActionsEnabled: event.target.checked })}
                />
                <span>Enable probabilistic world interactions</span>
              </label>
            </div>
            {state.worldObjects.eligibilityEnabled && (
              <>
                <p className="showdown-hint">Leaving all objects unchecked excludes every object from world luck events.</p>
                <div className="showdown-check-grid" aria-label="Eligible objects">
                  {visibleFields.map(field => (
                    <label className="showdown-check" key={`eligible-${field.objectId}`}>
                      <input
                        type="checkbox"
                        checked={state.worldObjects.eligibleObjectIds.includes(field.objectId)}
                        onChange={() => toggleEligibleObject(field.objectId)}
                      />
                      <span>{field.label}</span>
                    </label>
                  ))}
                </div>
              </>
            )}
            {state.worldObjects.worldActionsEnabled && interactive.length > 0 && (
              <div className="showdown-subgrid">
                <p className="showdown-hint">Applies when success probability is below 1 or specific targets are selected.</p>
                <label className="showdown-field">
                  <span>World action success probability</span>
                  <input
                    aria-label="World action success probability"
                    type="number"
                    min={0}
                    max={1}
                    step={0.05}
                    value={state.worldObjects.worldActionSuccessProbability}
                    onChange={event => patchWorldObjects({
                      worldActionSuccessProbability: clampUnit(Number(event.target.value)),
                    })}
                  />
                </label>
                <label className="showdown-field">
                  <span>World action cooldown (ticks)</span>
                  <input
                    aria-label="World action cooldown"
                    type="number"
                    min={0}
                    step={10}
                    value={state.worldObjects.worldActionCooldownTicks}
                    onChange={event => patchWorldObjects({
                      worldActionCooldownTicks: Number(event.target.value),
                    })}
                  />
                </label>
                <div className="showdown-check-grid" aria-label="World action targets">
                  {interactive.map(field => (
                    <label className="showdown-check" key={`target-${field.objectId}`}>
                      <input
                        type="checkbox"
                        checked={state.worldObjects.targetedObjectIds.includes(field.objectId)}
                        onChange={() => toggleTargetedObject(field.objectId)}
                      />
                      <span>{field.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            )}
          </>
        ) : (
          <p className="showdown-hint">This challenge exposes no configurable world objects.</p>
        )}
      </details>
    </div>
  )
}
