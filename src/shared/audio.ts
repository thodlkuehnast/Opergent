// Recordings for voice input: mono samples from -1 to 1, at 16 kHz for Whisper.

export const VOICE_RATE = 16_000

/** Quieter than this (about -40 dB) counts as silence. */
const SILENCE = 0.01
/** Shorter than this, after the silence is cut off, is no speech. */
const MIN_SPEECH_S = 0.3
/** Silence kept before and after the speech, so no word is cut off. */
const PAD_S = 0.25
const FRAME_S = 0.03

/** How loud a piece of a recording is: the root mean square of its samples. */
export function loudness(samples: Float32Array): number {
  if (samples.length === 0) return 0
  let sum = 0
  for (const sample of samples) sum += sample * sample
  return Math.sqrt(sum / samples.length)
}

/**
 * The recording without the silence before and after the speech. Null when
 * nothing but silence was recorded: then Whisper is not asked, because it
 * makes up text in silence.
 */
export function trimSilence(samples: Float32Array, rate = VOICE_RATE): Float32Array | null {
  const frame = Math.max(1, Math.round(rate * FRAME_S))
  let first = -1
  let last = -1
  for (let start = 0; start < samples.length; start += frame) {
    if (loudness(samples.subarray(start, start + frame)) > SILENCE) {
      if (first < 0) first = start
      last = Math.min(samples.length, start + frame)
    }
  }
  if (first < 0 || last - first < rate * MIN_SPEECH_S) return null
  const pad = Math.round(rate * PAD_S)
  return samples.slice(Math.max(0, first - pad), Math.min(samples.length, last + pad))
}

/** Brings a recording to 16 kHz, when the sound card would not record at that rate. */
export function resample(samples: Float32Array, rate: number, target = VOICE_RATE): Float32Array {
  if (rate === target) return samples
  const ratio = rate / target
  const out = new Float32Array(Math.floor(samples.length / ratio))
  for (let i = 0; i < out.length; i++) {
    // The mean of the samples this one stands for keeps out high tones that would sound wrong.
    const from = Math.floor(i * ratio)
    const to = Math.max(from + 1, Math.floor((i + 1) * ratio))
    let sum = 0
    for (let j = from; j < to && j < samples.length; j++) sum += samples[j]
    out[i] = sum / (to - from)
  }
  return out
}

/** Pieces of a recording, one after the other. */
export function joinSamples(chunks: Float32Array[]): Float32Array {
  const out = new Float32Array(chunks.reduce((n, chunk) => n + chunk.length, 0))
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}
