import { describe, expect, it } from 'vitest'
import { generateSeededCourse } from '@traitverse/content/generation/index'
import { verifyReplay } from '@traitverse/core/replay/index'
import { createSocialRuntime, sendSocialMessage, serializeSocialRuntime } from '@traitverse/core/social/runtime'
import { ReplaySchema, type AgentId } from '@traitverse/schema/index'
import {
  DEFAULT_BROWSER_AI_CONFIG, createLocalScenarioArtifact, createLocalTraitsArtifact,
  verifyReplayProvenance, type ProviderAdapter,
} from '../../../../packages/ai-providers/src/index'
import { createGenerationWorkflow, recordAppliedReplay, attachAppliedProvenanceToReplay } from './workflow'
import { createLocalValidatedFallback, validateGeneratedMapBundle, validateGeneratedTraitsBundle } from './validation'
import { createWebDialoguePresentationStore, prepareDialogueParaphrase, requestDialogueParaphrase } from './dialogueParaphrase'
import { buildSecretFreeShareUrl, exportSecretFreeConfiguration, saveBrowserAiSettingsToStorage } from './settings'

const destination = 'https://proxy.example/v1/generate'
const profileId = 'review-profile'
const config = { ...DEFAULT_BROWSER_AI_CONFIG, enabled: true, proxyUrl: destination }
const adapter = (send: ProviderAdapter['send']): ProviderAdapter => ({ id: 'test', destination, send })

