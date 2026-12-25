export type SharingErrorCode =
  | 'validation'
  | 'too-large'
  | 'malformed'
  | 'incompatible'
  | 'unsupported'

export interface SharingErrorOptions {
  readonly recoverable?: boolean | undefined
  readonly cause?: unknown
}

export class SharingError extends Error {
  readonly code: SharingErrorCode
  readonly recoverable: boolean

  constructor(code: SharingErrorCode, message: string, options?: SharingErrorOptions) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = 'SharingError'
    this.code = code
    this.recoverable = options?.recoverable ?? true
  }
}

export { SharingError as ShareError }

export interface SharingErrorInfo {
  readonly code: SharingErrorCode
  readonly message: string
  readonly recoverable: boolean
}

export function toSharingErrorInfo(error: unknown): SharingErrorInfo {
  if (error instanceof SharingError) {
    return { code: error.code, message: error.message, recoverable: error.recoverable }
  }
  if (error instanceof Error) {
    return { code: 'validation', message: error.message, recoverable: true }
  }
  return { code: 'validation', message: 'Invalid share data', recoverable: true }
}

export function isSharingError(error: unknown): error is SharingError {
  return error instanceof SharingError
}
