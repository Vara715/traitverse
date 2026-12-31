import type { Event, Snapshot } from '@traitverse/schema/index'
import type { SimulationTelemetry } from '../worker/telemetry'
import type { AudioCueId } from './types'

export interface AudioCueCursor {
  runId: string | null
  lastEventSequence: number
  lastDialogueId: string | null
  lastAllianceIds: Set<string>
  lastEvolutionKeys: Set<string>
  lastEpisodeIds: Set<string>
  lastActiveObjects: Map<string, { readonly kind: string; readonly active: boolean }>
  endedPlayed: boolean
}

export function createAudioCueCursor(): AudioCueCursor {
  return {
    runId: null,
    lastEventSequence: 0,
    lastDialogueId: null,
    lastAllianceIds: new Set<string>(),
    lastEvolutionKeys: new Set<string>(),
    lastEpisodeIds: new Set<string>(),
    lastActiveObjects: new Map<string, { readonly kind: string; readonly active: boolean }>(),
    endedPlayed: false,
  }
}

export function resetAudioCueCursor(cursor: AudioCueCursor, runId: string | null): void {
  cursor.runId = runId
  cursor.lastEventSequence = 0
  cursor.lastDialogueId = null
  cursor.lastAllianceIds.clear()
  cursor.lastEvolutionKeys.clear()
  cursor.lastEpisodeIds.clear()
  cursor.lastActiveObjects.clear()
  cursor.endedPlayed = false
}

/**
 * Pure presentation cue extractor.
 * Seeds baselines on first observation of a run so mounting or switching views
 * never replays old events.
 */
export function deriveAudioCues(
  cursor: AudioCueCursor,
  input: {
    readonly runId: string | null
    readonly events: readonly Event[]
    readonly snapshot: Snapshot | null
    readonly telemetry: SimulationTelemetry | null
    readonly isIncompleteEnd: boolean
  },
): AudioCueId[] {
  if (!input.runId) {
    resetAudioCueCursor(cursor, null)
    return []
  }

  // First observation for this run: seed cursors quietly without replaying history.
  if (cursor.runId !== input.runId) {
    resetAudioCueCursor(cursor, input.runId)
    for (const event of input.events) {
      if (event.sequence > cursor.lastEventSequence) cursor.lastEventSequence = event.sequence
      if (event.type === 'ended') cursor.endedPlayed = true
    }
    if (input.snapshot) {
      for (const obj of input.snapshot.objects) {
        cursor.lastActiveObjects.set(obj.id, { kind: obj.kind, active: obj.active })
      }
    }
    if (input.telemetry) {
      const latestDlg = input.telemetry.dialogueHistory.at(-1)
      if (latestDlg) cursor.lastDialogueId = latestDlg.id
      for (const alliance of input.telemetry.socialSummary.activeAlliances) {
        cursor.lastAllianceIds.add(alliance.id)
      }
      for (const [agentId, learning] of Object.entries(input.telemetry.learningByAgent)) {
        for (const rec of learning.emergence.provenance) {
          cursor.lastEvolutionKeys.add(`${agentId}:${rec.tick}:${rec.traitId}:${rec.transition}`)
        }
        for (const ep of learning.episodicMemory.episodes) {
          cursor.lastEpisodeIds.add(`${agentId}:${ep.id}`)
        }
      }
    }
    return []
  }

  const emitted: AudioCueId[] = []
  const seenCues = new Set<AudioCueId>()
  const pushCue = (cue: AudioCueId) => {
    if (seenCues.has(cue)) return
    seenCues.add(cue)
    emitted.push(cue)
  }

  // Authoritative events
  for (const event of input.events) {
    if (event.sequence <= cursor.lastEventSequence) continue
    cursor.lastEventSequence = event.sequence
    if (event.type === 'goalCrossed') {
      pushCue('goalCrossed')
    } else if (event.type === 'ended' && !cursor.endedPlayed) {
      cursor.endedPlayed = true
      pushCue(event.reason === 'completed' && !input.isIncompleteEnd ? 'victory' : 'incompleteEnd')
    }
  }

  // World object state transitions (resource picked up, switch toggled)
  if (input.snapshot) {
    for (const obj of input.snapshot.objects) {
      const prev = cursor.lastActiveObjects.get(obj.id)
      if (prev && prev.active !== obj.active) {
        if (obj.kind === 'resource' && prev.active && !obj.active) {
          pushCue('resource')
        } else if (obj.kind === 'switch') {
          pushCue('switchToggle')
        }
      }
      cursor.lastActiveObjects.set(obj.id, { kind: obj.kind, active: obj.active })
    }
  }

  // Telemetry deltas (dialogue, alliances, trait evolution, setbacks, discoveries)
  if (input.telemetry) {
    const latestDlg = input.telemetry.dialogueHistory.at(-1)
    if (latestDlg && latestDlg.id !== cursor.lastDialogueId) {
      cursor.lastDialogueId = latestDlg.id
      if (latestDlg.speechKind === 'refuse' || latestDlg.speechKind === 'depart' || latestDlg.speechKind === 'syncBroken') {
        pushCue('conflict')
      } else {
        pushCue('dialogue')
      }
    }

    const activeAlliances = new Set<string>()
    for (const alliance of input.telemetry.socialSummary.activeAlliances) {
      activeAlliances.add(alliance.id)
      if (!cursor.lastAllianceIds.has(alliance.id)) {
        pushCue('alliance')
      }
    }
    cursor.lastAllianceIds = activeAlliances

    for (const [agentId, learning] of Object.entries(input.telemetry.learningByAgent)) {
      for (const rec of learning.emergence.provenance) {
        const key = `${agentId}:${rec.tick}:${rec.traitId}:${rec.transition}`
        if (!cursor.lastEvolutionKeys.has(key)) {
          cursor.lastEvolutionKeys.add(key)
          pushCue('evolution')
        }
      }
      for (const ep of learning.episodicMemory.episodes) {
        const key = `${agentId}:${ep.id}`
        if (cursor.lastEpisodeIds.has(key)) continue
        cursor.lastEpisodeIds.add(key)
        if (ep.kind === 'discovery') pushCue('discovery')
        else if (ep.kind === 'setback') pushCue('setback')
      }
    }
  }

  return emitted
}
