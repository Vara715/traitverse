import { createSimulation } from '@traitverse/core/index'
import { V3_VERSION, parseReplay, parseTournamentCarryover } from '@traitverse/schema/index'
import type { TournamentCarryover } from '@traitverse/schema/index'

/** Derive one portable, allowlisted summary from a verified terminal replay. */
export function buildTournamentCarryover(input: unknown): TournamentCarryover {
  const replay = parseReplay(input)
  const config = replay.initialConfig
  const features = config.runtime?.v3
  const tournament = features?.tournament
  if (!features?.experiments?.tournament || !tournament || !(tournament.carryTraits || tournament.carryLearning)) {
    throw new Error('Tournament carryover is disabled')
  }
  const simulation = createSimulation(config, replay.runId)
  simulation.restore(replay)
  const snapshot = simulation.snapshot()
  if (snapshot.status !== 'ended' || !snapshot.v3) throw new Error('Expected a completed round')
  const traits = new Set(config.traits.map(t => t.id))
  const actions = new Set(config.actions.map(a => a.id))
  return parseTournamentCarryover({
    version: V3_VERSION, tournamentId: tournament.id, sourceRunId: snapshot.runId,
    completedRound: tournament.round,
    entrants: snapshot.v3.agents.map(agent => ({
      templateId: agent.agentId.slice('agent:'.length),
      traits: tournament.carryTraits ? agent.traits?.filter(t => traits.has(t.traitId)) : [],
      learning: tournament.carryLearning ? agent.learning?.filter(a => actions.has(a.actionId)) : [],
    })),
  })
}
