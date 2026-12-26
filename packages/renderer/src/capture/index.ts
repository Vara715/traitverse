export {
  DEFAULT_LAYOUT_ID,
  LAYOUT_ORDER,
  PRESENTATION_LAYOUTS,
  computeActionFocusTarget,
  computeLayoutCamera,
  computeMediaPlacement,
  computePreviewFrameSize,
  computeSafeArea,
  getLayoutSpec,
  smoothCameraView,
} from './layouts'
export type {
  ActionFocusTarget,
  LayoutCameraResult,
  LayoutRect,
  MediaPlacement,
  PresentationLayoutId,
  PresentationLayoutSpec,
  ViewportSize,
} from './layouts'

export {
  DEFAULT_MIME_CANDIDATES,
  buildVideoFilename,
  detectCaptureCapabilities,
  formatVideoExtension,
  formatVideoFormatLabel,
  negotiateMimeType,
} from './capabilities'
export type {
  CaptureCapabilityReport,
  CaptureFormatPreference,
  CaptureProbeEnv,
  CaptureUnsupportedCode,
  CaptureUnsupportedReason,
  MediaRecorderConstructorLike,
} from './capabilities'

export { CaptureCompositor } from './compositor'
export type {
  Canvas2DLike,
  CaptureFrameContext,
  CompositorActionOverlay,
} from './compositor'

export { CanvasCaptureController } from './recorder'
export type {
  CapturableCanvasLike,
  CaptureControllerEnv,
  CaptureMetadata,
  CapturePhase,
  CaptureResult,
  CaptureState,
  CaptureStreamLike,
  CaptureTrackLike,
  MediaRecorderDataEventLike,
  MediaRecorderErrorEventLike,
  MediaRecorderLike,
  StartCaptureOptions,
} from './recorder'
