import type { Configuration } from '@traitverse/schema/index'
import type { ExperimentJob, RunHeadlessResult, RunRecord } from '../../../../packages/analytics/src/types'

export interface ExperimentWorkerRunOptions {
  readonly sampleInterval?: number
  readonly yieldEveryMs?: number
}

export type ExperimentWorkerRequest =
  | { readonly type: 'init'; readonly baseConfig: Configuration }
  | { readonly type: 'run'; readonly job: ExperimentJob; readonly options?: ExperimentWorkerRunOptions }
  | { readonly type: 'cancel'; readonly runId?: string }
  | { readonly type: 'dispose' }

export type ExperimentWorkerResponse =
  | { readonly type: 'ready' }
  | { readonly type: 'progress'; readonly runId: string; readonly tick: number; readonly tickLimit: number | null }
  | { readonly type: 'result'; readonly runId: string; readonly record: RunRecord; readonly raw?: RunHeadlessResult }
  | { readonly type: 'error'; readonly runId: string | null; readonly message: string }
  | { readonly type: 'disposed' }
