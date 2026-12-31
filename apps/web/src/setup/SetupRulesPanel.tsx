import type { CatalogObjectiveMode, CatalogTiePolicy } from '@traitverse/content/catalog/types'
import type { ExtensionSocialStrategyId } from '@traitverse/content/catalog/extensions'
import type { V3Options, WorldObject } from '@traitverse/schema/index'
import { V3RulesControls, defaultV3RulesSettings } from './V3RulesControls'
import type { V3RulesPatch } from './V3RulesControls'
import type { ShowdownEvolutionSettings, ShowdownUncertaintySettings, ShowdownWorldObjectSettings } from '@traitverse/content/scenarios/showdown/index'

export interface SetupRulesOverrides {
  readonly primaryMode?: CatalogObjectiveMode | undefined
  readonly tiePolicy?: CatalogTiePolicy | undefined
  readonly allowManualStop?: boolean | undefined
  readonly unlimited?: boolean | undefined
  readonly tickLimit?: number | null | undefined
  readonly recoveryEnabled?: boolean | undefined
  readonly recoveryWindowTicks?: number | null | undefined
  readonly teamStrategyId?: ExtensionSocialStrategyId | undefined
  readonly longDurationEnabled?: boolean | undefined
  readonly checkpointIntervalTicks?: number | undefined
  readonly maxRecordedEvents?: number | undefined
  readonly customEmergenceEnabled?: boolean | undefined
  readonly v3?: V3Options | undefined
}

export interface SetupRulesPanelProps {
  readonly value: SetupRulesOverrides
  readonly onChange: (next: SetupRulesOverrides) => void
  readonly defaultMode?: CatalogObjectiveMode | undefined
  readonly defaultUnlimited?: boolean | undefined
  readonly defaultTickLimit?: number | null | undefined
  readonly objects?: readonly WorldObject[] | undefined
  readonly v3?: {
    readonly uncertainty: ShowdownUncertaintySettings
    readonly evolution: ShowdownEvolutionSettings
    readonly worldObjects: ShowdownWorldObjectSettings
  } | undefined
  readonly onV3Change?: ((patch: V3RulesPatch) => void) | undefined
  readonly v3Error?: string | null | undefined
}

const MODES: readonly CatalogObjectiveMode[] = [
  'completionOrder',
  'progress',
  'score',
  'teamObjective',
  'lastActive',
]

const STRATEGIES: readonly ExtensionSocialStrategyId[] = [
  'cooperative',
  'balanced',
  'competitive',
  'opportunistic',
  'solo',
  'teamFirst',
]

