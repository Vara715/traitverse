import { CONSUMED_FRAME_BATCH, ENABLE_FRAME_WINDOW, FRAME_BATCH, FRAME_WINDOW, isScheduledFrame } from './delivery'
import { createWorkerRuntime } from './runtime'
import { TELEMETRY_CONSUMED, TELEMETRY_MESSAGE_KIND, isAttachTelemetryMessage } from './telemetry'
import type { TelemetryMessage } from './telemetry'

interface WorkerMessageScope {
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void
  addEventListener(type: 'messageerror', listener: () => void): void
  postMessage(message: unknown): void
}

const scope = globalThis as unknown as Partial<WorkerMessageScope>

if (typeof scope.addEventListener === 'function' && typeof scope.postMessage === 'function') {
  const postMessage = scope.postMessage.bind(globalThis)
  let telemetryPort: MessagePort | null = null
  let telemetryInFlight = false
  let refreshTelemetry = false

  const closePort = (port: MessagePort | null) => {
    if (!port) return
    try {
      port.onmessage = null
      port.close()
    } catch {
      // ignore close errors during port replacement or teardown
    }
  }

  const bindTelemetryAck = (port: MessagePort) => {
    port.onmessage = ({ data }) => {
      if (port !== telemetryPort || data !== TELEMETRY_CONSUMED) return
      telemetryInFlight = false
      if (!refreshTelemetry) return
      refreshTelemetry = false
      runtime.refreshTelemetry()
    }
  }

  const sendTelemetry = (telemetry: TelemetryMessage['telemetry'], transitionRequestId: number) => {
    if (!telemetryPort) return
    const payload: TelemetryMessage = { kind: TELEMETRY_MESSAGE_KIND, telemetry, transitionRequestId }
    try {
      // Mark in-flight before posting so synchronous acks cannot be overwritten.
      telemetryInFlight = windowEnabled
      telemetryPort.postMessage(payload)
    } catch {
      const dead = telemetryPort
      telemetryPort = null
      telemetryInFlight = false
      refreshTelemetry = false
      closePort(dead)
    }
  }

  let windowEnabled = false
  let outstanding = 0
  const runtime = createWorkerRuntime({
    thinFrames: true,
    canDeliver: () => outstanding < FRAME_WINDOW,
    emit: (response) => {
      // Charge credit before posting so synchronous batch acks cannot drift.
      const counted = windowEnabled && isScheduledFrame(response)
      if (counted) outstanding++
      try {
        postMessage(response)
      } catch (error) {
        if (counted) outstanding = Math.max(0, outstanding - 1)
        throw error
      }
    },
    shouldEmitTelemetry: () => telemetryPort !== null,
    canSendTelemetry: () => {
      if (telemetryInFlight) refreshTelemetry = true
      return !telemetryInFlight
    },
    onTelemetry: sendTelemetry,
  })

  scope.addEventListener('message', (event) => {
    if (event.data === ENABLE_FRAME_WINDOW) {
      windowEnabled = true
      if (telemetryPort) bindTelemetryAck(telemetryPort)
      return
    }
    if (windowEnabled && event.data === CONSUMED_FRAME_BATCH) {
      outstanding = Math.max(0, outstanding - FRAME_BATCH)
      runtime.wakeScheduler()
      return
    }
    if (isAttachTelemetryMessage(event.data)) {
      const nextPort = event.data.port
      if (telemetryPort && telemetryPort !== nextPort) {
        closePort(telemetryPort)
      }
      telemetryPort = nextPort
      telemetryInFlight = false
      refreshTelemetry = false
      if (windowEnabled) bindTelemetryAck(nextPort)
      runtime.refreshTelemetry()
      return
    }
    runtime.handleMessage(event.data)
  })

  scope.addEventListener('messageerror', () => {
    runtime.reportProtocolError('Worker could not deserialize incoming message', ['message'])
  })
}
