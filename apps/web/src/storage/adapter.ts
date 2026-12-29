import { z } from 'zod'
import {
  CharacterTemplateSchema,
  LIMITS,
  parseConfiguration,
} from '@traitverse/schema/index'
import type {
  CharacterTemplate,
  Configuration,
} from '@traitverse/schema/index'
import { profileNames } from '../profiles'
import type { Profile } from '../profiles'
import {
  deleteTraitverseDatabase,
  openTraitverseDatabase,
  requestToPromise,
  runTransaction,
} from './database'
import {
  DATABASE_NAME,
  DATABASE_VERSION,
} from './migrations'
import {
  StorageAdapterError,
  storageFail,
  storageOk,
  toStorageErrorInfo,
} from './errors'
import type {
  StorageErrorInfo,
  StorageResult,
} from './errors'
import {
  LEGACY_PREFERENCES_STORE,
  ReplayRecordSchema,
  ReplayMetadataSchema,
  STORE_NAMES,
  ScenarioRecordSchema,
  SettingRecordSchema,
  TemplateRecordSchema,
} from './records'
import type {
  ReplayRecord,
  ScenarioRecord,
  SettingRecord,
  StoreName,
  TemplateRecord,
} from './records'

const ProfileSchema = z.enum(profileNames)

export interface StorageAdapterOptions {
  readonly databaseName?: string | undefined
  readonly version?: number | undefined
  readonly factory?: IDBFactory | undefined
  readonly now?: (() => number) | undefined
  readonly createId?: ((prefix: string) => string) | undefined
}

export interface StorageOpenInfo {
  readonly databaseName: string
  readonly version: number
  readonly stores: readonly StoreName[]
  readonly migratedLegacyStore: boolean
}

export interface StorageHealth extends StorageOpenInfo {
  readonly counts: Readonly<Record<StoreName, number>>
  readonly lastError: StorageErrorInfo | null
}

export interface TemplateSaveOptions {
  readonly createdAt?: number | undefined
  readonly updatedAt?: number | undefined
}

export type TemplateInput =
  | CharacterTemplate
  | {
    readonly template: CharacterTemplate
    readonly createdAt?: number | undefined
    readonly updatedAt?: number | undefined
  }

export interface ScenarioMetadata {
  readonly id?: string | undefined
  readonly name?: string | undefined
  readonly description?: string | undefined
  readonly createdAt?: number | undefined
  readonly updatedAt?: number | undefined
}

export type ScenarioInput =
  | Configuration
  | {
    readonly id?: string | undefined
    readonly name?: string | undefined
    readonly description?: string | undefined
    readonly config: Configuration
    readonly createdAt?: number | undefined
    readonly updatedAt?: number | undefined
  }

export interface ScenarioSaveOptions {
  readonly id?: string | undefined
  readonly name?: string | undefined
  readonly description?: string | undefined
  readonly createdAt?: number | undefined
  readonly updatedAt?: number | undefined
}

