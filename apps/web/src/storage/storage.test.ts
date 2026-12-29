import { describe, expect, it } from 'vitest'
import { createSimulation } from '@traitverse/core/index'
import { recordReplay } from '@traitverse/core/replay/index'
import { OBSTACLE_COURSE_CONFIGURATION as course } from '@traitverse/content/catalog/index'
import {
  DATABASE_VERSION,
  LEGACY_PREFERENCES_STORE,
  STORE_NAMES,
  createStorageAdapter,
} from './index'
import type { ReplayRecord } from './index'

type Key = IDBValidKey

interface StoreData {
  keyPath: string | null
  records: Map<string, unknown>
  indexes: Map<string, string>
}

interface DbData {
  version: number
  stores: Map<string, StoreData>
}

function keyToString(key: Key): string {
  return typeof key === 'string' ? key : JSON.stringify(key)
}

function makeDomError(name: string, message: string): DOMException {
  return new DOMException(message, name)
}

function createFakeRequest<T>(): IDBRequest<T> & {
  succeed(value: T): void
  fail(error: DOMException): boolean
} {
  const req = {
    result: undefined as unknown as T,
    error: null as DOMException | null,
    readyState: 'pending' as IDBRequestReadyState,
    source: null,
    transaction: null,
    onsuccess: null as ((ev: Event) => unknown) | null,
    onerror: null as ((ev: Event) => unknown) | null,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() { return true },
    succeed(value: T) {
      req.result = value
      req.readyState = 'done'
      req.onsuccess?.(new Event('success'))
    },
    fail(error: DOMException): boolean {
      req.error = error
      req.readyState = 'done'
      const ev = new Event('error', { cancelable: true })
      req.onerror?.(ev)
      return !ev.defaultPrevented
    },
  }
  return req as unknown as IDBRequest<T> & { succeed(value: T): void; fail(error: DOMException): boolean }
}

