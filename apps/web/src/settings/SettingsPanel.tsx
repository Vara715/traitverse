import { useId } from 'react'
import { AudioSettingsSection } from './AudioSettingsSection'
import { useUiSettings } from './settingsStore'
import type { UiSettings } from './settingsStore'

export interface SettingsPanelProps {
  readonly compact?: boolean
  readonly onTestSound?: (() => void) | undefined
}

const TOGGLES: readonly {
  readonly key: keyof UiSettings
  readonly label: string
  readonly description: string
}[] = [
  {
    key: 'reducedMotion',
    label: 'Reduced motion',
    description: 'Snap committed ticks without interpolation or decorative animation.',
  },
  {
    key: 'highContrastLabels',
    label: 'High-contrast labels',
    description: 'Use opaque dark label backgrounds with white text in the arena.',
  },
  {
    key: 'showLabels',
    label: 'Show agent labels',
    description: 'Draw agent names beside circles in the arena.',
  },
  {
    key: 'showTrails',
    label: 'Show movement trails',
    description: 'Draw short committed-position trails behind moving agents.',
  },
  {
    key: 'showGrid',
    label: 'Show arena grid',
    description: 'Draw the world-space reference grid behind objects.',
  },
] as const

export function SettingsPanel({ compact = false, onTestSound }: SettingsPanelProps) {
  const headingId = useId()
  const settings = useUiSettings()

  return (
    <section
      aria-labelledby={headingId}
      className={
        compact
          ? 'rounded-xl border border-stone-200 bg-white p-3 text-xs'
          : 'mt-8 rounded-2xl border border-stone-300 bg-white p-5 sm:p-6'
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={headingId} className={compact ? 'text-sm font-semibold text-stone-900' : 'text-xl font-semibold text-stone-900'}>
          Settings
        </h2>
        <button
          type="button"
          onClick={() => settings.resetSettings()}
          className="rounded-md border border-stone-300 bg-white px-2.5 py-1 text-[11px] font-medium text-stone-700 hover:bg-stone-50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
        >
          Reset settings
        </button>
      </div>
      <p className="mt-1 text-xs text-stone-500">
        Display and accessibility settings apply to setup and to the arena.
      </p>

      <ul className={compact ? 'mt-2 flex flex-col gap-1.5' : 'mt-3 grid gap-2 sm:grid-cols-2'}>
        {TOGGLES.map((toggle) => (
          <li key={toggle.key}>
            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 text-xs hover:bg-stone-100/70">
              <input
                type="checkbox"
                checked={settings[toggle.key]}
                onChange={(event) => settings.setSetting(toggle.key, event.target.checked)}
                className="mt-0.5 size-4 shrink-0 accent-teal-800"
              />
              <span className="min-w-0">
                <span className="block font-semibold text-stone-800">{toggle.label}</span>
                {!compact && (
                  <span className="mt-0.5 block text-[11px] leading-relaxed text-stone-500">
                    {toggle.description}
                  </span>
                )}
              </span>
            </label>
          </li>
        ))}
      </ul>

      <AudioSettingsSection compact={compact} onTestSound={onTestSound} />
    </section>
  )
}
