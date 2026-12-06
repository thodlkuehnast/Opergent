// The process of voice input. Whisper runs here and not in the app: the speech
// model takes 2 to 4 GB of memory, which the app gets back when this process
// ends, and an error in the native code of whisper.cpp does not end the app.

import { loadWhisper, Whisper } from './whisper'

interface Job {
  id: number
  file: string
  samples: Float32Array
}

let whisper: Whisper | null = null

async function run(job: Job): Promise<void> {
  try {
    whisper ??= new Whisper(loadWhisper())
    const heard = await whisper.transcribe(job.file, job.samples)
    process.parentPort.postMessage({ id: job.id, heard })
  } catch (err) {
    process.parentPort.postMessage({ id: job.id, error: err instanceof Error ? err.message : String(err) })
  }
}

// One recording after the other.
let queue = Promise.resolve()
process.parentPort.on('message', (event) => {
  const job = event.data as Job
  queue = queue.then(() => run(job))
})
