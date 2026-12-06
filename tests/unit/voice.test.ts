// Voice input: the recording, the download of the speech model and the text.

import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { joinSamples, resample, trimSilence } from '../../src/shared/audio'
import { downloadFile, type FetchFn } from '../../src/main/voice/download'
import { FAKE_VOICE_MODELS, FakeTranscriber, fakeVoiceFetch } from '../../src/main/voice/fake'
import { VOICE_MODELS } from '../../src/main/voice/models'
import { MAX_SAMPLES, Voice } from '../../src/main/voice/service'
import { heardText } from '../../src/main/voice/text'
import { whisperPackage } from '../../src/main/voice/whisper'
import { Store } from '../../src/main/store/store'
import type { VoiceStatus } from '../../src/shared/types'

const RATE = 16_000
const tone = (seconds: number, amplitude = 0.2) =>
  Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => amplitude * Math.sin((2 * Math.PI * 220 * i) / RATE))
const silence = (seconds: number) => new Float32Array(Math.round(seconds * RATE))

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'opergent-voice-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('recordings', () => {
  it('cut off the silence before and after the speech, with a little room', () => {
    const recording = joinSamples([silence(2), tone(1), silence(3)])
    const trimmed = trimSilence(recording)!
    expect(trimmed.length / RATE).toBeGreaterThan(1.4)
    expect(trimmed.length / RATE).toBeLessThan(1.6)
  })

  it('give nothing to Whisper when only silence or a click was recorded', () => {
    expect(trimSilence(silence(5))).toBeNull()
    expect(trimSilence(tone(5, 0.002))).toBeNull()
    expect(trimSilence(joinSamples([silence(1), tone(0.1), silence(1)]))).toBeNull()
  })

  it('come to 16 kHz from the rate of the sound card', () => {
    const at48 = Float32Array.from({ length: 48_000 }, () => 0.5)
    const at16 = resample(at48, 48_000)
    expect(at16.length).toBe(16_000)
    expect(at16.every((sample) => Math.abs(sample - 0.5) < 1e-6)).toBe(true)
    expect(resample(at16, 16_000)).toBe(at16)
  })

  it('reach the window from the audio thread in pieces of a tenth of a second, one after the other', async () => {
    type Recorder = { process(inputs: Float32Array[][]): boolean }
    const posted: Float32Array[] = []
    class AudioWorkletProcessor {
      // Like the real port, it hands the piece over: the piece is empty afterwards.
      port = {
        postMessage: (piece: Float32Array, transfer: ArrayBuffer[]) => {
          if (posted.length >= 100) throw new Error('Too many pieces.')
          posted.push(structuredClone(piece, { transfer }))
        }
      }
    }
    const registered: { Recorder?: new () => Recorder } = {}
    const code = await readFile(path.resolve('src/renderer/src/voice/recorder-worklet.js'), 'utf8')
    new Function('AudioWorkletProcessor', 'registerProcessor', 'sampleRate', code)(
      AudioWorkletProcessor,
      (_name: string, processor: new () => Recorder) => (registered.Recorder = processor),
      RATE
    )
    const recorder = new registered.Recorder!()
    // One second, in the quanta of 128 samples in which the audio thread delivers it
    const second = Float32Array.from({ length: RATE }, (_, i) => (i % 100) / 100)
    for (let at = 0; at < RATE; at += 128) expect(recorder.process([[second.subarray(at, at + 128)]])).toBe(true)
    expect(posted.map((piece) => piece.length)).toEqual(Array(10).fill(RATE / 10))
    expect(joinSamples(posted)).toEqual(second)
    // Without sound from the microphone nothing more is handed over
    expect(recorder.process([[]])).toBe(true)
    expect(recorder.process([])).toBe(true)
    expect(posted).toHaveLength(10)
  })
})

