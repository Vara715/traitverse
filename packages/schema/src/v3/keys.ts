// Persisted identifiers. Never derive names from enum positions, labels or start slots.
export const V3_VERSION = 1
export const V3_LIMITS = Object.freeze({
  history: 64, defaultHistory: 16, knowledge: 32, evidence: 8, rounds: 1024, streamBytes: 2048,
})
export const STREAM_NAMES = Object.freeze([
  'decision', 'perception', 'choice', 'execution', 'learning', 'evolution', 'social', 'world',
] as const)
export type StreamName = typeof STREAM_NAMES[number]

export const TICK_PHASES = Object.freeze([
  'commands', 'resources', 'social', 'decay', 'perception', 'decision', 'actions',
  'movement', 'outcomes', 'decisionEvents', 'objectives', 'termination', 'checkpoint', 'publish',
] as const)
export type TickPhase = typeof TICK_PHASES[number]

export const DISABLED_EXPERIMENTS = Object.freeze({
  uncertainty: false, traits: false, transientStates: false, learning: false, evolution: false,
  socialKnowledge: false, worldActions: false, explanations: false, tournament: false,
})
export type Experiment = keyof typeof DISABLED_EXPERIMENTS
export type ExperimentToggles = Readonly<Record<Experiment, boolean>>

export function streamKey(name: StreamName, owner: `agent:${string}`): string {
  if (!STREAM_NAMES.includes(name)) throw new RangeError('Unknown random stream')
  return name === 'decision' ? owner : `v3/1/${name}/${owner}`
}