function createMockIdbFactory(options?: {
  seed?: (data: DbData) => void
  blockOpen?: boolean
  failPutError?: DOMException | null
  failDeleteError?: DOMException | null
  failMigrationOnVersion?: number
}) {
  const databases = new Map<string, DbData>()
  const state = {
    failPutError: options?.failPutError ?? null,
    failPutStore: null as string | null,
    blockOpen: options?.blockOpen ?? false,
    lastDb: null as (IDBDatabase & { triggerVersionChange(): void; triggerClose(): void }) | null,
    rawDatabases: databases,
  }

  function cloneValue<T>(value: T): T {
    return structuredClone(value)
  }

  function makeStoreWrapper(
    storeName: string,
    store: StoreData,
    tx: {
      aborted: boolean
      error: DOMException | null
      pending: number
      rollbackSnapshots: Map<string, Map<string, unknown>>
      checkComplete(): void
      abortWith(error: DOMException): void
    },
    mode: IDBTransactionMode,
  ): IDBObjectStore {
    const capture = () => {
      if (!tx.rollbackSnapshots.has(storeName)) {
        tx.rollbackSnapshots.set(storeName, new Map(store.records))
      }
    }
    const schedule = (fn: () => void) => {
      tx.pending++
      queueMicrotask(() => {
        if (tx.aborted) {
          tx.pending--
          tx.checkComplete()
          return
        }
        fn()
        tx.pending--
        // Let promise continuations enqueue the next request before commit.
        queueMicrotask(() => tx.checkComplete())
      })
    }

    const wrapper = {
      name: storeName,
      keyPath: store.keyPath,
      get indexNames() {
        const names = [...store.indexes.keys()]
        return {
          length: names.length,
          contains: (name: string) => store.indexes.has(name),
          item: (index: number) => names[index] ?? null,
          [Symbol.iterator]: () => names[Symbol.iterator](),
        }
      },
      createIndex(name: string, keyPath: string) {
        store.indexes.set(name, keyPath)
        return { name, keyPath }
      },
      get(key: Key) {
        const req = createFakeRequest<unknown>()
        schedule(() => {
          const entry = store.records.get(keyToString(key))
          req.succeed(entry === undefined ? undefined : cloneValue(entry))
        })
        return req
      },
      getAll() {
        const req = createFakeRequest<unknown[]>()
        schedule(() => {
          req.succeed([...store.records.values()].map(cloneValue))
        })
        return req
      },
      count() {
        const req = createFakeRequest<number>()
        schedule(() => {
          req.succeed(store.records.size)
        })
        return req
      },
      put(value: unknown, explicitKey?: Key) {
        const req = createFakeRequest<IDBValidKey>()
        schedule(() => {
          if (mode === 'readonly') {
            const err = makeDomError('ReadOnlyError', 'Cannot write in readonly transaction')
            if (req.fail(err)) tx.abortWith(err)
            return
          }
          if (state.failPutError && (!state.failPutStore || state.failPutStore === storeName)) {
            const err = state.failPutError
            if (req.fail(err)) tx.abortWith(err)
            return
          }
          capture()
          const key = store.keyPath
            ? ((value as Record<string, Key>)[store.keyPath]!)
            : explicitKey!
          store.records.set(keyToString(key), cloneValue(value))
          req.succeed(key)
        })
        return req
      },
      delete(key: Key) {
        const req = createFakeRequest<undefined>()
        schedule(() => {
          capture()
          store.records.delete(keyToString(key))
          req.succeed(undefined)
        })
        return req
      },
      clear() {
        const req = createFakeRequest<undefined>()
        schedule(() => {
          capture()
          store.records.clear()
          req.succeed(undefined)
        })
        return req
      },
      openCursor() {
        const req = createFakeRequest<IDBCursorWithValue | null>()
        const entries = [...store.records.entries()]
        let index = 0
        const advance = () => {
          schedule(() => {
            if (index >= entries.length) {
              req.succeed(null)
              return
            }
            const [rawKey, value] = entries[index++]!
            let key: Key = rawKey
            try {
              const parsed: unknown = JSON.parse(rawKey)
              if (typeof parsed === 'string' || typeof parsed === 'number') key = parsed
            } catch {
              key = rawKey
            }
            const cursor = {
              key,
              primaryKey: key,
              value: cloneValue(value),
              continue() {
                advance()
              },
            } as unknown as IDBCursorWithValue
            req.succeed(cursor)
          })
        }
        advance()
        return req
      },
    }
    return wrapper as unknown as IDBObjectStore
  }

  function makeTransaction(data: DbData, storeNames: readonly string[], mode: IDBTransactionMode) {
    const tx = {
      aborted: false,
      completed: false,
      error: null as DOMException | null,
      pending: 0,
      rollbackSnapshots: new Map<string, Map<string, unknown>>(),
      oncomplete: null as ((ev: Event) => unknown) | null,
      onerror: null as ((ev: Event) => unknown) | null,
      onabort: null as ((ev: Event) => unknown) | null,
      objectStore(name: string) {
        const store = data.stores.get(name)
        if (!store) throw makeDomError('NotFoundError', `Missing object store: ${name}`)
        return makeStoreWrapper(name, store, tx, mode)
      },
      abort() {
        if (tx.aborted || tx.completed) return
        tx.aborted = true
        for (const [name, snapshot] of tx.rollbackSnapshots) {
          const store = data.stores.get(name)
          if (store) store.records = snapshot
        }
        tx.error ??= makeDomError('AbortError', 'Transaction aborted')
        queueMicrotask(() => tx.onabort?.(new Event('abort')))
      },
      abortWith(error: DOMException) {
        if (tx.aborted || tx.completed) return
        tx.error = error
        tx.abort()
        queueMicrotask(() => tx.onerror?.(new Event('error')))
      },
      checkComplete() {
        if (tx.aborted || tx.completed || tx.pending > 0) return
        tx.completed = true
        tx.oncomplete?.(new Event('complete'))
      },
    }
    if (storeNames.length === 0) {
      queueMicrotask(() => tx.checkComplete())
    }
    return tx
  }

  function makeDbWrapper(data: DbData) {
    const db = {
      get version() { return data.version },
      get objectStoreNames() {
        const names = [...data.stores.keys()]
        return {
          length: names.length,
          contains: (name: string) => data.stores.has(name),
          item: (index: number) => names[index] ?? null,
          [Symbol.iterator]: () => names[Symbol.iterator](),
        }
      },
      onversionchange: null as ((ev: IDBVersionChangeEvent) => unknown) | null,
      onclose: null as ((ev: Event) => unknown) | null,
      createObjectStore(name: string, opts?: IDBObjectStoreParameters) {
        const store: StoreData = {
          keyPath: typeof opts?.keyPath === 'string' ? opts.keyPath : null,
          records: new Map(),
          indexes: new Map(),
        }
        data.stores.set(name, store)
        return makeStoreWrapper(name, store, makeTransaction(data, [name], 'versionchange'), 'versionchange')
      },
      transaction(stores: string | string[], mode: IDBTransactionMode = 'readonly') {
        const list = Array.isArray(stores) ? stores : [stores]
        return makeTransaction(data, list, mode) as unknown as IDBTransaction
      },
      close() {},
      triggerVersionChange() {
        db.onversionchange?.(new Event('versionchange') as IDBVersionChangeEvent)
      },
      triggerClose() {
        db.onclose?.(new Event('close'))
      },
    }
    state.lastDb = db as unknown as IDBDatabase & { triggerVersionChange(): void; triggerClose(): void }
    return db as unknown as IDBDatabase
  }

  const factory = {
    open(name: string, version = 1) {
      const req = {
        result: undefined as unknown as IDBDatabase,
        error: null as DOMException | null,
        transaction: null as IDBTransaction | null,
        onupgradeneeded: null as ((ev: IDBVersionChangeEvent) => unknown) | null,
        onblocked: null as ((ev: Event) => unknown) | null,
        onerror: null as ((ev: Event) => unknown) | null,
        onsuccess: null as ((ev: Event) => unknown) | null,
      }
      queueMicrotask(() => {
        if (state.blockOpen) {
          req.onblocked?.(new Event('blocked'))
          return
        }
        let data = databases.get(name)
        if (!data) {
          data = { version: 0, stores: new Map() }
          options?.seed?.(data)
          databases.set(name, data)
        }
        if (data.version > version) {
          req.error = makeDomError('VersionError', 'Existing version is newer')
          req.onerror?.(new Event('error'))
          return
        }
        const db = makeDbWrapper(data)
        req.result = db
        if (data.version < version) {
          const oldVersion = data.version
          const backupStores = new Map(
            [...data.stores.entries()].map(([k, v]) => [k, { ...v, records: new Map(v.records), indexes: new Map(v.indexes) }]),
          )
          const tx = makeTransaction(data, [...data.stores.keys()], 'versionchange')
          req.transaction = tx as unknown as IDBTransaction
          if (options?.failMigrationOnVersion === version) {
            tx.abortWith(makeDomError('AbortError', 'Simulated migration failure'))
          }
          data.version = version
          try {
            req.onupgradeneeded?.({ oldVersion, newVersion: version } as IDBVersionChangeEvent)
          } catch (error) {
            tx.abortWith(makeDomError('AbortError', error instanceof Error ? error.message : 'Upgrade failed'))
          }
          const onAbort = tx.onabort
          tx.onabort = event => {
            onAbort?.(event)
            data.version = oldVersion
            data.stores = backupStores
            req.error = tx.error ?? makeDomError('AbortError', 'Upgrade aborted')
            req.onerror?.(new Event('error'))
          }
          tx.oncomplete = () => req.onsuccess?.(new Event('success'))
          queueMicrotask(() => tx.checkComplete())
          return
        }
        req.onsuccess?.(new Event('success'))
      })
      return req as unknown as IDBOpenDBRequest
    },
    deleteDatabase(name: string) {
      const req = {
        result: undefined,
        error: null as DOMException | null,
        onblocked: null as ((ev: Event) => unknown) | null,
        onerror: null as ((ev: Event) => unknown) | null,
        onsuccess: null as ((ev: Event) => unknown) | null,
      }
      queueMicrotask(() => {
        if (options?.failDeleteError) {
          req.error = options.failDeleteError
          req.onerror?.(new Event('error'))
          return
        }
        databases.delete(name)
        req.onsuccess?.(new Event('success'))
      })
      return req as unknown as IDBOpenDBRequest
    },
  }

  return { factory: factory as unknown as IDBFactory, state }
}

