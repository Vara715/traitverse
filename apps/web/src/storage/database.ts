import {
  StorageAdapterError,
  storageFail,
  storageOk,
  toStorageErrorInfo,
} from './errors'
import type { StorageResult } from './errors'
import {
  DATABASE_NAME,
  DATABASE_VERSION,
  runMigrations,
} from './migrations'

export interface OpenDatabaseOptions {
  readonly name?: string | undefined
  readonly version?: number | undefined
  readonly factory?: IDBFactory | undefined
}

export function getIndexedDbFactory(factory?: IDBFactory): IDBFactory | null {
  if (factory) return factory
  try {
    return globalThis.indexedDB ?? null
  } catch {
    // Some privacy modes throw on property access.
    return null
  }
}

export async function openTraitverseDatabase(
  options?: OpenDatabaseOptions,
): Promise<StorageResult<IDBDatabase>> {
  const factory = getIndexedDbFactory(options?.factory)
  if (!factory) {
    return storageFail('unavailable', 'IndexedDB is not available in this environment.', {
      recoverable: true,
    })
  }
  const name = options?.name ?? DATABASE_NAME
  const version = options?.version ?? DATABASE_VERSION

  return new Promise<StorageResult<IDBDatabase>>(resolve => {
    let request: IDBOpenDBRequest
    try {
      request = factory.open(name, version)
    } catch (error) {
      const info = toStorageErrorInfo(error)
      resolve(storageFail(info.code === 'unknown' ? 'unavailable' : info.code, info.message, { cause: error }))
      return
    }
    let settled = false
    let migrationError: StorageAdapterError | null = null

    const toMigrationError = (error: unknown, fallbackMessage: string): StorageAdapterError => {
      if (error instanceof StorageAdapterError) return error
      const info = toStorageErrorInfo(error)
      if (info.code === 'quota' || info.code === 'unavailable' || info.code === 'validation') {
        return new StorageAdapterError(info.code, info.message, { cause: error })
      }
      return new StorageAdapterError('migration', fallbackMessage, {
        cause: error ?? undefined,
      })
    }

    request.onupgradeneeded = event => {
      if (settled) {
        try {
          request.transaction?.abort()
        } catch {
          // The transaction may already be aborting or finished.
        }
        return
      }
      const transaction = request.transaction
      if (!transaction) {
        migrationError = new StorageAdapterError('migration', 'Database upgrade has no transaction')
        return
      }
      let lastRequestError: DOMException | null = null
      transaction.onerror = errorEvent => {
        const target = errorEvent.target as { error?: DOMException | null } | null
        const candidate = target?.error ?? transaction.error
        if (candidate) lastRequestError = candidate
      }
      // The open request can report only AbortError after a quota failure.
      // Capture the original error before the upgrade transaction goes away.
      transaction.onabort = () => {
        if (migrationError) return
        migrationError = toMigrationError(
          transaction.error ?? lastRequestError,
          'Local storage upgrade was interrupted. Retry to resume.',
        )
      }
      try {
        runMigrations({
          db: request.result,
          transaction,
          oldVersion: event.oldVersion,
          newVersion: event.newVersion ?? version,
          onError: error => {
            migrationError ??= toMigrationError(error, 'Could not migrate local storage schema.')
          },
        })
      } catch (error) {
        migrationError = toMigrationError(error, 'Could not migrate local storage schema.')
        try {
          transaction.abort()
        } catch {
          // The transaction may already be aborting.
        }
      }
    }

    request.onblocked = () => {
      if (settled) return
      settled = true
      resolve(storageFail(
        'blocked',
        'Local storage upgrade is waiting for another Traitverse tab to close.',
        { recoverable: true },
      ))
    }

    request.onerror = () => {
      if (settled) return
      settled = true
      if (migrationError) {
        resolve(storageFail(migrationError.code, migrationError.message, {
          recoverable: migrationError.recoverable,
          cause: migrationError.cause,
        }))
        return
      }
      const info = toStorageErrorInfo(request.error)
      resolve(storageFail(info.code, info.message, {
        recoverable: info.recoverable,
        cause: request.error,
      }))
    }

    request.onsuccess = () => {
      const database = request.result
      if (settled) {
        database.close()
        return
      }
      settled = true
      if (migrationError) {
        database.close()
        resolve(storageFail(migrationError.code, migrationError.message, {
          recoverable: migrationError.recoverable,
          cause: migrationError.cause,
        }))
        return
      }
      database.onversionchange = () => database.close()
      resolve(storageOk(database))
    }
  })
}

export async function deleteTraitverseDatabase(
  options?: OpenDatabaseOptions,
): Promise<StorageResult<void>> {
  const factory = getIndexedDbFactory(options?.factory)
  if (!factory) {
    return storageFail('unavailable', 'IndexedDB is not available in this environment.', {
      recoverable: true,
    })
  }
  const name = options?.name ?? DATABASE_NAME
  return new Promise<StorageResult<void>>(resolve => {
    let request: IDBOpenDBRequest
    try {
      request = factory.deleteDatabase(name)
    } catch (error) {
      const info = toStorageErrorInfo(error)
      resolve(storageFail(info.code === 'unknown' ? 'unavailable' : info.code, info.message, { cause: error }))
      return
    }
    let settled = false
    request.onblocked = () => {
      if (settled) return
      settled = true
      resolve(storageFail(
        'blocked',
        'Could not reset local storage while another Traitverse tab is open.',
        { recoverable: true },
      ))
    }
    request.onerror = () => {
      if (settled) return
      settled = true
      const info = toStorageErrorInfo(request.error)
      resolve(storageFail(info.code, info.message, { recoverable: info.recoverable, cause: request.error }))
    }
    request.onsuccess = () => {
      if (settled) return
      settled = true
      resolve(storageOk(undefined))
    }
  })
}

export function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request failed'))
  })
}

export function transactionToPromise(transaction: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    // A request error can be cancelled. Only complete/abort settle the write.
    transaction.onabort = () => reject(transaction.error
      ?? new StorageAdapterError('transaction', 'Local storage transaction was interrupted. Please retry.'))
  })
}

export async function runTransaction<T>(
  database: IDBDatabase,
  stores: readonly string[],
  mode: IDBTransactionMode,
  operation: (transaction: IDBTransaction) => Promise<T> | T,
): Promise<T> {
  const transaction = database.transaction(stores, mode)
  // Observe an abort immediately even if the operation is still awaiting a request.
  const completed = transactionToPromise(transaction).then(
    () => ({ ok: true as const }),
    (error: unknown) => ({ ok: false as const, error }),
  )
  let result: T
  try {
    result = await operation(transaction)
  } catch (error) {
    try {
      transaction.abort()
    } catch {
      // The transaction may already have aborted.
    }
    const outcome = await completed
    if (!outcome.ok && toStorageErrorInfo(outcome.error).code === 'quota') throw outcome.error
    throw error
  }
  const outcome = await completed
  if (!outcome.ok) throw outcome.error
  return result
}
