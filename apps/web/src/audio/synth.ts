import type { AudioCueId } from './types'

export interface ToneNote {
  readonly frequencyHz: number
  readonly endFrequencyHz?: number | undefined
  readonly startOffsetSec: number
  readonly durationSec: number
  readonly gain: number
  readonly waveform: 'sine' | 'triangle' | 'square' | 'sawtooth'
  readonly filterHz?: number | undefined
}

/**
 * Original pentatonic marimba/kalimba-inspired recipes matching Traitverse's
 * warm, tactile visual identity. No external or sampled copyrighted material.
 */
export const CUE_RECIPES: Readonly<Record<AudioCueId, readonly ToneNote[]>> = {
  goalCrossed: [
    { frequencyHz: 523.25, startOffsetSec: 0, durationSec: 0.16, gain: 0.34, waveform: 'triangle', filterHz: 2600 },
    { frequencyHz: 659.25, startOffsetSec: 0.065, durationSec: 0.22, gain: 0.32, waveform: 'sine', filterHz: 3200 },
    { frequencyHz: 783.99, startOffsetSec: 0.13, durationSec: 0.32, gain: 0.28, waveform: 'sine', filterHz: 3400 },
  ],
  victory: [
    { frequencyHz: 523.25, startOffsetSec: 0, durationSec: 0.24, gain: 0.3, waveform: 'triangle', filterHz: 2600 },
    { frequencyHz: 659.25, startOffsetSec: 0.09, durationSec: 0.28, gain: 0.3, waveform: 'triangle', filterHz: 2800 },
    { frequencyHz: 783.99, startOffsetSec: 0.18, durationSec: 0.34, gain: 0.32, waveform: 'sine', filterHz: 3400 },
    { frequencyHz: 1046.5, startOffsetSec: 0.28, durationSec: 0.56, gain: 0.3, waveform: 'sine', filterHz: 4200 },
    { frequencyHz: 659.25, startOffsetSec: 0.28, durationSec: 0.5, gain: 0.12, waveform: 'sine', filterHz: 2200 },
  ],
  incompleteEnd: [
    { frequencyHz: 440, startOffsetSec: 0, durationSec: 0.22, gain: 0.26, waveform: 'triangle', filterHz: 1600 },
    { frequencyHz: 349.23, startOffsetSec: 0.13, durationSec: 0.28, gain: 0.24, waveform: 'sine', filterHz: 1400 },
    { frequencyHz: 293.66, startOffsetSec: 0.27, durationSec: 0.36, gain: 0.22, waveform: 'sine', filterHz: 1200 },
  ],
  evolution: [
    { frequencyHz: 392, endFrequencyHz: 440, startOffsetSec: 0, durationSec: 0.18, gain: 0.22, waveform: 'sine', filterHz: 2400 },
    { frequencyHz: 587.33, startOffsetSec: 0.08, durationSec: 0.28, gain: 0.26, waveform: 'triangle', filterHz: 3200 },
    { frequencyHz: 880, startOffsetSec: 0.16, durationSec: 0.38, gain: 0.2, waveform: 'sine', filterHz: 3800 },
  ],
  alliance: [
    { frequencyHz: 392, startOffsetSec: 0, durationSec: 0.2, gain: 0.25, waveform: 'triangle', filterHz: 2100 },
    { frequencyHz: 493.88, startOffsetSec: 0.07, durationSec: 0.24, gain: 0.25, waveform: 'sine', filterHz: 2600 },
    { frequencyHz: 587.33, startOffsetSec: 0.14, durationSec: 0.3, gain: 0.22, waveform: 'sine', filterHz: 2800 },
  ],
  conflict: [
    { frequencyHz: 277.18, endFrequencyHz: 233.08, startOffsetSec: 0, durationSec: 0.18, gain: 0.24, waveform: 'triangle', filterHz: 1100 },
    { frequencyHz: 220, endFrequencyHz: 196, startOffsetSec: 0.09, durationSec: 0.22, gain: 0.22, waveform: 'triangle', filterHz: 950 },
  ],
  setback: [
    { frequencyHz: 311.13, endFrequencyHz: 246.94, startOffsetSec: 0, durationSec: 0.2, gain: 0.22, waveform: 'triangle', filterHz: 1200 },
  ],
  discovery: [
    { frequencyHz: 587.33, startOffsetSec: 0, durationSec: 0.14, gain: 0.22, waveform: 'sine', filterHz: 3000 },
    { frequencyHz: 880, startOffsetSec: 0.07, durationSec: 0.22, gain: 0.2, waveform: 'sine', filterHz: 3600 },
  ],
  dialogue: [
    { frequencyHz: 523.25, endFrequencyHz: 587.33, startOffsetSec: 0, durationSec: 0.085, gain: 0.18, waveform: 'sine', filterHz: 2200 },
    { frequencyHz: 659.25, startOffsetSec: 0.045, durationSec: 0.09, gain: 0.14, waveform: 'sine', filterHz: 2400 },
  ],
  resource: [
    { frequencyHz: 493.88, endFrequencyHz: 659.25, startOffsetSec: 0, durationSec: 0.12, gain: 0.2, waveform: 'triangle', filterHz: 2600 },
  ],
  switchToggle: [
    { frequencyHz: 349.23, endFrequencyHz: 523.25, startOffsetSec: 0, durationSec: 0.09, gain: 0.22, waveform: 'triangle', filterHz: 2000 },
  ],
  viewSwitch: [
    { frequencyHz: 440, endFrequencyHz: 523.25, startOffsetSec: 0, durationSec: 0.07, gain: 0.14, waveform: 'sine', filterHz: 2200 },
  ],
  uiClick: [
    { frequencyHz: 620, endFrequencyHz: 480, startOffsetSec: 0, durationSec: 0.045, gain: 0.14, waveform: 'triangle', filterHz: 2000 },
  ],
  pause: [
    { frequencyHz: 440, endFrequencyHz: 349.23, startOffsetSec: 0, durationSec: 0.09, gain: 0.14, waveform: 'sine', filterHz: 1800 },
  ],
  resume: [
    { frequencyHz: 349.23, endFrequencyHz: 440, startOffsetSec: 0, durationSec: 0.09, gain: 0.14, waveform: 'sine', filterHz: 1800 },
  ],
}

