import { createWorkerRuntime } from './runtime'
import { TELEMETRY_MESSAGE_KIND, isAttachTelemetryMessage } from './telemetry'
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

  const runtime = createWorkerRuntime({
    emit: (response) => {
      postMessage(response)
    },
    onTelemetry: (telemetry) => {
      if (!telemetryPort) return
      const payload: TelemetryMessage = { kind: TELEMETRY_MESSAGE_KIND, telemetry }
      try {
        telemetryPort.postMessage(payload)
      } catch {
        telemetryPort = null
      }
    },
  })

  scope.addEventListener('message', (event) => {
    if (isAttachTelemetryMessage(event.data)) {
      telemetryPort = event.data.port
      const current = runtime.getTelemetry()
      if (current) {
        const payload: TelemetryMessage = { kind: TELEMETRY_MESSAGE_KIND, telemetry: current }
        try {
          telemetryPort.postMessage(payload)
        } catch {
          telemetryPort = null
        }
      }
      return
    }
    runtime.handleMessage(event.data)
  })

  scope.addEventListener('messageerror', () => {
    runtime.reportProtocolError('Worker could not deserialize incoming message', ['message'])
  })
}
