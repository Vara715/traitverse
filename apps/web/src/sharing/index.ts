export * from './errors'
export * from './json'
export * from './envelope'
export * from './fragment'

import {
  createScenarioShareUrl,
  encodeScenarioFragment,
  importScenarioShare,
  parseScenarioFragment,
} from './fragment'
import {
  exportConfiguration,
  exportRawReplayEnvelope,
  exportReplay,
  exportTemplate,
  importConfiguration,
  importReplay,
  importTemplate,
  inspectReplayImport,
} from './envelope'
import type { Configuration, Replay, CharacterTemplate } from '@traitverse/schema/index'

export const sharing = Object.freeze({
  exportConfiguration,
  importConfiguration,
  exportReplay,
  exportRawReplayEnvelope,
  importReplay,
  inspectReplayImport,
  exportTemplate,
  importTemplate,
  encodeScenarioFragment,
  createScenarioShareUrl,
  parseScenarioFragment,
  importScenarioShare,
})

export type ShareableValue = Configuration | Replay | CharacterTemplate
