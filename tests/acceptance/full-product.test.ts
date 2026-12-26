import assert from 'node:assert/strict'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_BROWSER_AI_CONFIG,
  createProxyAdapter,
  deepFreeze,
  type FetchLike,
} from '../../packages/ai-providers/src/index'
import {
  CURATED_SCENARIOS,
  DEFAULT_CUSTOM_EMERGENCE_PACK,
  SEVEN_MODE_IDS,
  getCuratedScenario,
} from '../../packages/content/src/catalog/index'
import { generateSeededCourse } from '../../packages/content/src/generation/index'
import {
  createTabularQHyperparameters,
  parsePolicyArtifact,
  serializePolicyArtifact,
  trainTabularQPolicy,
} from '../../packages/core/src/learning/policies/index'
import {
  compactObjectiveEventLog,
  validateLongDurationPolicy,
} from '../../packages/core/src/objectives/longDuration'
import type { ObjectiveEvent } from '../../packages/core/src/objectives/types'
import { canonicalJson, fnv1a32 } from '../../packages/core/src/replay/checksum'
import { verifyReplay } from '../../packages/core/src/replay/seek'
import { resolveRunPolicy } from '../../packages/core/src/simulation/options'
import { committedReplay, rebuild } from '../../packages/core/src/simulation/replay'
import { EVENT_CAPACITY, Run } from '../../packages/core/src/simulation/run'
import type { CoreEvent } from '../../packages/core/src/simulation/run'
import {
  detectCaptureCapabilities,
  negotiateMimeType,
} from '../../packages/renderer/src/capture/capabilities'
import { LIMITS, parseConfiguration } from '../../packages/schema/src/index'
import type { Configuration, RunId, TraitDefinition } from '../../packages/schema/src/index'
import {
  parseAndSanitizeBrowserAiSettings,
  resolveConfiguredAdapter,
} from '../../apps/web/src/ai/settings'
import { createGenerationWorkflow } from '../../apps/web/src/ai/workflow'
import { appliedConfiguration } from '../../apps/web/src/app/generated'
import { curatedConfig, withPolicy, withRules } from '../../apps/web/src/app/launch'
import {
  configurationFromEditorDraft,
  editorDraftFromConfiguration,
} from '../../apps/web/src/editor/draft'
import { createEditorStore } from '../../apps/web/src/editor/store'
import { GalleryError } from '../../apps/web/src/gallery/errors'
import { LocalGalleryAdapter } from '../../apps/web/src/gallery/localAdapter'
import { createMemoryGalleryPersistence } from '../../apps/web/src/gallery/localStore'
import {
  createResilientGalleryController,
  isDisconnectedGalleryError,
} from '../../apps/web/src/gallery/resilientAdapter'
import { buildReplayRecord } from '../../apps/web/src/replays/library'
import { desktopCapabilities } from '../../apps/web/src/settings/desktop'
import { decodeDisplayPreferences } from '../../apps/web/src/settings/persistence'
import { DEFAULT_UI_SETTINGS } from '../../apps/web/src/settings/settingsStore'
import { exportReplay, importReplay } from '../../apps/web/src/sharing/index'
import { historyHash } from '../integration/first-course/history'

const QUICK_START_DIGEST = 'd61b1815b472aef60f8d1eade079b44106400e699ceee7f023a90e2c71e92e2b'

function runBounded(config: Configuration, id: RunId, maxTicks: number, stopAtTick?: number) {
  const run = new Run(config, id)
  const events: CoreEvent[] = []
  for (let tick = 1; tick <= maxTicks && !run.ended; tick++) {
    if (stopAtTick !== undefined && tick === stopAtTick) {
      run.dispatch({
        runId: id,
        sequence: run.commandSequence + 1,
        tick,
        command: { type: 'stop' },
      })
    }
    run.step()
    events.push(...run.drain())
  }
  return { run, events, snapshot: run.snapshot(), digest: historyHash(events, id) }
}