describe('optional creation workflow', () => {
  it('generates offline without touching the adapter, and rejects invalid content', async () => {
    let calls = 0
    const workflow = createGenerationWorkflow()
    for (const task of ['traits', 'scenario', 'map'] as const) {
      const state = await workflow.requestGeneration({
        task, input: { seed: 42, participantCount: 4 },
        adapter: adapter(async () => { calls++; return '{}' }),
      })
      expect(state.preview).toMatchObject({ source: 'local-template', canConfirm: true })
      expect(state.applied).toBeNull()
    }
    expect(calls).toBe(0)
    const local = createLocalValidatedFallback('map')
    if (!local.ok || local.value.kind !== 'map') throw new Error('Missing local map')
    const map = local.value.map
    const slots = map.defaultSpawnSlots.map(slot => ({ ...slot, position: { x: 0, y: 0 } }))
    expect(validateGeneratedMapBundle({ map: { ...map, defaultSpawnSlots: slots } }).ok).toBe(false)
    const traits = createLocalTraitsArtifact()
    expect(validateGeneratedTraitsBundle({ ...traits, traits: [...traits.traits, traits.traits[0]] }).ok).toBe(false)
    expect(validateGeneratedTraitsBundle(traits, { traitMode: 'addon' }).ok).toBe(false)
    expect(createLocalValidatedFallback('traits', { traitMode: 'addon' }).ok).toBe(true)
  })

  it('binds consent to detached input, expires stale reviews and requires current confirmation', async () => {
    let now = 1000
    let calls = 0
    const workflow = createGenerationWorkflow({ now: () => now })
    const input = { seed: 11 }
    const request = {
      task: 'traits' as const, config, prompt: 'a'.repeat(1000), input, consentTtlMs: 500,
      adapter: adapter(async req => {
        calls++
        expect(req.input).toEqual({ seed: 11 })
        return JSON.stringify(createLocalTraitsArtifact())
      }),
    }
    const review = await workflow.requestGeneration(request)
    expect(review.pendingConsent?.preview).toContain(request.prompt)
    expect(calls).toBe(0)
    now += 501
    expect((await workflow.confirmConsent()).status).toBe('failed')
    expect(calls).toBe(0)
    await workflow.requestGeneration(request)
    input.seed = 21
    const result = await workflow.confirmConsent()
    expect(calls).toBe(1)
    expect(result.preview?.source).toBe('provider')
    expect(workflow.confirmApply('stale').applied).toBeNull()
    expect(workflow.confirmApply(result.preview?.previewId).applied?.bundle.kind).toBe('traits')
  })

  it('ignores stale approval and late responses, and discards rejected previews', async () => {
    const workflow = createGenerationWorkflow()
    let calls = 0
    let finish!: (text: string) => void
    const response = new Promise<string>(resolve => { finish = resolve })
    const request = {
      task: 'traits' as const, config, adapter: adapter(async () => { calls++; return response }),
    }
    const old = (await workflow.requestGeneration(request)).pendingConsent
    if (!old) throw new Error('No review')
    await workflow.requestGeneration({ ...request, prompt: 'Another idea' })
    expect((await workflow.confirmConsent(old)).status).toBe('awaiting-consent')
    expect(workflow.denyConsent().status).toBe('rejected')
    expect(calls).toBe(0)
    await workflow.requestGeneration(request)
    const pending = workflow.confirmConsent()
    expect(calls).toBe(1)
    const local = await workflow.requestGeneration({ task: 'traits' })
    finish(JSON.stringify(createLocalTraitsArtifact()))
    await pending
    expect(workflow.getState()).toBe(local)
    expect(workflow.rejectPreview().status).toBe('rejected')
    expect(workflow.confirmApply(local.preview?.previewId).applied).toBeNull()
  })

  it('falls back on semantic failures and cancels superseded requests', async () => {
    const workflow = createGenerationWorkflow()
    const artifact = createLocalScenarioArtifact()
    const invalid = { ...artifact, scenario: { ...artifact.scenario,
      starts: artifact.scenario.starts.map(start => ({ ...start, position: { x: 0, y: 0 } })) } }
    await workflow.requestGeneration({ task: 'scenario', config, adapter: adapter(async () => JSON.stringify(invalid)) })
    const state = await workflow.confirmConsent()
    expect(state.preview).toMatchObject({ source: 'local-template', fallbackReason: 'invalid-content' })
    await workflow.requestGeneration({ task: 'traits', config, adapter: adapter(() => new Promise(() => {})) })
    const pending = workflow.confirmConsent()
    workflow.cancel()
    expect((await pending).status).toBe('cancelled')
    expect(workflow.getState().preview).toBeNull()
  })

  it('enforces the selected participant count and trait budget even after fallback', async () => {
    const workflow = createGenerationWorkflow()
    for (const participantCount of [4, 6]) {
      await workflow.requestGeneration({
        task: 'scenario', config, input: { participantCount, seed: 42 },
        validationOptions: { budgetMode: { mode: 'equal', budget: 2 } },
        adapter: adapter(async () => JSON.stringify(createLocalScenarioArtifact({ participantCount: 6 }))),
      })
      const preview = (await workflow.confirmConsent()).preview
      expect(preview?.source).toBe('local-template')
      expect(preview?.fallbackReason).toBe(participantCount === 4 ? 'invalid-output' : 'invalid-content')
      if (!preview?.validation.ok || preview.validation.value.kind !== 'scenario') throw new Error('No local preview')
      const { characters } = preview.validation.value.configuration
      expect(characters).toHaveLength(participantCount)
      for (const character of characters) {
        expect(character.traits.reduce((sum, entry) => sum + entry.intensity, 0)).toBeCloseTo(2)
      }
    }
  })

  it('records the exact confirmed configuration without the prompt, endpoint or secret reference', async () => {
    const workflow = createGenerationWorkflow()
    const artifact = createLocalScenarioArtifact()
    await workflow.requestGeneration({
      task: 'scenario', config, prompt: 'Private story idea', secretRef: profileId,
      input: { seed: 42 }, adapter: adapter(async () => JSON.stringify(artifact)),
    })
    const preview = (await workflow.confirmConsent()).preview
    expect(preview?.source).toBe('provider')
    const applied = workflow.confirmApply(preview?.previewId).applied
    if (!applied || applied.bundle.kind !== 'scenario') throw new Error('No confirmed scenario')
    const result = recordAppliedReplay(applied, { throughTick: 1 })
    if (!result.ok) throw new Error('Recording failed')
    const { replay } = result.value
    expect(ReplaySchema.parse(replay).initialConfig).toEqual(applied.bundle.configuration)
    expect(verifyReplay(replay).ok).toBe(true)
    for (const privateValue of ['Private story idea', destination, profileId]) {
      expect(JSON.stringify(applied)).not.toContain(privateValue)
      expect(JSON.stringify(result.value)).not.toContain(privateValue)
    }
    const changed = { ...replay.initialConfig, seed: 55 }
    expect(attachAppliedProvenanceToReplay({ ...replay, initialConfig: changed }, applied, changed).ok).toBe(false)
  })

  it('preserves generated maps and traits in offline playback and rejects a different spawn layout', async () => {
    const course = generateSeededCourse({ seed: 42, participantCount: 4 })
    if (!course.ok) throw new Error('No validated course')
    const { configuration, map } = course
    const workflow = createGenerationWorkflow()
    for (const task of ['map', 'traits'] as const) {
      const artifact = task === 'map' ? { map } : { traits: configuration.traits, characters: configuration.characters }
      await workflow.requestGeneration({ task, config, adapter: adapter(async () => JSON.stringify(artifact)) })
      const preview = (await workflow.confirmConsent()).preview
      expect(preview?.source).toBe('provider')
      const applied = workflow.confirmApply(preview?.previewId).applied
      if (!applied) throw new Error('Missing confirmation')
      const recorded = recordAppliedReplay(applied, { throughTick: 1 }, configuration)
      if (!recorded.ok) throw new Error('Recording failed')
      const { replay, sidecar } = recorded.value
      expect(verifyReplay(replay).ok).toBe(true)
      expect(verifyReplayProvenance(replay, sidecar).ok).toBe(true)
      expect(replay.initialConfig).toEqual(configuration)
      if (task === 'map') {
        expect(sidecar.records[0]?.map).toEqual(map)
        const scenario = configuration.scenario
        const positions = scenario.starts.map(start => start.position).reverse()
        const starts = scenario.starts.map((start, i) => ({ ...start, position: positions[i]! }))
        const changed = { ...configuration, scenario: { ...scenario, starts } }
        expect(recordAppliedReplay(applied, { throughTick: 1 }, changed).ok).toBe(false)
      }
    }
  })

  it('checks decoded fields before compressing a configuration into a share link', async () => {
    const result = createLocalValidatedFallback('scenario')
    if (!result.ok || result.value.kind !== 'scenario') throw new Error('No validated scenario')
    const config = result.value.configuration
    const name = ['sk', 'proj', 'x'.repeat(32)].join('-')
    const encoded = JSON.stringify({ ...config, scenario: { ...config.scenario, name } })
      .replace(name, name.replace('s', '\\u0073'))
    expect((await buildSecretFreeShareUrl(encoded, destination)).ok).toBe(false)
    expect(exportSecretFreeConfiguration(encoded).ok).toBe(false)
  })

  it('never persists extra settings, URL credentials, or provider tokens', () => {
    const storage = { getItem: () => null, setItem: () => { throw new Error('Unexpected persistence') } }
    const value = ['sk', 'proj', 'x'.repeat(32)].join('-')
    const query = new URL(destination)
    query.searchParams.set('token', value)
    const embedded = destination.replace(query.host, `${profileId}:${value}@${query.host}`)
    for (const unsafe of [
      { secretRef: profileId }, { model: value }, { providerId: value },
      { proxyUrl: query.href }, { proxyUrl: embedded }, { proxyUrl: destination + '/' + value },
    ]) {
      expect(saveBrowserAiSettingsToStorage(storage, { ...config, ...unsafe }).ok).toBe(false)
    }
  })
})

