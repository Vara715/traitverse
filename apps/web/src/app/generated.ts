import { CURATED_SCENARIOS, DEFAULT_ACTIONS, buildObstacleCourseConfiguration } from '@traitverse/content/catalog/index'
import { generateSeededCourse, isGenerationTemplateId } from '@traitverse/content/generation/index'
import { parseConfiguration, type Configuration } from '@traitverse/schema/index'
import { createReplayProvenanceForApplied, type AppliedGeneration } from '../ai/workflow'

function assemble(applied: AppliedGeneration): Configuration {
  const bundle = applied.bundle
  if (bundle.kind === 'scenario') return bundle.configuration
  if (bundle.kind === 'dialogue-paraphrase') throw new Error('Dialogue cannot change a simulation.')
  if (bundle.kind === 'traits') {
    const result = buildObstacleCourseConfiguration({ traits: bundle.catalog, characters: bundle.characters })
    if (!result.ok) throw new Error(result.errors[0]?.message ?? 'Invalid generated roster.')
    return result.value
  }

  // Map artifacts contain references, never executable actions. Resolve these
  // from our own generator or catalog, then check the complete projection.
  const map = bundle.map
  const match = /^seeded-(lanes|gauntlet|courtyard)-(\d+)$/.exec(map.id)
  const generated = match && isGenerationTemplateId(match[1]) ? generateSeededCourse({
    template: match[1], seed: Number(match[2]), participantCount: map.defaultParticipantCount,
    width: map.width, height: map.height,
  }) : null
  const source = generated?.ok ? generated.configuration
    : CURATED_SCENARIOS.find(entry => entry.map.id === map.id)?.configuration
  const actionIds = new Set(map.objects.flatMap(o => o.actionIds))
  const result = buildObstacleCourseConfiguration({
    map, seed: source?.seed, actions: source?.actions ?? DEFAULT_ACTIONS.filter(a =>
      a.id === 'walk' || a.id === 'wait' || actionIds.has(a.id)),
    objectives: source?.scenario.objectives ?? [
      { id: 'finish', name: 'Finish', completeWhen: { op: 'atObject', objectId: map.goalObjectId } },
    ],
  })
  if (!result.ok) throw new Error(result.errors[0]?.message ?? 'Map references unavailable actions.')
  return result.value
}

export function appliedConfiguration(applied: AppliedGeneration): Configuration {
  const config = assemble(applied)
  const checked = createReplayProvenanceForApplied(applied, config)
  if (!checked.ok) throw new Error(checked.issues[0]?.message ?? 'Cannot verify generated content.')
  const generation = { ...checked.value }
  delete generation.map
  return parseConfiguration({ ...config, runtime: { version: 1, generation } })
}