function generateId(prefix: string): string {
  const uuid = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}_${Math.floor(Math.random() * 0xffff_ffff).toString(36)}`
  return `${prefix}_${uuid}`
}

function isConfigurationInput(input: ScenarioInput): input is Configuration {
  return typeof input === 'object'
    && input !== null
    && 'kind' in input
    && (input as { kind?: unknown }).kind === 'configuration'
}

export class TraitverseStorage {
  readonly databaseName: string
  readonly version: number
  private readonly factory: IDBFactory | undefined
  private readonly now: () => number
  private readonly createId: (prefix: string) => string
  private database: IDBDatabase | null = null
  private generation = 0
  private opening: Promise<StorageResult<IDBDatabase>> | null = null
  private lastError: StorageErrorInfo | null = null

  constructor(options?: StorageAdapterOptions) {
    this.databaseName = options?.databaseName ?? DATABASE_NAME
    this.version = options?.version ?? DATABASE_VERSION
    this.factory = options?.factory
    this.now = options?.now ?? (() => Date.now())
    this.createId = options?.createId ?? generateId
  }

  getLastError(): StorageErrorInfo | null {
    return this.lastError
  }

  private fail<T>(error: unknown, fallbackCode?: 'validation'): StorageResult<T> {
    const info = fallbackCode === 'validation'
      ? { code: 'validation' as const, message: error instanceof Error ? error.message : 'Invalid record', recoverable: true }
      : toStorageErrorInfo(error)
    this.lastError = info
    return { ok: false, error: info }
  }

  private async ensureDatabase(): Promise<StorageResult<IDBDatabase>> {
    if (this.database) return storageOk(this.database)
    if (this.opening) return this.opening
    const generation = this.generation
    const opening = (async () => {
      const opened = await openTraitverseDatabase({
        name: this.databaseName,
        version: this.version,
        factory: this.factory,
      })
      if (generation !== this.generation) {
        if (opened.ok) opened.value.close()
        return storageFail<IDBDatabase>('transaction', 'Storage was closed while opening. Please retry.')
      }
      if (!opened.ok) {
        this.lastError = opened.error
        return opened
      }
      const database = opened.value
      const missing = STORE_NAMES.filter(name => !database.objectStoreNames.contains(name))
      if (missing.length > 0) {
        database.close()
        const result = storageFail<IDBDatabase>(
          'migration',
          `Local storage is missing required stores: ${missing.join(', ')}. Keep this database for recovery with a compatible build.`,
          { recoverable: true },
        )
        if (!result.ok) this.lastError = result.error
        return result
      }
      database.onversionchange = () => {
        database.close()
        if (this.database === database) this.database = null
      }
      database.onclose = () => {
        if (this.database === database) this.database = null
      }
      this.database = database
      return storageOk(database)
    })()
    this.opening = opening
    try {
      return await opening
    } finally {
      if (this.opening === opening) this.opening = null
    }
  }

  private invalidateIfClosed(database: IDBDatabase, error: unknown): void {
    const name = error && typeof error === 'object' ? (error as { name?: unknown }).name : undefined
    if (name !== 'InvalidStateError') return
    try {
      database.close()
    } catch {
      // The connection may already be closed.
    }
    if (this.database === database) this.database = null
  }

  private async withDatabase<T>(
    operation: (database: IDBDatabase) => Promise<T> | T,
  ): Promise<StorageResult<T>> {
    const opened = await this.ensureDatabase()
    if (!opened.ok) return opened
    try {
      const value = await operation(opened.value)
      return storageOk(value)
    } catch (error) {
      this.invalidateIfClosed(opened.value, error)
      return this.fail(error)
    }
  }

  private async readRaw<T>(
    database: IDBDatabase,
    store: StoreName,
    key: string,
  ): Promise<T | undefined> {
    return runTransaction(database, [store], 'readonly', async transaction => {
      const result = await requestToPromise(
        transaction.objectStore(store).get(key) as IDBRequest<T | undefined>,
      )
      return result
    })
  }

  private async listRaw(database: IDBDatabase, store: StoreName): Promise<unknown[]> {
    return runTransaction(database, [store], 'readonly', async transaction => {
      const result = await requestToPromise(
        transaction.objectStore(store).getAll() as IDBRequest<unknown[]>,
      )
      return result
    })
  }

  private async putRaw<T>(database: IDBDatabase, store: StoreName, record: T): Promise<T> {
    await runTransaction(database, [store], 'readwrite', async transaction => {
      await requestToPromise(transaction.objectStore(store).put(record))
    })
    return record
  }

  async open(): Promise<StorageResult<StorageOpenInfo>> {
    return this.withDatabase(async database => {
      return {
        databaseName: this.databaseName,
        version: database.version,
        stores: STORE_NAMES.filter(name => database.objectStoreNames.contains(name)),
        migratedLegacyStore: database.objectStoreNames.contains(LEGACY_PREFERENCES_STORE),
      }
    })
  }

  close(): void {
    this.generation++
    this.database?.close()
    this.database = null
    this.opening = null
  }

  async healthCheck(): Promise<StorageResult<StorageHealth>> {
    const opened = await this.ensureDatabase()
    if (!opened.ok) return opened
    try {
      const database = opened.value
      const counts: Record<StoreName, number> = {
        settings: 0,
        templates: 0,
        scenarios: 0,
        replays: 0,
      }
      for (const store of STORE_NAMES) {
        counts[store] = await runTransaction(database, [store], 'readonly', async transaction => {
          return requestToPromise(transaction.objectStore(store).count())
        })
      }
      return storageOk({
        databaseName: this.databaseName,
        version: database.version,
        stores: STORE_NAMES.filter(name => database.objectStoreNames.contains(name)),
        migratedLegacyStore: database.objectStoreNames.contains(LEGACY_PREFERENCES_STORE),
        counts,
        lastError: this.lastError,
      })
    } catch (error) {
      this.invalidateIfClosed(opened.value, error)
      return this.fail(error)
    }
  }

  async reset(): Promise<StorageResult<void>> {
    this.close()
    this.lastError = null
    const deleted = await deleteTraitverseDatabase({
      name: this.databaseName,
      version: this.version,
      factory: this.factory,
    })
    if (!deleted.ok) {
      this.lastError = deleted.error
      return deleted
    }
    return deleted
  }

  // Generic typed access for callers managing their own validated records.

  async getRecord<T = unknown>(
    store: StoreName,
    key: string,
    schema?: z.ZodType<T, z.ZodTypeDef, unknown>,
  ): Promise<StorageResult<T | null>> {
    return this.withDatabase(async database => {
      const raw = await this.readRaw<unknown>(database, store, key)
      if (raw === undefined) return null
      return schema ? schema.parse(raw) : raw as T
    })
  }

  async putRecord<T>(
    store: StoreName,
    record: T,
    schema?: z.ZodType<T, z.ZodTypeDef, unknown>,
  ): Promise<StorageResult<T>> {
    return this.withDatabase(async database => {
      const parsed = schema ? schema.parse(record) : record
      return this.putRaw(database, store, parsed)
    })
  }

  async deleteRecord(store: StoreName, key: string): Promise<StorageResult<boolean>> {
    return this.withDatabase(async database => {
      await runTransaction(database, [store], 'readwrite', async transaction => {
        await requestToPromise(transaction.objectStore(store).delete(key))
      })
      return true
    })
  }

  async listRecords<T = unknown>(
    store: StoreName,
    schema?: z.ZodType<T, z.ZodTypeDef, unknown>,
  ): Promise<StorageResult<readonly T[]>> {
    const opened = await this.ensureDatabase()
    if (!opened.ok) return opened
    try {
      const database = opened.value
      const raw = await this.listRaw(database, store)
      if (!schema) return storageOk(raw as T[])
      const records: T[] = []
      const skipped: StorageErrorInfo[] = []
      for (const item of raw) {
        try {
          records.push(schema.parse(item))
        } catch (error) {
          skipped.push(toStorageErrorInfo(error))
        }
      }
      return storageOk(records, skipped)
    } catch (error) {
      this.invalidateIfClosed(opened.value, error)
      return this.fail(error)
    }
  }

  async clearStore(store: StoreName): Promise<StorageResult<void>> {
    return this.withDatabase(async database => {
      await runTransaction(database, [store], 'readwrite', async transaction => {
        await requestToPromise(transaction.objectStore(store).clear())
      })
    })
  }

  // Settings

  async getSetting<T = unknown>(
    key: string,
    schema?: z.ZodType<T, z.ZodTypeDef, unknown>,
  ): Promise<StorageResult<T | null>> {
    return this.withDatabase(async database => {
      const raw = await this.readRaw<unknown>(database, 'settings', key)
      if (raw === undefined) return null
      const record = SettingRecordSchema.parse(raw)
      return schema ? schema.parse(record.value) : record.value as T
    })
  }

  async setSetting<T = unknown>(
    key: string,
    value: T,
    schema?: z.ZodType<T, z.ZodTypeDef, unknown>,
  ): Promise<StorageResult<SettingRecord>> {
    return this.withDatabase(async database => {
      if (typeof key !== 'string' || key.length === 0 || key.length > 128) {
        throw new StorageAdapterError('validation', 'Setting key must be 1 to 128 characters')
      }
      const storedValue = schema ? schema.parse(value) : value
      const record = SettingRecordSchema.parse({
        key,
        value: storedValue,
        updatedAt: this.now(),
      })
      return this.putRaw(database, 'settings', record)
    })
  }

  async deleteSetting(key: string): Promise<StorageResult<boolean>> {
    return this.deleteRecord('settings', key)
  }

  async listSettings(): Promise<StorageResult<readonly SettingRecord[]>> {
    const result = await this.listRecords('settings', SettingRecordSchema)
    if (!result.ok) return result
    const sorted = [...result.value].sort((a, b) => a.key.localeCompare(b.key))
    return storageOk(sorted, result.skipped)
  }

  async getProfile(): Promise<StorageResult<Profile | null>> {
    // Recheck settings and copy a legacy-only profile in one transaction so
    // a concurrent profile change cannot be overwritten by a stale fallback.
    return this.withDatabase(database => {
      const hasLegacy = database.objectStoreNames.contains(LEGACY_PREFERENCES_STORE)
      const stores = hasLegacy ? ['settings', LEGACY_PREFERENCES_STORE] : ['settings']
      const mode: IDBTransactionMode = hasLegacy ? 'readwrite' : 'readonly'
      return runTransaction(database, stores, mode, async transaction => {
        const settings = transaction.objectStore('settings')
        const current: unknown = await requestToPromise(settings.get('profile'))
        if (current !== undefined) return ProfileSchema.parse(SettingRecordSchema.parse(current).value)
        if (!hasLegacy) return null
        const legacy: unknown = await requestToPromise(transaction.objectStore(LEGACY_PREFERENCES_STORE).get('profile'))
        if (legacy === undefined) return null
        const profile = ProfileSchema.parse(legacy)
        await requestToPromise(settings.put({ key: 'profile', value: profile, updatedAt: this.now() }))
        return profile
      })
    })
  }

  async setProfile(profile: Profile): Promise<StorageResult<SettingRecord>> {
    return this.withDatabase(async database => {
      const parsed = ProfileSchema.parse(profile)
      const record = SettingRecordSchema.parse({
        key: 'profile',
        value: parsed,
        updatedAt: this.now(),
      })
      const hasLegacy = database.objectStoreNames.contains(LEGACY_PREFERENCES_STORE)
      const stores = hasLegacy ? ['settings', LEGACY_PREFERENCES_STORE] : ['settings']
      await runTransaction(database, stores, 'readwrite', async transaction => {
        await requestToPromise(transaction.objectStore('settings').put(record))
        if (hasLegacy) {
          await requestToPromise(transaction.objectStore(LEGACY_PREFERENCES_STORE).put(parsed, 'profile'))
        }
      })
      return record
    })
  }

  // Templates

  async saveTemplate(
    input: TemplateInput,
    options?: TemplateSaveOptions,
  ): Promise<StorageResult<TemplateRecord>> {
    return this.withDatabase(async database => {
      if (typeof input !== 'object' || input === null) {
        throw new StorageAdapterError('validation', 'Template record must be an object.')
      }
      const source = 'template' in input ? input.template : input
      const template = CharacterTemplateSchema.parse(source)
      return runTransaction(database, ['templates'], 'readwrite', async transaction => {
        const store = transaction.objectStore('templates')
        const existing: unknown = await requestToPromise(store.get(template.id))
        let existingCreated: number | undefined
        if (existing !== undefined) {
          const parsedExisting = TemplateRecordSchema.safeParse(existing)
          if (parsedExisting.success) existingCreated = parsedExisting.data.createdAt
        }
        const timestamp = this.now()
        const createdAt = options?.createdAt
          ?? ('createdAt' in input ? input.createdAt : undefined)
          ?? existingCreated
          ?? timestamp
        const updatedAt = options?.updatedAt
          ?? ('updatedAt' in input ? input.updatedAt : undefined)
          ?? timestamp
        const record = TemplateRecordSchema.parse({
          id: template.id,
          template,
          createdAt,
          updatedAt,
        })
        await requestToPromise(store.put(record))
        return record
      })
    })
  }

  async getTemplate(id: string): Promise<StorageResult<TemplateRecord | null>> {
    return this.getRecord('templates', id, TemplateRecordSchema)
  }

  async listTemplates(): Promise<StorageResult<readonly TemplateRecord[]>> {
    const result = await this.listRecords('templates', TemplateRecordSchema)
    if (!result.ok) return result
    return storageOk([...result.value].sort((a, b) => a.id.localeCompare(b.id)), result.skipped)
  }

  async deleteTemplate(id: string): Promise<StorageResult<boolean>> {
    return this.deleteRecord('templates', id)
  }

  // Scenarios

  async saveScenario(
    input: ScenarioInput,
    options?: ScenarioSaveOptions,
  ): Promise<StorageResult<ScenarioRecord>> {
    return this.withDatabase(async database => {
      if (typeof input !== 'object' || input === null) {
        throw new StorageAdapterError('validation', 'Scenario record must be an object.')
      }
      const rawConfig = isConfigurationInput(input) ? input : input.config
      const config = parseConfiguration(rawConfig)
      const recordId = options?.id
        ?? (isConfigurationInput(input) ? undefined : input.id)
        ?? this.createId('scenario')
      const name = options?.name
        ?? (isConfigurationInput(input) ? config.scenario.name : input.name)
        ?? config.scenario.name
      const description = options?.description
        ?? (isConfigurationInput(input) ? undefined : input.description)
      return runTransaction(database, ['scenarios'], 'readwrite', async transaction => {
        const store = transaction.objectStore('scenarios')
        const existing: unknown = await requestToPromise(store.get(recordId))
        let existingCreated: number | undefined
        if (existing !== undefined) {
          const parsedExisting = ScenarioRecordSchema.safeParse(existing)
          if (parsedExisting.success) existingCreated = parsedExisting.data.createdAt
        }
        const timestamp = this.now()
        const createdAt = options?.createdAt
          ?? (isConfigurationInput(input) ? undefined : input.createdAt)
          ?? existingCreated
          ?? timestamp
        const updatedAt = options?.updatedAt
          ?? (isConfigurationInput(input) ? undefined : input.updatedAt)
          ?? timestamp
        const record = ScenarioRecordSchema.parse({
          id: recordId,
          name,
          ...(description !== undefined ? { description } : {}),
          config,
          createdAt,
          updatedAt,
        })
        await requestToPromise(store.put(record))
        return record
      })
    })
  }

  async getScenario(id: string): Promise<StorageResult<ScenarioRecord | null>> {
    return this.getRecord('scenarios', id, ScenarioRecordSchema)
  }

  async listScenarios(): Promise<StorageResult<readonly ScenarioRecord[]>> {
    const result = await this.listRecords('scenarios', ScenarioRecordSchema)
    if (!result.ok) return result
    return storageOk(
      [...result.value].sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)),
      result.skipped,
    )
  }

  async deleteScenario(id: string): Promise<StorageResult<boolean>> {
    return this.deleteRecord('scenarios', id)
  }

  // Replay records

  async putReplayRecord(record: ReplayRecord): Promise<StorageResult<ReplayRecord>> {
    return this.withDatabase(async database => {
      const parsed = ReplayRecordSchema.parse(record)
      return this.putRaw(database, 'replays', parsed)
    })
  }

  async renameReplayRecord(id: string, name: string): Promise<StorageResult<ReplayRecord>> {
    const trimmed = name.trim()
    if (!trimmed || trimmed.length > 80) {
      return storageFail('validation', 'Replay name must be 1 to 80 characters.', { recoverable: true })
    }
    // A separate read and put can resurrect a replay deleted by another tab.
    return this.withDatabase(database =>
      runTransaction(database, ['replays'], 'readwrite', async transaction => {
        const store = transaction.objectStore('replays')
        const raw: unknown = await requestToPromise(store.get(id))
        if (raw === undefined) throw new StorageAdapterError('not-found', `Replay "${id}" was not found.`)
        const current = ReplayRecordSchema.parse(raw)
        const record = ReplayMetadataSchema.parse({ ...current, name: trimmed, updatedAt: this.now() })
        await requestToPromise(store.put(record))
        return record
      }),
    )
  }

  async getReplayRecord(id: string): Promise<StorageResult<ReplayRecord | null>> {
    return this.getRecord('replays', id, ReplayRecordSchema)
  }

  async listReplayRecords(): Promise<StorageResult<readonly ReplayRecord[]>> {
    const result = await this.listRecords('replays', ReplayRecordSchema)
    if (!result.ok) return result
    return storageOk(
      [...result.value].sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id)),
      result.skipped,
    )
  }

  async deleteReplayRecord(id: string): Promise<StorageResult<boolean>> {
    return this.deleteRecord('replays', id)
  }

  async validateReplayRecordSize(record: ReplayRecord): Promise<StorageResult<number>> {
    try {
      const text = JSON.stringify(ReplayRecordSchema.parse(record))
      if (text === undefined) {
        return storageFail('validation', 'Replay record is not JSON serializable')
      }
      let bytes = 0
      for (const character of text) {
        const point = character.codePointAt(0)!
        bytes += point < 128 ? 1 : point < 2048 ? 2 : point < 65536 ? 3 : 4
      }
      if (bytes > LIMITS.replayBytes + 16 * 1024) {
        return storageFail('validation', 'Replay record exceeds the storage size limit', {
          recoverable: true,
        })
      }
      return storageOk(bytes)
    } catch (error) {
      return this.fail(error)
    }
  }
}

export function createStorageAdapter(options?: StorageAdapterOptions): TraitverseStorage {
  return new TraitverseStorage(options)
}

let defaultStorage: TraitverseStorage | null = null

export function getStorageAdapter(): TraitverseStorage {
  return defaultStorage ??= new TraitverseStorage()
}

export function resetDefaultStorageAdapter(): void {
  if (!defaultStorage) return
  defaultStorage.close()
  defaultStorage = null
}
