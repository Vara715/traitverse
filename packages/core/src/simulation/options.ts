import { canonicalJson, fnv1a32 } from '../replay/checksum'
import type { Configuration } from '@traitverse/schema/index'
import { deserializePolicyArtifact, serializePolicyArtifact } from '../learning/policies/tabular-q'
import { createPolicyDecisionHook } from '../learning/policies/metadata'
import { references } from '../world/rules'

export function resolveRunPolicy(config: Configuration) {
  const { runtime, ...base } = config
  if (runtime?.generation && fnv1a32(canonicalJson(base)) !== runtime.generation.configFingerprint) {
    throw new Error('Generated configuration does not match the confirmed content')
  }
  const policy = runtime?.policy
  if (!policy) return createPolicyDecisionHook(null)
  const artifact = deserializePolicyArtifact(policy.artifact)
  if (artifact.policy.version !== policy.version || artifact.checksum !== policy.artifactChecksum ||
      serializePolicyArtifact(artifact) !== policy.artifact) {
    throw new Error('Embedded policy does not match the recorded identity or canonical artifact')
  }
  return createPolicyDecisionHook(artifact)
}

export function runtimeReferences(config: Configuration, id: string): boolean {
  const rules = config.runtime?.ruleset
  const ext = config.runtime?.extensions
  const v3 = config.runtime?.v3
  return Boolean(
    (v3?.experiments?.worldActions && v3.worldActions?.some(row => row.targetObjectId === id)) ||
    (rules?.recoveryPolicy.recoverWhen && references(rules.recoveryPolicy.recoverWhen, id)) ||
    rules?.objectives.some(o => references(o.completeWhen, id) ||
      (o.eliminationWhen && references(o.eliminationWhen, id)) || o.progressStages.some(s => references(s.when, id))) ||
    ext?.timedObjects.some(t => t.objectId === id) ||
    ext?.zoneRules.some(z => z.targetObjectId === id || references(z.when, id) ||
      z.effects.some(e => 'objectId' in e && e.objectId === id)))
}
