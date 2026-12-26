import { detectDesktopSecretStoreBridge } from '../ai/settings'

export function desktopCapabilities(host: unknown = globalThis) {
  const desktop = typeof host === 'object' && host !== null &&
    (host as { __TRAITVERSE_DESKTOP__?: unknown }).__TRAITVERSE_DESKTOP__ === true
  return { desktop, secretStore: detectDesktopSecretStoreBridge(host) !== null }
}
