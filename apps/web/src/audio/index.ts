export {
  AUDIO_CUE_META,
  AUDIO_SETTINGS_KEY,
  AUDIO_SETTINGS_VERSION,
  DEFAULT_AUDIO_CUE_TOGGLES,
  DEFAULT_AUDIO_PREFERENCES,
  clampVolume,
  decodeAudioPreferences,
  encodeAudioPreferences,
  isAudioEffectivelySilent,
  resolveCueGain,
} from './types'
export type {
  AudioCategory,
  AudioCueId,
  AudioCueToggles,
  AudioMode,
  AudioPreferences,
} from './types'
export { CUE_RECIPES, cueTotalDurationSec, encodeWavMono16, playSynthCue, renderCueToPcm16 } from './synth'
export type { ToneNote } from './synth'
export {
  persistAudioPreferences,
  readAudioPreferencesSnapshot,
  useAudioPreferences,
} from './audioStore'
export type { AudioPersistenceStatus, AudioPreferencesStoreState } from './audioStore'
export { createAudioEngine } from './engine'
export type { AudioEngine, AudioEngineOptions } from './engine'
export { createAudioCueCursor, deriveAudioCues, resetAudioCueCursor } from './cues'
export type { AudioCueCursor } from './cues'