describe('full-product acceptance · seven modes & regression baseline', () => {
  it('preserves canonical obstacle-course MVP digest with runtime omitted', () => {
    const entry = getCuratedScenario('obstacle-course')
    const config = curatedConfig(entry)
    expect(config.runtime).toBeUndefined()
    const result = runBounded(config, 'run:mvp-regression', 1800)
    expect(result.run.ended).toBe(true)
    expect(result.snapshot.tick).toBe(390)
    expect(result.events).toHaveLength(279)
    expect(result.digest).toBe(QUICK_START_DIGEST)
  }, 60_000)

  it('runs all seven primary modes deterministically with runtime rules and replay roundtrips', () => {
    for (const modeId of SEVEN_MODE_IDS) {
      const entry = CURATED_SCENARIOS.find(s => s.isSevenModePrimary && s.modeId === modeId)
      assert.ok(entry, `Missing primary curated scenario for mode ${modeId}`)
      const config = curatedConfig(entry)
      const maxTicks = modeId === 'custom-sandbox' ? 45 : 60
      const stopTick = modeId === 'custom-sandbox' ? 30 : undefined
      const first = runBounded(config, `run:mode-${modeId}`, maxTicks, stopTick)
      const second = runBounded(config, `run:mode-${modeId}`, maxTicks, stopTick)
      expect(second.digest).toBe(first.digest)
      expect(second.snapshot).toEqual(first.snapshot)
      expect(first.snapshot.agents).toHaveLength(config.characters.length)

      if (modeId !== 'obstacle-course') {
        expect(config.runtime?.ruleset).toBeDefined()
        expect(config.runtime?.extensions?.modeId).toBe(modeId)
        expect(first.run.objectives.report).toBeDefined()
      }
      if (modeId === 'coop-gate') {
        const teamIds = first.run.objectives.report?.teamRankings.map(t => t.teamId).sort()
        expect(teamIds).toEqual(['amber', 'cobalt'])
      }
      if (modeId === 'custom-sandbox') {
        expect(config.scenario.tickLimit).toBeNull()
        expect(config.runtime?.ruleset?.endConditions.completionCondition).toBe('never')
        expect(first.run.ended).toBe(true)
        expect(first.events.at(-1)).toMatchObject({ type: 'ended', reason: 'stopped' })
      }
      if (modeId === 'long-term-progression') {
        expect(config.runtime?.extensions?.longDuration.enabled).toBe(true)
      }

      const replay = importReplay(exportReplay(committedReplay(first.run)))
      expect(verifyReplay(replay).ok).toBe(true)
    }
  }, 120_000)

  it('deduplicates repeated emergence rules and preserves non-primary curated scenarios', () => {
    const base = getCuratedScenario('obstacle-course')
    const sampleRule = DEFAULT_CUSTOM_EMERGENCE_PACK.rules[0]
    const sampleTrait = DEFAULT_CUSTOM_EMERGENCE_PACK.traits.find(t => t.id === sampleRule?.traitId)
    assert.ok(sampleRule && sampleTrait)
    const duplicated = parseConfiguration({
      ...base.configuration,
      runtime: {
        version: 1,
        emergence: [
          {
            trait: sampleTrait,
            match: sampleRule.match,
            minDistinctCounterparts: sampleRule.minDistinctCounterparts,
            decayPerTick: sampleRule.decayPerTick,
            deactivationStepDelta: sampleRule.deactivationStepDelta,
            maxActivationsPerRun: sampleRule.maxActivationsPerRun,
            maxDeactivationsPerRun: sampleRule.maxDeactivationsPerRun,
          },
          {
            trait: sampleTrait,
            match: sampleRule.match,
            minDistinctCounterparts: sampleRule.minDistinctCounterparts,
            decayPerTick: sampleRule.decayPerTick,
            deactivationStepDelta: sampleRule.deactivationStepDelta,
            maxActivationsPerRun: sampleRule.maxActivationsPerRun,
            maxDeactivationsPerRun: sampleRule.maxDeactivationsPerRun,
          },
        ],
      },
    })
    const run = new Run(duplicated, 'run:dedupe-emergence')
    run.step()
    expect(run.tick).toBe(1)

    for (const id of ['clue-puzzle', 'incentive-coop', 'incentive-solo'] as const) {
      const entry = getCuratedScenario(id)
      const res = runBounded(curatedConfig(entry), `run:curated-${id}`, 45)
      expect(res.events.length).toBeGreaterThan(0)
    }
  })
})