describe('TraitverseStorage IndexedDB adapter', () => {
  it('creates separate stores for settings, templates, scenarios and replays with indexes', async () => {
    const mock = createMockIdbFactory()
    const storage = createStorageAdapter({ factory: mock.factory, now: () => 1000 })

    const opened = await storage.open()
    expect(opened.ok).toBe(true)
    if (!opened.ok) return
    expect(opened.value.version).toBe(DATABASE_VERSION)
    expect(opened.value.stores).toEqual(STORE_NAMES)

    const dbData = mock.state.rawDatabases.get(storage.databaseName)!
    for (const storeName of STORE_NAMES) {
      expect(dbData.stores.has(storeName)).toBe(true)
    }
    expect(dbData.stores.has(LEGACY_PREFERENCES_STORE)).toBe(true)
    expect(dbData.stores.get('replays')?.indexes.has('engineVersion')).toBe(true)
    expect(dbData.stores.get('replays')?.indexes.has('runId')).toBe(true)
    expect(dbData.stores.get('scenarios')?.indexes.has('name')).toBe(true)

    storage.close()
  })

  it('migrates legacy v1 preferences store to v2 without overwriting newer settings', async () => {
    const mock = createMockIdbFactory({
      seed(data) {
        data.version = 1
        data.stores.set(LEGACY_PREFERENCES_STORE, {
          keyPath: null,
          records: new Map([['profile', 'Focused']]),
          indexes: new Map(),
        })
      },
    })
    const storage = createStorageAdapter({ factory: mock.factory, now: () => 2000 })
    const profile = await storage.getProfile()
    expect(profile).toEqual({ ok: true, value: 'Focused' })

    const settings = await storage.listSettings()
    expect(settings.ok).toBe(true)
    if (settings.ok) {
      expect(settings.value.find(entry => entry.key === 'profile')?.value).toBe('Focused')
    }
    storage.close()
  })

  it('rolls back an interrupted upgrade and retries without replacing current settings', async () => {
    const current = { key: 'profile', value: 'Balanced', updatedAt: 7 }
    const mock = createMockIdbFactory({
      seed(data) {
        data.version = 1
        data.stores.set('settings', {
          keyPath: 'key', records: new Map([['profile', current]]), indexes: new Map(),
        })
        data.stores.set('preferences', {
          keyPath: null, indexes: new Map(),
          records: new Map<string, unknown>([
            ['profile', 'Focused'], ['', 'invalid'], ['x'.repeat(129), 'invalid'],
            ['ui-settings', { reducedMotion: true }], ['theme', 'dark'],
          ]),
        })
      },
      failPutError: makeDomError('QuotaExceededError', 'Full'),
    })
    const storage = createStorageAdapter({ factory: mock.factory })
    expect(await storage.open()).toMatchObject({ ok: false, error: { code: 'quota', recoverable: true } })
    const data = mock.state.rawDatabases.get(storage.databaseName)!
    expect(data.version).toBe(1)
    expect([...data.stores.keys()]).toEqual(['settings', 'preferences'])
    expect(data.stores.get('preferences')?.records.size).toBe(5)
    mock.state.failPutError = null
    const first = await storage.listSettings()
    expect(first).toMatchObject({ ok: true, value: [
      current, { key: 'theme', value: 'dark' }, { key: 'ui-settings', value: { reducedMotion: true } },
    ] })
    storage.close()
    expect(await storage.listSettings()).toEqual(first)
    storage.close()
  })

  it('rolls back both profile stores when the second write fails, then allows retry', async () => {
    const { state, factory } = createMockIdbFactory()
    const storage = createStorageAdapter({ factory })
    expect((await storage.setProfile('Balanced')).ok).toBe(true)
    state.failPutStore = LEGACY_PREFERENCES_STORE
    state.failPutError = makeDomError('QuotaExceededError', 'Full')
    expect(await storage.setProfile('Focused')).toMatchObject({ ok: false, error: { code: 'quota', recoverable: true } })
    storage.close()
    expect(await storage.getProfile()).toEqual({ ok: true, value: 'Balanced' })
    expect(state.rawDatabases.get(storage.databaseName)?.stores.get('preferences')?.records.get('profile')).toBe('Balanced')
    state.failPutError = null
    expect((await storage.setProfile('Focused')).ok).toBe(true)
    expect(await storage.getProfile()).toEqual({ ok: true, value: 'Focused' })
    storage.close()
  })

  it('invalidates an in-flight open on close and retries with a new connection', async () => {
    const mock = createMockIdbFactory()
    const storage = createStorageAdapter({ factory: mock.factory })
    const opening = storage.open()
    storage.close()
    const retry = storage.open()
    expect(await opening).toMatchObject({ ok: false, error: { code: 'transaction' } })
    expect(await retry).toMatchObject({ ok: true })
    storage.close()
  })

  it('keeps saved scenarios completely independent of recorded replays', async () => {
    const mock = createMockIdbFactory()
    const storage = createStorageAdapter({ factory: mock.factory, now: () => 5000 })

    const savedScenario = await storage.saveScenario(course, { id: 'scenario_main', name: 'Main Course' })
    expect(savedScenario.ok).toBe(true)
    if (!savedScenario.ok) return

    const template = course.characters[0]!
    const savedTemplate = await storage.saveTemplate(template)
    expect(savedTemplate.ok).toBe(true)

    const replay = recordReplay(course, { runId: 'run:stored', throughTick: 20, checkpointInterval: 10 })
    const record: ReplayRecord = {
      id: 'replay_1',
      recordVersion: 1,
      name: 'First Run',
      createdAt: 5000,
      updatedAt: 5000,
      engineVersion: replay.engineVersion,
      replayVersion: replay.replayVersion,
      configVersion: replay.initialConfig.configVersion,
      runId: replay.runId,
      seed: replay.initialConfig.seed,
      scenarioName: replay.initialConfig.scenario.name,
      throughTick: replay.throughTick,
      checkpointCount: replay.checkpoints.length,
      byteSize: JSON.stringify(replay).length,
      replay,
    }
    expect((await storage.putReplayRecord(record)).ok).toBe(true)
    mock.state.failPutError = makeDomError('QuotaExceededError', 'Disk full')
    expect(await storage.renameReplayRecord(record.id, 'Lost rename')).toMatchObject({
      ok: false, error: { code: 'quota', recoverable: true },
    })
    storage.close()
    expect(await storage.getReplayRecord(record.id)).toEqual({ ok: true, value: record })
    mock.state.failPutError = null
    expect((await storage.renameReplayRecord(record.id, 'Retried rename')).ok).toBe(true)
    expect((await storage.deleteReplayRecord('replay_1')).ok).toBe(true)
    expect(await storage.renameReplayRecord(record.id, 'Late rename')).toMatchObject({
      ok: false, error: { code: 'not-found' },
    })

    // Saved scenario still loads and launches a fresh simulation run.
    const reloadedScenario = await storage.getScenario('scenario_main')
    expect(reloadedScenario.ok).toBe(true)
    if (!reloadedScenario.ok || !reloadedScenario.value) return
    const sim = createSimulation(reloadedScenario.value.config, 'run:fresh-from-saved')
    sim.step()
    expect(sim.snapshot().tick).toBe(1)
    expect((await storage.listReplayRecords())).toEqual({ ok: true, value: [] })
    expect((await storage.getTemplate(template.id)).ok).toBe(true)

    storage.close()
  })

  it('returns recoverable errors for blocked, unavailable, version, quota, validation and corrupt rows', async () => {
    const blockedMock = createMockIdbFactory({ blockOpen: true })
    const blocked = createStorageAdapter({ factory: blockedMock.factory })
    const blockedResult = await blocked.open()
    expect(blockedResult.ok).toBe(false)
    if (!blockedResult.ok) {
      expect(blockedResult.error.code).toBe('blocked')
      expect(blockedResult.error.recoverable).toBe(true)
    }

    let seeded = false
    const newerMock = createMockIdbFactory({
      seed(data) {
        if (seeded) return
        seeded = true
        data.version = DATABASE_VERSION + 3
      },
    })
    const newer = createStorageAdapter({ factory: newerMock.factory })
    const versionResult = await newer.open()
    expect(versionResult.ok).toBe(false)
    if (!versionResult.ok) {
      expect(versionResult.error.code).toBe('version')
      expect(versionResult.error.recoverable).toBe(false)
    }
    // Reset recovers from a newer schema version.
    expect((await newer.reset()).ok).toBe(true)
    expect((await newer.open()).ok).toBe(true)
    newer.close()

    const quotaMock = createMockIdbFactory()
    const quota = createStorageAdapter({ factory: quotaMock.factory })
    expect((await quota.open()).ok).toBe(true)
    quotaMock.state.failPutError = makeDomError('QuotaExceededError', 'Disk full')
    const quotaResult = await quota.setSetting('theme', 'dark')
    expect(quotaResult.ok).toBe(false)
    if (!quotaResult.ok) {
      expect(quotaResult.error.code).toBe('quota')
      expect(quotaResult.error.recoverable).toBe(true)
    }
    // Recovers once space is freed.
    quotaMock.state.failPutError = null
    expect((await quota.setSetting('theme', 'dark')).ok).toBe(true)

    // Invalid setProfile returns a recoverable error instead of throwing.
    const badProfile = await quota.setProfile('NonExistent' as 'Balanced')
    expect(badProfile.ok).toBe(false)
    if (!badProfile.ok) expect(badProfile.error.code).toBe('validation')

    // Corrupt row in a store is skipped and reported.
    quotaMock.state.rawDatabases.get(quota.databaseName)!.stores.get('settings')!.records.set('corrupt', { bad: true })
    const settings = await quota.listSettings()
    expect(settings.ok).toBe(true)
    if (settings.ok) {
      expect(settings.value.map(item => item.key)).toEqual(['theme'])
      expect(settings.skipped).toHaveLength(1)
    }

    // onversionchange / onclose invalidate cached handle cleanly.
    quotaMock.state.lastDb?.triggerClose()
    expect((await quota.getSetting('theme')).ok).toBe(true)
    quotaMock.state.lastDb?.triggerVersionChange()
    expect((await quota.getSetting('theme')).ok).toBe(true)

    quota.close()
  })

  it('handles migration failure cleanly as a recoverable error', async () => {
    const mock = createMockIdbFactory({ failMigrationOnVersion: DATABASE_VERSION })
    const storage = createStorageAdapter({ factory: mock.factory })
    const result = await storage.open()
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error.recoverable).toBe(true)
    }
  })

  it('recovers profile operations when the legacy store is absent and rejects blank replay names', async () => {
    const mock = createMockIdbFactory({
      seed(data) {
        data.version = DATABASE_VERSION
        for (const name of STORE_NAMES) {
          data.stores.set(name, {
            keyPath: name === 'settings' ? 'key' : 'id',
            records: new Map(),
            indexes: new Map(),
          })
        }
      },
    })
    const storage = createStorageAdapter({ factory: mock.factory, now: () => 3000 })
    expect(await storage.getProfile()).toEqual({ ok: true, value: null })
    expect((await storage.setProfile('Focused')).ok).toBe(true)
    expect(await storage.getProfile()).toEqual({ ok: true, value: 'Focused' })
    expect(await storage.renameReplayRecord('replay_1', '   ')).toMatchObject({
      ok: false,
      error: { code: 'validation', recoverable: true },
    })
    storage.close()
  })

  it('reopens after InvalidStateError and preserves createdAt atomically for templates and scenarios', async () => {
    const mock = createMockIdbFactory()
    let now = 100
    const storage = createStorageAdapter({ factory: mock.factory, now: () => now })
    const template = course.characters[0]!
    expect(await storage.saveTemplate(template)).toMatchObject({
      ok: true,
      value: { createdAt: 100, updatedAt: 100 },
    })
    now = 250
    expect(await storage.saveTemplate(template)).toMatchObject({
      ok: true,
      value: { createdAt: 100, updatedAt: 250 },
    })
    expect(await storage.saveScenario(course, { id: 'sc_1' })).toMatchObject({
      ok: true,
      value: { createdAt: 250, updatedAt: 250 },
    })
    now = 400
    expect(await storage.saveScenario(course, { id: 'sc_1', name: 'Renamed' })).toMatchObject({
      ok: true,
      value: { name: 'Renamed', createdAt: 250, updatedAt: 400 },
    })

    const db = mock.state.lastDb!
    const origTx = db.transaction
    let failOnce = true
    db.transaction = ((stores: string | string[], mode: IDBTransactionMode = 'readonly') => {
      if (failOnce) {
        failOnce = false
        throw makeDomError('InvalidStateError', 'The database connection is closing.')
      }
      return origTx.call(db, stores, mode)
    }) as typeof db.transaction
    expect(await storage.getSetting('theme')).toMatchObject({
      ok: false,
      error: { code: 'transaction', recoverable: true },
    })
    expect(await storage.getSetting('theme')).toEqual({ ok: true, value: null })
    storage.close()
  })
})