export function cueTotalDurationSec(cueId: AudioCueId): number {
  const recipe = CUE_RECIPES[cueId]
  let maxEnd = 0
  for (const note of recipe) {
    const end = note.startOffsetSec + note.durationSec
    if (end > maxEnd) maxEnd = end
  }
  return maxEnd
}

function sampleWave(phase: number, waveform: ToneNote['waveform']): number {
  const s = Math.sin(phase)
  if (waveform === 'sine') return s
  if (waveform === 'triangle') return (2 / Math.PI) * Math.asin(s)
  if (waveform === 'square') return s >= 0 ? 0.65 : -0.65
  const norm = (phase / (2 * Math.PI)) % 1
  return (norm < 0 ? norm + 1 : norm) * 2 - 1
}

/**
 * Pure deterministic PCM synthesis used to build Traitverse's original
 * mono 16-bit WAV assets in `apps/web/public/audio/`.
 */
export function renderCueToPcm16(cueId: AudioCueId, sampleRate = 16000): Int16Array {
  const recipe = CUE_RECIPES[cueId]
  const totalSec = Math.max(0.08, cueTotalDurationSec(cueId) + 0.025)
  const frameCount = Math.ceil(totalSec * sampleRate)
  const mix = new Float64Array(frameCount)

  for (const note of recipe) {
    const startIdx = Math.max(0, Math.floor(note.startOffsetSec * sampleRate))
    const len = Math.max(1, Math.floor(note.durationSec * sampleRate))
    const attack = Math.max(1, Math.floor(Math.min(0.012, note.durationSec * 0.2) * sampleRate))
    let phase = 0
    for (let i = 0; i < len && startIdx + i < frameCount; i += 1) {
      const t = i / len
      const freq = note.endFrequencyHz !== undefined
        ? note.frequencyHz * Math.pow(note.endFrequencyHz / note.frequencyHz, t)
        : note.frequencyHz
      phase += (2 * Math.PI * freq) / sampleRate
      const env = i < attack ? i / attack : Math.pow(1 - (i - attack) / Math.max(1, len - attack), 1.85)
      const body = sampleWave(phase, note.waveform)
      const shimmer = note.waveform === 'sine' ? Math.sin(phase * 2) * 0.14 : 0
      mix[startIdx + i] = (mix[startIdx + i] ?? 0) + (body + shimmer) * env * note.gain
    }
  }

  // Gentle one-pole smoothing filter for warmth + safe peak ceiling at 0.88.
  let prev = 0
  let peak = 0
  for (let i = 0; i < frameCount; i += 1) {
    const sample = mix[i] ?? 0
    prev = prev + 0.42 * (sample - prev)
    mix[i] = prev
    const mag = Math.abs(prev)
    if (mag > peak) peak = mag
  }
  const scale = peak > 0.88 ? 0.88 / peak : 1
  const pcm = new Int16Array(frameCount)
  for (let i = 0; i < frameCount; i += 1) {
    const clamped = Math.max(-1, Math.min(1, (mix[i] ?? 0) * scale))
    pcm[i] = Math.round(clamped * 32767)
  }
  return pcm
}