describe('the text of a recording', () => {
  it('leaves out what Whisper takes for silence and the lines it makes up there', () => {
    expect(
      heardText([
        { text: ' Bitte schreib das Protokoll', noSpeechProb: 0.02 },
        { text: ' für morgen.', noSpeechProb: 0.1 },
        { text: ' Untertitel im Auftrag des ZDF für funk, 2017', noSpeechProb: 0.3 },
        { text: ' [Musik]', noSpeechProb: 0.2 },
        { text: ' Thank you.', noSpeechProb: 0.8 }
      ])
    ).toBe('Bitte schreib das Protokoll für morgen.')
    expect(heardText([{ text: ' Untertitel der Amara.org-Community' }])).toBe('')
  })
})

describe('the download of a speech model', () => {
  const content = Buffer.from('speech model '.repeat(50_000))
  const sha1 = createHash('sha1').update(content).digest('hex')
  let server: http.Server
  let base = ''

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/model.bin') {
        res.writeHead(200, { 'content-length': String(content.length) })
        // In pieces, so the download can be cancelled on the way.
        let sent = 0
        const next = () => {
          if (sent >= content.length) return res.end()
          res.write(content.subarray(sent, sent + 65_536))
          sent += 65_536
          setTimeout(next, 5)
        }
        return next()
      }
      res.writeHead(404)
      res.end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  })
  afterAll(() => {
    server.close()
  })

  const nodeFetch: FetchFn = (url, init) => fetch(url, init)

  it('keeps the file only when it is complete and its checksum is right', async () => {
    const target = path.join(dir, 'models', 'model.bin')
    const progress: number[] = []
    await downloadFile({ url: `${base}/model.bin`, target, sha1, fetch: nodeFetch, signal: new AbortController().signal, onProgress: (received, total) => {
      expect(total).toBe(content.length)
      progress.push(received)
    } })
    expect(await readFile(target)).toEqual(content)
    expect(existsSync(`${target}.part`)).toBe(false)
    expect(progress.at(-1)).toBe(content.length)

    const damaged = path.join(dir, 'damaged.bin')
    await expect(
      downloadFile({ url: `${base}/model.bin`, target: damaged, sha1: '0'.repeat(40), fetch: nodeFetch, signal: new AbortController().signal, onProgress: () => undefined })
    ).rejects.toThrow(/checksum/)
    expect(existsSync(damaged)).toBe(false)
    expect(existsSync(`${damaged}.part`)).toBe(false)
  })

  it('stops when cancelled and when the server has no file, and leaves nothing behind', async () => {
    const target = path.join(dir, 'model.bin')
    const abort = new AbortController()
    const download = downloadFile({ url: `${base}/model.bin`, target, sha1, fetch: nodeFetch, signal: abort.signal, onProgress: (received) => {
      if (received > 100_000) abort.abort()
    } })
    await expect(download).rejects.toThrow('The download was cancelled.')
    expect(existsSync(target)).toBe(false)
    expect(existsSync(`${target}.part`)).toBe(false)
    await expect(
      downloadFile({ url: `${base}/missing.bin`, target, sha1, fetch: nodeFetch, signal: new AbortController().signal, onProgress: () => undefined })
    ).rejects.toThrow('The download failed: the server answered 404.')
  })

  it('names the models with the checksums whisper.cpp lists', () => {
    expect(VOICE_MODELS.turbo).toMatchObject({ file: 'ggml-large-v3-turbo.bin', size: '1.6 GB', sha1: '4af2b29d7ec73d781377bfd1758ca957a807e941' })
    expect(VOICE_MODELS.large).toMatchObject({ file: 'ggml-large-v3.bin', size: '3.1 GB', sha1: 'ad82bf6a9043ceed055076d0fd39f5f186ff8062' })
    expect(VOICE_MODELS.turbo.url).toBe('https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin')
    expect(whisperPackage('win32', 'x64')).toBe('@fugood/node-whisper-win32-x64')
  })
})

