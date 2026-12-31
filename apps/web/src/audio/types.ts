export type AudioCategory = 'sfx' | 'dialogue' | 'ui' | 'ambient'

export type AudioMode = 'synth' | 'samples'

export type AudioCueId =
  | 'goalCrossed'
  | 'victory'
  | 'incompleteEnd'
  | 'evolution'
  | 'alliance'
  | 'conflict'
  | 'discovery'
  | 'setback'
  | 'dialogue'
  | 'resource'
  | 'switchToggle'
  | 'viewSwitch'
  | 'uiClick'
  | 'pause'
  | 'resume'

export interface AudioCueToggles {
  readonly objectives: boolean
  readonly evolution: boolean
  readonly social: boolean
  readonly conflicts: boolean
  readonly world: boolean
  readonly ui: boolean
}

export interface AudioPreferences {
  /** Master opt-in switch. Defaults to false for fully silent operation out of the box. */
  readonly enabled: boolean
  readonly masterVolume: number
  readonly sfxVolume: number
  readonly dialogueVolume: number
  readonly uiVolume: number
  readonly ambientVolume: number
  readonly mode: AudioMode
  readonly cues: AudioCueToggles
}

export const AUDIO_SETTINGS_KEY = 'audio-settings'
export const AUDIO_SETTINGS_VERSION = 1

export const DEFAULT_AUDIO_CUE_TOGGLES: AudioCueToggles = Object.freeze({
  objectives: true,
  evolution: true,
  social: true,
  conflicts: true,
  world: true,
  ui: false,
})

export const DEFAULT_AUDIO_PREFERENCES: AudioPreferences = Object.freeze({
  enabled: false,
  masterVolume: 0.6,
  sfxVolume: 0.72,
  dialogueVolume: 0.42,
  uiVolume: 0.36,
  ambientVolume: 0,
  mode: 'synth',
  cues: DEFAULT_AUDIO_CUE_TOGGLES,
})

export const AUDIO_CUE_META: Readonly<Record<AudioCueId, {
  readonly category: AudioCategory
  readonly toggle: keyof AudioCueToggles
  readonly cooldownMs: number
  readonly sampleFile: string | null
  readonly label: string
}>> = {
  goalCrossed: {
    category: 'sfx',
    toggle: 'objectives',
    cooldownMs: 320,
    sampleFile: 'goal.wav',
    label: 'Objective reached',
  },
  victory: {
    category: 'sfx',
    toggle: 'objectives',
    cooldownMs: 1200,
    sampleFile: 'victory.wav',
    label: 'Run completed',
  },
  incompleteEnd: {
    category: 'sfx',
    toggle: 'objectives',
    cooldownMs: 1200,
    sampleFile: 'incomplete.wav',
    label: 'Incomplete run',
  },
  evolution: {
    category: 'sfx',
    toggle: 'evolution',
    cooldownMs: 650,
    sampleFile: 'evolution.wav',
    label: 'Trait evolved',
  },
  alliance: {
    category: 'sfx',
    toggle: 'social',
    cooldownMs: 600,
    sampleFile: 'alliance.wav',
    label: 'Alliance formed',
  },
  conflict: {
    category: 'sfx',
    toggle: 'conflicts',
    cooldownMs: 700,
    sampleFile: 'conflict.wav',
    label: 'Conflict or setback',
  },
  setback: {
    category: 'sfx',
    toggle: 'conflicts',
    cooldownMs: 700,
    sampleFile: 'conflict.wav',
    label: 'Setback',
  },
  discovery: {
    category: 'sfx',
    toggle: 'world',
    cooldownMs: 550,
    sampleFile: 'discovery.wav',
    label: 'Discovery',
  },
  dialogue: {
    category: 'dialogue',
    toggle: 'social',
    cooldownMs: 420,
    sampleFile: 'dialogue.wav',
    label: 'Dialogue message',
  },
  resource: {
    category: 'sfx',
    toggle: 'world',
    cooldownMs: 360,
    sampleFile: 'discovery.wav',
    label: 'Resource gathered',
  },
  switchToggle: {
    category: 'sfx',
    toggle: 'world',
    cooldownMs: 280,
    sampleFile: 'ui-click.wav',
    label: 'Switch toggled',
  },
  viewSwitch: {
    category: 'ui',
    toggle: 'ui',
    cooldownMs: 140,
    sampleFile: 'ui-click.wav',
    label: 'View switched',
  },
  uiClick: {
    category: 'ui',
    toggle: 'ui',
    cooldownMs: 90,
    sampleFile: 'ui-click.wav',
    label: 'UI interaction',
  },
  pause: {
    category: 'ui',
    toggle: 'ui',
    cooldownMs: 160,
    sampleFile: 'ui-click.wav',
    label: 'Paused',
  },
  resume: {
    category: 'ui',
    toggle: 'ui',
    cooldownMs: 160,
    sampleFile: 'ui-click.wav',
    label: 'Resumed',
  },
}

