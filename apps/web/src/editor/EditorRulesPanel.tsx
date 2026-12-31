import { useState } from 'react'
import { DEFAULT_CUSTOM_EMERGENCE_PACK } from '@traitverse/content/catalog/extensions'
import {
  buildShowdownV3Options,
  readShowdownV3Settings,
} from '@traitverse/content/scenarios/showdown/index'
import type {
  ShowdownEvolutionSettings,
  ShowdownUncertaintySettings,
  ShowdownWorldObjectSettings,
} from '@traitverse/content/scenarios/showdown/index'
import { V3RulesControls } from '../setup/V3RulesControls'
import type { V3RulesPatch } from '../setup/V3RulesControls'
import type {
  CatalogCompletionCondition,
  CatalogObjectiveMode,
  CatalogTiePolicy,
  CourseRecoverySpec,
} from '@traitverse/content/catalog/types'
import type {
  CustomEmergenceRuleSpec,
  ExtensionSocialStrategyId,
  LongDurationSpec,
  TeamStrategySpec,
  TimedObjectSpec,
  ZoneRuleSpec,
} from '@traitverse/content/catalog/extensions'
import { ensureDraftExtensions, ensureDraftRuleset } from './draft'
import type { EditorAction, EditorDraft } from './types'

const OBJECTIVE_MODES: readonly CatalogObjectiveMode[] = [
  'completionOrder',
  'progress',
  'score',
  'teamObjective',
  'lastActive',
]

const COMPLETION_CONDITIONS: readonly CatalogCompletionCondition[] = [
  'allActiveFinished',
  'firstFinished',
  'teamCompleted',
  'allTeamsCompleted',
  'lastActive',
  'never',
]

const TIE_POLICIES: readonly CatalogTiePolicy[] = ['competition', 'dense']

const STRATEGY_IDS: readonly ExtensionSocialStrategyId[] = [
  'cooperative',
  'balanced',
  'competitive',
  'opportunistic',
  'solo',
  'teamFirst',
]

function parsePositiveInt(raw: string, fallback: number): number {
  const n = Math.floor(Number(raw))
  return Number.isFinite(n) && n >= 1 ? n : fallback
}

