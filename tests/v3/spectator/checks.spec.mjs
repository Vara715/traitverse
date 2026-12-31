import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { test } from 'node:test'
import {
  AUDIO_CUE_META,
  DEFAULT_AUDIO_PREFERENCES,
  clampVolume,
  decodeAudioPreferences,
  encodeAudioPreferences,
  isAudioEffectivelySilent,
  resolveCueGain,
} from '../../../apps/web/src/audio/types.ts'
import {
  CUE_RECIPES,
  encodeWavMono16,
  renderCueToPcm16,
} from '../../../apps/web/src/audio/synth.ts'
import {
  clearPathHistory,
  createPathHistory,
  recordSnapshotPaths,
} from '../../../apps/web/src/arena/pathHistory.ts'

const root = resolve(import.meta.dirname, '../../..')
const read = (relPath) => readFileSync(resolve(root, relPath), 'utf8')

// Strip extensionless relative TS imports aren't supported by Node directly when modules import other modules;
// test pure modules directly + test engine/cues/models via lightweight virtual check in Vitest and static/source invariants here.

test('audio preferences default to fully silent and validate migrations strictly', () => {
  assert.equal(DEFAULT_AUDIO_PREFERENCES.enabled, false)
  assert.equal(isAudioEffectivelySilent(DEFAULT_AUDIO_PREFERENCES), true)
  assert.equal(resolveCueGain(DEFAULT_AUDIO_PREFERENCES, 'goalCrossed'), 0)

  const enabled = { ...DEFAULT_AUDIO_PREFERENCES, enabled: true }
  assert.equal(isAudioEffectivelySilent(enabled), false)
  assert.ok(resolveCueGain(enabled, 'goalCrossed') > 0)
  // UI cues default off even when master sound is enabled.
  assert.equal(resolveCueGain(enabled, 'uiClick'), 0)
  // Zero master volume is strictly silent even when enabled is true.
  assert.equal(isAudioEffectivelySilent({ ...enabled, masterVolume: 0 }), true)
  assert.equal(resolveCueGain({ ...enabled, masterVolume: 0 }, 'goalCrossed'), 0)

  assert.equal(clampVolume(-0.4), 0)
  assert.equal(clampVolume(2.5), 1)
  assert.equal(clampVolume(Number.NaN), 0)

  const encoded = encodeAudioPreferences({
    ...DEFAULT_AUDIO_PREFERENCES,
    enabled: true,
    masterVolume: 0.8,
    mode: 'samples',
    cues: { ...DEFAULT_AUDIO_PREFERENCES.cues, ui: true },
  })
  const decoded = decodeAudioPreferences({ ...encoded, extraField: 'ignored' })
  assert.deepEqual(decoded, {
    ...DEFAULT_AUDIO_PREFERENCES,
    enabled: true,
    masterVolume: 0.8,
    mode: 'samples',
    cues: { ...DEFAULT_AUDIO_PREFERENCES.cues, ui: true },
  })

  assert.equal(decodeAudioPreferences(null), null)
  assert.equal(decodeAudioPreferences([]), null)
  assert.equal(decodeAudioPreferences({ version: 99, enabled: true }), null)
  assert.equal(
    decodeAudioPreferences({ version: 1, enabled: 'yes', masterVolume: 'loud' })?.enabled,
    false,
  )
})

test('every audio cue has an original synth recipe and valid PCM16 WAV encoding', () => {
  for (const cueId of Object.keys(AUDIO_CUE_META)) {
    assert.ok(Array.isArray(CUE_RECIPES[cueId]), `Missing recipe for ${cueId}`)
    assert.ok(CUE_RECIPES[cueId].length >= 1, `Empty recipe for ${cueId}`)
  }

  const pcm = renderCueToPcm16('victory', 16000)
  assert.ok(pcm.length > 2000)
  let maxSample = 0
  for (let i = 0; i < pcm.length; i += 1) {
    maxSample = Math.max(maxSample, Math.abs(pcm[i]))
  }
  assert.ok(maxSample > 1000 && maxSample <= 32767, `Unexpected peak amplitude ${maxSample}`)

  const wav = encodeWavMono16(pcm, 16000)
  assert.equal(wav.byteLength, 44 + pcm.length * 2)
  assert.equal(String.fromCharCode(...wav.slice(0, 4)), 'RIFF')
  assert.equal(String.fromCharCode(...wav.slice(8, 12)), 'WAVE')
  assert.equal(String.fromCharCode(...wav.slice(12, 16)), 'fmt ')
  assert.equal(String.fromCharCode(...wav.slice(36, 40)), 'data')
})

