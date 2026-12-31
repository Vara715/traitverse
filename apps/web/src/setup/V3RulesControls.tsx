import { useId, useState } from 'react'
import {
  LUCK_PRESET_PROFILES,
  SHOWDOWN_EVOLUTION_PACING_LABELS,
  SHOWDOWN_EVOLUTION_PACING_MODES,
  SHOWDOWN_LUCK_PRESET_IDS,
  UNCERTAINTY_KINDS,
  applicableShowdownPreset,
  buildShowdownV3Options,
  createDefaultShowdownUncertainty,
  defaultUncertaintyProbabilities,
} from '@traitverse/content/scenarios/showdown/index'
import type {
  LuckPresetId,
  ShowdownEvolutionPacingMode,
  ShowdownEvolutionSettings,
  ShowdownUncertaintySettings,
  ShowdownWorldObjectSettings,
} from '@traitverse/content/scenarios/showdown/index'
import type { WorldObject } from '@traitverse/schema/index'

export interface V3RulesPatch {
  readonly uncertainty?: ShowdownUncertaintySettings | undefined
  readonly evolution?: ShowdownEvolutionSettings | undefined
  readonly worldObjects?: ShowdownWorldObjectSettings | undefined
}

export interface V3RulesControlsProps {
  readonly uncertainty: ShowdownUncertaintySettings
  readonly evolution: ShowdownEvolutionSettings
  readonly worldObjects: ShowdownWorldObjectSettings
  readonly objects: readonly WorldObject[]
  readonly onChange: (patch: V3RulesPatch) => void
  readonly error?: string | null | undefined
}

const LUCK_LABELS: Readonly<Record<LuckPresetId, string>> = Object.freeze({
  disabled: 'No luck',
  low: 'Gentle luck',
  moderate: 'Balanced luck',
  high: 'Wild luck',
  custom: 'Custom probabilities',
})

function clampUnit(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0
}

