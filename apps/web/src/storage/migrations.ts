import { LEGACY_PREFERENCES_STORE, STORE_NAMES } from './records'

export const DATABASE_NAME = 'traitverse'
export const DATABASE_VERSION = 2

export interface StorageMigrationContext {
  readonly db: IDBDatabase
  readonly transaction: IDBTransaction
  readonly oldVersion: number
  readonly newVersion: number
}

export interface StorageMigration {
  readonly version: number
  readonly name: string
  upgrade(context: StorageMigrationContext): void
}

function ensureIndex(store: IDBObjectStore, name: string, keyPath: string): void {
  if (!store.indexNames.contains(name)) store.createIndex(name, keyPath, { unique: false })
}

function ensureBaseSchema(db: IDBDatabase): void {
  if (!db.objectStoreNames.contains('settings')) {
    const store = db.createObjectStore('settings', { keyPath: 'key' })
    ensureIndex(store, 'updatedAt', 'updatedAt')
  }
  if (!db.objectStoreNames.contains('templates')) {
    const store = db.createObjectStore('templates', { keyPath: 'id' })
    ensureIndex(store, 'updatedAt', 'updatedAt')
  }
  if (!db.objectStoreNames.contains('scenarios')) {
    const store = db.createObjectStore('scenarios', { keyPath: 'id' })
    ensureIndex(store, 'updatedAt', 'updatedAt')
    ensureIndex(store, 'name', 'name')
  }
  if (!db.objectStoreNames.contains('replays')) {
    const store = db.createObjectStore('replays', { keyPath: 'id' })
    ensureIndex(store, 'updatedAt', 'updatedAt')
    ensureIndex(store, 'runId', 'runId')
    ensureIndex(store, 'engineVersion', 'engineVersion')
  }
  // Keep the legacy out-of-line key store so older preference code can open
  // the same database at any time.
  if (!db.objectStoreNames.contains(LEGACY_PREFERENCES_STORE)) {
    db.createObjectStore(LEGACY_PREFERENCES_STORE)
  }
}

function ensureIndexes(transaction: IDBTransaction): void {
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

function copyLegacyPreferences(transaction: IDBTransaction, db: IDBDatabase): void {
  if (!db.objectStoreNames.contains(LEGACY_PREFERENCES_STORE)) return
  const legacy = transaction.objectStore(LEGACY_PREFERENCES_STORE)
  const settings = transaction.objectStore('settings')
  const cursorRequest = legacy.openCursor()
  cursorRequest.onerror = event => {
    // A corrupt legacy record must not block the schema migration.
    event.preventDefault()
  }
  cursorRequest.onsuccess = () => {
    const cursor = cursorRequest.result
    if (!cursor) return
    const key = typeof cursor.key === 'string' ? cursor.key : String(cursor.key)
    const value: unknown = cursor.value
    if (key.length > 0 && key.length <= 128) {
      const existingRequest = settings.get(key)
      existingRequest.onerror = event => {
        event.preventDefault()
      }
      existingRequest.onsuccess = () => {
        if (existingRequest.result !== undefined) return
        const putRequest = settings.put({ key, value, updatedAt: Date.now() })
        putRequest.onerror = event => {
          event.preventDefault()
        }
      }
    }
    cursor.continue()
  }
}

export const MIGRATIONS: readonly StorageMigration[] = Object.freeze([
  {
    version: 1,
    name: 'separate-stores',
    upgrade({ db }) {
      ensureBaseSchema(db)
    },
  },
  {
    version: 2,
    name: 'indexes-and-legacy-preferences',
    upgrade({ db, transaction }) {
      // A database created by the previous preferences-only app is already
      // version 1, so repair missing stores before migrating legacy rows.
      ensureBaseSchema(db)
      ensureIndexes(transaction)
      copyLegacyPreferences(transaction, db)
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
