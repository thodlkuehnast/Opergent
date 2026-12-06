// whisper.cpp through its Node package for this computer. Used in the process
// of voice input (worker.ts) and in the tests.

import { createRequire } from 'node:module'
import path from 'node:path'
import { NO_SPEECH, type HeardSegment } from './text'

interface NativeResult {
  language?: string
  segments: { text: string; noSpeechProb?: number }[]
}

interface NativeContext {
  transcribeData(samples: Float32Array, options: Record<string, unknown>): { stop(): Promise<void>; promise: Promise<NativeResult> }
  release(): Promise<void>
}

export interface NativeWhisper {
  WhisperContext: new (options: { filePath: string; useGpu?: boolean }) => NativeContext
}

/** What Whisper heard in a recording. */
export interface Heard {
  language: string
  segments: HeardSegment[]
}

/** The package of whisper.cpp for this computer, e.g. @fugood/node-whisper-win32-x64. */
export function whisperPackage(platform: string = process.platform, arch: string = process.arch): string {
  return `@fugood/node-whisper-${platform}-${arch}`
}

export function loadWhisper(): NativeWhisper {
  const require = createRequire(typeof __filename === 'string' ? __filename : path.join(process.cwd(), 'index.js'))
  try {
    return require(whisperPackage()) as NativeWhisper
  } catch (err) {
    const reason = err instanceof Error ? err.message.split('\n')[0] : String(err)
    throw new Error(`Voice input does not work on this computer: whisper.cpp did not load (${reason}).`)
  }
}

/** One speech model at a time stays loaded, so the next recording is quick. */
export class Whisper {
  private loaded: { file: string; context: NativeContext } | null = null

  constructor(private readonly native: NativeWhisper) {}

  async transcribe(file: string, samples: Float32Array): Promise<Heard> {
    if (this.loaded?.file !== file) {
      await this.release()
      let context: NativeContext
      try {
        context = new this.native.WhisperContext({ filePath: file, useGpu: false })
      } catch {
        throw new Error('The speech model could not be loaded. Delete it under Settings, Voice input, and download it again.')
      }
      this.loaded = { file, context }
    }
    const { promise } = this.loaded.context.transcribeData(samples, {
      // German, English or another language: Whisper hears which one it is.
      language: 'auto',
      temperature: 0,
      suppressNst: true,
      noSpeechThold: NO_SPEECH
    })
    const result = await promise
    return {
      language: result.language ?? '',
      segments: result.segments.map((segment) => ({ text: segment.text, noSpeechProb: segment.noSpeechProb }))
    }
  }

  async release(): Promise<void> {
    const loaded = this.loaded
    this.loaded = null
    await loaded?.context.release()
  }
}
