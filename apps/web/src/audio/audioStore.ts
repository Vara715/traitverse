import { create } from 'zustand'
import { getStorage } from '../storage/index'
import {
  AUDIO_SETTINGS_KEY,
  DEFAULT_AUDIO_CUE_TOGGLES,
  DEFAULT_AUDIO_PREFERENCES,
  clampVolume,
  decodeAudioPreferences,
  encodeAudioPreferences,
} from './types'
import type { AudioCueToggles, AudioMode, AudioPreferences } from './types'

export type AudioPersistenceStatus = 'idle' | 'saving' | 'saved' | 'unavailable'

export interface AudioPreferencesStoreState extends AudioPreferences {
  readonly persistenceStatus: AudioPersistenceStatus
  readonly setEnabled: (enabled: boolean) => void
  readonly setMasterVolume: (volume: number) => void
  readonly setSfxVolume: (volume: number) => void
  readonly setDialogueVolume: (volume: number) => void
  readonly setUiVolume: (volume: number) => void
  readonly setAmbientVolume: (volume: number) => void
  readonly setMode: (mode: AudioMode) => void
  readonly setCueToggle: <K extends keyof AudioCueToggles>(key: K, value: AudioCueToggles[K]) => void
  readonly resetAudioPreferences: () => void
}

export const useAudioPreferences = create<AudioPreferencesStoreState>((set) => ({
  ...DEFAULT_AUDIO_PREFERENCES,
  persistenceStatus: 'idle',
  setEnabled: (enabled) => set({ enabled: Boolean(enabled) }),
  setMasterVolume: (volume) => set({ masterVolume: clampVolume(volume) }),
  setSfxVolume: (volume) => set({ sfxVolume: clampVolume(volume) }),
  setDialogueVolume: (volume) => set({ dialogueVolume: clampVolume(volume) }),
  setUiVolume: (volume) => set({ uiVolume: clampVolume(volume) }),
  setAmbientVolume: (volume) => set({ ambientVolume: clampVolume(volume) }),
  setMode: (mode) => set({ mode: mode === 'samples' ? 'samples' : 'synth' }),
  setCueToggle: (key, value) =>
    set((state) => ({ cues: { ...state.cues, [key]: Boolean(value) } })),
  resetAudioPreferences: () =>
    set({
      ...DEFAULT_AUDIO_PREFERENCES,
      cues: { ...DEFAULT_AUDIO_CUE_TOGGLES },
    }),
}))

let audioPersistRefCount = 0
let stopAudioPersistence: (() => void) | null = null

export function readAudioPreferencesSnapshot(state: AudioPreferences): AudioPreferences {
  return {
    enabled: state.enabled,
    masterVolume: state.masterVolume,
    sfxVolume: state.sfxVolume,
    dialogueVolume: state.dialogueVolume,
    uiVolume: state.uiVolume,
    ambientVolume: state.ambientVolume,
    mode: state.mode,
    cues: state.cues,
  }
}

/**
 * Hydrate and persist audio preferences in IndexedDB using the same
 * race-safe pattern as display preferences. Safe to mount multiple times.
 */
export function persistAudioPreferences(): () => void {
  audioPersistRefCount += 1
  if (stopAudioPersistence === null) {
    const storage = getStorage()
    let changed = false
    let disposed = false
    let hydrating = false
    let lastEncoded = ''

    const unsubscribe = useAudioPreferences.subscribe((state) => {
      if (hydrating || disposed) return
      const payload = encodeAudioPreferences(state)
      const encoded = JSON.stringify(payload)
      if (encoded === lastEncoded) return
      lastEncoded = encoded
      changed = true
      useAudioPreferences.setState({ persistenceStatus: 'saving' })
      void storage.setSetting(AUDIO_SETTINGS_KEY, payload).then((result) => {
        if (disposed) return
        useAudioPreferences.setState({
          persistenceStatus: result.ok ? 'saved' : 'unavailable',
        })
      }).catch(() => {
        if (!disposed) useAudioPreferences.setState({ persistenceStatus: 'unavailable' })
      })
    })

    void storage.getSetting(AUDIO_SETTINGS_KEY).then((result) => {
      if (disposed || changed) return
      if (!result.ok) {
        useAudioPreferences.setState({ persistenceStatus: 'unavailable' })
        return
      }
      const decoded = decodeAudioPreferences(result.value)
      if (!decoded) {
        lastEncoded = JSON.stringify(encodeAudioPreferences(useAudioPreferences.getState()))
        useAudioPreferences.setState({ persistenceStatus: 'saved' })
        return
      }
      lastEncoded = JSON.stringify(encodeAudioPreferences(decoded))
      hydrating = true
      try {
        useAudioPreferences.setState({ ...decoded, persistenceStatus: 'saved' })
      } finally {
        hydrating = false
      }
    }).catch(() => {
      if (!disposed) useAudioPreferences.setState({ persistenceStatus: 'unavailable' })
    })

    stopAudioPersistence = () => {
      disposed = true
      unsubscribe()
    }
  }

  let released = false
  return () => {
    if (released) return
    released = true
    audioPersistRefCount = Math.max(0, audioPersistRefCount - 1)
    if (audioPersistRefCount === 0 && stopAudioPersistence) {
      const cleanup = stopAudioPersistence
      stopAudioPersistence = null
      cleanup()
    }
  }
}
