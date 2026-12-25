import type { FairnessIndicator, FairnessStatus } from './setupModel'

export interface FairnessIndicatorsProps {
  readonly indicators: readonly FairnessIndicator[]
}

function statusClass(status: FairnessStatus): string {
  switch (status) {
    case 'fair':
      return 'border-emerald-300 bg-emerald-50 text-emerald-950'
    case 'warning':
      return 'border-amber-300 bg-amber-50 text-amber-950'
    case 'invalid':
      return 'border-rose-300 bg-rose-50 text-rose-950'
    default:
      return 'border-sky-300 bg-sky-50 text-sky-950'
  }
}

export function FairnessIndicators({ indicators }: FairnessIndicatorsProps) {
  return (
    <section aria-labelledby="fairness-heading" className="rounded-xl border border-stone-200 bg-stone-50 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 id="fairness-heading" className="text-sm font-semibold text-stone-900">
          Fairness indicators
        </h4>
        <span className="text-[10px] font-medium uppercase tracking-wide text-stone-500">
          Live setup checks
        </span>
      </div>
      <ul aria-label="Setup fairness checks" className="mt-2 grid gap-1.5 sm:grid-cols-2">
        {indicators.map((indicator) => (
          <li
            key={indicator.id}
            className={`rounded-lg border px-2.5 py-2 text-[11px] ${statusClass(indicator.status)}`}
          >
            <span className="flex items-center justify-between gap-2">
              <span className="font-semibold">{indicator.label}</span>
              <span className="rounded-full border border-current/20 bg-white/70 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide">
                {indicator.statusLabel}
              </span>
            </span>
            <span className="mt-0.5 block leading-relaxed opacity-85">{indicator.detail}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}
