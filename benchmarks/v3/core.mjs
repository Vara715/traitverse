import { parseConfiguration } from '../../packages/schema/src/index.ts'
import { Run } from '../../packages/core/src/simulation/run.ts'
import { committedReplay } from '../../packages/core/src/simulation/replay.ts'

export const soakTicks = 3600

export function create(config, duration) {
  // Same sealed-wall fixture as tests/acceptance/runs.test.ts, expanded to ten agents.
  const barrier = { id: 'seal', position: { x: 18, y: 2 }, kind: 'wall', width: 2, height: 68,
    active: true, actionIds: [] }
  const scenario = duration ? { ...config.scenario, tickLimit: duration,
    objects: [...config.scenario.objects, barrier] } : config.scenario
  const run = new Run(parseConfiguration({ ...config, scenario }), 'run:v3')
  run.serialize = () => JSON.stringify(committedReplay(run))
  return run
}
