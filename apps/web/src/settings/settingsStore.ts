import { useEffect, useState } from 'react'
import { create } from 'zustand'

export interface UiSettings {
  readonly reducedMotion: boolean
  readonly highContrastLabels: boolean
  readonly showLabels: boolean
  readonly showTrails: boolean
  readonly showGrid: boolean
}

export interface UiSettingsState extends UiSettings {
  readonly setSetting: <K extends keyof UiSettings>(key: K, value: UiSettings[K]) => void
  readonly resetSettings: () => void
}

export const DEFAULT_UI_SETTINGS: UiSettings = Object.freeze({
  reducedMotion: false,
  highContrastLabels: false,
  showLabels: true,
  showTrails: true,
  showGrid: true,
})

export const useUiSettings = create<UiSettingsState>((set) => ({
  ...DEFAULT_UI_SETTINGS,
  setSetting: (key, value) => set({ [key]: value } as Pick<UiSettings, typeof key>),
  resetSettings: () => set({ ...DEFAULT_UI_SETTINGS }),
}))

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'

export function usePrefersReducedMotion(): boolean {
  const [prefers, setPrefers] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
    return window.matchMedia(REDUCED_MOTION_QUERY).matches
  })

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const media = window.matchMedia(REDUCED_MOTION_QUERY)
    const update = () => setPrefers(media.matches)
    update()
    if (typeof media.addEventListener === 'function') {
      media.addEventListener('change', update)
      return () => media.removeEventListener('change', update)
    }
    media.addListener(update)
    return () => media.removeListener(update)
  }, [])

  return prefers
}

/** Combine the explicit setting with the operating-system motion preference. */
export function useEffectiveReducedMotion(): boolean {
  const setting = useUiSettings((state) => state.reducedMotion)
  const preference = usePrefersReducedMotion()
  return setting || preference
}
