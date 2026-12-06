// Starts the process of voice input when a recording comes, and ends it after
// a while without recordings, so the memory of the speech model is free again.

import { utilityProcess, type UtilityProcess } from 'electron'
import type { Heard } from './whisper'

export interface Transcriber {
  transcribe(file: string, samples: Float32Array): Promise<Heard>
  /** Ends the work and frees the memory of the model. */
  close(): void
}

/** The process ends after this long without a recording. */
const IDLE_MS = 10 * 60_000

interface Waiting {
  resolve(heard: Heard): void
  reject(err: Error): void
}

export class WorkerTranscriber implements Transcriber {
  private child: UtilityProcess | null = null
  private next = 1
  private readonly waiting = new Map<number, Waiting>()
  private idle: NodeJS.Timeout | null = null

  constructor(
    private readonly script: string,
    private readonly env: () => Record<string, string | undefined>
  ) {}

  transcribe(file: string, samples: Float32Array): Promise<Heard> {
    const child = this.start()
    const id = this.next++
    this.keepAlive()
    return new Promise<Heard>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject })
      child.postMessage({ id, file, samples })
    })
  }

  close(): void {
    if (this.idle) clearTimeout(this.idle)
    this.idle = null
    const child = this.child
    this.child = null
    child?.kill()
    this.fail('Voice input was ended.')
  }

  private start(): UtilityProcess {
    if (this.child) return this.child
    const child = utilityProcess.fork(this.script, [], { serviceName: 'Opergent voice input', env: this.env(), stdio: 'ignore' })
    child.on('message', (message: { id: number; heard?: Heard; error?: string }) => {
      const waiting = this.waiting.get(message.id)
      if (!waiting) return
      this.waiting.delete(message.id)
      this.keepAlive()
      if (message.heard) waiting.resolve(message.heard)
      else waiting.reject(new Error(message.error || 'Voice input failed.'))
    })
    child.on('exit', (code) => {
      if (this.child !== child) return
      this.child = null
      this.fail(`Voice input stopped unexpectedly (code ${code}).`)
    })
    this.child = child
    return child
  }

  private keepAlive(): void {
    if (this.idle) clearTimeout(this.idle)
    this.idle = setTimeout(() => {
      if (this.waiting.size === 0) this.close()
      else this.keepAlive()
    }, IDLE_MS)
  }

  private fail(reason: string): void {
    for (const waiting of this.waiting.values()) waiting.reject(new Error(reason))
    this.waiting.clear()
  }
}