it('only confirms a real message in the display store and leaves runtime state unchanged', async () => {
  const source = createSocialRuntime({ runId: 'run:test' })
  const from = 'agent:ada'
  const to = 'agent:sol'
  const sent = sendSocialMessage(source, { type: 'request', from, to, requestKind: 'helpSwitch' }, 0, {
    positions: new Map<AgentId, { x: number; y: number }>([[from, { x: 4, y: 8 }], [to, { x: 6, y: 8 }]]),
    activeAgents: new Set<AgentId>([from, to]),
  })
  const event = sent.dialogue
  if (!event) throw new Error('Expected a sent message')
  const before = JSON.stringify(serializeSocialRuntime(source))
  const store = createWebDialoguePresentationStore()
  expect(prepareDialogueParaphrase({ ...event, text: 'Invented' }, source, config)).toBeNull()
  const approval = prepareDialogueParaphrase(event, source, config)
  const result = await requestDialogueParaphrase(event, {
    source, config, consentReceipt: approval?.approve(),
    adapter: adapter(async req => {
      expect(Object.keys(req.input as object).sort()).toEqual(['messageId', 'speechKind', 'text', 'tone'])
      return JSON.stringify({ text: 'Help with the switch?' })
    }),
  })
  if (!result.ok) throw new Error(result.code)
  expect(store.resolveText(event)).toBe(event.text)
  expect(result.confirm(store)).toBe(true)
  expect(result.confirm(store)).toBe(false)
  expect(store.resolveText(event)).toBe('Help with the switch?')
  expect(store.resolveText({ ...event, runId: 'run:other' })).toBe(event.text)
  expect(store.resolveText({ ...event, recipientId: null })).toBe(event.text)
  expect(store.resolveText({ ...event, tick: event.tick + 1 })).toBe(event.text)
  expect(JSON.stringify(serializeSocialRuntime(source))).toBe(before)
  const pending = requestDialogueParaphrase(event, {
    source, config, consentReceipt: prepareDialogueParaphrase(event, source, config)?.approve(),
    adapter: adapter(async () => JSON.stringify({ text: 'A late suggestion' })),
  })
  source.dialogue.history.length = 0
  expect(await pending).toMatchObject({ ok: false, code: 'stale-message' })
})