export function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(1, value))
}

export function isAudioEffectivelySilent(prefs: AudioPreferences): boolean {
  if (!prefs.enabled) return true
  return clampVolume(prefs.masterVolume) <= 0.0001
}

export function resolveCueGain(prefs: AudioPreferences, cueId: AudioCueId): number {
  if (isAudioEffectivelySilent(prefs)) return 0
  const meta = AUDIO_CUE_META[cueId]
  if (!prefs.cues[meta.toggle]) return 0
  const categoryVolume =
    meta.category === 'sfx'
      ? prefs.sfxVolume
      : meta.category === 'dialogue'
        ? prefs.dialogueVolume
        : meta.category === 'ui'
          ? prefs.uiVolume
          : prefs.ambientVolume
  return clampVolume(prefs.masterVolume) * clampVolume(categoryVolume)
}

function readVolume(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? clampVolume(value) : fallback
}

/** Validate and migrate stored audio preferences while stripping unknown fields. */
export function decodeAudioPreferences(raw: unknown): AudioPreferences | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const source = raw as Record<string, unknown>
  if ('version' in source && source['version'] !== AUDIO_SETTINGS_VERSION) return null

  const rawCues = source['cues']
  const cueSource =
    rawCues && typeof rawCues === 'object' && !Array.isArray(rawCues)
      ? (rawCues as Record<string, unknown>)
      : null

  const cues: AudioCueToggles = {
    objectives: typeof cueSource?.['objectives'] === 'boolean' ? cueSource['objectives'] : DEFAULT_AUDIO_CUE_TOGGLES.objectives,
    evolution: typeof cueSource?.['evolution'] === 'boolean' ? cueSource['evolution'] : DEFAULT_AUDIO_CUE_TOGGLES.evolution,
    social: typeof cueSource?.['social'] === 'boolean' ? cueSource['social'] : DEFAULT_AUDIO_CUE_TOGGLES.social,
    conflicts: typeof cueSource?.['conflicts'] === 'boolean' ? cueSource['conflicts'] : DEFAULT_AUDIO_CUE_TOGGLES.conflicts,
    world: typeof cueSource?.['world'] === 'boolean' ? cueSource['world'] : DEFAULT_AUDIO_CUE_TOGGLES.world,
    ui: typeof cueSource?.['ui'] === 'boolean' ? cueSource['ui'] : DEFAULT_AUDIO_CUE_TOGGLES.ui,
  }

  const mode: AudioMode = source['mode'] === 'samples' ? 'samples' : 'synth'

  return {
    enabled: typeof source['enabled'] === 'boolean' ? source['enabled'] : DEFAULT_AUDIO_PREFERENCES.enabled,
    masterVolume: readVolume(source['masterVolume'], DEFAULT_AUDIO_PREFERENCES.masterVolume),
    sfxVolume: readVolume(source['sfxVolume'], DEFAULT_AUDIO_PREFERENCES.sfxVolume),
    dialogueVolume: readVolume(source['dialogueVolume'], DEFAULT_AUDIO_PREFERENCES.dialogueVolume),
    uiVolume: readVolume(source['uiVolume'], DEFAULT_AUDIO_PREFERENCES.uiVolume),
    ambientVolume: readVolume(source['ambientVolume'], DEFAULT_AUDIO_PREFERENCES.ambientVolume),
    mode,
    cues,
  }
}

export function encodeAudioPreferences(prefs: AudioPreferences): Record<string, unknown> {
  return {
    version: AUDIO_SETTINGS_VERSION,
    enabled: Boolean(prefs.enabled),
    masterVolume: clampVolume(prefs.masterVolume),
    sfxVolume: clampVolume(prefs.sfxVolume),
    dialogueVolume: clampVolume(prefs.dialogueVolume),
    uiVolume: clampVolume(prefs.uiVolume),
    ambientVolume: clampVolume(prefs.ambientVolume),
    mode: prefs.mode === 'samples' ? 'samples' : 'synth',
    cues: {
      objectives: Boolean(prefs.cues.objectives),
      evolution: Boolean(prefs.cues.evolution),
      social: Boolean(prefs.cues.social),
      conflicts: Boolean(prefs.cues.conflicts),
      world: Boolean(prefs.cues.world),
      ui: Boolean(prefs.cues.ui),
    },
  }
}