describe('full-product acceptance · creation methods & AI consent/fallback', () => {
  it('roundtrips procedural courses and editor drafts with rules and provenance', () => {
    for (const template of ['lanes', 'gauntlet', 'courtyard'] as const) {
      const generated = generateSeededCourse({
        template,
        seed: 77,
        participantCount: 6,
        tickLimit: 90,
      })
      assert.ok(generated.ok)
      const cfg = parseConfiguration({
        ...generated.configuration,
        runtime: {
          version: 1,
          ruleset: generated.ruleset,
          procedural: {
            template,
            fingerprint: generated.fingerprint,
            usedFallback: generated.usedFallback,
          },
        },
      })
      const run = runBounded(cfg, `run:proc-${template}`, 30).run
      const replay = committedReplay(run)
      expect(replay.initialConfig.runtime?.procedural?.template).toBe(template)
      expect(verifyReplay(replay).ok).toBe(true)
    }

    const coop = getCuratedScenario('coop-gate')
    const baseCfg = curatedConfig(coop)
    const store = createEditorStore(editorDraftFromConfiguration(baseCfg, {
      ...(baseCfg.runtime?.ruleset ? { ruleset: baseCfg.runtime.ruleset, teams: baseCfg.runtime.ruleset.teams } : {}),
      ...(baseCfg.runtime?.extensions ? { extensions: baseCfg.runtime.extensions } : {}),
    }))
    store.dispatch({ type: 'set-primary-mode', mode: 'teamObjective' })
    const draft = store.getState().present
    const rebuilt = withRules(parseConfiguration(configurationFromEditorDraft(draft)), draft.ruleset, draft.extensions)
    expect(rebuilt.runtime?.ruleset?.primaryMode).toBe('teamObjective')
    expect(store.getValidation().playable).toBe(true)
  })

  it('enforces AI consent, blocks secrets, falls back cleanly, and binds replay provenance', async () => {
    const workflow = createGenerationWorkflow({ now: () => 1_766_707_200_000 })
    const localRes = await workflow.requestGeneration({
      task: 'scenario',
      config: DEFAULT_BROWSER_AI_CONFIG,
      input: { seed: 42, participantCount: 6 },
    })
    expect(localRes.status).toBe('awaiting-confirmation')
    expect(localRes.preview?.source).toBe('local-template')
    const appliedState = workflow.confirmApply(localRes.preview?.previewId)
    assert.ok(appliedState.status === 'applied' && appliedState.applied)
    const cfg = appliedConfiguration(appliedState.applied)
    expect(cfg.runtime?.generation?.source).toBe('local-template')
    expect(resolveRunPolicy(cfg).hook).toBeUndefined()

    // Tampering with base configuration breaks configFingerprint verification.
    const tampered: Configuration = { ...cfg, seed: cfg.seed + 1 }
    expect(() => resolveRunPolicy(tampered)).toThrow(/confirmed content/i)

    // Secret-bearing browser AI settings fail closed.
    const syntheticToken = 'sk-' + 'proj-' + '0'.repeat(32)
    expect(parseAndSanitizeBrowserAiSettings({
      enabled: true,
      proxyUrl: 'http://127.0.0.1:8787/v1/generate',
      providerId: 'openai-compatible',
      model: 'test-model',
      useDesktopSecretStore: false,
      consentRequired: true,
      ['api' + 'Key']: syntheticToken,
    }).ok).toBe(false)

    // Remote workflow requires explicit consent and falls back when provider fails.
    let fetchCalls = 0
    const failingFetch: FetchLike = async () => {
      fetchCalls += 1
      throw new Error('offline proxy')
    }
    const remoteConfig = deepFreeze({
      enabled: true,
      proxyUrl: 'http://127.0.0.1:8787/v1/generate',
      providerId: 'openai-compatible',
      model: null,
      useDesktopSecretStore: false,
      consentRequired: true as const,
    })
    const adapter = createProxyAdapter({
      proxyUrl: 'http://127.0.0.1:8787/v1/generate',
      secretRef: 'default',
      allowLoopbackHttp: true,
      fetchImpl: failingFetch,
      now: () => 1_766_707_200_000,
    })
    const secretWorkflow = createGenerationWorkflow({ now: () => 1_766_707_200_000 })
    const blocked = await secretWorkflow.requestGeneration({
      task: 'scenario',
      config: remoteConfig,
      prompt: `Please avoid leaking ${syntheticToken}`,
      input: { seed: 42, participantCount: 6 },
      adapter,
      secretRef: 'default',
    })
    expect(blocked.status).toBe('awaiting-consent')
    expect(blocked.pendingConsent?.hasDetectedSecrets).toBe(true)
    const refused = await secretWorkflow.confirmConsent(blocked.pendingConsent ?? undefined)
    expect(refused.status).toBe('failed')
    expect(fetchCalls).toBe(0)

    const cleanWorkflow = createGenerationWorkflow({ now: () => 1_766_707_200_000 })
    const awaiting = await cleanWorkflow.requestGeneration({
      task: 'scenario',
      config: remoteConfig,
      prompt: 'Simple fictional obstacle course with three lanes',
      input: { seed: 42, participantCount: 6 },
      adapter,
      secretRef: 'default',
    })
    expect(awaiting.status).toBe('awaiting-consent')
    expect(fetchCalls).toBe(0)
    const fellBack = await cleanWorkflow.confirmConsent(awaiting.pendingConsent ?? undefined)
    expect(fetchCalls).toBeGreaterThanOrEqual(1)
    expect(fellBack.status).toBe('awaiting-confirmation')
    expect(fellBack.preview?.source).toBe('local-template')
    expect(fellBack.preview?.fallbackReason).toBeTruthy()
  })
})