export function SetupRulesPanel({
  value,
  onChange,
  defaultMode = 'completionOrder',
  defaultUnlimited = false,
  defaultTickLimit = 1800,
  objects,
  v3,
  onV3Change,
  v3Error,
}: SetupRulesPanelProps) {
  const mode = value.primaryMode ?? defaultMode
  const unlimited = value.unlimited ?? defaultUnlimited
  const tiePolicy = value.tiePolicy ?? 'competition'
  const allowManualStop = value.allowManualStop ?? true
  const recoveryEnabled = value.recoveryEnabled ?? false
  const recoveryWindowTicks = value.recoveryWindowTicks ?? 120
  const teamStrategyId = value.teamStrategyId ?? 'balanced'
  const longDurationEnabled = value.longDurationEnabled ?? false
  const checkpointIntervalTicks = value.checkpointIntervalTicks ?? 600
  const maxRecordedEvents = value.maxRecordedEvents ?? 4096
  const customEmergenceEnabled = value.customEmergenceEnabled ?? true

  return (
    <details
      aria-label="Mode and runtime rules"
      data-testid="setup-rules-panel"
      className="mt-4 rounded-xl border border-stone-200 bg-stone-50 p-3"
    >
      <summary className="cursor-pointer text-xs font-semibold uppercase tracking-wide text-stone-700">
        Advanced mode rules, recovery &amp; long-duration bounds
      </summary>
      <div className="mt-3 grid gap-3 text-xs text-stone-700 sm:grid-cols-2 lg:grid-cols-3">
        <label className="flex min-w-0 flex-col gap-1">
          <span>Ranking mode</span>
          <select
            aria-label="Setup ranking mode"
            value={mode}
            onChange={(event) => onChange({
              ...value,
              primaryMode: event.target.value as CatalogObjectiveMode,
            })}
            className="min-w-0 rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs"
          >
            {MODES.map(entry => <option key={entry} value={entry}>{entry}</option>)}
          </select>
        </label>
        <label className="flex min-w-0 flex-col gap-1">
          <span>Tie policy</span>
          <select
            aria-label="Setup tie policy"
            value={tiePolicy}
            onChange={(event) => onChange({
              ...value,
              tiePolicy: event.target.value as CatalogTiePolicy,
            })}
            className="min-w-0 rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs"
          >
            <option value="competition">competition (1, 1, 3)</option>
            <option value="dense">dense (1, 1, 2)</option>
          </select>
        </label>
        <label className="flex min-w-0 flex-col gap-1">
          <span>Team / social strategy</span>
          <select
            aria-label="Setup team strategy"
            value={teamStrategyId}
            onChange={(event) => onChange({
              ...value,
              teamStrategyId: event.target.value as ExtensionSocialStrategyId,
            })}
            className="min-w-0 rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs"
          >
            {STRATEGIES.map(id => <option key={id} value={id}>{id}</option>)}
          </select>
        </label>
        <label className="flex items-center gap-2">
          <input
            aria-label="Setup unlimited run"
            type="checkbox"
            checked={unlimited}
            onChange={(event) => onChange({
              ...value,
              unlimited: event.target.checked,
              tickLimit: event.target.checked ? null : (defaultTickLimit ?? 1800),
            })}
          />
          <span>Unlimited run (tickLimit: null)</span>
        </label>
        <label className="flex items-center gap-2">
          <input
            aria-label="Setup allow manual stop"
            type="checkbox"
            checked={allowManualStop}
            onChange={(event) => onChange({ ...value, allowManualStop: event.target.checked })}
          />
          <span>Allow manual stop</span>
        </label>
        <label className="flex items-center gap-2">
          <input
            aria-label="Setup custom emergence pack"
            type="checkbox"
            checked={customEmergenceEnabled}
            onChange={(event) => onChange({ ...value, customEmergenceEnabled: event.target.checked })}
          />
          <span>Enable custom emergence rules</span>
        </label>
        <label className="flex items-center gap-2">
          <input
            aria-label="Setup enable recovery"
            type="checkbox"
            checked={recoveryEnabled}
            onChange={(event) => onChange({ ...value, recoveryEnabled: event.target.checked })}
          />
          <span>Enable recovery ({recoveryWindowTicks}t window)</span>
        </label>
        <label className="flex items-center gap-2">
          <input
            aria-label="Setup long-duration bounds"
            type="checkbox"
            checked={longDurationEnabled}
            onChange={(event) => onChange({ ...value, longDurationEnabled: event.target.checked })}
          />
          <span>Long-duration compaction</span>
        </label>
        <label className="flex flex-col gap-1">
          <span>Checkpoint interval (ticks)</span>
          <input
            aria-label="Setup checkpoint interval"
            type="number"
            min={30}
            max={7200}
            value={checkpointIntervalTicks}
            onChange={(event) => {
              const parsed = Math.floor(Number(event.target.value))
              onChange({
                ...value,
                checkpointIntervalTicks: Number.isFinite(parsed) ? Math.min(7200, Math.max(30, parsed)) : 600,
              })
            }}
            className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs"
          />
        </label>
        <label className="flex flex-col gap-1">
          <span>Max recorded events</span>
          <input
            aria-label="Setup max recorded events"
            type="number"
            min={256}
            max={200000}
            value={maxRecordedEvents}
            onChange={(event) => {
              const parsed = Math.floor(Number(event.target.value))
              onChange({
                ...value,
                maxRecordedEvents: Number.isFinite(parsed) ? Math.min(200000, Math.max(256, parsed)) : 4096,
              })
            }}
            className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs"
          />
        </label>
      </div>
      {onV3Change && objects && (
        <V3RulesControls
          objects={objects}
          {...(v3 ?? defaultV3RulesSettings())}
          onChange={onV3Change}
          error={v3Error}
        />
      )}
    </details>
  )
}
