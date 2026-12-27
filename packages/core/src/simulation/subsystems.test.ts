import { parseConfiguration, parseReplay } from '@traitverse/schema/index'
import type { Configuration } from '@traitverse/schema/index'
import { Run } from './run'
import { committedReplay, subsystemDigest } from './replay'

const vitestModule = 'vitest'
const coopFixture = '../../../../content/scenarios/coop-gate.json'
const clueFixture = '../../../../content/scenarios/clue-puzzle.json'
const pairCoopFixture = '../../../../content/scenarios/incentive-coop.json'
const pairSoloFixture = '../../../../content/scenarios/incentive-solo.json'

const { describe, expect, it } = (await import(/* @vite-ignore */ vitestModule)) as {
  describe: (name: string, fn: () => void) => void
  it: (name: string, fn: () => void, timeout?: number) => void
  expect: (actual: unknown) => {
    toBe(expected: unknown): void
    toBeGreaterThan(expected: number): void
    toBeGreaterThanOrEqual(expected: number): void
  }
}

const coopGateConfig = parseConfiguration(((await import(/* @vite-ignore */ coopFixture, { with: { type: 'json' } })) as { default: unknown }).default)
const cluePuzzleConfig = parseConfiguration(((await import(/* @vite-ignore */ clueFixture, { with: { type: 'json' } })) as { default: unknown }).default)
const incentiveCoopConfig = parseConfiguration(((await import(/* @vite-ignore */ pairCoopFixture, { with: { type: 'json' } })) as { default: unknown }).default)
const incentiveSoloConfig = parseConfiguration(((await import(/* @vite-ignore */ pairSoloFixture, { with: { type: 'json' } })) as { default: unknown }).default)

function runToCompletion(config: Configuration, runId: `run:${string}`, maxTicks = 1800) {
  const run = new Run(config, runId)
  for (let i = 0; i < maxTicks && !run.ended; i++) {
    run.step()
    run.drain()
  }
  return run
}

describe('wired planning, learning, and social simulation subsystems', () => {
  it('keeps adaptive decisions explainable and reproducible on multiple maps and seeds', () => {
    for (const config of [coopGateConfig, cluePuzzleConfig]) {
      for (const seed of [0, 20261220]) {
        const adaptive = parseConfiguration({ ...config, seed, runtime: { version: 1, adaptive: true } })
        const first = new Run(adaptive, 'run:adaptive')
        const second = new Run(adaptive, 'run:adaptive')
        for (let tick = 0; tick < 31; tick++) {
          first.step()
          second.step()
          const events = first.drain()
          expect(JSON.stringify(events)).toBe(JSON.stringify(second.drain()))
          for (const event of events) {
            if (event.type !== 'decision') continue
            for (const option of event.decision.alternatives) {
              if (!option.feasible) continue
              const total = Object.values(option.factors).reduce((sum, value) => sum + value, 0)
              expect(option.utility).toBe(Math.max(0, Math.min(1, total)))
            }
          }
        }
        expect(subsystemDigest(first)).toBe(subsystemDigest(second))
      }
    }
  }, 60_000)

  it('coordinates real messages, alliances, and simultaneous plates on coop-gate', () => {
    const run = runToCompletion(coopGateConfig, 'run:coop-gate-test', 1800)
    const telemetry = run.telemetry()
    const finished = run.actors.filter(a => a.result.status === 'finished').length
    const totalEpisodes = run.actors.reduce(
      (acc, a) => acc + (telemetry.learningByAgent[a.id]?.episodicMemory.totalRecorded ?? 0),
      0,
    )

    expect(telemetry.socialSummary.messagesSent).toBeGreaterThan(0)
    expect(telemetry.socialSummary.messagesDelivered).toBeGreaterThan(0)
    expect(telemetry.socialSummary.activeAlliances.length).toBeGreaterThanOrEqual(1)
    expect(telemetry.dialogueHistory.length).toBeGreaterThan(0)
    expect(totalEpisodes).toBeGreaterThan(0)
    expect(run.objects.get('coop_gate')?.active).toBe(false)
    expect(finished).toBe(6)
    expect(run.ended).toBe(true)
  }, 60_000)

  it('plans and shares clues through the clue-puzzle multi-step vault', () => {
    const run = runToCompletion(cluePuzzleConfig, 'run:clue-puzzle-test', 1800)
    const telemetry = run.telemetry()
    const finished = run.actors.filter(a => a.result.status === 'finished').length

    expect(telemetry.socialSummary.messagesDelivered).toBeGreaterThan(0)
    expect(telemetry.socialSummary.clueProvenanceCount).toBeGreaterThan(0)
    expect(telemetry.dialogueHistory.length).toBeGreaterThan(0)
    expect(run.objects.get('clue_fact')?.active).toBe(true)
    expect(run.objects.get('exit_gate')?.active).toBe(false)
    expect(finished).toBe(6)
    expect(run.ended).toBe(true)
  }, 60_000)

  it('shifts observed strategy incentives across the scenario pair without assigning a winner', () => {
    const coopRun = runToCompletion(incentiveCoopConfig, 'run:pair-coop', 1800)
    const soloRun = runToCompletion(incentiveSoloConfig, 'run:pair-solo', 1800)
    const coopTel = coopRun.telemetry()
    const soloTel = soloRun.telemetry()

    expect(coopRun.actors.filter(a => a.result.status === 'finished').length).toBe(6)
    expect(soloRun.actors.filter(a => a.result.status === 'finished').length).toBe(6)
    expect(coopRun.objects.get('coop_gate')?.active).toBe(false)
    expect(soloRun.objects.get('coop_gate')?.active).toBe(true)
    expect(coopTel.socialSummary.messagesDelivered).toBeGreaterThan(soloTel.socialSummary.messagesDelivered)
    expect(coopTel.socialSummary.activeAlliances.length).toBeGreaterThan(soloTel.socialSummary.activeAlliances.length)
    expect(soloRun.objects.get('puzzle_north')?.active).toBe(false)
    expect(soloRun.objects.get('resource_north')?.active).toBe(false)
    expect(soloRun.objects.get('resource_south')?.active).toBe(false)
  }, 60_000)

  it('round-trips subsystem serialization cleanly alongside strict V1 replays', () => {
    const a = new Run(coopGateConfig, 'run:ser-subsystems')
    for (let i = 0; i < 60; i++) {
      a.step()
      a.drain()
    }
    const replay = parseReplay(committedReplay(a))
    const savedSubsystems = JSON.parse(JSON.stringify(a.serializeSubsystems()))
    const digestBefore = subsystemDigest(a)

    const b = new Run(coopGateConfig, 'run:ser-subsystems')
    b.restoreSubsystems(savedSubsystems)
    expect(replay.throughTick).toBe(60)
    expect(subsystemDigest(b)).toBe(digestBefore)
  }, 60_000)
})