describe('full-product acceptance · long runs, bounded storage & migrations', () => {
  it('enforces checkpoint caps, event compaction, and replay byte bounds on long runs', () => {
    const base = getCuratedScenario('long-term-progression')
    const baseCfg = curatedConfig(base)
    const extensions = baseCfg.runtime?.extensions
    assert.ok(extensions)
    const longDuration = {
      ...extensions.longDuration,
      enabled: true,
      tickLimit: 1800,
      unlimited: false,
      checkpointIntervalTicks: 120,
      maxCheckpoints: 4,
      maxRecordedEvents: 256,
    }
    expect(validateLongDurationPolicy(longDuration).ok).toBe(true)
    const cfg = parseConfiguration({
      ...baseCfg,
      scenario: { ...baseCfg.scenario, tickLimit: 1800 },
      runtime: {
        ...baseCfg.runtime,
        version: 1,
        ...(baseCfg.runtime?.ruleset
          ? {
              ruleset: {
                ...baseCfg.runtime.ruleset,
                endConditions: {
                  ...baseCfg.runtime.ruleset.endConditions,
                  tickLimit: 1800,
                },
              },
            }
          : {}),
        extensions: { ...extensions, longDuration },
      },
    })
    const run = new Run(cfg, 'run:long-bounded')
    for (let tick = 1; tick <= 960 && !run.ended; tick++) {
      run.step()
      expect(run.outbox.length).toBeLessThanOrEqual(EVENT_CAPACITY)
      if (tick % 240 === 0) run.drain()
    }
    const replay = committedReplay(run)
    expect(replay.checkpoints.length).toBeLessThanOrEqual(4)
    expect(Buffer.byteLength(JSON.stringify(replay), 'utf8')).toBeLessThanOrEqual(LIMITS.replayBytes)

    // Compact 400 score events without changing cumulative total.
    const rawEvents: ObjectiveEvent[] = []
    let total = 0
    for (let i = 1; i <= 400; i++) {
      total += 2
      rawEvents.push({
        runId: 'run:compact',
        tick: i,
        sequence: i,
        type: 'scoreAwarded',
        agentId: 'agent:ada',
        teamId: 'cobalt',
        objectiveId: 'supply',
        delta: 2,
        totalScore: total,
        reason: 'collect',
      })
    }
    rawEvents.push({
      runId: 'run:compact',
      tick: 401,
      sequence: 401,
      type: 'goalCrossed',
      agentId: 'agent:ada',
      objectiveId: 'finish',
    })
    const compacted = compactObjectiveEventLog(rawEvents, 256)
    expect(compacted.droppedCount).toBeGreaterThan(0)
    expect(compacted.events.length).toBeLessThanOrEqual(256)
    expect(compacted.events.some(e => e.type === 'goalCrossed')).toBe(true)
    const scoreRollup = compacted.events.find(e => e.type === 'scoreAwarded')
    expect(scoreRollup).toMatchObject({ totalScore: 800, delta: 800, tick: 400 })
  }, 120_000)

  it('validates preference migrations and rejects oversized or unsupported replay records', () => {
    expect(decodeDisplayPreferences({ reducedMotion: true, highContrastLabels: 'invalid' })).toEqual({
      ...DEFAULT_UI_SETTINGS,
      reducedMotion: true,
    })
    expect(decodeDisplayPreferences({ version: 2, reducedMotion: true })).toBeNull()

    const oversized = { kind: 'replay', padding: 'x'.repeat(LIMITS.replayBytes + 17 * 1024) }
    const tooBig = buildReplayRecord(oversized)
    expect(tooBig.ok).toBe(false)
    if (!tooBig.ok) expect(tooBig.error.code).toBe('too-large')

    const unsupported = buildReplayRecord({ kind: 'replay', engineVersion: '9.9.9', replayVersion: 99 })
    expect(unsupported.ok).toBe(false)
    if (!unsupported.ok) expect(unsupported.error.code).toBe('incompatible')
  })
})

