/**
 * Structured HTTP-safe error type for the local gallery service.
 * Messages are safe to return directly to clients; internal details belong in server logs.
 */
export class GalleryServiceError extends Error {
  /**
   * @param {string} code
   * @param {number} status
   * @param {string} message
   * @param {{ retryAfterMs?: number }} [options]
   */
  constructor(code, status, message, options = {}) {
    super(message)
    this.name = 'GalleryServiceError'
    this.code = code
    this.status = status
    this.retryAfterMs = typeof options.retryAfterMs === 'number' ? options.retryAfterMs : undefined
  }
}

/**
 * @param {unknown} error
 * @returns {{ status: number, body: { error: { code: string, message: string, retryAfterMs?: number } } }}
 */
export function toErrorResponse(error) {
  if (error instanceof GalleryServiceError) {
    /** @type {{ code: string, message: string, retryAfterMs?: number }} */
    const payload = { code: error.code, message: error.message }
    if (error.retryAfterMs !== undefined) {
      payload.retryAfterMs = error.retryAfterMs
    }
    return { status: error.status, body: { error: payload } }
  }
  return {
    status: 500,
    body: {
      error: {
        code: 'internal',
        message: 'Unexpected gallery service error.',
      },
    },
  }
}
