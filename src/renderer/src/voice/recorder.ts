// Records the microphone for voice input. The samples stay in memory and go
// only to the app's own process for the text; nothing is saved.

import { joinSamples, loudness, resample, VOICE_RATE } from '../../../shared/audio'
// Not inlined: the page allows scripts only from its own files.
import workletUrl from './recorder-worklet.js?url&no-inline'

export interface Recording {
  /** Ends the recording and gives its samples, mono at 16 kHz. */
  stop(): Promise<Float32Array>
  /** Ends the recording and drops it. */
  cancel(): void
}

/** Why the microphone did not start, in words for the window. */
export function microphoneError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'The microphone is not allowed. In Windows, turn on Settings → Privacy & security → Microphone → “Let desktop apps access your microphone”.'
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No microphone was found.'
  if (name === 'NotReadableError' || name === 'AbortError') return 'The microphone is in use by another program or did not start.'
  return `The microphone did not start: ${err instanceof Error ? err.message : String(err)}`
}

async function audioContext(): Promise<AudioContext> {
  try {
    // At 16 kHz the browser converts the sound itself.
    return new AudioContext({ sampleRate: VOICE_RATE })
  } catch {
    return new AudioContext()
  }
}

/** Starts a recording; onLevel hears how loud it is, from 0 to 1, ten times a second. */
export async function startRecording(onLevel: (level: number) => void): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    video: false
  })
  let context: AudioContext | null = null
  try {
    context = await audioContext()
    await context.audioWorklet.addModule(workletUrl)
    const source = context.createMediaStreamSource(stream)
    // Without outputs the node runs without being connected to the speakers.
    const node = new AudioWorkletNode(context, 'opergent-recorder', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1 })
    const chunks: Float32Array[] = []
    node.port.onmessage = (event: MessageEvent<Float32Array>) => {
      chunks.push(event.data)
      // Speech is mostly at 0.02 to 0.3; the square root spreads that over the meter.
      onLevel(Math.min(1, Math.sqrt(loudness(event.data) * 4)))
    }
    source.connect(node)
    const rate = context.sampleRate
    const open = context
    let ended = false
    const end = async () => {
      if (ended) return
      ended = true
      node.port.onmessage = null
      source.disconnect()
      for (const track of stream.getTracks()) track.stop()
      await open.close().catch(() => undefined)
    }
    return {
      async stop() {
        await end()
        return resample(joinSamples(chunks), rate)
      },
      cancel() {
        void end()
      }
    }
  } catch (err) {
    for (const track of stream.getTracks()) track.stop()
    await context?.close().catch(() => undefined)
    throw err
  }
}
