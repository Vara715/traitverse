import { ContentIdSchema } from '@traitverse/schema/shared'
import type { Effect, Predicate } from '@traitverse/schema/rules'
import { defineAction } from '../registry'
import { teamSwitchPrefix, timedPassageId } from '../../interactions/puzzle'
import type { PassageWindow } from '../../interactions/puzzle'

const active = (objectId: string, value: boolean): Predicate => ({ op: 'objectActive', objectId, value })
const set = (objectId: string, value: boolean): Effect => ({ op: 'setObjectActive', objectId, value })

interface Station {
  id: string
  targetId: string
  requires?: readonly Predicate[]
}

function interaction(kind: 'inspect' | 'collect' | 'rest', station: Station, conditions: Predicate[], effects: Effect[]) {
  return defineAction(kind, { id: station.id, name: station.id, targetId: station.targetId,
    precondition: { op: 'all', children: [
      { op: 'atObject', objectId: station.targetId }, ...conditions, ...station.requires ?? [],
    ] }, effects })
}

/** Clues and inventory slots are named world facts shared by the course. */
export function inspectClue(station: Station & { clueId: string }) {
  return interaction('inspect', station, [active(station.targetId, true), active(station.clueId, false)],
    [set(station.clueId, true)])
}

export function collectItem(station: Station & { itemId: string }) {
  return interaction('collect', station, [active(station.targetId, true), active(station.itemId, false)],
    [set(station.targetId, false), set(station.itemId, true)])
}

export function pressSwitch(station: Station) {
  return interaction('inspect', station, [active(station.targetId, false)], [set(station.targetId, true)])
}

export function unlockGate(station: Station & { gateId: string; keyId: string }) {
  return interaction('inspect', station, [active(station.gateId, true), active(station.keyId, true)],
    [set(station.keyId, false), set(station.gateId, false)])
}

export function collectResource(station: Station & { energy: number }) {
  return interaction('collect', station, [active(station.targetId, true)],
    [set(station.targetId, false), recovery(station.energy)])
}

export function restAtStation(station: Station & { energy: number }) {
  return interaction('rest', station, [active(station.targetId, true),
    { op: 'compareStat', stat: 'energy', cmp: 'lt', value: 1 }], [recovery(station.energy)])
}

function recovery(delta: number): Effect {
  if (!Number.isFinite(delta) || delta <= 0 || delta > 1) throw new RangeError('Expected energy recovery in (0, 1]')
  return { op: 'changeStat', stat: 'energy', delta }
}

/** Crossing the station during the periodic window earns its token once. */
export function timedPassage(station: Station & PassageWindow & { tokenId: string }) {
  const id = ContentIdSchema.parse(timedPassageId(station.id, station))
  return interaction('inspect', { ...station, id }, [active(station.targetId, true), active(station.tokenId, false)],
    [set(station.tokenId, true)])
}

/** List the returned definition's ID in both pressure plates' actionIds. */
export function teamSwitch(id: string, gateId: string) {
  const actionId = ContentIdSchema.parse(teamSwitchPrefix + id)
  return defineAction('inspect', { id: actionId, name: id, precondition: active(gateId, true), effects: [set(gateId, false)] })
}