describe('full-product acceptance · policy embedding, desktop, capture & gallery', () => {
  it('executes embedded tabular Q-policies identically in run and replay rebuild', () => {
    const course = curatedConfig(getCuratedScenario('obstacle-course'))
    const artifact = parsePolicyArtifact(trainTabularQPolicy({
      config: course,
      trainingSeeds: [5001],
      rotations: [0],
      policyVersion: '1.0.0-accept',
      maxEpisodes: 1,
      maxTicksPerEpisode: 24,
      maxDecisionUpdates: 40,
      hyperparameters: createTabularQHyperparameters({ maxStates: 64 }),
    }))
    const policy = {
      id: artifact.policy.id,
      version: artifact.policy.version,
      artifactChecksum: artifact.checksum,
      baseline: 'heuristic-utility@1.0.0' as const,
      artifact: serializePolicyArtifact(artifact),
    }
    const withEmbedded = withPolicy(course, policy)
    const run = runBounded(withEmbedded, 'run:policy-replay', 20).run
    const replay = committedReplay(run)
    const rebuilt = rebuild(replay)
    expect(rebuilt.snapshot()).toEqual(run.snapshot())

    // Overriding a recorded policy with an external hook is rejected.
    expect(() => new Run(withEmbedded, 'run:policy-override', () => null)).toThrow(/recorded policy/i)

    // Tampered checksum/version is rejected.
    const badPolicy = { ...policy, artifactChecksum: fnv1a32(canonicalJson('wrong')) }
    expect(() => resolveRunPolicy({
      ...course,
      runtime: { version: 1, policy: badPolicy },
    })).toThrow(/recorded identity|checksum/i)
  }, 60_000)

  it('checks desktop capability bridge, secret-store gating and capture fallbacks', () => {
    expect(desktopCapabilities({ __TRAITVERSE_DESKTOP__: true })).toEqual({
      desktop: true,
      secretStore: false,
    })
    const unavailable = resolveConfiguredAdapter({
      enabled: true,
      proxyUrl: null,
      providerId: null,
      model: null,
      useDesktopSecretStore: true,
      consentRequired: true,
    }, { secretRef: 'default', desktopBridge: null })
    expect(unavailable.ok).toBe(false)

    const unsupportedCapture = detectCaptureCapabilities({
      hasDocument: true,
      createCanvas: () => ({}),
      mediaRecorder: null,
      hasBlob: true,
      hasObjectUrl: true,
    })
    expect(unsupportedCapture.supported).toBe(false)
    expect(unsupportedCapture.unsupportedReasons.map(r => r.code)).toContain('no-capture-stream')
    expect(unsupportedCapture.unsupportedReasons.map(r => r.code)).toContain('no-media-recorder')

    const supportedCapture = detectCaptureCapabilities({
      hasDocument: true,
      createCanvas: () => ({ captureStream: () => ({ getTracks: () => [] }) }),
      mediaRecorder: Object.assign(function FakeMediaRecorder() {}, {
        isTypeSupported: (mime: string) => mime === 'video/webm;codecs=vp8',
      }),
      hasBlob: true,
      hasObjectUrl: true,
    })
    expect(supportedCapture.supported).toBe(true)
    expect(negotiateMimeType(supportedCapture, 'mp4')).toEqual({
      mimeType: 'video/webm;codecs=vp8',
      matchedPreference: false,
    })
  })

  it('enforces gallery authorization, auto-quarantine, moderation audit and offline fallback', async () => {
    const persistence = createMemoryGalleryPersistence()
    const local = new LocalGalleryAdapter({ persistence })
    const trait: TraitDefinition = {
      id: 'accept_trait',
      name: 'Accept Trait',
      description: 'Fictional test trait for gallery authorization verification.',
      color: '#0d9488',
      modifiers: [{ dimension: 'planning', value: 0.5 }, { dimension: 'selfControl', value: -0.5 }],
    }
    const alice = { userId: 'alice', displayName: 'Alice', role: 'user' as const }
    const bob = { userId: 'bob', displayName: 'Bob', role: 'user' as const }
    const mod = { userId: 'mod', displayName: 'Mod', role: 'moderator' as const }

    // Anonymous publish rejected.
    await expect(local.publishItem({
      kind: 'trait',
      title: 'Anon Attempt',
      summary: '',
      tags: [],
      attribution: { authorName: 'Anon', license: 'MIT' },
      payload: trait,
      explicitConsent: true,
    }, { userId: 'anon', displayName: 'Anon', role: 'anonymous' })).rejects.toMatchObject({
      code: 'unauthorized',
    })

    const published = await local.publishItem({
      kind: 'trait',
      title: 'Alice Trait',
      summary: 'Test attribution entry.',
      tags: ['test'],
      attribution: { authorName: 'Alice', license: 'MIT' },
      payload: trait,
      explicitConsent: true,
    }, alice)

    // Non-owner delete and non-moderator moderation rejected.
    await expect(local.deleteItem(published.id, bob)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(local.listReports({}, alice)).rejects.toMatchObject({ code: 'forbidden' })
    await expect(local.moderateItem(published.id, { action: 'hide', note: '' }, alice)).rejects.toMatchObject({
      code: 'forbidden',
    })

    // Three distinct reports auto-quarantine the item to hidden.
    await local.reportItem(published.id, { reason: 'spam', details: 'r1' }, { userId: 'u1', displayName: 'U1', role: 'user' })
    await local.reportItem(published.id, { reason: 'spam', details: 'r2' }, { userId: 'u2', displayName: 'U2', role: 'user' })
    const third = await local.reportItem(published.id, { reason: 'spam', details: 'r3' }, { userId: 'u3', displayName: 'U3', role: 'user' })
    expect(third.itemStatus).toBe('hidden')

    const restored = await local.moderateItem(published.id, { action: 'restore', note: 'Reviewed OK' }, mod)
    expect(restored.item.status).toBe('published')
    const audit = await local.listAuditLog({ limit: 10 }, mod)
    expect(audit.events.some(e => e.action === 'auto-quarantine')).toBe(true)
    expect(audit.events.some(e => e.action === 'restore')).toBe(true)

    // Resilient controller stays local-only with zero fetch calls when opted out or offline.
    let calls = 0
    const controller = createResilientGalleryController({
      serviceUrl: null,
      optedIn: false,
      localOptions: { persistence },
      fetchImpl: async () => {
        calls += 1
        throw new GalleryError('offline', 'Offline')
      },
    })
    expect(controller.status.mode).toBe('local')
    await controller.active.listItems({}, alice)
    expect(calls).toBe(0)
    expect(isDisconnectedGalleryError(new GalleryError('offline', 'Offline'))).toBe(true)
    expect(isDisconnectedGalleryError(new GalleryError('forbidden', 'Forbidden'))).toBe(false)
  })
})
