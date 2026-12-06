// Voice input: your choice of speech model, its download, and the text of a
// recording. The recording never leaves this computer and is not saved.

import { promises as fs } from 'node:fs'
import { DEFAULT_VOICE, isVoiceChoice } from '../../shared/defaults'
import type { VoiceChoice, VoiceModel, VoiceStatus, VoiceText } from '../../shared/types'
import { downloadFile, type FetchFn } from './download'
import { isVoiceModel, modelFile, modelStates, type ModelSource } from './models'
import { heardText } from './text'
import type { Transcriber } from './transcriber'

export interface VoiceDeps {
  /** Where the speech models are kept: the folder of the app in AppData. */
  folder: string
  sources: Record<VoiceModel, ModelSource>
  fetch: FetchFn
  transcriber: Transcriber
  onChange(status: VoiceStatus): void
}

/** The longest recording, in samples at 16 kHz: ten minutes. */
export const MAX_SAMPLES = 16_000 * 600

/** How often the window hears how far a download got. */
const PROGRESS_MS = 250

interface Download {
  model: VoiceModel
  received: number
  total: number
  abort: AbortController
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export class Voice {
  private choice: VoiceChoice = DEFAULT_VOICE
  private download: Download | null = null
  private error = ''
  private busy = false
  private lastProgress = 0

  constructor(private readonly deps: VoiceDeps) {}

  /** The microphone is allowed only while voice input is on. */
  get microphone(): boolean {
    return this.choice !== 'off'
  }

  /** Follows the settings. Off ends a download and frees the memory of the model. */
  setChoice(choice: VoiceChoice): void {
    if (!isVoiceChoice(choice) || choice === this.choice) return
    this.choice = choice
    if (choice === 'off') {
      this.download?.abort.abort()
      this.deps.transcriber.close()
    }
    void this.emit()
  }

  async status(): Promise<VoiceStatus> {
    const download = this.download
    return {
      choice: this.choice,
      models: await modelStates(this.deps.folder, this.deps.sources),
      folder: this.deps.folder,
      download: download ? { model: download.model, received: download.received, total: download.total } : null,
      error: this.error
    }
  }

  /** Starts the download of a model; its progress comes as changes. */
  async startDownload(model: unknown): Promise<VoiceStatus> {
    if (!isVoiceModel(model)) throw new Error('Invalid speech model.')
    if (this.choice === 'off') throw new Error('Voice input is off. Turn it on under Settings.')
    if (this.download) {
      if (this.download.model === model) return this.status()
      throw new Error('Another speech model is downloading.')
    }
    const source = this.deps.sources[model]
    const download: Download = { model, received: 0, total: 0, abort: new AbortController() }
    this.download = download
    this.error = ''
    void downloadFile({
      url: source.url,
      target: modelFile(this.deps.folder, source),
      sha1: source.sha1,
      fetch: this.deps.fetch,
      signal: download.abort.signal,
      onProgress: (received, total) => {
        download.received = received
        download.total = total
        const now = Date.now()
        if (now - this.lastProgress >= PROGRESS_MS) {
          this.lastProgress = now
          void this.emit()
        }
      }
    })
      .catch((err) => {
        if (!download.abort.signal.aborted) this.error = message(err)
      })
      .finally(() => {
        if (this.download === download) this.download = null
        void this.emit()
      })
    return this.status()
  }

  async cancelDownload(): Promise<VoiceStatus> {
    this.download?.abort.abort()
    return this.status()
  }

  /** Deletes a model from this computer, also a download of it that did not finish. */
  async remove(model: unknown): Promise<VoiceStatus> {
    if (!isVoiceModel(model)) throw new Error('Invalid speech model.')
    if (this.download?.model === model) this.download.abort.abort()
    // The process of voice input may have the model loaded.
    this.deps.transcriber.close()
    const file = modelFile(this.deps.folder, this.deps.sources[model])
    // Windows may hold the file a moment longer while the process ends.
    await fs.rm(file, { force: true, maxRetries: 5, retryDelay: 200 })
    await fs.rm(`${file}.part`, { force: true, maxRetries: 5, retryDelay: 200 })
    void this.emit()
    return this.status()
  }

  /** The text of a recording: mono, 16 kHz. */
  async transcribe(samples: unknown): Promise<VoiceText> {
    if (!(samples instanceof Float32Array) || samples.length === 0) throw new Error('Invalid recording.')
    if (samples.length > MAX_SAMPLES) throw new Error('The recording is too long.')
    const choice = this.choice
    if (choice === 'off') throw new Error('Voice input is off. Turn it on under Settings.')
    const source = this.deps.sources[choice]
    const file = modelFile(this.deps.folder, source)
    const downloaded = await fs.stat(file).then(
      (stat) => stat.isFile(),
      () => false
    )
    if (!downloaded) throw new Error(`The speech model ${source.label} is not downloaded yet.`)
    if (this.busy) throw new Error('Voice input is still busy with the last recording.')
    this.busy = true
    try {
      const heard = await this.deps.transcriber.transcribe(file, samples)
      return { text: heardText(heard.segments), language: heard.language }
    } finally {
      this.busy = false
    }
  }

  close(): void {
    this.download?.abort.abort()
    this.deps.transcriber.close()
  }

  private async emit(): Promise<void> {
    try {
      this.deps.onChange(await this.status())
    } catch (err) {
      console.warn('Could not tell the window about voice input:', err)
    }
  }
}
