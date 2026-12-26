import type { PresentationLayoutId } from './layouts'

export type CaptureFormatPreference = 'auto' | 'webm' | 'mp4'

export type CaptureUnsupportedCode =
  | 'no-document'
  | 'no-canvas'
  | 'no-capture-stream'
  | 'no-media-recorder'
  | 'no-supported-mime'
  | 'no-object-url'

export interface CaptureUnsupportedReason {
  readonly code: CaptureUnsupportedCode
  readonly summary: string
  readonly action: string
}

export interface CaptureCapabilityReport {
  readonly supported: boolean
  readonly hasCanvasCaptureStream: boolean
  readonly hasMediaRecorder: boolean
  readonly hasBlobDownload: boolean
  readonly hasIsTypeSupported: boolean
  readonly supportedMimeTypes: readonly string[]
  readonly preferredMimeType: string | null
  readonly unsupportedReasons: readonly CaptureUnsupportedReason[]
  readonly limitations: readonly string[]
}

/**
 * Video-only MIME candidates ordered from highest visual efficiency / broad
 * browser support to fallbacks. Audio codecs (such as opus) are intentionally
 * omitted because arena canvas streams carry no audio track.
 */
export const DEFAULT_MIME_CANDIDATES: readonly string[] = [
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm',
  'video/mp4;codecs=avc1.42E01E',
  'video/mp4;codecs=h264',
  'video/mp4',
] as const

export interface MediaRecorderConstructorLike {
  isTypeSupported?: ((mimeType: string) => boolean) | undefined
}

export interface CaptureProbeEnv {
  readonly hasDocument?: boolean | undefined
  readonly createCanvas?: (() => { readonly captureStream?: unknown } | null) | undefined
  readonly mediaRecorder?: MediaRecorderConstructorLike | null | undefined
  readonly hasBlob?: boolean | undefined
  readonly hasObjectUrl?: boolean | undefined
  readonly candidates?: readonly string[] | undefined
}

function defaultProbeEnv(): CaptureProbeEnv {
  const hasDoc = typeof document !== 'undefined'
  const mr =
    typeof globalThis !== 'undefined' && 'MediaRecorder' in globalThis
      ? (globalThis.MediaRecorder as unknown as MediaRecorderConstructorLike | undefined)
      : undefined
  return {
    hasDocument: hasDoc,
    createCanvas: hasDoc ? () => document.createElement('canvas') : undefined,
    mediaRecorder: mr ?? null,
    hasBlob: typeof Blob === 'function',
    hasObjectUrl:
      typeof URL === 'function' &&
      typeof URL.createObjectURL === 'function' &&
      typeof URL.revokeObjectURL === 'function',
    candidates: DEFAULT_MIME_CANDIDATES,
  }
}

export function detectCaptureCapabilities(env?: CaptureProbeEnv): CaptureCapabilityReport {
  const probe = env ?? defaultProbeEnv()
  const candidates = probe.candidates ?? DEFAULT_MIME_CANDIDATES
  const reasons: CaptureUnsupportedReason[] = []
  const limitations: string[] = []

  const hasDocument = probe.hasDocument ?? false
  let hasCanvas = false
  let hasCanvasCaptureStream = false

  if (!hasDocument || typeof probe.createCanvas !== 'function') {
    reasons.push({
      code: 'no-document',
      summary: 'No browser document context is available for video capture.',
      action: 'Open Traitverse in a desktop or mobile browser to record local video. Simulation and replay data remain usable.',
    })
  } else {
    try {
      const canvas = probe.createCanvas()
      if (canvas) {
        hasCanvas = true
        hasCanvasCaptureStream = typeof canvas.captureStream === 'function'
      }
    } catch {
      hasCanvas = false
      hasCanvasCaptureStream = false
    }

    if (!hasCanvas) {
      reasons.push({
        code: 'no-canvas',
        summary: 'HTML canvas creation is unavailable in this browser environment.',
        action: 'Use a modern browser with 2D canvas support enabled. Live simulation data and replay playback remain usable.',
      })
    } else if (!hasCanvasCaptureStream) {
      reasons.push({
        code: 'no-capture-stream',
        summary: 'Canvas capture (HTMLCanvasElement.captureStream) is not supported or is blocked by privacy settings.',
        action: 'Switch to a current Chrome, Edge, Firefox, or Safari release (or check if anti-fingerprinting rules disable canvas capture). Live simulation and JSON replay export remain usable.',
      })
    }
  }

  const mediaRecorder = probe.mediaRecorder
  const hasMediaRecorder = typeof mediaRecorder === 'function'
  const isTypeSupported =
    hasMediaRecorder &&
    typeof (mediaRecorder as MediaRecorderConstructorLike).isTypeSupported === 'function'
      ? (mediaRecorder as MediaRecorderConstructorLike).isTypeSupported
      : undefined
  const hasIsTypeSupported = isTypeSupported !== undefined

  if (!hasMediaRecorder) {
    reasons.push({
      code: 'no-media-recorder',
      summary: 'Video encoding (MediaRecorder API) is unavailable in this browser.',
      action: 'Update your browser or open this run in Chrome, Edge, Firefox, or Safari 14.5+ to export local video. Live simulation and replay playback remain usable.',
    })
  }

  const supportedMimeTypes: string[] = []
  if (hasMediaRecorder && isTypeSupported) {
    for (const candidate of candidates) {
      try {
        if (isTypeSupported.call(mediaRecorder, candidate)) {
          supportedMimeTypes.push(candidate)
        }
      } catch {
        // Some browsers throw for unrecognized codec strings; continue probing.
      }
    }
    if (supportedMimeTypes.length === 0) {
      reasons.push({
        code: 'no-supported-mime',
        summary: 'This browser reports no supported video-only WebM or MP4 format for MediaRecorder.',
        action: 'Try a browser with VP8/VP9 WebM or H.264 MP4 recording support (such as current Chrome, Edge, or Firefox). Live simulation and replay playback remain usable.',
      })
    }
  } else if (hasMediaRecorder && !hasIsTypeSupported) {
    limitations.push(
      'MediaRecorder.isTypeSupported is unavailable; the browser will choose its default container format when recording starts.',
    )
  }

  const hasBlobDownload = (probe.hasBlob ?? false) && (probe.hasObjectUrl ?? false)
  if (!hasBlobDownload) {
    reasons.push({
      code: 'no-object-url',
      summary: 'Local video download APIs (Blob / URL.createObjectURL) are unavailable.',
      action: 'Open Traitverse in a standard browser tab (not a restricted sandboxed iframe) to save exported video files. Simulation and replay playback remain usable.',
    })
  }

  const preferredMimeType = supportedMimeTypes[0] ?? null
  if (supportedMimeTypes.length > 0 && !supportedMimeTypes.some((mime) => mime.includes('mp4'))) {
    limitations.push(
      'This browser exports video-only WebM (no MP4 encoder reported). Play WebM files in Chrome, Firefox, Edge, or VLC.',
    )
  }

  return {
    supported: reasons.length === 0,
    hasCanvasCaptureStream,
    hasMediaRecorder,
    hasBlobDownload,
    hasIsTypeSupported,
    supportedMimeTypes,
    preferredMimeType,
    unsupportedReasons: reasons,
    limitations,
  }
}

