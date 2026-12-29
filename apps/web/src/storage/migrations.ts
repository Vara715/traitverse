import { KEY_PATHS, LEGACY_PREFERENCES_STORE, STORE_NAMES } from './records'

export const DATABASE_NAME = 'traitverse'
export const DATABASE_VERSION = 2

export interface StorageMigrationContext {
  readonly db: IDBDatabase
  readonly transaction: IDBTransaction
  readonly oldVersion: number
  readonly newVersion: number
  readonly onError?: ((error: unknown) => void) | undefined
}

export interface StorageMigration {
  readonly version: number
  readonly name: string
  upgrade(context: StorageMigrationContext): void
}

function ensureIndex(store: IDBObjectStore, name: string, keyPath: string): void {
  if (!store.indexNames.contains(name)) {
    store.createIndex(name, keyPath, { unique: false })
    return
  }
  if (typeof store.index === 'function' && store.index(name).keyPath !== keyPath) {
    throw new Error(`Incompatible index key path for ${store.name}.${name}`)
  }
}

function ensureBaseSchema(db: IDBDatabase): void {
  for (const name of STORE_NAMES) {
    if (!db.objectStoreNames.contains(name)) {
      db.createObjectStore(name, { keyPath: KEY_PATHS[name] })
    }
  }
  // Keep the legacy out-of-line key store so older preference code can open
  // the same database at any time.
  if (!db.objectStoreNames.contains(LEGACY_PREFERENCES_STORE)) {
    db.createObjectStore(LEGACY_PREFERENCES_STORE)
  }
}

function ensureIndexes(transaction: IDBTransaction): void {
  for (const name of STORE_NAMES) {
    if (transaction.objectStore(name).keyPath !== KEY_PATHS[name]) {
      throw new Error(`Incompatible key path for ${name}`)
    }
  }
  if (transaction.objectStore(LEGACY_PREFERENCES_STORE).keyPath !== null) {
    throw new Error('Incompatible key path for legacy preferences')
  }
  const settings = transaction.objectStore('settings')
  ensureIndex(settings, 'updatedAt', 'updatedAt')
  const templates = transaction.objectStore('templates')
  ensureIndex(templates, 'updatedAt', 'updatedAt')
  const scenarios = transaction.objectStore('scenarios')
  ensureIndex(scenarios, 'updatedAt', 'updatedAt')
  ensureIndex(scenarios, 'name', 'name')
  const replays = transaction.objectStore('replays')
  ensureIndex(replays, 'updatedAt', 'updatedAt')
  ensureIndex(replays, 'runId', 'runId')
  ensureIndex(replays, 'engineVersion', 'engineVersion')
}

function copyLegacyPreferences(
  transaction: IDBTransaction,
  db: IDBDatabase,
  onError?: (error: unknown) => void,
): void {
  if (!db.objectStoreNames.contains(LEGACY_PREFERENCES_STORE)) return
  const legacy = transaction.objectStore(LEGACY_PREFERENCES_STORE)
  const settings = transaction.objectStore('settings')
  const failUpgrade = (error: unknown) => {
    onError?.(error)
    try {
      transaction.abort()
    } catch {
      // The transaction may already be aborting.
    }
  }
  const cursorRequest = legacy.openCursor()
  // Skip invalid keys without coercing them into a different user's setting.
  // Request failures must abort the entire upgrade so a retry starts at v1.
  cursorRequest.onsuccess = () => {
    try {
      const cursor = cursorRequest.result
      if (!cursor) return
      const key = cursor.key
      if (typeof key !== 'string' || key.length === 0 || key.length > 128 || cursor.value === undefined) {
        cursor.continue()
        return
      }
      const existing = settings.get(key)
      existing.onsuccess = () => {
        try {
          if (existing.result === undefined) {
            settings.put({ key, value: cursor.value, updatedAt: Date.now() })
          }
          cursor.continue()
        } catch (error) {
          failUpgrade(error)
        }
      }
    } catch (error) {
      failUpgrade(error)
    }
  }
}

export const MIGRATIONS: readonly StorageMigration[] = Object.freeze([
  {
    version: 1,
    name: 'separate-stores',
    upgrade({ db, transaction }) {
      ensureBaseSchema(db)
      ensureIndexes(transaction)
    },
  },
  {
    version: 2,
    name: 'indexes-and-legacy-preferences',
    upgrade({ db, transaction, onError }) {
      // A database created by the previous preferences-only app is already
      // version 1, so repair missing stores before migrating legacy rows.
      ensureBaseSchema(db)
      ensureIndexes(transaction)
      copyLegacyPreferences(transaction, db, onError)
    },
  },
])

export function runMigrations(context: StorageMigrationContext): void {
  for (const migration of MIGRATIONS) {
    if (migration.version <= context.oldVersion || migration.version > context.newVersion) continue
    migration.upgrade(context)
  }
}

export function expectedStoreNames(): readonly string[] {
  return [...STORE_NAMES, LEGACY_PREFERENCES_STORE]
}
