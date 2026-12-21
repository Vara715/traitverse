import {
  DEFAULT_WORLD_PADDING_PX,
  DEFAULT_WORLD_SCALE,
  MAX_CAMERA_ZOOM,
  MIN_CAMERA_ZOOM,
} from './types'

export interface CameraBounds {
  readonly worldWidth: number
  readonly worldHeight: number
  readonly scale: number
  readonly paddingPx: number
}

export interface CameraView {
  readonly centerX: number
  readonly centerY: number
  readonly zoom: number
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function computeFitCamera(
  bounds: CameraBounds,
  viewportWidth: number,
  viewportHeight: number,
): { readonly view: CameraView; readonly minZoom: number; readonly maxZoom: number } {
  const safeW = Math.max(1, viewportWidth)
  const safeH = Math.max(1, viewportHeight)
  const scaledW = Math.max(1, bounds.worldWidth * bounds.scale)
  const scaledH = Math.max(1, bounds.worldHeight * bounds.scale)
  const paddedW = scaledW + bounds.paddingPx * 2
  const paddedH = scaledH + bounds.paddingPx * 2

  const fitZoom = clamp(Math.min(safeW / paddedW, safeH / paddedH), MIN_CAMERA_ZOOM, MAX_CAMERA_ZOOM)
  const minZoom = clamp(fitZoom * 0.5, MIN_CAMERA_ZOOM, fitZoom)

  return {
    view: {
      centerX: scaledW / 2,
      centerY: scaledH / 2,
      zoom: fitZoom,
    },
    minZoom,
    maxZoom: MAX_CAMERA_ZOOM,
  }
}

export function clampCameraView(
  view: CameraView,
  bounds: CameraBounds,
  minZoom: number,
  maxZoom: number,
): CameraView {
  const scaledW = Math.max(1, bounds.worldWidth * bounds.scale)
  const scaledH = Math.max(1, bounds.worldHeight * bounds.scale)
  const marginX = scaledW * 0.25 + bounds.paddingPx
  const marginY = scaledH * 0.25 + bounds.paddingPx
  return {
    centerX: clamp(view.centerX, -marginX, scaledW + marginX),
    centerY: clamp(view.centerY, -marginY, scaledH + marginY),
    zoom: clamp(view.zoom, minZoom, maxZoom),
  }
}

export function zoomAtScreenPoint(
  current: CameraView,
  nextZoomRaw: number,
  pointerScreenX: number,
  pointerScreenY: number,
  viewportWidth: number,
  viewportHeight: number,
  bounds: CameraBounds,
  minZoom: number,
  maxZoom: number,
): CameraView {
  const nextZoom = clamp(nextZoomRaw, minZoom, maxZoom)
  if (Math.abs(nextZoom - current.zoom) < 1e-6) {
    return current
  }
  const halfW = viewportWidth / 2
  const halfH = viewportHeight / 2
  const worldX = current.centerX + (pointerScreenX - halfW) / current.zoom
  const worldY = current.centerY + (pointerScreenY - halfH) / current.zoom
  return clampCameraView(
    {
      centerX: worldX - (pointerScreenX - halfW) / nextZoom,
      centerY: worldY - (pointerScreenY - halfH) / nextZoom,
      zoom: nextZoom,
    },
    bounds,
    minZoom,
    maxZoom,
  )
}

export function defaultCameraBounds(
  worldWidth: number,
  worldHeight: number,
  scale = DEFAULT_WORLD_SCALE,
  paddingPx = DEFAULT_WORLD_PADDING_PX,
): CameraBounds {
  return {
    worldWidth: Math.max(1, worldWidth),
    worldHeight: Math.max(1, worldHeight),
    scale: Math.max(1, scale),
    paddingPx: Math.max(0, paddingPx),
  }
}
