export type GalleryErrorCode =
  | 'unconfigured'
  | 'disabled'
  | 'offline'
  | 'timeout'
  | 'unauthorized'
  | 'forbidden'
  | 'not-found'
  | 'conflict'
  | 'rate-limited'
  | 'too-large'
  | 'validation'
  | 'quota-exceeded'
  | 'invalid-response'
  | 'server'

export interface GalleryErrorOptions {
  readonly status?: number | undefined
  readonly retryAfterMs?: number | undefined
  readonly recoverable?: boolean | undefined
  readonly cause?: unknown
}

export class GalleryError extends Error {
  readonly code: GalleryErrorCode
  readonly status: number | undefined
  readonly retryAfterMs: number | undefined
  readonly recoverable: boolean

  constructor(code: GalleryErrorCode, message: string, options?: GalleryErrorOptions) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined)
    this.name = 'GalleryError'
    this.code = code
    this.status = options?.status
    this.retryAfterMs = options?.retryAfterMs
    this.recoverable = options?.recoverable ?? true
  }
}

export interface GalleryErrorInfo {
  readonly code: GalleryErrorCode
  readonly message: string
  readonly retryAfterMs?: number | undefined
  readonly recoverable: boolean
}

export function isGalleryError(error: unknown): error is GalleryError {
  return error instanceof GalleryError
}

export function toGalleryErrorInfo(error: unknown): GalleryErrorInfo {
  if (error instanceof GalleryError) {
    return {
      code: error.code,
      message: error.message,
      ...(error.retryAfterMs !== undefined ? { retryAfterMs: error.retryAfterMs } : {}),
      recoverable: error.recoverable,
    }
  }
  if (error instanceof Error && error.message.trim()) {
    return { code: 'validation', message: error.message.trim().slice(0, 320), recoverable: true }
  }
  return { code: 'server', message: 'Unexpected gallery error.', recoverable: true }
}

export function mapHttpStatusToErrorCode(status: number, serverCode?: string): GalleryErrorCode {
  switch (serverCode) {
    case 'unauthorized':
    case 'auth-unconfigured':
      return 'unauthorized'
    case 'forbidden':
      return 'forbidden'
    case 'not-found':
      return 'not-found'
    case 'conflict':
    case 'invalid-transition':
      return 'conflict'
    case 'rate-limited':
      return 'rate-limited'
    case 'too-large':
      return 'too-large'
    case 'quota-exceeded':
      return 'quota-exceeded'
    case 'validation':
    case 'malformed':
    case 'unsupported-media-type':
      return 'validation'
    case 'timeout':
      return 'timeout'
  }
  if (status === 401) return 'unauthorized'
  if (status === 403) return 'forbidden'
  if (status === 404) return 'not-found'
  if (status === 408) return 'timeout'
  if (status === 409) return 'conflict'
  if (status === 413) return 'too-large'
  if (status === 429) return 'rate-limited'
  if (status === 507) return 'quota-exceeded'
  if (status >= 400 && status < 500) return 'validation'
  return 'server'
}
