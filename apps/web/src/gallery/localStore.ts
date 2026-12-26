import { z } from 'zod'
import type { TraitverseStorage } from '../storage/adapter'
import { utf8ByteLength } from '../sharing/json'
import {
  DEFAULT_LOCAL_STORAGE_KEY,
  DEFAULT_OPT_IN_PREF_KEY,
  MAX_LOCAL_STORE_BYTES,
} from './config'
import { GalleryError } from './errors'
import type {
  GalleryItemRecord,
  GalleryReportRecord,
  ModerationEventRecord,
} from './types'

export interface LocalGallerySnapshot {
  readonly version: 1
  readonly items: readonly GalleryItemRecord[]
  readonly reports: readonly GalleryReportRecord[]
  readonly auditLog: readonly ModerationEventRecord[]
}

const EmptySnapshot: LocalGallerySnapshot = Object.freeze({
  version: 1,
  items: [],
  reports: [],
  auditLog: [],
})

const SnapshotHeaderSchema = z.object({
  version: z.literal(1),
  items: z.array(z.unknown()),
  reports: z.array(z.unknown()),
  auditLog: z.array(z.unknown()),
}).strict()

export interface LocalGalleryPersistence {
  load(): Promise<LocalGallerySnapshot>
  save(snapshot: LocalGallerySnapshot): Promise<void>
}

export function createMemoryGalleryPersistence(initial?: LocalGallerySnapshot): LocalGalleryPersistence {
  let state: LocalGallerySnapshot = initial ?? EmptySnapshot
  return {
    async load() {
      return state
    },
    async save(snapshot) {
      const bytes = utf8ByteLength(JSON.stringify(snapshot))
      if (bytes > MAX_LOCAL_STORE_BYTES) {
        throw new GalleryError('quota-exceeded', 'Local gallery storage quota exceeded.')
      }
      state = snapshot
    },
  }
}

/**
 * Persist local gallery data in the existing TraitverseStorage 'settings' store
 * to avoid adding an IndexedDB schema migration.
 */
export function createStorageGalleryPersistence(
  storage: TraitverseStorage,
  key = DEFAULT_LOCAL_STORAGE_KEY,
): LocalGalleryPersistence {
  return {
    async load() {
      const res = await storage.getSetting(key)
      if (!res.ok || res.value === null) return EmptySnapshot
      const parsed = SnapshotHeaderSchema.safeParse(res.value)
      if (!parsed.success) return EmptySnapshot
      return parsed.data as unknown as LocalGallerySnapshot
    },
    async save(snapshot) {
      const bytes = utf8ByteLength(JSON.stringify(snapshot))
      if (bytes > MAX_LOCAL_STORE_BYTES) {
        throw new GalleryError('quota-exceeded', 'Local gallery storage quota exceeded. Delete older local items first.')
      }
      const res = await storage.setSetting(key, snapshot)
      if (!res.ok) {
        throw new GalleryError(
          res.error.code === 'quota' ? 'quota-exceeded' : 'server',
          res.error.message,
        )
      }
    },
  }
}

/**
 * Read the local opt-in preference for connecting to an external/local gallery service.
 * Always defaults to false (local-only fallback) when unset or unreadable.
 */
export function readGalleryOptInPreference(key = DEFAULT_OPT_IN_PREF_KEY): boolean {
  if (typeof globalThis.localStorage === 'undefined') return false
  try {
    return globalThis.localStorage.getItem(key) === 'true'
  } catch {
    return false
  }
}

export function writeGalleryOptInPreference(optedIn: boolean, key = DEFAULT_OPT_IN_PREF_KEY): void {
  if (typeof globalThis.localStorage === 'undefined') return
  try {
    globalThis.localStorage.setItem(key, optedIn ? 'true' : 'false')
  } catch {
    // Ignore storage quota/privacy failures; in-memory state remains authoritative for this session.
  }
}