describe('voice input', () => {
  let changes: VoiceStatus[]
  let voice: Voice
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 300 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 10))
  }

  beforeEach(() => {
    changes = []
    voice = new Voice({
      folder: path.join(dir, 'voice'),
      sources: FAKE_VOICE_MODELS,
      fetch: fakeVoiceFetch,
      transcriber: new FakeTranscriber(),
      onChange: (status) => changes.push(status)
    })
  })

  it('downloads the chosen model once and then writes down what was said', async () => {
    const before = await voice.status()
    expect(before.choice).toBe('turbo')
    expect(before.models.map((m) => [m.id, m.downloaded])).toEqual([
      ['turbo', false],
      ['large', false]
    ])
    await expect(voice.transcribe(tone(1))).rejects.toThrow('The speech model Turbo is not downloaded yet.')

    const started = await voice.startDownload('turbo')
    expect(started.download).toMatchObject({ model: 'turbo' })
    await expect(voice.startDownload('large')).rejects.toThrow('Another speech model is downloading.')
    await until(() => changes.some((c) => c.download === null && c.models[0].downloaded))
    expect(changes.some((c) => (c.download?.received ?? 0) > 0)).toBe(true)
    expect((await voice.status()).models[0].downloaded).toBe(true)

    expect(await voice.transcribe(tone(2))).toEqual({ text: 'Hello from the microphone.', language: 'en' })
    await expect(voice.transcribe(new Float64Array(10))).rejects.toThrow('Invalid recording.')
    await expect(voice.transcribe(new Float32Array(MAX_SAMPLES + 1))).rejects.toThrow('too long')

    // Large is a model of its own; Turbo stays until it is deleted.
    voice.setChoice('large')
    await expect(voice.transcribe(tone(1))).rejects.toThrow('The speech model Large is not downloaded yet.')
    const removed = await voice.remove('turbo')
    expect(removed.models.map((m) => m.downloaded)).toEqual([false, false])
  })

  it('does nothing while it is off, and off ends a download', async () => {
    await voice.startDownload('turbo')
    voice.setChoice('off')
    expect(voice.microphone).toBe(false)
    await until(() => changes.some((c) => c.choice === 'off' && c.download === null))
    const status = await voice.status()
    expect(status.download).toBeNull()
    expect(status.error).toBe('')
    expect(status.models[0].downloaded).toBe(false)
    expect(existsSync(path.join(dir, 'voice', 'ggml-large-v3-turbo.bin.part'))).toBe(false)
    await expect(voice.startDownload('turbo')).rejects.toThrow('Voice input is off.')
    await expect(voice.transcribe(tone(1))).rejects.toThrow('Voice input is off.')
    voice.setChoice('turbo')
    expect(voice.microphone).toBe(true)
  })

  it('reports a damaged download and keeps no file of it', async () => {
    const damaged: FetchFn = async () => new Response('not the model', { headers: { 'content-length': '13' } })
    const broken = new Voice({ folder: path.join(dir, 'voice'), sources: FAKE_VOICE_MODELS, fetch: damaged, transcriber: new FakeTranscriber(), onChange: (s) => changes.push(s) })
    await broken.startDownload('turbo')
    await until(() => changes.some((c) => c.error !== ''))
    const status = await broken.status()
    expect(status.error).toBe('The download is damaged: its checksum is wrong. Please try again.')
    expect(status.models[0].downloaded).toBe(false)
  })
})

describe('the choice in the settings', () => {
  it('is Turbo until you choose, and only Turbo, Large or Off', async () => {
    const store = new Store(path.join(dir, 'base'))
    await store.init()
    expect((await store.getSettings()).voice).toBe('turbo')
    expect((await store.saveSettings({ voice: 'off' })).voice).toBe('off')
    expect((await store.saveSettings({ userName: 'Alex' })).voice).toBe('off')
    await expect(store.saveSettings({ voice: 'medium' })).rejects.toThrow('Invalid choice for voice input.')
    await writeFile(path.join(dir, 'base', 'data', 'settings.json'), '{"voice": 5}')
    expect((await store.getSettings()).voice).toBe('turbo')
  })
})
