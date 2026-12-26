import { useState } from 'react'
import type { ReactNode } from 'react'
import {
  LAYOUT_ORDER,
  getLayoutSpec,
} from '@traitverse/renderer/capture/index'
import type {
  CaptureFormatPreference,
  PresentationLayoutId,
} from '@traitverse/renderer/capture/index'
import { formatBytesCompact, formatElapsed } from './actionSummary'
import type { CanvasCaptureHookResult } from './useCanvasCapture'

export interface CapturePanelProps {
  readonly capture: CanvasCaptureHookResult
  readonly layoutId: PresentationLayoutId
  readonly onLayoutChange: (layoutId: PresentationLayoutId) => void
  readonly sourceKind: 'live' | 'replay'
  readonly onSourceKindChange?: ((sourceKind: 'live' | 'replay') => void) | undefined
  readonly hasSnapshot: boolean
  readonly focusSummary: string
  readonly replaySourceSlot?: ReactNode | undefined
  readonly onClose: () => void
}

const FPS_OPTIONS = [24, 30, 60] as const

const FORMAT_OPTIONS: readonly { readonly id: CaptureFormatPreference; readonly label: string }[] = [
  { id: 'auto', label: 'Auto' },
  { id: 'webm', label: 'WebM' },
  { id: 'mp4', label: 'MP4' },
] as const

function phaseBadge(phase: CanvasCaptureHookResult['state']['phase']): {
  readonly label: string
  readonly className: string
} {
  switch (phase) {
    case 'recording':
      return { label: 'Recording', className: 'border-rose-300 bg-rose-50 text-rose-800' }
    case 'finalizing':
      return { label: 'Finalizing', className: 'border-amber-300 bg-amber-50 text-amber-900' }
    case 'ready':
      return { label: 'Export ready', className: 'border-emerald-300 bg-emerald-50 text-emerald-900' }
    case 'unsupported':
      return { label: 'Unsupported', className: 'border-amber-300 bg-amber-50 text-amber-950' }
    case 'cancelled':
      return { label: 'Cancelled', className: 'border-stone-300 bg-stone-100 text-stone-700' }
    case 'error':
      return { label: 'Error', className: 'border-rose-300 bg-rose-50 text-rose-900' }
    default:
      return { label: 'Ready', className: 'border-teal-300 bg-teal-50 text-teal-900' }
  }
}

