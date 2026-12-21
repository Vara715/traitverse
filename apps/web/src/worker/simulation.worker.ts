import { createWorkerRuntime } from './runtime'

interface WorkerMessageScope {
  addEventListener(type: 'message', listener: (event: { data: unknown }) => void): void
  addEventListener(type: 'messageerror', listener: () => void): void
  postMessage(message: unknown): void
}

const scope = globalThis as unknown as Partial<WorkerMessageScope>

if (typeof scope.addEventListener === 'function' && typeof scope.postMessage === 'function') {
  const postMessage = scope.postMessage.bind(globalThis)
  const runtime = createWorkerRuntime({
    emit: (response) => {
      postMessage(response)
    },
  })

  scope.addEventListener('message', (event) => {
    runtime.handleMessage(event.data)
  })

  scope.addEventListener('messageerror', () => {
    runtime.reportProtocolError('Worker could not deserialize incoming message', ['message'])
  })
}
