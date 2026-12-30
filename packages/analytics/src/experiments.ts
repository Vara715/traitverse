import { parseConfiguration, parseExperimentToggles, V3_VERSION } from '@traitverse/schema/index'
import type { Configuration, ExperimentToggles } from '@traitverse/schema/index'
import { buildExperimentPlan } from './plan'
import type { ExperimentPlanRequest } from './types'

export function buildFeatureExperimentPlan(request: ExperimentPlanRequest & { readonly experiments: Partial<ExperimentToggles> }) {
  const config = withExperimentToggles(request.config, request.experiments)
  return buildExperimentPlan({ ...request, config })
}

/** Resolve overrides once, before rotation. Every worker receives the same declarative options. */
export function withExperimentToggles(input: Configuration, overrides: unknown): Configuration {
  const config = parseConfiguration(input)
  const current = config.runtime?.v3
  const experiments = { ...current?.experiments, ...parseExperimentToggles(overrides) }
  return parseConfiguration({
    ...config, runtime: {
      version: 1, ...config.runtime, v3: { version: V3_VERSION, ...current, experiments },
    },
  })
}