/** Encode mono 16-bit PCM samples as a canonical RIFF/WAVE binary buffer. */
export function encodeWavMono16(samples: Int16Array, sampleRate = 16000): Uint8Array {
  const dataBytes = samples.length * 2
  const buffer = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buffer)
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) {
      view.setUint8(offset + i, text.charCodeAt(i))
    }
  }

  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true) // PCM chunk size
  view.setUint16(20, 1, true) // PCM format
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true) // byte rate
  view.setUint16(32, 2, true) // block align
  view.setUint16(34, 16, true) // bits per sample
  writeAscii(36, 'data')
  view.setUint32(40, dataBytes, true)

  for (let i = 0; i < samples.length; i += 1) {
    view.setInt16(44 + i * 2, samples[i] ?? 0, true)
  }
  return new Uint8Array(buffer)
}

/** Play a synthesized cue on a live Web Audio context. */
export function playSynthCue(
  ctx: AudioContext,
  destination: AudioNode,
  cueId: AudioCueId,
  gainScale: number,
  onDone?: () => void,
): number {
  const recipe = CUE_RECIPES[cueId]
  const now = ctx.currentTime + 0.005
  let lastEnd = now
  let active = recipe.length

  for (const note of recipe) {
    const osc = ctx.createOscillator()
    const filter = ctx.createBiquadFilter()
    const gain = ctx.createGain()

    osc.type = note.waveform
    const start = now + note.startOffsetSec
    const end = start + note.durationSec
    osc.frequency.setValueAtTime(note.frequencyHz, start)
    if (note.endFrequencyHz !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, note.endFrequencyHz), end)
    }

    filter.type = 'lowpass'
    filter.frequency.setValueAtTime(note.filterHz ?? 2600, start)
    filter.Q.setValueAtTime(0.7, start)

    const peak = Math.max(0.0001, Math.min(0.6, note.gain * gainScale))
    const attack = Math.min(0.014, note.durationSec * 0.25)
    gain.gain.setValueAtTime(0.0001, start)
    gain.gain.linearRampToValueAtTime(peak, start + attack)
    gain.gain.exponentialRampToValueAtTime(0.0001, end)

    osc.connect(filter)
    filter.connect(gain)
    gain.connect(destination)

    osc.onended = () => {
      osc.disconnect()
      filter.disconnect()
      gain.disconnect()
      active -= 1
      if (active <= 0) onDone?.()
    }
    osc.start(start)
    osc.stop(end + 0.01)
    if (end > lastEnd) lastEnd = end
  }

  return Math.max(0, lastEnd - now)
}
