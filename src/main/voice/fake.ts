// Stand-ins for the tests of the app (OPERGENT_FAKE_CLAUDE=1): a small speech
// model that downloads in about a second, and a Whisper that hears one sentence.

import { createHash } from 'node:crypto'
import type { VoiceModel } from '../../shared/types'
import type { FetchFn } from './download'
import { VOICE_MODELS, type ModelSource } from './models'
import type { Transcriber } from './transcriber'
import type { Heard } from './whisper'

const CONTENT = new TextEncoder().encode('stand-in speech model\n'.repeat(4096))
const SHA1 = createHash('sha1').update(CONTENT).digest('hex')

export const FAKE_VOICE_MODELS: Record<VoiceModel, ModelSource> = {
  turbo: { ...VOICE_MODELS.turbo, url: 'https://stand-in.invalid/turbo', sha1: SHA1 },
  large: { ...VOICE_MODELS.large, url: 'https://stand-in.invalid/large', sha1: SHA1 }
}

/** Sends the model in ten parts over about a second. */
export const fakeVoiceFetch: FetchFn = async (_url, { signal }) => {
  const parts = 10
  const size = Math.ceil(CONTENT.length / parts)
  let sent = 0
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (signal.aborted) return controller.error(new Error('aborted'))
      await new Promise((resolve) => setTimeout(resolve, 100))
      if (sent >= CONTENT.length) return controller.close()
      controller.enqueue(CONTENT.slice(sent, sent + size))
      sent += size
    }
  })
  return new Response(body, { headers: { 'content-length': String(CONTENT.length) } })
}

export class FakeTranscriber implements Transcriber {
  async transcribe(_file: string, samples: Float32Array): Promise<Heard> {
    await new Promise((resolve) => setTimeout(resolve, 300))
    const seconds = (samples.length / 16_000).toFixed(1)
    return {
      language: 'en',
      segments: [
        { text: ' Hello from the microphone.', noSpeechProb: 0.01 },
        { text: ` (${seconds} seconds)`, noSpeechProb: 0.9 }
      ]
    }
  }

  close(): void {}
}