test('generated public audio WAV assets match manifest metadata and valid RIFF headers', () => {
  const manifestPath = resolve(root, 'apps/web/public/audio/manifest.json')
  assert.equal(existsSync(manifestPath), true)
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  assert.equal(manifest.original, true)
  assert.equal(manifest.channels, 1)
  assert.equal(manifest.bitsPerSample, 16)
  const files = Object.entries(manifest.files)
  assert.ok(files.length >= 9)

  for (const [fileName, meta] of files) {
    const filePath = resolve(root, 'apps/web/public/audio', fileName)
    assert.equal(existsSync(filePath), true, `Missing asset ${fileName}`)
    const bytes = readFileSync(filePath)
    assert.equal(bytes.byteLength, meta.bytes, `Byte size mismatch for ${fileName}`)
    assert.equal(bytes.subarray(0, 4).toString('ascii'), 'RIFF')
    assert.equal(bytes.subarray(8, 12).toString('ascii'), 'WAVE')
    assert.equal(bytes.readUInt16LE(20), 1, `${fileName} must be PCM format`)
    assert.equal(bytes.readUInt16LE(22), 1, `${fileName} must be mono`)
    assert.equal(bytes.readUInt32LE(24), manifest.sampleRate, `${fileName} sampleRate mismatch`)
  }
})

test('pathHistory bounds ring buffer length, skips jitter, and resets on run change or rewind', () => {
  const history = createPathHistory(12)
  for (let tick = 0; tick < 30; tick += 1) {
    recordSnapshotPaths(history, {
      runId: 'run:a',
      tick,
      status: 'running',
      agents: [
        {
          id: 'agent:ada',
          position: { x: tick * 1.5, y: 10 },
          radius: 1.8,
          energy: 1,
          result: { status: 'active' },
          lastDecision: null,
        },
      ],
      objects: [],
    })
  }
  const adaPoints = history.pointsByAgent.get('agent:ada')
  assert.equal(adaPoints.length, 12)
  assert.equal(adaPoints[0].tick, 18)
  assert.equal(adaPoints.at(-1).tick, 29)

  // Tiny jitter below threshold should not append a point.
  recordSnapshotPaths(history, {
    runId: 'run:a',
    tick: 30,
    status: 'running',
    agents: [
      {
        id: 'agent:ada',
        position: { x: 29 * 1.5 + 0.05, y: 10 },
        radius: 1.8,
        energy: 1,
        result: { status: 'active' },
        lastDecision: null,
      },
    ],
    objects: [],
  })
  assert.equal(history.pointsByAgent.get('agent:ada').length, 12)

  // Backward tick jump (replay scrub) resets cleanly.
  recordSnapshotPaths(history, {
    runId: 'run:a',
    tick: 5,
    status: 'running',
    agents: [
      {
        id: 'agent:ada',
        position: { x: 7.5, y: 10 },
        radius: 1.8,
        energy: 1,
        result: { status: 'active' },
        lastDecision: null,
      },
    ],
    objects: [],
  })
  assert.equal(history.pointsByAgent.get('agent:ada').length, 1)
  assert.equal(history.pointsByAgent.get('agent:ada')[0].tick, 5)

  // Run change resets cleanly.
  recordSnapshotPaths(history, {
    runId: 'run:b',
    tick: 0,
    status: 'running',
    agents: [],
    objects: [],
  })
  assert.equal(history.runId, 'run:b')
  assert.equal(history.pointsByAgent.size, 0)

  clearPathHistory(history, null)
  assert.equal(history.runId, null)
})

test('ArenaWorkspace switches Game/Analysis without remounting simulation and preserves tab & privacy invariants', () => {
  const workspace = read('apps/web/src/arena/ArenaWorkspace.tsx')
  assert.match(workspace, /import '\.\.\/styles\/spectator\.css'/)
  assert.match(workspace, /data-arena-mode=\{arenaMode\}/)
  assert.match(workspace, /aria-label="Arena presentation view"/)
  assert.match(workspace, /showBubbles=\{arenaMode === 'analysis' && showBubbles && !isShowingReplay\}/)
  assert.match(workspace, /event\.key === 'v' \|\| event\.key === 'V'/)
  assert.match(workspace, /event\.key === 'm' \|\| event\.key === 'M'/)
  assert.match(workspace, /<GameHud/)
  assert.match(workspace, /<AnalysisPanel/)
  assert.match(workspace, /<VictoryOverlay/)
  assert.match(workspace, /<EventNotifications/)
  assert.match(workspace, /<ArenaOverlayLayer/)
  assert.match(workspace, /<AudioQuickControl/)
  assert.doesNotMatch(workspace, /key=\{arenaMode\}/)
  assert.match(workspace, /const DOCK_TABS[\s\S]*?\{ id: 'ranking', label: 'Ranking' \}[\s\S]*?\{ id: 'analysis', label: 'Analysis' \}[\s\S]*?\{ id: 'results', label: 'Results' \}/)

  // Verify Ranking remains first and Results remains last for Home/End keyboard navigation.
  const tabMatch = workspace.match(/const DOCK_TABS[\s\S]*?\] as const/)
  assert.ok(tabMatch)
  const ids = [...tabMatch[0].matchAll(/id: '([a-z]+)'/g)].map((m) => m[1])
  assert.equal(ids[0], 'ranking')
  assert.equal(ids.at(-1), 'results')
  assert.ok(ids.includes('analysis'))
  assert.ok(ids.includes('inspector'))
  assert.ok(ids.includes('messages'))
  assert.ok(ids.includes('events'))
})