export function CapturePanel({
  capture,
  layoutId,
  onLayoutChange,
  sourceKind,
  onSourceKindChange,
  hasSnapshot,
  focusSummary,
  replaySourceSlot,
  onClose,
}: CapturePanelProps) {
  const [fps, setFps] = useState<number>(30)
  const [formatPreference, setFormatPreference] = useState<CaptureFormatPreference>('auto')
  const [downloadFeedback, setDownloadFeedback] = useState<string | null>(null)

  const { state, previewUrl, isRecording, isBusy } = capture
  const { capabilities } = state
  const badge = phaseBadge(state.phase)
  const spec = getLayoutSpec(layoutId)
  const hasWebm = capabilities.supportedMimeTypes.some((mime) => mime.toLowerCase().includes('webm'))
  const hasMp4 = capabilities.supportedMimeTypes.some((mime) => mime.toLowerCase().includes('mp4'))

  const handleStart = () => {
    setDownloadFeedback(null)
    capture.startRecording({ fps, formatPreference })
  }

  const handleDownload = () => {
    const res = capture.downloadRecording()
    if (res.ok) {
      setDownloadFeedback(`Saved ${res.filename} to your device.`)
    } else {
      setDownloadFeedback(res.error)
    }
  }

  const handleDiscard = () => {
    setDownloadFeedback(null)
    capture.clearResult()
  }

  return (
    <section
      id="arena-capture-panel"
      aria-label="Presentation layouts and local video capture"
      className="flex flex-col gap-3 border-b border-stone-200 bg-stone-50/90 p-3.5 text-xs text-stone-800"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold text-stone-900">Layouts & Local Video Export</h2>
          <span className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-semibold ${badge.className}`}>
            {isRecording && (
              <span aria-hidden="true" className="inline-block size-2 rounded-full bg-rose-600 motion-safe:animate-pulse" />
            )}
            {badge.label}
          </span>
          <span className="rounded-md border border-stone-200 bg-white px-2 py-0.5 font-mono text-[11px] text-stone-600 tabular-nums">
            {spec.exportWidth}×{spec.exportHeight} · {spec.shortLabel}
          </span>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="rounded-md border border-stone-300 bg-white px-2.5 py-1 text-[11px] font-medium text-stone-700 hover:bg-stone-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700"
        >
          Hide
        </button>
      </div>

      {/* Layout and source controls */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-medium text-stone-600">Layout</span>
          <div role="group" aria-label="Presentation layout" className="inline-flex overflow-hidden rounded-md border border-stone-300 bg-white">
            {LAYOUT_ORDER.map((id) => {
              const item = getLayoutSpec(id)
              const active = layoutId === id
              return (
                <button
                  key={id}
                  type="button"
                  aria-pressed={active}
                  disabled={isBusy}
                  onClick={() => onLayoutChange(id)}
                  title={item.description}
                  className={`px-2.5 py-1 text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-700 ${
                    active ? 'bg-stone-900 text-white' : 'text-stone-700 hover:bg-stone-100'
                  }`}
                >
                  {item.label}
                </button>
              )
            })}
          </div>
        </div>

        {onSourceKindChange && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] font-medium text-stone-600">Source</span>
            <div role="group" aria-label="Capture source" className="inline-flex overflow-hidden rounded-md border border-stone-300 bg-white">
              <button
                type="button"
                aria-pressed={sourceKind === 'live'}
                disabled={isBusy}
                onClick={() => onSourceKindChange('live')}
                className={`px-2.5 py-1 text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${
                  sourceKind === 'live' ? 'bg-teal-800 text-white' : 'text-stone-700 hover:bg-stone-100'
                }`}
              >
                Live run
              </button>
              <button
                type="button"
                aria-pressed={sourceKind === 'replay'}
                disabled={isBusy}
                onClick={() => onSourceKindChange('replay')}
                className={`px-2.5 py-1 text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${
                  sourceKind === 'replay' ? 'bg-teal-800 text-white' : 'text-stone-700 hover:bg-stone-100'
                }`}
              >
                Saved replay
              </button>
            </div>
          </div>
        )}

        <span className="ml-auto text-[11px] text-stone-600">
          Focus: <strong className="font-semibold text-stone-800">{focusSummary}</strong>
        </span>
      </div>

      {replaySourceSlot && (
        <div className="rounded-xl border border-stone-200 bg-white p-2.5">
          {replaySourceSlot}
        </div>
      )}

      {/* Unsupported browser guidance */}
      {!capabilities.supported && (
        <div
          role="alert"
          className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-amber-950"
        >
          <p className="font-semibold">Local video recording is unavailable in this browser</p>
          <ul className="mt-1.5 space-y-1.5 text-[11px]">
            {capabilities.unsupportedReasons.map((reason) => (
              <li key={reason.code}>
                <span className="font-semibold">{reason.summary}</span>{' '}
                <span>{reason.action}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[11px] text-amber-900">
            Cinematic and 9:16 layout previews, live simulation, replay playback, and JSON replay export continue to work without interruption.
          </p>
        </div>
      )}

      {/* Supported capture controls */}
      {capabilities.supported && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-stone-200 bg-white p-2.5">
          <div className="flex flex-wrap items-center gap-3">
            <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-stone-600">
              <span>FPS</span>
              <select
                value={fps}
                disabled={isBusy}
                onChange={(event) => setFps(Number(event.target.value))}
                aria-label="Capture frame rate"
                className="rounded-md border border-stone-300 bg-white px-2 py-1 text-[11px] font-semibold text-stone-800 disabled:opacity-50"
              >
                {FPS_OPTIONS.map((value) => (
                  <option key={value} value={value}>{value} fps</option>
                ))}
              </select>
            </label>

            <label className="inline-flex items-center gap-1.5 text-[11px] font-medium text-stone-600">
              <span>Format</span>
              <select
                value={formatPreference}
                disabled={isBusy}
                onChange={(event) => setFormatPreference(event.target.value as CaptureFormatPreference)}
                aria-label="Preferred video format"
                className="rounded-md border border-stone-300 bg-white px-2 py-1 text-[11px] font-semibold text-stone-800 disabled:opacity-50"
              >
                {FORMAT_OPTIONS.map((opt) => {
                  const unavailable =
                    capabilities.hasIsTypeSupported &&
                    ((opt.id === 'webm' && !hasWebm) || (opt.id === 'mp4' && !hasMp4))
                  return (
                    <option key={opt.id} value={opt.id}>
                      {opt.label}{unavailable ? ' (fallback)' : ''}
                    </option>
                  )
                })}
              </select>
            </label>

            <span className="text-[11px] text-stone-500">
              Recording runs independently of simulation ticks (video-only).
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {!isBusy ? (
              <button
                type="button"
                disabled={!hasSnapshot}
                onClick={handleStart}
                title={hasSnapshot ? 'Start local canvas recording' : 'Wait for a simulation or replay frame first'}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-700 bg-rose-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-rose-800 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-rose-700"
              >
                <span aria-hidden="true" className="inline-block size-2 rounded-full bg-white" />
                Start Recording
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={state.phase === 'finalizing'}
                  onClick={() => capture.stopRecording()}
                  className="rounded-lg border border-teal-800 bg-teal-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-900 disabled:opacity-45"
                >
                  {state.phase === 'finalizing' ? 'Finalizing…' : 'Stop & Prepare Export'}
                </button>
                <button
                  type="button"
                  onClick={() => capture.cancelRecording()}
                  className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-800 hover:bg-stone-100"
                >
                  Cancel
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* Active recording telemetry */}
      {isBusy && (
        <div
          role="status"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-950 tabular-nums"
        >
          <div className="flex flex-wrap items-center gap-3 font-mono">
            <span className="font-semibold">
              {state.phase === 'finalizing' ? 'Encoding video…' : `REC ${formatElapsed(state.elapsedMs)}`}
            </span>
            <span>{state.width ?? spec.exportWidth}×{state.height ?? spec.exportHeight}</span>
            <span>{state.fps ?? fps} fps</span>
            <span>{state.frameCount} frames</span>
            <span>{formatBytesCompact(state.recordedBytes)}</span>
          </div>
          <span className="font-medium">
            Actual format: <strong>{state.activeFormatLabel ?? 'Negotiating…'}</strong>
            {state.activeMimeType ? ` (${state.activeMimeType})` : ''}
          </span>
        </div>
      )}

      {/* Warnings & errors */}
      {state.warning && (
        <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-[11px] text-amber-900">
          {state.warning}
        </p>
      )}

      {state.phase === 'cancelled' && (
        <div role="status" className="flex items-center justify-between gap-2 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-[11px] text-stone-700">
          <span>Recording cancelled and capture tracks released. No file was exported.</span>
          <button
            type="button"
            onClick={handleDiscard}
            className="font-semibold text-stone-900 underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {state.phase === 'error' && state.error && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-[11px] text-rose-900">
          <span>{state.error}</span>
          <button
            type="button"
            onClick={handleDiscard}
            className="rounded border border-rose-300 bg-white px-2 py-0.5 font-medium text-rose-900 hover:bg-rose-100"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Export ready preview & download */}
      {state.phase === 'ready' && state.result && (
        <div className="flex flex-col gap-3 rounded-xl border border-emerald-300 bg-emerald-50/70 p-3 sm:flex-row sm:items-start">
          {previewUrl && (
            <div
              className={`shrink-0 overflow-hidden rounded-lg border border-stone-300 bg-stone-950 ${
                state.result.metadata.layoutId === 'vertical-9-16'
                  ? 'w-32 aspect-[9/16]'
                  : 'w-full sm:w-60 aspect-video'
              }`}
            >
              <video
                src={previewUrl}
                controls
                playsInline
                muted
                aria-label="Exported video preview"
                className="h-full w-full object-contain"
              />
            </div>
          )}

          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <div>
              <p className="font-semibold text-emerald-950">Video ready for local export</p>
              <p className="mt-0.5 truncate font-mono text-[11px] text-stone-700" title={state.result.filename}>
                {state.result.filename}
              </p>
            </div>

            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-[11px] sm:grid-cols-3">
              <div>
                <dt className="text-stone-500">Actual format</dt>
                <dd className="font-semibold text-stone-900">{state.result.metadata.formatLabel}</dd>
              </div>
              <div>
                <dt className="text-stone-500">MIME type</dt>
                <dd className="truncate font-mono text-stone-800" title={state.result.metadata.actualMimeType}>
                  {state.result.metadata.actualMimeType}
                </dd>
              </div>
              <div>
                <dt className="text-stone-500">Resolution</dt>
                <dd className="font-mono font-semibold text-stone-900 tabular-nums">
                  {state.result.metadata.width}×{state.result.metadata.height}
                </dd>
              </div>
              <div>
                <dt className="text-stone-500">Duration</dt>
                <dd className="font-mono text-stone-900 tabular-nums">
                  {formatElapsed(state.result.metadata.durationMs)}
                </dd>
              </div>
              <div>
                <dt className="text-stone-500">File size</dt>
                <dd className="font-mono text-stone-900 tabular-nums">
                  {formatBytesCompact(state.result.metadata.byteSize)}
                </dd>
              </div>
              <div>
                <dt className="text-stone-500">Source</dt>
                <dd className="font-semibold text-stone-900">
                  {state.result.metadata.sourceKind === 'replay' ? 'Saved replay' : 'Live run'} · {state.result.metadata.fps} fps
                </dd>
              </div>
            </dl>

            <div className="flex flex-wrap items-center gap-2 pt-1">
              <button
                type="button"
                onClick={handleDownload}
                className="rounded-lg border border-emerald-800 bg-emerald-800 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-900 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-emerald-800"
              >
                Download Video
              </button>
              <button
                type="button"
                onClick={handleDiscard}
                className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-100"
              >
                Discard
              </button>
              {downloadFeedback && (
                <span role="status" className="text-[11px] font-medium text-emerald-900">
                  {downloadFeedback}
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {capabilities.supported && capabilities.limitations.length > 0 && (
        <p className="text-[11px] text-stone-500">
          {capabilities.limitations.join(' ')}
        </p>
      )}
    </section>
  )
}
