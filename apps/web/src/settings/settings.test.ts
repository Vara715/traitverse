import { describe, expect, it } from 'vitest'
import { desktopCapabilities } from './desktop'
import { decodeDisplayPreferences } from './persistence'
import { DEFAULT_UI_SETTINGS } from './settingsStore'

describe('decodeDisplayPreferences', () => {
  it('migrates plain unversioned boolean preferences and preserves defaults for missing keys', () => {
    expect(decodeDisplayPreferences({ reducedMotion: true, showGrid: false })).toEqual({
      ...DEFAULT_UI_SETTINGS,
      reducedMotion: true,
      showGrid: false,
    })
  })

  it('accepts version 1 records and strips unknown or non-boolean fields', () => {
    const raw = {
      version: 1,
      highContrastLabels: true,
      showLabels: 'yes',
      extra: { theme: 'ignored' },
    }
    expect(decodeDisplayPreferences(raw)).toEqual({
      ...DEFAULT_UI_SETTINGS,
      highContrastLabels: true,
    })
  })

  it('rejects null, arrays, primitives, and unsupported future versions', () => {
    expect(decodeDisplayPreferences(null)).toBeNull()
    expect(decodeDisplayPreferences([])).toBeNull()
    expect(decodeDisplayPreferences('invalid')).toBeNull()
    expect(decodeDisplayPreferences({ version: 2, reducedMotion: true })).toBeNull()
  })
})

describe('desktopCapabilities', () => {
  it('defaults to browser mode with no secret store bridge', () => {
    expect(desktopCapabilities({})).toEqual({ desktop: false, secretStore: false })
    expect(desktopCapabilities(null)).toEqual({ desktop: false, secretStore: false })
  })

  it('requires explicit desktop flag and valid secret-store bridge', () => {
    expect(desktopCapabilities({ __TRAITVERSE_DESKTOP__: true })).toEqual({
      desktop: true,
      secretStore: false,
    })
    expect(desktopCapabilities({
      __TRAITVERSE_DESKTOP__: 'yes',
      __TRAITVERSE_DESKTOP_AI__: { hasSecretStore: true, invoke: () => Promise.resolve('{}') },
    })).toEqual({
      desktop: false,
      secretStore: true,
    })
    expect(desktopCapabilities({
      __TRAITVERSE_DESKTOP__: true,
      __TRAITVERSE_DESKTOP_AI__: { hasSecretStore: false, invoke: () => Promise.resolve('{}') },
    })).toEqual({
      desktop: true,
      secretStore: false,
    })
  })
})
