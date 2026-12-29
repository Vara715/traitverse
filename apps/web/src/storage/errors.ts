import { ZodError } from 'zod'

export type StorageErrorCode =
  | 'unavailable'
  | 'blocked'
  | 'quota'
  | 'version'
  | 'migration'
  | 'validation'
  | 'not-found'
  | 'conflict'
  | 'transaction'
  | 'unknown'

export interface StorageErrorInfo {
  readonly code: StorageErrorCode
  readonly message: string
  readonly recoverable: boolean
  readonly cause?: string
  readonly path?: readonly (string | number)[]
}

export type StorageResult<T> =
  | {
    readonly ok: true
    readonly value: T
    readonly skipped?: readonly StorageErrorInfo[]
  }
  | {
    readonly ok: false
    readonly error: StorageErrorInfo
  }

export interface StorageErrorOptions {
  readonly recoverable?: boolean | undefined
  readonly cause?: unknown
  readonly path?: readonly (string | number)[] | undefined
}

export class StorageAdapterError extends Error {
  readonly code: StorageErrorCode
  readonly recoverable: boolean
  readonly path: readonly (string | number)[] | undefined

  constructor(code: StorageErrorCode, message: string, options?: StorageErrorOptions) {
    super(message, { cause: options?.cause })
    this.name = 'StorageAdapterError'
    this.code = code
    this.recoverable = options?.recoverable ?? true
    this.path = options?.path
  }
}

export function errorMessage(error: unknown, fallback = 'Unexpected storage error'): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim().slice(0, 512)
  if (typeof error === 'string' && error.trim()) return error.trim().slice(0, 512)
  return fallback
}

export function storageOk<T>(value: T, skipped?: readonly StorageErrorInfo[]): StorageResult<T> {
  return skipped && skipped.length > 0 ? { ok: true, value, skipped } : { ok: true, value }
}

export function storageFail<T = never>(
  code: StorageErrorCode,
  message: string,
  options?: StorageErrorOptions,
): StorageResult<T> {
  const info: StorageErrorInfo = {
    code,
    message,
    recoverable: options?.recoverable ?? (code !== 'version'),
    ...(options?.path !== undefined ? { path: options.path } : {}),
    ...(options?.cause !== undefined ? { cause: errorMessage(options.cause) } : {}),
  }
  return { ok: false, error: info }
}

export function toStorageErrorInfo(error: unknown): StorageErrorInfo {
  if (error instanceof StorageAdapterError) {
    return {
      code: error.code,
      message: error.message,
      recoverable: error.recoverable,
      ...(error.path !== undefined ? { path: error.path } : {}),
      ...(error.cause !== undefined ? { cause: errorMessage(error.cause) } : {}),
    }
  }
  if (error instanceof ZodError) {
    const first = error.issues[0]
    const message = first ? `${first.path.join('.') || 'record'}: ${first.message}` : 'Invalid stored record'
    return {
      code: 'validation',
      message,
      recoverable: true,
      ...(first ? { path: first.path } : {}),
    }
  }
  const record = error && typeof error === 'object' ? error as { name?: unknown } : null
  const name = typeof record?.name === 'string' ? record.name : ''
  const message = errorMessage(error)
  switch (name) {
    case 'QuotaExceededError':
      return { code: 'quota', message: `Local storage is full: ${message}`, recoverable: true }
    case 'ConstraintError':
      return { code: 'conflict', message, recoverable: true }
    case 'DataCloneError':
    case 'DataError':
      return { code: 'validation', message, recoverable: true }
    case 'VersionError':
      return { code: 'version', message: 'Stored data uses a newer schema version than this build supports.', recoverable: false }
    case 'NotFoundError':
      return { code: 'not-found', message, recoverable: true }
    case 'InvalidStateError':
    case 'TransactionInactiveError':
    case 'ReadOnlyError':
    case 'AbortError':
      return { code: 'transaction', message, recoverable: true }
    case 'SecurityError':
      return { code: 'unavailable', message: 'Local storage is blocked by browser privacy settings.', recoverable: true }
    default:
      return { code: 'unknown', message, recoverable: true }
  }
}
