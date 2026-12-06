// Downloads a speech model into a .part file next to its place and keeps it
// only when the whole file came and its checksum is right.

import { createHash } from 'node:crypto'
import { createWriteStream, promises as fs } from 'node:fs'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'

/** The fetch of Electron in the app (it follows the proxy of Windows), the one of Node in tests. */
export type FetchFn = (url: string, init: { signal: AbortSignal }) => Promise<Response>

export interface DownloadOptions {
  url: string
  target: string
  sha1: string
  fetch: FetchFn
  signal: AbortSignal
  onProgress(received: number, total: number): void
}

/** Room left on the disk after the download, for the rest of Windows. */
const SPARE_BYTES = 500 * 1024 * 1024

export async function downloadFile(options: DownloadOptions): Promise<void> {
  const { target, signal } = options
  await fs.mkdir(path.dirname(target), { recursive: true })
  const response = await options.fetch(options.url, { signal })
  if (!response.ok || !response.body) throw new Error(`The download failed: the server answered ${response.status}.`)
  const total = Number(response.headers.get('content-length')) || 0
  if (total > 0) await checkSpace(path.dirname(target), total)

  const part = `${target}.part`
  const hash = createHash('sha1')
  let received = 0
  const count = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      hash.update(chunk)
      received += chunk.length
      options.onProgress(received, total)
      done(null, chunk)
    }
  })
  try {
    const body = Readable.fromWeb(response.body as unknown as WebReadableStream<Uint8Array>)
    await pipeline(body, count, createWriteStream(part), { signal })
    if (total > 0 && received !== total) throw new Error('The download broke off. Please try again.')
    if (hash.digest('hex') !== options.sha1) throw new Error('The download is damaged: its checksum is wrong. Please try again.')
    await fs.rename(part, target)
  } catch (err) {
    await fs.rm(part, { force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined)
    if (signal.aborted) throw new Error('The download was cancelled.')
    throw err
  }
}

async function checkSpace(folder: string, bytes: number): Promise<void> {
  let free: number
  try {
    const stats = await fs.statfs(folder)
    free = stats.bavail * stats.bsize
  } catch {
    return
  }
  if (free < bytes + SPARE_BYTES) {
    const gb = (n: number) => `${(n / 1e9).toFixed(1)} GB`
    throw new Error(`Not enough space on the disk: the model needs ${gb(bytes)}, and ${gb(free)} are free.`)
  }
}
