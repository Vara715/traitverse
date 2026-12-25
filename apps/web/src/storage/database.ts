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
  if (typeof indexedDB === 'undefined') return null
  return indexedDB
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
      resolve(storageFail('unavailable', toStorageErrorInfo(error).message, { cause: error }))
      return
    }
    let settled = false
    let migrationError: StorageAdapterError | null = null

    request.onupgradeneeded = event => {
      const transaction = request.transaction
      if (!transaction) {
        migrationError = new StorageAdapterError('migration', 'Database upgrade has no transaction')
        return
      }
      try {
        runMigrations({
          db: request.result,
          transaction,
          oldVersion: event.oldVersion,
          newVersion: event.newVersion ?? version,
        })
      } catch (error) {
        migrationError = error instanceof StorageAdapterError
          ? error
          : new StorageAdapterError('migration', 'Could not migrate local storage schema.', { cause: error })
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
      resolve(storageFail('unavailable', toStorageErrorInfo(error).message, { cause: error }))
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
      resolve(storageFail(info.code, info.message, { recoverable: info.recoverable }))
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
    transaction.onerror = () => reject(transaction.error ?? new Error('IndexedDB transaction failed'))
    transaction.onabort = () => reject(transaction.error ?? new Error('IndexedDB transaction aborted'))
  })
}

export async function runTransaction<T>(
  database: IDBDatabase,
  stores: readonly string[],
  mode: IDBTransactionMode,
  operation: (transaction: IDBTransaction) => Promise<T> | T,
): Promise<T> {
  const transaction = database.transaction(stores, mode)
  const completed = transactionToPromise(transaction)
  let result: T
  try {
    result = await operation(transaction)
  } catch (error) {
    try {
      transaction.abort()
    } catch {
      // The transaction may already have aborted.
    }
    try {
      await completed
    } catch {
      // Preserve the operation error.
    }
    throw error
  }
  await completed
  return result
}
