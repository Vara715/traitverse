import { AUDIO_CUE_META, isAudioEffectivelySilent, resolveCueGain } from './types'
import type { AudioCueId, AudioPreferences } from './types'
import { playSynthCue } from './synth'

const MAX_CONCURRENT_VOICES = 6

export interface AudioEngineOptions {
  readonly basePath?: string | undefined
  readonly getPreferences: () => AudioPreferences
  readonly nowMs?: (() => number) | undefined
  readonly createAudioContext?: (() => AudioContext | null) | undefined
  readonly fetchBuffer?: ((url: string) => Promise<ArrayBuffer>) | undefined
}

export interface AudioEngine {
  unlock(): void
  play(cueId: AudioCueId, options?: { readonly bypassCooldown?: boolean | undefined; readonly speed?: number | undefined }): boolean
  updateAmbient(): void
  getState(): {
    readonly contextCreated: boolean
    readonly activeVoices: number
    readonly lastPlayedCue: AudioCueId | null
    readonly muted: boolean
  }
  dispose(): void
}

function defaultCreateContext(): AudioContext | null {
  if (typeof window === 'undefined') return null
  const Ctor =
    window.AudioContext ??
    (window as unknown as { readonly webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (typeof Ctor !== 'function') return null
  try {
    return new Ctor()
  } catch {
    return null
  }
}

function normalizeAudioBase(raw: string | undefined): string {
  const base = raw && raw.length > 0 ? raw : '/'
  return base.endsWith('/') ? `${base}audio/` : `${base}/audio/`
}

export function createAudioEngine(options: AudioEngineOptions): AudioEngine {
  const nowMs = options.nowMs ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()))
  const createContext = options.createAudioContext ?? defaultCreateContext
  const audioBase = normalizeAudioBase(options.basePath)

  let ctx: AudioContext | null = null
  let masterGain: GainNode | null = null
  let ambientOsc: OscillatorNode | null = null
  let ambientFilter: BiquadFilterNode | null = null
  let ambientGain: GainNode | null = null
  let disposed = false
  let activeVoices = 0
  let lastPlayedCue: AudioCueId | null = null
  const lastCueAtMs = new Map<AudioCueId, number>()
  const bufferCache = new Map<string, AudioBuffer | null>()
  const bufferPending = new Map<string, Promise<AudioBuffer | null>>()

  function ensureContext(): AudioContext | null {
    if (disposed) return null
    const prefs = options.getPreferences()
    // Strictly lazy: never instantiate AudioContext when silent.
    if (isAudioEffectivelySilent(prefs)) return null
    if (!ctx) {
      ctx = createContext()
      if (!ctx) return null
      try {
        masterGain = ctx.createGain()
        masterGain.gain.value = 1
        masterGain.connect(ctx.destination)
      } catch {
        ctx = null
        masterGain = null
        return null
      }
    }
    return ctx
  }

  function stopAmbient(): void {
    if (ambientOsc) {
      try {
        ambientOsc.stop()
      } catch {
        // oscillator may already be stopped
      }
      ambientOsc.disconnect()
      ambientOsc = null
    }
    if (ambientFilter) {
      ambientFilter.disconnect()
      ambientFilter = null
    }
    if (ambientGain) {
      ambientGain.disconnect()
      ambientGain = null
    }
  }

  function updateAmbient(): void {
    if (disposed) return
    const prefs = options.getPreferences()
    const level = isAudioEffectivelySilent(prefs) ? 0 : prefs.masterVolume * prefs.ambientVolume * 0.032
    if (level <= 0.0001) {
      stopAmbient()
      return
    }
    const activeCtx = ensureContext()
    if (!activeCtx || !masterGain) return
    if (activeCtx.state === 'suspended') {
      void activeCtx.resume().catch(() => {})
    }
    if (!ambientOsc || !ambientGain || !ambientFilter) {
      try {
        const osc = activeCtx.createOscillator()
        const filter = activeCtx.createBiquadFilter()
        const gain = activeCtx.createGain()
        osc.type = 'sine'
        osc.frequency.value = 110
        filter.type = 'lowpass'
        filter.frequency.value = 260
        gain.gain.value = level
        osc.connect(filter)
        filter.connect(gain)
        gain.connect(masterGain)
        osc.start()
        ambientOsc = osc
        ambientFilter = filter
        ambientGain = gain
      } catch {
        stopAmbient()
      }
      return
    }
    ambientGain.gain.setTargetAtTime(level, activeCtx.currentTime, 0.12)
  }

  function loadSample(activeCtx: AudioContext, fileName: string): Promise<AudioBuffer | null> {
    if (bufferCache.has(fileName)) return Promise.resolve(bufferCache.get(fileName) ?? null)
    const pending = bufferPending.get(fileName)
    if (pending) return pending
    const fetcher =
      options.fetchBuffer ??
      (typeof fetch === 'function'
        ? async (url: string) => {
            const response = await fetch(url)
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            return response.arrayBuffer()
          }
        : null)
    if (!fetcher) {
      bufferCache.set(fileName, null)
      return Promise.resolve(null)
    }
    const promise = fetcher(`${audioBase}${fileName}`)
      .then((arrayBuffer) => activeCtx.decodeAudioData(arrayBuffer))
      .then((decoded) => {
        if (!disposed) bufferCache.set(fileName, decoded)
        return decoded
      })
      .catch(() => {
        if (!disposed) bufferCache.set(fileName, null)
        return null
      })
      .finally(() => {
        bufferPending.delete(fileName)
      })
    bufferPending.set(fileName, promise)
    return promise
  }

  function playSampleBuffer(activeCtx: AudioContext, destination: AudioNode, buffer: AudioBuffer, gainScale: number): boolean {
    if (disposed || activeVoices >= MAX_CONCURRENT_VOICES) return false
    try {
      const source = activeCtx.createBufferSource()
      const gain = activeCtx.createGain()
      source.buffer = buffer
      gain.gain.value = Math.max(0.0001, Math.min(0.75, gainScale * 0.65))
      source.connect(gain)
      gain.connect(destination)
      activeVoices += 1
      source.onended = () => {
        source.disconnect()
        gain.disconnect()
        activeVoices = Math.max(0, activeVoices - 1)
      }
      source.start()
      return true
    } catch {
      return false
    }
  }

  return {
    unlock(): void {
      if (disposed) return
      const activeCtx = ensureContext()
      if (!activeCtx) return
      if (activeCtx.state === 'suspended') {
        void activeCtx.resume().catch(() => {})
      }
      updateAmbient()
    },

    play(cueId: AudioCueId, playOptions?: { readonly bypassCooldown?: boolean | undefined; readonly speed?: number | undefined }): boolean {
      if (disposed) return false
      const prefs = options.getPreferences()
      const gainScale = resolveCueGain(prefs, cueId)
      if (gainScale <= 0.0001) return false

      const meta = AUDIO_CUE_META[cueId]
      const now = nowMs()
      const speedScale = playOptions?.speed && playOptions.speed >= 5 ? 1.8 : 1
      const minGap = meta.cooldownMs * speedScale
      const prev = lastCueAtMs.get(cueId)
      if (!playOptions?.bypassCooldown && prev !== undefined && now - prev < minGap) {
        return false
      }
      if (activeVoices >= MAX_CONCURRENT_VOICES) {
        return false
      }

      const activeCtx = ensureContext()
      if (!activeCtx || !masterGain) return false
      if (activeCtx.state === 'suspended') {
        void activeCtx.resume().catch(() => {})
      }

      lastCueAtMs.set(cueId, now)
      lastPlayedCue = cueId

      if (prefs.mode === 'samples' && meta.sampleFile) {
        const cached = bufferCache.get(meta.sampleFile)
        if (cached) {
          return playSampleBuffer(activeCtx, masterGain, cached, gainScale)
        }
        if (cached === undefined) {
          const dest = masterGain
          void loadSample(activeCtx, meta.sampleFile).then((loaded) => {
            if (!loaded || disposed) return
            if (isAudioEffectivelySilent(options.getPreferences())) return
            playSampleBuffer(activeCtx, dest, loaded, resolveCueGain(options.getPreferences(), cueId))
          })
          // Play synth immediately so the first trigger never feels delayed.
        }
      }

      activeVoices += 1
      try {
        playSynthCue(activeCtx, masterGain, cueId, gainScale, () => {
          activeVoices = Math.max(0, activeVoices - 1)
        })
        return true
      } catch {
        activeVoices = Math.max(0, activeVoices - 1)
        return false
      }
    },

    updateAmbient,

    getState() {
      const prefs = options.getPreferences()
      return {
        contextCreated: ctx !== null,
        activeVoices,
        lastPlayedCue,
        muted: isAudioEffectivelySilent(prefs),
      }
    },

    dispose(): void {
      if (disposed) return
      disposed = true
      stopAmbient()
      bufferCache.clear()
      bufferPending.clear()
      if (masterGain) {
        masterGain.disconnect()
        masterGain = null
      }
      if (ctx) {
        const toClose = ctx
        ctx = null
        try {
          void toClose.close?.().catch(() => {})
        } catch {
          // ignore teardown errors
        }
      }
    },
  }
}