test('presentation modules obey reduced motion, silent operation, persistence wiring, and zero simulation mutation', () => {
  const spectatorCss = read('apps/web/src/styles/spectator.css')
  assert.match(spectatorCss, /@media \(prefers-reduced-motion: reduce\)[\s\S]*?animation: none !important;[\s\S]*?transition: none !important;/)
  assert.match(spectatorCss, /\[data-motion='reduced'\][\s\S]*?animation: none !important;[\s\S]*?transition: none !important;/)
  assert.match(spectatorCss, /@media \(max-width: 639px\)/)

  const engineSrc = read('apps/web/src/audio/engine.ts')
  assert.match(engineSrc, /if \(isAudioEffectivelySilent\(prefs\)\) return null/)
  assert.match(engineSrc, /MAX_CONCURRENT_VOICES = 6/)

  const persistence = read('apps/web/src/settings/persistence.ts')
  assert.match(persistence, /persistAudioPreferences\(\)/)
  assert.match(persistence, /stopAudio\(\)/)

  const settingsPanel = read('apps/web/src/settings/SettingsPanel.tsx')
  assert.match(settingsPanel, /<AudioSettingsSection/)

  const overlaySrc = read('apps/web/src/arena/ArenaOverlayLayer.tsx')
  assert.match(overlaySrc, /viewMode === 'knowledge' && agentId !== selectedAgentId/)
  assert.match(overlaySrc, /if \(viewMode === 'knowledge'\) return null/)

  const modelSrc = read('apps/web/src/arena/spectatorModel.ts')
  assert.match(modelSrc, /viewMode === 'knowledge' && bubble\.speakerId !== selectedAgentId/)
  assert.match(modelSrc, /if \(viewMode === 'knowledge' && snapshot\)/)

  const directorSrc = read('apps/web/src/arena/cameraDirector.ts')
  assert.match(directorSrc, /if \(viewMode === 'knowledge'\)/)
  assert.match(directorSrc, /BROADCAST_DWELL_MS/)

  // Ensure none of the presentation modules write simulation commands or mutate snapshots.
  for (const rel of [
    'apps/web/src/arena/spectatorModel.ts',
    'apps/web/src/arena/analysisModel.ts',
    'apps/web/src/arena/pathHistory.ts',
    'apps/web/src/arena/cameraDirector.ts',
    'apps/web/src/audio/cues.ts',
    'apps/web/src/audio/engine.ts',
  ]) {
    const src = read(rel)
    assert.doesNotMatch(src, /(?:client|sim|simulation)\.(?:dispatch|step|reset|resume|pause)\(/, `${rel} must not control simulation`)
    assert.doesNotMatch(src, /:\s*any\b|\bas\s+any\b/, `${rel} must not use any`)
  }
})

test('all apps/web/src files edited or created avoid .ts relative import extensions for Vite/tsc compatibility', () => {
  const files = [
    'apps/web/src/audio/types.ts',
    'apps/web/src/audio/synth.ts',
    'apps/web/src/audio/audioStore.ts',
    'apps/web/src/audio/engine.ts',
    'apps/web/src/audio/cues.ts',
    'apps/web/src/audio/index.ts',
    'apps/web/src/settings/AudioSettingsSection.tsx',
    'apps/web/src/settings/SettingsPanel.tsx',
    'apps/web/src/settings/persistence.ts',
    'apps/web/src/arena/spectatorModel.ts',
    'apps/web/src/arena/analysisModel.ts',
    'apps/web/src/arena/pathHistory.ts',
    'apps/web/src/arena/cameraDirector.ts',
    'apps/web/src/arena/CharacterOrb.tsx',
    'apps/web/src/arena/WorldObjectIcon.tsx',
    'apps/web/src/arena/AudioQuickControl.tsx',
    'apps/web/src/arena/EventNotifications.tsx',
    'apps/web/src/arena/VictoryOverlay.tsx',
    'apps/web/src/arena/GameHud.tsx',
    'apps/web/src/arena/ArenaOverlayLayer.tsx',
    'apps/web/src/arena/AnalysisPanel.tsx',
    'apps/web/src/arena/AgentInspector.tsx',
    'apps/web/src/arena/CameraToolbar.tsx',
    'apps/web/src/arena/ArenaCanvas.tsx',
    'apps/web/src/arena/ArenaWorkspace.tsx',
  ]
  for (const rel of files) {
    const src = read(rel)
    assert.doesNotMatch(src, /from\s+['"]\.\.?\/[^'"]+\.tsx?['"]/, `${rel} contains a .ts/.tsx relative import`)
  }
})
