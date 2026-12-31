import { persistAudioPreferences } from '../audio/audioStore'
import { getStorage } from '../storage/index'
import { DEFAULT_UI_SETTINGS, useUiSettings, type UiSettings } from './settingsStore'

const key = 'ui-settings'
const fields = Object.keys(DEFAULT_UI_SETTINGS) as (keyof UiSettings)[]

/** Migrate plain display preferences without copying arbitrary settings or methods. */
export function decodeDisplayPreferences(raw: unknown): UiSettings | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  if ('version' in raw && raw.version !== 1) return null
  const source = raw as Record<string, unknown>
  const result = { ...DEFAULT_UI_SETTINGS }
  for (const field of fields) {
    const value = source[field]
    if (typeof value === 'boolean') result[field] = value
  }
  return result
}

export function persistDisplayPreferences() {
  const stopAudio = persistAudioPreferences()
  const storage = getStorage()
  let changed = false
  let disposed = false
  let hydrating = false
  const unsubscribe = useUiSettings.subscribe(state => {
    if (hydrating) return
    changed = true
    const decoded = decodeDisplayPreferences(state)
    if (decoded) void storage.setSetting(key, { version: 1, ...decoded })
  })
  void storage.getSetting(key).then(result => {
    if (!result.ok || disposed || changed) return
    const settings = decodeDisplayPreferences(result.value)
    if (!settings) return
    hydrating = true
    try {
      useUiSettings.setState(settings)
    } finally {
      hydrating = false
    }
  })
  return () => { disposed = true; unsubscribe(); stopAudio() }
}