export function V3RulesControls({
  uncertainty,
  evolution,
  worldObjects,
  objects,
  onChange,
  error: externalError,
}: V3RulesControlsProps) {
  const [showV3, setShowV3] = useState(false)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [validationError, setValidationError] = useState<string | null>(null)
  const v3BodyId = useId()
  const advancedBodyId = useId()
  const applicability = applicableShowdownPreset(uncertainty.preset, objects)
  const interactiveObjects = objects.filter(object =>
    object.actionIds.some(id => id !== 'walk' && id !== 'wait'))
  const displayedError = externalError ?? validationError

  function validateAndEmit(next: {
    readonly uncertainty: ShowdownUncertaintySettings
    readonly evolution: ShowdownEvolutionSettings
    readonly worldObjects: ShowdownWorldObjectSettings
  }, patch: V3RulesPatch) {
    try {
      buildShowdownV3Options({ ...next, objects })
      setValidationError(null)
    } catch (error) {
      setValidationError(error instanceof Error ? error.message : 'Invalid V3 settings.')
    }
    onChange(patch)
  }
  function patchUncertainty(patch: Partial<ShowdownUncertaintySettings>) {
    const next = { ...uncertainty, ...patch }
    validateAndEmit({ uncertainty: next, evolution, worldObjects }, { uncertainty: next })
  }
  function patchEvolution(patch: Partial<ShowdownEvolutionSettings>) {
    const next = { ...evolution, ...patch }
    validateAndEmit({ uncertainty, evolution: next, worldObjects }, { evolution: next })
  }
  function patchWorldObjects(patch: Partial<ShowdownWorldObjectSettings>) {
    const next = { ...worldObjects, ...patch }
    validateAndEmit({ uncertainty, evolution, worldObjects: next }, { worldObjects: next })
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
    if (preset === 'custom') {
      setShowV3(true)
      setShowAdvanced(true)
    }
  }

  return (
    <section aria-label="V3 luck, uncertainty and evolution" className="mt-3 rounded-lg border border-stone-200 bg-white p-3">
      <button
        type="button"
        aria-expanded={showV3}
        aria-controls={v3BodyId}
        onClick={() => setShowV3(open => !open)}
        className="flex w-full cursor-pointer items-center justify-between gap-2 text-left text-xs font-semibold uppercase tracking-wide text-stone-700"
      >
        <span>V3 luck presets, uncertainty &amp; evolution pacing</span>
        <span aria-hidden="true">{showV3 ? '▾' : '▸'}</span>
      </button>
      <div id={v3BodyId} hidden={!showV3}>
      <div className="mt-3 grid gap-3 text-xs text-stone-700 sm:grid-cols-2 lg:grid-cols-3">
        <label className="flex min-w-0 flex-col gap-1">
          <span>Luck preset</span>
          <select
            aria-label="V3 luck preset"
            value={uncertainty.preset}
            onChange={event => selectPreset(event.target.value as LuckPresetId)}
            className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs"
          >
            {SHOWDOWN_LUCK_PRESET_IDS.map(id => <option key={id} value={id}>{LUCK_LABELS[id]}</option>)}
          </select>
        </label>
        <label className="flex min-w-0 flex-col gap-1">
          <span>Evolution pacing</span>
          <select
            aria-label="V3 evolution pacing"
            value={evolution.evolutionPacing}
            onChange={event => {
              const pacing = event.target.value as ShowdownEvolutionPacingMode
              patchEvolution({
                evolutionPacing: pacing,
                evolutionEnabled: pacing !== 'disabled' && evolution.evolutionEnabled,
              })
            }}
            className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs"
          >
            {SHOWDOWN_EVOLUTION_PACING_MODES.map(mode => (
              <option key={mode} value={mode}>{SHOWDOWN_EVOLUTION_PACING_LABELS[mode]}</option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2">
          <input
            aria-label="V3 learning enabled"
            type="checkbox"
            checked={evolution.learningEnabled}
            onChange={event => patchEvolution({ learningEnabled: event.target.checked })}
          />
          <span>Adaptive learning</span>
        </label>
        <label className="flex items-center gap-2">
          <input
            aria-label="V3 evolution enabled"
            type="checkbox"
            checked={evolution.evolutionEnabled && evolution.evolutionPacing !== 'disabled'}
            disabled={evolution.evolutionPacing === 'disabled'}
            onChange={event => patchEvolution({ evolutionEnabled: event.target.checked })}
          />
          <span>Runtime evolution</span>
        </label>
      </div>
      <p className="mt-2 text-xs text-stone-500">
        {uncertainty.preset === 'disabled'
          ? LUCK_PRESET_PROFILES.disabled.description
          : `${LUCK_PRESET_PROFILES[uncertainty.preset === 'custom' ? 'moderate' : uncertainty.preset].description} · ${applicability.relevantKinds.length} event kinds apply to the selected objects.`}
      </p>
      <section
        aria-label="Advanced V3 parameters"
        className="mt-2 rounded-lg border border-stone-200 bg-stone-50 p-3"
      >
        <button
          type="button"
          aria-expanded={showAdvanced}
          aria-controls={advancedBodyId}
          onClick={() => setShowAdvanced(open => !open)}
          className="flex w-full cursor-pointer items-center justify-between gap-2 text-left text-xs font-semibold text-stone-700"
        >
          <span>Custom probabilities, noise &amp; applicable world objects</span>
          <span aria-hidden="true">{showAdvanced ? '▾' : '▸'}</span>
        </button>
        <div id={advancedBodyId} hidden={!showAdvanced}>
        <div className="mt-3 grid gap-3 text-xs text-stone-700 sm:grid-cols-2 lg:grid-cols-3">
          {uncertainty.preset === 'custom' && UNCERTAINTY_KINDS.map(kind => (
            <label className="flex min-w-0 flex-col gap-1" key={kind.id}>
              <span>{kind.label} probability</span>
              <input
                aria-label={`V3 ${kind.label} probability`}
                type="number"
                min={0}
                max={1}
                step={0.01}
                value={uncertainty.probabilities[kind.id]}
                onChange={event => patchUncertainty({
                  probabilities: {
                    ...uncertainty.probabilities,
                    [kind.id]: clampUnit(Number(event.target.value)),
                  },
                })}
                className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs"
              />
            </label>
          ))}
          {uncertainty.preset === 'custom' && (
            <>
              <label className="flex min-w-0 flex-col gap-1">
                <span>Event severity</span>
                <input
                  aria-label="V3 event severity"
                  type="number"
                  min={0}
                  max={1}
                  step={0.05}
                  value={uncertainty.severity}
                  onChange={event => patchUncertainty({ severity: clampUnit(Number(event.target.value)) })}
                  className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs"
                />
              </label>
              <label className="flex min-w-0 flex-col gap-1">
                <span>Event duration (ticks)</span>
                <input
                  aria-label="V3 event duration"
                  type="number"
                  min={1}
                  max={1800}
                  value={uncertainty.durationTicks}
                  onChange={event => patchUncertainty({ durationTicks: Number(event.target.value) })}
                  className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs"
                />
              </label>
              <label className="flex min-w-0 flex-col gap-1">
                <span>Event cooldown (ticks)</span>
                <input
                  aria-label="V3 event cooldown"
                  type="number"
                  min={0}
                  max={3600}
                  value={uncertainty.cooldownTicks}
                  onChange={event => patchUncertainty({ cooldownTicks: Number(event.target.value) })}
                  className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs"
                />
              </label>
            </>
          )}
          <label className="flex min-w-0 flex-col gap-1">
            <span>Environment variability</span>
            <input
              aria-label="V3 environment variability"
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={uncertainty.environmentVariability}
              onChange={event => patchUncertainty({ environmentVariability: clampUnit(Number(event.target.value)) })}
              className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs"
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1">
            <span>Perception noise</span>
            <input
              aria-label="V3 perception noise"
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={uncertainty.perceptionNoise}
              onChange={event => patchUncertainty({ perceptionNoise: clampUnit(Number(event.target.value)) })}
              className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs"
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1">
            <span>Choice noise</span>
            <input
              aria-label="V3 choice noise"
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={uncertainty.choiceNoise}
              onChange={event => patchUncertainty({ choiceNoise: clampUnit(Number(event.target.value)) })}
              className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs"
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1">
            <span>Execution failure</span>
            <input
              aria-label="V3 execution failure"
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={uncertainty.executionFailure}
              onChange={event => patchUncertainty({ executionFailure: clampUnit(Number(event.target.value)) })}
              className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs"
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1">
            <span>Learning rate</span>
            <input
              aria-label="V3 learning rate"
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={evolution.learningRate}
              onChange={event => patchEvolution({ learningRate: clampUnit(Number(event.target.value)) })}
              className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs"
            />
          </label>
          <label className="flex min-w-0 flex-col gap-1">
            <span>Learning retention</span>
            <input
              aria-label="V3 learning retention"
              type="number"
              min={0}
              max={1}
              step={0.05}
              value={evolution.learningRetention}
              onChange={event => patchEvolution({ learningRetention: clampUnit(Number(event.target.value)) })}
              className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs"
            />
          </label>
          {evolution.evolutionEnabled && evolution.evolutionPacing !== 'disabled' && (
            <>
              <label className="flex min-w-0 flex-col gap-1">
                <span>Minimum evidence</span>
                <input
                  aria-label="V3 evolution minimum evidence"
                  type="number"
                  min={1}
                  max={112}
                  value={evolution.minEvidence}
                  onChange={event => patchEvolution({ minEvidence: Number(event.target.value) })}
                  className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs"
                />
              </label>
              <label className="flex min-w-0 flex-col gap-1">
                <span>Evolution cooldown (ticks)</span>
                <input
                  aria-label="V3 evolution cooldown"
                  type="number"
                  min={1}
                  value={evolution.cooldownTicks}
                  onChange={event => patchEvolution({ cooldownTicks: Number(event.target.value) })}
                  className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs"
                />
              </label>
              <label className="flex min-w-0 flex-col gap-1">
                <span>Maximum trait delta</span>
                <input
                  aria-label="V3 evolution max delta"
                  type="number"
                  min={0}
                  max={1}
                  step={0.01}
                  value={evolution.maxDelta}
                  onChange={event => patchEvolution({ maxDelta: clampUnit(Number(event.target.value)) })}
                  className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs"
                />
              </label>
            </>
          )}
          <label className="flex items-center gap-2">
            <input
              aria-label="V3 limit luck to selected objects"
              type="checkbox"
              checked={worldObjects.eligibilityEnabled}
              onChange={event => patchWorldObjects({ eligibilityEnabled: event.target.checked })}
            />
            <span>Limit luck events to selected objects</span>
          </label>
          {interactiveObjects.length > 0 && (
            <label className="flex items-center gap-2">
              <input
                aria-label="V3 enable probabilistic world actions"
                type="checkbox"
                checked={worldObjects.worldActionsEnabled}
                onChange={event => patchWorldObjects({ worldActionsEnabled: event.target.checked })}
              />
              <span>Probabilistic world interactions</span>
            </label>
          )}
        </div>
        {worldObjects.eligibilityEnabled && objects.length > 0 && (
          <div className="mt-3 flex flex-wrap gap-2" aria-label="V3 eligible objects">
            {objects.map(object => (
              <label className="flex items-center gap-1" key={`v3-eligible-${object.id}`}>
                <input
                  type="checkbox"
                  checked={worldObjects.eligibleObjectIds.includes(object.id)}
                  onChange={() => {
                    const set = new Set(worldObjects.eligibleObjectIds)
                    if (set.has(object.id)) set.delete(object.id)
                    else set.add(object.id)
                    patchWorldObjects({ eligibleObjectIds: [...set] })
                  }}
                />
                <span>{object.id}</span>
              </label>
            ))}
          </div>
        )}
        {worldObjects.worldActionsEnabled && interactiveObjects.length > 0 && (
          <div className="mt-3 space-y-2">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="flex min-w-0 flex-col gap-1">
                <span>World action success probability</span>
                <input
                  aria-label="V3 world action success probability"
                  type="number"
                  min={0}
                  max={1}
                  step={0.05}
                  value={worldObjects.worldActionSuccessProbability}
                  onChange={event => patchWorldObjects({
                    worldActionSuccessProbability: clampUnit(Number(event.target.value)),
                  })}
                  className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs"
                />
              </label>
              <label className="flex min-w-0 flex-col gap-1">
                <span>World action cooldown (ticks)</span>
                <input
                  aria-label="V3 world action cooldown"
                  type="number"
                  min={0}
                  step={10}
                  value={worldObjects.worldActionCooldownTicks}
                  onChange={event => patchWorldObjects({
                    worldActionCooldownTicks: Number(event.target.value),
                  })}
                  className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs"
                />
              </label>
            </div>
            <div className="flex flex-wrap gap-2" aria-label="V3 world action targets">
              {interactiveObjects.map(object => (
                <label className="flex items-center gap-1" key={`v3-target-${object.id}`}>
                  <input
                    type="checkbox"
                    checked={worldObjects.targetedObjectIds.includes(object.id)}
                    onChange={() => {
                      const set = new Set(worldObjects.targetedObjectIds)
                      if (set.has(object.id)) set.delete(object.id)
                      else set.add(object.id)
                      patchWorldObjects({ targetedObjectIds: [...set] })
                    }}
                  />
                  <span>{object.id}</span>
                </label>
              ))}
            </div>
          </div>
        )}
        {displayedError && <p role="alert" className="mt-2 text-xs text-rose-800">{displayedError}</p>}
        </div>
      </section>
      </div>
    </section>
  )
}

export function defaultV3RulesSettings(): {
  readonly uncertainty: ShowdownUncertaintySettings
  readonly evolution: ShowdownEvolutionSettings
  readonly worldObjects: ShowdownWorldObjectSettings
} {
  return {
    uncertainty: createDefaultShowdownUncertainty('moderate'),
    evolution: {
      learningEnabled: true,
      learningRate: 0.25,
      learningRetention: 0.9,
      evolutionEnabled: false,
      evolutionPacing: 'standard',
      minEvidence: 2,
      cooldownTicks: 30,
      maxDelta: 0.05,
    },
    worldObjects: {
      eligibilityEnabled: false,
      eligibleObjectIds: [],
      worldActionsEnabled: false,
      worldActionSuccessProbability: 1,
      worldActionCooldownTicks: 60,
      targetedObjectIds: [],
    },
  }
}
