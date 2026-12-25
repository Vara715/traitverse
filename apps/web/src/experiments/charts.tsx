import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  ErrorBar,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import type { ExperimentAggregate, RunRecord } from '../../../../packages/analytics/src/types'
import {
  buildActionCategoryData,
  buildCompletionHistogram,
  buildFinishTickData,
  buildResourceRateData,
  buildStartSlotData,
  buildWinRateData,
  confidenceLabel,
  formatNum,
  formatPct,
} from './helpers'

export interface ExperimentChartsProps {
  readonly completedAggregate: ExperimentAggregate
  readonly completedRuns: readonly RunRecord[]
  readonly confidence: number
}

function EmptyChart({ message }: { readonly message: string }) {
  return (
    <div className="flex h-56 items-center justify-center rounded-lg border border-dashed border-stone-300 bg-stone-50 px-4 text-center text-xs text-stone-500">
      {message}
    </div>
  )
}

export function ExperimentCharts({
  completedAggregate,
  completedRuns,
  confidence,
}: ExperimentChartsProps) {
  const ciText = confidenceLabel(confidence)
  const completedCount = completedRuns.length
  const winData = buildWinRateData(completedAggregate)
  const finishData = buildFinishTickData(completedAggregate)
  const histogram = buildCompletionHistogram(completedRuns)
  const slotData = buildStartSlotData(completedAggregate)
  const categoryData = buildActionCategoryData(completedAggregate)
  const resourceData = buildResourceRateData(completedAggregate)

  const evolutionData = completedAggregate.evolution.map(point => ({
    tick: point.tick,
    progressPct: point.progressMean !== null ? Number((point.progressMean * 100).toFixed(2)) : null,
    energyPct: point.energyMean !== null ? Number((point.energyMean * 100).toFixed(2)) : null,
    finishedPct: Number((point.finishedShare * 100).toFixed(2)),
    runs: point.runs,
  }))

  const bucketData = completedAggregate.buckets.map(bucket => ({
    label: `${bucket.startTick}-${bucket.endTick}`,
    meanDecisions: Number(bucket.meanDecisions.toFixed(2)),
    meanResourceActions: Number(bucket.meanResourceActions.toFixed(2)),
    moveActions: bucket.moveActions,
    restActions: bucket.restActions,
  }))

  if (completedCount === 0) {
    return (
      <section className="rounded-xl border border-stone-200 bg-white p-6">
        <h3 className="text-base font-semibold text-stone-900">Analytics charts</h3>
        <p className="mt-2 text-xs text-stone-600">
          No completed runs are available to chart. Incomplete, partial, cancelled, and failed records are excluded from outcome charts.
        </p>
      </section>
    )
  }

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <section className="rounded-xl border border-stone-200 bg-white p-4">
        <div className="mb-3">
          <h3 className="text-sm font-semibold text-stone-900">Win rate by agent ({ciText} Wilson CI)</h3>
          <p className="text-[11px] text-stone-500">
            Denominator: completed runs containing each agent (n={completedCount} completed runs). Includes shared rank-1 ties.
          </p>
        </div>
        <div className="h-60">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={winData} margin={{ top: 10, right: 16, left: 0, bottom: 8 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" />
              <XAxis dataKey="name" tick={{ fontSize: 11 }} />
              <YAxis unit="%" domain={[0, 100]} tick={{ fontSize: 11 }} />
              <Tooltip
                formatter={(value: number | string, _name: string, item: { payload?: { wins?: number; runsCompleted?: number; lowerPct?: number; upperPct?: number; topTies?: number } }) => {
                  const payload = item.payload
                  const detail = payload
                    ? `${value}% [${payload.lowerPct}%, ${payload.upperPct}%] (${payload.wins}/${payload.runsCompleted}, top ties: ${payload.topTies})`
                    : `${value}%`
                  return [detail, 'Win rate']
                }}
              />
              <Bar dataKey="winRatePct" isAnimationActive={false} radius={[4, 4, 0, 0]}>
                {winData.map(entry => (
                  <Cell key={entry.agentId} fill={entry.color} />
                ))}
                <ErrorBar dataKey="errorRange" width={6} strokeWidth={1.5} stroke="#292524" />
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
        <ul className="sr-only">
          {winData.map(entry => (
            <li key={entry.agentId}>
              {entry.name}: {entry.winRatePct}% ({entry.wins}/{entry.runsCompleted}, {ciText} CI [{entry.lowerPct}%, {entry.upperPct}%])
            </li>
          ))}
        </ul>
      </section>

      <section className="rounded-xl border border-stone-200 bg-white p-4">
        <div className="mb-3">
          <h3 className="text-sm font-semibold text-stone-900">Mean finish tick by agent ({ciText} CI)</h3>
          <p className="text-[11px] text-stone-500">
            Denominator: finished appearances in completed runs. Error bars show {ciText} normal CI (sample SD, n - 1; omitted for n &lt; 2).
          </p>
        </div>
        {finishData.length === 0 ? (
          <EmptyChart message="No finish ticks recorded in completed runs." />
        ) : (
          <div className="h-60">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={finishData} margin={{ top: 10, right: 16, left: 0, bottom: 8 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" />
                <XAxis dataKey="name" tick={{ fontSize: 11 }} />
                <YAxis tick={{ fontSize: 11 }} />
                <Tooltip
                  formatter={(value: number | string, _name: string, item: { payload?: { n?: number; median?: number | null; sd?: number | null; lower?: number | null; upper?: number | null } }) => {
                    const p = item.payload
                    if (!p) return [String(value), 'Mean finish tick']
                    const ci = p.lower !== null && p.lower !== undefined && p.upper !== null && p.upper !== undefined
                      ? ` [${formatNum(p.lower)}, ${formatNum(p.upper)}]`
                      : ''
                    return [`${value}${ci} (med ${formatNum(p.median ?? null)}, sd ${formatNum(p.sd ?? null)}, n=${p.n})`, 'Finish tick']
                  }}
                />
                <Bar dataKey="mean" isAnimationActive={false} radius={[4, 4, 0, 0]}>
                  {finishData.map(entry => (
                    <Cell key={entry.agentId} fill={entry.color} />
                  ))}
                  <ErrorBar dataKey="errorRange" width={6} strokeWidth={1.5} stroke="#292524" />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>

      <section className="rounded-xl border border-stone-200 bg-white p-4">
        <div className="mb-3">
          <h3 className="text-sm font-semibold text-stone-900">Completion time distribution</h3>
          <p className="text-[11px] text-stone-500">
            Terminal tick across {completedCount} completed runs. Mean {formatNum(completedAggregate.outcome.completionTime.mean)}, median {formatNum(completedAggregate.outcome.completionTime.median)}, range {formatNum(completedAggregate.outcome.completionTime.min, 0)}–{formatNum(completedAggregate.outcome.completionTime.max, 0)}.
          </p>
        </div>
        {histogram.length === 0 ? (
          <EmptyChart message="No terminal ticks available." />
        ) : (
          <div className="h-60">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={histogram} margin={{ top: 10, right: 16, left: 0, bottom: 8 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" />
                <XAxis dataKey="label" tick={{ fontSize: 10 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11 }} />
                <Tooltip
                  formatter={(value: number | string, _name: string, item: { payload?: { share?: number } }) => [
                    `${value} runs (${formatPct(item.payload?.share ?? null)})`,
                    'Count',
                  ]}
                />
                <Bar dataKey="count" fill="#0f766e" isAnimationActive={false} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>

      <section className="rounded-xl border border-stone-200 bg-white p-4">
        <div className="mb-3">
          <h3 className="text-sm font-semibold text-stone-900">Start-slot rotation balance ({ciText} Wilson CI)</h3>
          <p className="text-[11px] text-stone-500">
            Win rate by physical start slot across rotated completed runs. Uniform bars indicate fair lane starts.
          </p>
        </div>
        {slotData.length === 0 ? (
          <EmptyChart message="No start-slot observations recorded." />
        ) : (
          <div className="h-60">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={slotData} margin={{ top: 10, right: 16, left: 0, bottom: 8 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" />
                <XAxis dataKey="slotLabel" tick={{ fontSize: 11 }} />
                <YAxis yAxisId="left" unit="%" domain={[0, 100]} tick={{ fontSize: 11 }} />
                <YAxis yAxisId="right" orientation="right" tick={{ fontSize: 11 }} />
                <Tooltip />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Bar yAxisId="left" dataKey="winRatePct" name="Win rate %" fill="#0369a1" isAnimationActive={false} radius={[4, 4, 0, 0]}>
                  <ErrorBar dataKey="errorRange" width={6} strokeWidth={1.5} stroke="#0c4a6e" />
                </Bar>
                <Line yAxisId="right" type="monotone" dataKey="finishTickMean" name="Mean finish tick" stroke="#b45309" strokeWidth={2} isAnimationActive={false} />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>

      <section className="rounded-xl border border-stone-200 bg-white p-4 lg:col-span-2">
        <div className="mb-3">
          <h3 className="text-sm font-semibold text-stone-900">Evolution: progress, energy, and finished share</h3>
          <p className="text-[11px] text-stone-500">
            Mean trajectory across completed runs contributing at each sampled tick (late ticks include only still-running simulations).
          </p>
        </div>
        {evolutionData.length === 0 ? (
          <EmptyChart message="No trajectory samples recorded in completed runs." />
        ) : (
          <div className="h-64">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={evolutionData} margin={{ top: 10, right: 20, left: 0, bottom: 8 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" />
                <XAxis dataKey="tick" tick={{ fontSize: 11 }} />
                <YAxis unit="%" domain={[0, 100]} tick={{ fontSize: 11 }} />
                <Tooltip
                  labelFormatter={(tick, payload) => {
                    const row = payload[0]?.payload as { runs?: number } | undefined
                    return `Tick ${tick} (n=${row?.runs ?? 0} runs)`
                  }}
                />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                <Line type="monotone" dataKey="progressPct" name="Mean progress %" stroke="#0f766e" dot={false} strokeWidth={2} isAnimationActive={false} />
                <Line type="monotone" dataKey="energyPct" name="Mean energy %" stroke="#b45309" dot={false} strokeWidth={2} isAnimationActive={false} />
                <Line type="monotone" dataKey="finishedPct" name="Finished agents %" stroke="#1d4ed8" dot={false} strokeWidth={2} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>

      <section className="rounded-xl border border-stone-200 bg-white p-4">
        <div className="mb-3">
          <h3 className="text-sm font-semibold text-stone-900">Action category mix</h3>
          <p className="text-[11px] text-stone-500">
            Denominator: {completedAggregate.actions.totalSelections} selected actions across {completedCount} completed runs ({completedAggregate.actions.totalDecisions} decisions, {completedAggregate.actions.totalNullSelections} null selections).
          </p>
        </div>
        <div className="h-56">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={categoryData} layout="vertical" margin={{ top: 8, right: 20, left: 16, bottom: 8 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" />
              <XAxis type="number" unit="%" domain={[0, 100]} tick={{ fontSize: 11 }} />
              <YAxis type="category" dataKey="category" width={72} tick={{ fontSize: 11 }} />
              <Tooltip
                formatter={(value: number | string, _name: string, item: { payload?: { count?: number } }) => [
                  `${value}% (${item.payload?.count ?? 0} actions)`,
                  'Share',
                ]}
              />
              <Bar dataKey="sharePct" fill="#0f766e" isAnimationActive={false} radius={[0, 4, 4, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </section>

      <section className="rounded-xl border border-stone-200 bg-white p-4">
        <div className="mb-3">
          <h3 className="text-sm font-semibold text-stone-900">Action &amp; resource pacing (10 normalized buckets)</h3>
          <p className="text-[11px] text-stone-500">
            Mean decisions and resource actions per completed run across deciles of each run&apos;s duration.
          </p>
        </div>
        <div className="h-56">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={bucketData} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" />
              <XAxis dataKey="label" tick={{ fontSize: 9 }} />
              <YAxis tick={{ fontSize: 11 }} />
              <Tooltip />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              <Bar dataKey="meanDecisions" name="Decisions / run" fill="#57534e" isAnimationActive={false} radius={[3, 3, 0, 0]} />
              <Line type="monotone" dataKey="meanResourceActions" name="Resource actions / run" stroke="#059669" strokeWidth={2} isAnimationActive={false} />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </section>

      <section className="rounded-xl border border-stone-200 bg-white p-4">
        <div className="mb-3">
          <h3 className="text-sm font-semibold text-stone-900">Resource consumption ({ciText} Wilson CI)</h3>
          <p className="text-[11px] text-stone-500">
            Denominator: observed resource instances in completed runs ({completedAggregate.resources.consumed}/{completedAggregate.resources.byResource.reduce((sum, r) => sum + r.observedRuns, 0)} consumed).
          </p>
        </div>
        {resourceData.length === 0 ? (
          <EmptyChart message="No resource objects were defined or observed in these completed runs." />
        ) : (
          <div className="h-52">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={resourceData} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" />
                <XAxis dataKey="id" tick={{ fontSize: 10 }} />
                <YAxis unit="%" domain={[0, 100]} tick={{ fontSize: 11 }} />
                <Tooltip
                  formatter={(value: number | string, _name: string, item: { payload?: { consumedRuns?: number; observedRuns?: number } }) => [
                    `${value}% (${item.payload?.consumedRuns ?? 0}/${item.payload?.observedRuns ?? 0} runs)`,
                    'Consumed',
                  ]}
                />
                <Bar dataKey="ratePct" fill="#059669" isAnimationActive={false} radius={[4, 4, 0, 0]}>
                  <ErrorBar dataKey="errorRange" width={6} strokeWidth={1.5} stroke="#064e3b" />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>

      <section className="rounded-xl border border-stone-200 bg-white p-4">
        <div className="mb-3">
          <h3 className="text-sm font-semibold text-stone-900">Alliances &amp; report observations</h3>
          <p className="text-[11px] text-stone-500">
            Derived strictly from core decision observations with <code className="font-mono">source.type === &quot;report&quot;</code> across {completedCount} completed runs.
          </p>
        </div>
        {completedAggregate.alliances.edges.length === 0 ? (
          <div className="flex h-52 flex-col items-center justify-center rounded-lg border border-dashed border-stone-300 bg-stone-50 px-5 text-center text-xs text-stone-600">
            <p className="font-semibold text-stone-800">0 report observations recorded</p>
            <p className="mt-1.5 leading-relaxed">
              The current core emits sight-only observations during course runs, so no directed alliance or report edges were observed. Synthetic or future report-emitting runs appear here automatically.
            </p>
          </div>
        ) : (
          <div className="max-h-52 overflow-y-auto rounded-lg border border-stone-200">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-stone-200 bg-stone-50 text-[11px] text-stone-600">
                  <th className="px-3 py-2">From</th>
                  <th className="px-3 py-2">To</th>
                  <th className="px-3 py-2 text-right">Reports</th>
                  <th className="px-3 py-2 text-right">Runs</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-stone-100">
                {completedAggregate.alliances.edges.map(edge => (
                  <tr key={`${edge.from}->${edge.to}`}>
                    <td className="px-3 py-1.5 font-mono text-[11px]">{edge.from}</td>
                    <td className="px-3 py-1.5 font-mono text-[11px]">{edge.to}</td>
                    <td className="px-3 py-1.5 text-right font-mono tabular-nums">{edge.count}</td>
                    <td className="px-3 py-1.5 text-right font-mono tabular-nums">{edge.runsWithReport}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
