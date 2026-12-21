import { createStore, get, set } from 'idb-keyval'
import { z } from 'zod'
import { create } from 'zustand'
import { profileNames, type Profile } from './profiles'

const savedProfile = z.enum(profileNames)
let preferences: ReturnType<typeof createStore> | undefined

function storage() {
  return preferences ??= createStore('traitverse', 'preferences')
}

type Preference = {
  profile: Profile
  status: 'Loading' | 'Ready' | 'Saving' | 'Saved locally' | 'Storage unavailable'
}
export const usePreference = create<Preference>(() => ({ profile: 'Balanced', status: 'Loading' }))

export async function loadPreference() {
  try {
    const result = savedProfile.safeParse(await get<unknown>('profile', storage()))
    usePreference.setState({ profile: result.success ? result.data : 'Balanced', status: 'Ready' })
  } catch {
    usePreference.setState({ status: 'Storage unavailable' })
  }
}

export async function chooseProfile(profile: Profile) {
  usePreference.setState({ profile, status: 'Saving' })
  try {
    await set('profile', profile, storage())
    usePreference.setState({ status: 'Saved locally' })
  } catch {
    usePreference.setState({ status: 'Storage unavailable' })
  }
}