export function negotiateMimeType(
  capabilities: CaptureCapabilityReport,
  preference: CaptureFormatPreference = 'auto',
): { readonly mimeType: string | null; readonly matchedPreference: boolean } {
  if (capabilities.supportedMimeTypes.length === 0) {
    return { mimeType: null, matchedPreference: preference === 'auto' }
  }
  if (preference === 'auto') {
    return {
      mimeType: capabilities.supportedMimeTypes[0] ?? null,
      matchedPreference: true,
    }
  }
  const mimePrefix = preference === 'mp4' ? 'video/mp4' : 'video/webm'
  const match = capabilities.supportedMimeTypes.find((mime) => mime.toLowerCase().startsWith(mimePrefix))
  if (match) {
    return { mimeType: match, matchedPreference: true }
  }
  return {
    mimeType: capabilities.supportedMimeTypes[0] ?? null,
    matchedPreference: false,
  }
}

export function formatVideoExtension(mimeType: string): 'webm' | 'mp4' | 'video' {
  const normalized = mimeType.trim().toLowerCase()
  if (normalized.includes('mp4') || normalized.includes('avc1') || normalized.includes('h264')) {
    return 'mp4'
  }
  if (normalized.includes('webm') || normalized.includes('vp8') || normalized.includes('vp9') || normalized.includes('av1')) {
    return 'webm'
  }
  return 'video'
}

export function formatVideoFormatLabel(mimeType: string): string {
  const raw = mimeType.trim()
  if (!raw) return 'Browser default'
  const lower = raw.toLowerCase()
  if (lower.includes('webm')) {
    if (lower.includes('vp9')) return 'WebM (VP9)'
    if (lower.includes('vp8')) return 'WebM (VP8)'
    if (lower.includes('av01') || lower.includes('av1')) return 'WebM (AV1)'
    return 'WebM'
  }
  if (lower.includes('mp4')) {
    if (lower.includes('avc1') || lower.includes('h264')) return 'MP4 (H.264)'
    if (lower.includes('hev1') || lower.includes('hvc1') || lower.includes('h265')) return 'MP4 (H.265)'
    return 'MP4'
  }
  return raw
}

function sanitizeSegment(value: string): string {
  return (
    value
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'arena'
  )
}

export function buildVideoFilename(
  scenarioName: string,
  layoutId: PresentationLayoutId,
  mimeType: string,
  sourceKind: 'live' | 'replay' = 'live',
  timestamp = new Date(),
): string {
  const stamp = timestamp.toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const ext = formatVideoExtension(mimeType)
  const layoutSlug = layoutId === 'vertical-9-16' ? '9x16' : layoutId === 'cinematic' ? '16x9' : 'standard'
  return `traitverse-${sanitizeSegment(scenarioName)}-${sourceKind}-${layoutSlug}-${stamp}.${ext}`
}
