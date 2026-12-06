// whisper.cpp from its Node package with a real speech model. It runs only on
// request, with a model and a recording (16-bit PCM, mono, 16 kHz):
//   OPERGENT_WHISPER_MODEL=…/ggml-large-v3-turbo.bin OPERGENT_WHISPER_WAV=…/speech.wav \
//   OPERGENT_WHISPER_EXPECT="ask not what your country" npx vitest run tests/unit/whisper-real.test.ts

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { heardText } from '../../src/main/voice/text'
import { loadWhisper, Whisper } from '../../src/main/voice/whisper'

const model = process.env.OPERGENT_WHISPER_MODEL
const wav = process.env.OPERGENT_WHISPER_WAV

/** The samples of a WAV file with 16-bit PCM, from -1 to 1. */
function readWav(file: string): Float32Array {
  const data = readFileSync(file)
  const at = data.indexOf('data', 12, 'ascii')
  const start = at + 8
  const count = Math.floor((data.length - start) / 2)
  return Float32Array.from({ length: count }, (_, i) => data.readInt16LE(start + i * 2) / 32768)
}

describe.skipIf(!model || !wav)('Whisper with a real model', () => {
  it('loads whisper.cpp and writes down a recording', { timeout: 300_000 }, async () => {
    const whisper = new Whisper(loadWhisper())
    try {
      const heard = await whisper.transcribe(model!, readWav(wav!))
      expect(Array.isArray(heard.segments)).toBe(true)
      expect(typeof heard.language).toBe('string')
      const text = heardText(heard.segments)
      console.log(`Whisper heard (${heard.language}): ${text}`)
      const expected = process.env.OPERGENT_WHISPER_EXPECT
      if (expected) expect(text.toLowerCase()).toContain(expected.toLowerCase())
    } finally {
      await whisper.release()
    }
  })
})