function parseNonNegInt(raw: string, fallback: number): number {
  const n = Math.floor(Number(raw))
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

export interface EditorRulesPanelProps {
  readonly draft: EditorDraft
  readonly onDispatch: (action: EditorAction) => void
}

export function EditorRulesPanel({ draft, onDispatch }: EditorRulesPanelProps) {
  const ruleset = ensureDraftRuleset(draft)
  const extensions = ensureDraftExtensions(draft)
  const end = ruleset.endConditions
  const recovery: CourseRecoverySpec = ruleset.recoveryPolicy
  const longDuration: LongDurationSpec = extensions.longDuration
  const availableObjects = draft.objects
  const teams = draft.teams ?? ruleset.teams
  const [v3Settings, setV3Settings] = useState(() => readShowdownV3Settings(draft.v3, availableObjects))
  const [v3Error, setV3Error] = useState<string | null>(null)
  const [prevDraftV3, setPrevDraftV3] = useState(draft.v3)
  const [lastEmittedV3, setLastEmittedV3] = useState(draft.v3)

  if (draft.v3 !== prevDraftV3) {
    setPrevDraftV3(draft.v3)
    if (draft.v3 !== lastEmittedV3) {
      setLastEmittedV3(draft.v3)
      setV3Settings(readShowdownV3Settings(draft.v3, availableObjects))
      setV3Error(null)
    }
  }

  const handleV3Change = (patch: V3RulesPatch) => {
    const next: {
      uncertainty: ShowdownUncertaintySettings
      evolution: ShowdownEvolutionSettings
      worldObjects: ShowdownWorldObjectSettings
    } = {
      uncertainty: patch.uncertainty ?? v3Settings.uncertainty,
      evolution: patch.evolution ?? v3Settings.evolution,
      worldObjects: patch.worldObjects ?? v3Settings.worldObjects,
    }
    try {
      const v3 = buildShowdownV3Options({
        ...next,
        objects: availableObjects,
        characterIds: draft.characters.map(character => character.id),
      })
      setV3Settings(next)
      setLastEmittedV3(v3)
      setV3Error(null)
      onDispatch({ type: 'update-v3', v3 })
    } catch (error) {
      setV3Error(error instanceof Error ? error.message : 'Invalid V3 settings.')
    }
  }

  const handleAddTimedObject = () => {
    const candidate = availableObjects.find(obj => !extensions.timedObjects.some(t => t.objectId === obj.id))
    if (!candidate) return
    const item: TimedObjectSpec = {
      objectId: candidate.id,
      actionId: candidate.actionIds[0] ?? null,
      kind: candidate.kind === 'resource' ? 'resource' : candidate.kind === 'gate' ? 'gate' : 'passage',
      periodTicks: 90,
      openTicks: 45,
      phaseOffsetTicks: 0,
      respawnCooldownTicks: candidate.kind === 'resource' ? 60 : 0,
    }
    onDispatch({ type: 'upsert-timed-object', item })
  }

  const handleAddZoneRule = () => {
    const id = `zone_rule_${extensions.zoneRules.length + 1}`
    const restObj = availableObjects.find(obj => obj.kind === 'rest')
    const rule: ZoneRuleSpec = restObj
      ? {
          id,
          name: 'Recovery Pad Rule',
          kind: 'recover',
          priority: 5,
          when: { op: 'atObject', objectId: restObj.id },
          effects: [{ op: 'changeStat', stat: 'energy', delta: 0.4 }],
          targetObjectId: restObj.id,
          reason: 'restZoneRecovery',
          maxRecoveries: 2,
          recoveryWindowTicks: 120,
          recoveryCooldownTicks: 20,
        }
      : {
          id,
          name: 'Depletion Elimination Rule',
          kind: 'eliminate',
          priority: 10,
          when: { op: 'compareStat', stat: 'energy', cmp: 'eq', value: 0 },
          effects: [],
          targetObjectId: null,
          reason: 'energyDepleted',
          maxRecoveries: 0,
          recoveryWindowTicks: null,
          recoveryCooldownTicks: 0,
        }
    onDispatch({ type: 'upsert-zone-rule', rule })
  }

  const handleAddTeamStrategy = () => {
    const targetTeam = teams[0]?.id ?? 'cobalt'
    const id = `${targetTeam}_strategy_${extensions.teamStrategies.length + 1}`
    const strategy: TeamStrategySpec = {
      id,
      name: `${targetTeam} Strategy`,
      teamId: targetTeam,
      strategyId: 'balanced',
      preferTeamObjectives: true,
      shareCluesWithAllies: true,
      shareCluesWithRivals: false,
      yieldToTeammates: true,
      fallbackToSolo: true,
      cooperationBias: 0.5,
      rivalryTolerance: 0.45,
    }
    onDispatch({ type: 'upsert-team-strategy', strategy })
  }

  const handleAddCustomEmergenceRule = (ruleId: string) => {
    const source = DEFAULT_CUSTOM_EMERGENCE_PACK.rules.find(r => r.id === ruleId)
    if (!source) return
    const rule: CustomEmergenceRuleSpec = {
      id: source.id,
      traitId: source.traitId,
      name: source.name,
      description: source.description,
      enabled: source.enabled,
      minEpisodeCount: source.minEpisodeCount,
      minDistinctTicks: source.minDistinctTicks,
      minSpanTicks: source.minSpanTicks,
      activationThreshold: source.activationThreshold,
      deactivationThreshold: source.deactivationThreshold,
      evidenceWindowTicks: source.evidenceWindowTicks,
      cooldownTicks: source.cooldownTicks,
      stepDelta: source.stepDelta,
      maxIntensity: source.maxIntensity,
    }
    onDispatch({ type: 'upsert-emergence-rule', rule })
  }

  return (
    <details
      aria-label="Advanced rules"
      data-testid="editor-rules-panel"
      className="rounded-lg border border-stone-300 bg-white p-3 shadow-sm"
    >
      <summary className="cursor-pointer text-sm font-bold uppercase tracking-wide text-stone-700">
        Advanced rules
      </summary>
      <div className="mt-3 space-y-4 text-xs text-stone-700">
        <fieldset className="space-y-2 border-t border-stone-200 pt-2">
          <legend className="font-semibold text-stone-800">Scoring, ties &amp; end policy</legend>
          <label className="block">
            Primary mode
            <select
              aria-label="Primary objective mode"
              className="mt-1 w-full rounded border border-stone-300 bg-white px-2 py-1 text-xs"
              value={ruleset.primaryMode}
              onChange={(event) => onDispatch({
                type: 'set-primary-mode',
                mode: event.target.value as CatalogObjectiveMode,
              })}
            >
              {OBJECTIVE_MODES.map(mode => <option key={mode} value={mode}>{mode}</option>)}
            </select>
          </label>
          <label className="block">
            Completion condition
            <select
              aria-label="Completion condition"
              className="mt-1 w-full rounded border border-stone-300 bg-white px-2 py-1 text-xs"
              value={end.completionCondition}
              onChange={(event) => onDispatch({
                type: 'update-end-conditions',
                patch: { completionCondition: event.target.value as CatalogCompletionCondition },
              })}
            >
              {COMPLETION_CONDITIONS.map(cond => <option key={cond} value={cond}>{cond}</option>)}
            </select>
          </label>
          <label className="block">
            Tie policy
            <select
              aria-label="Tie policy"
              className="mt-1 w-full rounded border border-stone-300 bg-white px-2 py-1 text-xs"
              value={end.tiePolicy}
              onChange={(event) => onDispatch({
                type: 'update-end-conditions',
                patch: { tiePolicy: event.target.value as CatalogTiePolicy },
              })}
            >
              {TIE_POLICIES.map(policy => <option key={policy} value={policy}>{policy}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-2">
            <input
              aria-label="Allow manual stop"
              type="checkbox"
              checked={end.allowManualStop}
              onChange={(event) => onDispatch({
                type: 'update-end-conditions',
                patch: { allowManualStop: event.target.checked },
              })}
            />
            Allow manual stop
          </label>
          <label className="flex items-center gap-2">
            <input
              aria-label="Unlimited run"
              type="checkbox"
              checked={end.tickLimit === null}
              onChange={(event) => onDispatch({
                type: 'update-end-conditions',
                patch: {
                  tickLimit: event.target.checked ? null : 1800,
                  completionCondition: event.target.checked ? 'never' : 'allActiveFinished',
                },
              })}
            />
            Unlimited run (tickLimit: null)
          </label>
        </fieldset>

        <fieldset className="space-y-2 border-t border-stone-200 pt-2">
          <legend className="font-semibold text-stone-800">Recovery policy</legend>
          <label className="flex items-center gap-2">
            <input
              aria-label="Enable recovery"
              type="checkbox"
              checked={recovery.enabled}
              onChange={(event) => onDispatch({
                type: 'update-recovery-policy',
                patch: {
                  enabled: event.target.checked,
                  maxRecoveriesPerParticipant: event.target.checked ? Math.max(1, recovery.maxRecoveriesPerParticipant) : 0,
                },
              })}
            />
            Enable recovery after elimination
          </label>
          {recovery.enabled ? (
            <div className="grid grid-cols-2 gap-2">
              <label className="block">
                Max recoveries
                <input
                  aria-label="Max recoveries"
                  type="number"
                  min={0}
                  max={16}
                  className="mt-1 w-full rounded border border-stone-300 px-2 py-1"
                  value={recovery.maxRecoveriesPerParticipant}
                  onChange={(event) => onDispatch({
                    type: 'update-recovery-policy',
                    patch: { maxRecoveriesPerParticipant: Math.min(16, parseNonNegInt(event.target.value, 1)) },
                  })}
                />
              </label>
              <label className="block">
                Window ticks
                <input
                  aria-label="Recovery window ticks"
                  type="number"
                  min={1}
                  className="mt-1 w-full rounded border border-stone-300 px-2 py-1"
                  value={recovery.windowTicks ?? 120}
                  onChange={(event) => onDispatch({
                    type: 'update-recovery-policy',
                    patch: { windowTicks: parsePositiveInt(event.target.value, 120) },
                  })}
                />
              </label>
            </div>
          ) : null}
        </fieldset>

        <fieldset className="space-y-2 border-t border-stone-200 pt-2">
          <legend className="font-semibold text-stone-800">Timed objects ({extensions.timedObjects.length})</legend>
          <button
            type="button"
            className="rounded border border-stone-300 bg-stone-50 px-2 py-1 font-medium hover:bg-stone-100"
            onClick={handleAddTimedObject}
          >
            Add timed schedule
          </button>
          {extensions.timedObjects.map(item => (
            <div key={item.objectId} className="space-y-1 rounded border border-stone-200 bg-stone-50 p-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] font-semibold">{item.objectId}</span>
                <button
                  type="button"
                  className="text-[10px] text-red-700 hover:underline"
                  onClick={() => onDispatch({ type: 'remove-timed-object', objectId: item.objectId })}
                >
                  Remove
                </button>
              </div>
              <div className="grid grid-cols-3 gap-1">
                <label className="text-[10px]">
                  Period
                  <input
                    type="number"
                    min={1}
                    className="w-full rounded border border-stone-300 bg-white px-1 py-0.5"
                    value={item.periodTicks}
                    onChange={(event) => {
                      const period = parsePositiveInt(event.target.value, item.periodTicks)
                      onDispatch({
                        type: 'upsert-timed-object',
                        item: {
                          ...item,
                          periodTicks: period,
                          openTicks: Math.min(item.openTicks, period),
                          phaseOffsetTicks: Math.min(item.phaseOffsetTicks, period - 1),
                        },
                      })
                    }}
                  />
                </label>
                <label className="text-[10px]">
                  Open
                  <input
                    type="number"
                    min={1}
                    max={item.periodTicks}
                    className="w-full rounded border border-stone-300 bg-white px-1 py-0.5"
                    value={item.openTicks}
                    onChange={(event) => onDispatch({
                      type: 'upsert-timed-object',
                      item: { ...item, openTicks: Math.min(item.periodTicks, parsePositiveInt(event.target.value, 1)) },
                    })}
                  />
                </label>
                <label className="text-[10px]">
                  Offset
                  <input
                    type="number"
                    min={0}
                    max={Math.max(0, item.periodTicks - 1)}
                    className="w-full rounded border border-stone-300 bg-white px-1 py-0.5"
                    value={item.phaseOffsetTicks}
                    onChange={(event) => onDispatch({
                      type: 'upsert-timed-object',
                      item: { ...item, phaseOffsetTicks: Math.min(item.periodTicks - 1, parseNonNegInt(event.target.value, 0)) },
                    })}
                  />
                </label>
              </div>
            </div>
          ))}
        </fieldset>

        <fieldset className="space-y-2 border-t border-stone-200 pt-2">
          <legend className="font-semibold text-stone-800">Team strategies ({extensions.teamStrategies.length})</legend>
          <button
            type="button"
            className="rounded border border-stone-300 bg-stone-50 px-2 py-1 font-medium hover:bg-stone-100"
            onClick={handleAddTeamStrategy}
          >
            Add team strategy
          </button>
          {extensions.teamStrategies.map(strat => (
            <div key={strat.id} className="space-y-1 rounded border border-stone-200 bg-stone-50 p-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold">{strat.teamId}</span>
                <button
                  type="button"
                  className="text-[10px] text-red-700 hover:underline"
                  onClick={() => onDispatch({ type: 'remove-team-strategy', strategyId: strat.id })}
                >
                  Remove
                </button>
              </div>
              <select
                aria-label={`Strategy for ${strat.teamId}`}
                className="w-full rounded border border-stone-300 bg-white px-1.5 py-1 text-[11px]"
                value={strat.strategyId}
                onChange={(event) => onDispatch({
                  type: 'upsert-team-strategy',
                  strategy: { ...strat, strategyId: event.target.value as ExtensionSocialStrategyId },
                })}
              >
                {STRATEGY_IDS.map(id => <option key={id} value={id}>{id}</option>)}
              </select>
            </div>
          ))}
        </fieldset>

        <fieldset className="space-y-2 border-t border-stone-200 pt-2">
          <legend className="font-semibold text-stone-800">Zone rules ({extensions.zoneRules.length})</legend>
          <button
            type="button"
            className="rounded border border-stone-300 bg-stone-50 px-2 py-1 font-medium hover:bg-stone-100"
            onClick={handleAddZoneRule}
          >
            Add zone rule
          </button>
          {extensions.zoneRules.map(rule => (
            <div key={rule.id} className="flex items-center justify-between rounded border border-stone-200 bg-stone-50 px-2 py-1">
              <span>{rule.name} ({rule.kind})</span>
              <button
                type="button"
                className="text-[10px] text-red-700 hover:underline"
                onClick={() => onDispatch({ type: 'remove-zone-rule', ruleId: rule.id })}
              >
                Remove
              </button>
            </div>
          ))}
        </fieldset>

        <fieldset className="space-y-2 border-t border-stone-200 pt-2">
          <legend className="font-semibold text-stone-800">Custom emergence ({extensions.customEmergenceRules.length})</legend>
          <div className="flex flex-wrap gap-1">
            {DEFAULT_CUSTOM_EMERGENCE_PACK.rules.map(packRule => (
              <button
                key={packRule.id}
                type="button"
                className="rounded border border-stone-300 bg-stone-50 px-2 py-0.5 text-[10px] hover:bg-stone-100"
                onClick={() => handleAddCustomEmergenceRule(packRule.id)}
              >
                + {packRule.traitId}
              </button>
            ))}
          </div>
          {extensions.customEmergenceRules.map(rule => (
            <div key={rule.id} className="flex items-center justify-between gap-2 rounded border border-stone-200 bg-stone-50 px-2 py-1">
              <label className="flex items-center gap-1.5">
                <input
                  type="checkbox"
                  checked={rule.enabled}
                  onChange={(event) => onDispatch({
                    type: 'upsert-emergence-rule',
                    rule: { ...rule, enabled: event.target.checked },
                  })}
                />
                <span>{rule.name}</span>
              </label>
              <button
                type="button"
                className="text-[10px] text-red-700 hover:underline"
                onClick={() => onDispatch({ type: 'remove-emergence-rule', ruleId: rule.id })}
              >
                Remove
              </button>
            </div>
          ))}
        </fieldset>

        <fieldset className="space-y-2 border-t border-stone-200 pt-2">
          <legend className="font-semibold text-stone-800">Long-duration bounds</legend>
          <label className="flex items-center gap-2">
            <input
              aria-label="Enable long-duration compaction"
              type="checkbox"
              checked={longDuration.enabled}
              onChange={(event) => onDispatch({
                type: 'update-long-duration',
                patch: { enabled: event.target.checked },
              })}
            />
            Enable bounded long-duration profile
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="block">
              Checkpoint interval
              <input
                aria-label="Checkpoint interval ticks"
                type="number"
                min={30}
                max={7200}
                className="mt-1 w-full rounded border border-stone-300 px-2 py-1"
                value={longDuration.checkpointIntervalTicks}
                onChange={(event) => onDispatch({
                  type: 'update-long-duration',
                  patch: { checkpointIntervalTicks: Math.min(7200, Math.max(30, parsePositiveInt(event.target.value, 600))) },
                })}
              />
            </label>
            <label className="block">
              Max events
              <input
                aria-label="Max recorded events"
                type="number"
                min={256}
                max={200000}
                className="mt-1 w-full rounded border border-stone-300 px-2 py-1"
                value={longDuration.maxRecordedEvents}
                onChange={(event) => onDispatch({
                  type: 'update-long-duration',
                  patch: { maxRecordedEvents: Math.min(200000, Math.max(256, parsePositiveInt(event.target.value, 4096))) },
                })}
              />
            </label>
          </div>
        </fieldset>
        <V3RulesControls
          objects={availableObjects}
          uncertainty={v3Settings.uncertainty}
          evolution={v3Settings.evolution}
          worldObjects={v3Settings.worldObjects}
          onChange={handleV3Change}
          error={v3Error}
        />
      </div>
    </details>
  )
}
