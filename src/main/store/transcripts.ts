// In the work mode API chat the app itself holds the conversation of a
// persona with the model, as Claude Code and Codex do for their sessions.
// Every room folder keeps it in api-chat/<persona>.json, next to the log: the
// system prompt the session started with and the messages since, in the form
// of the provider's API. It is written together with the session record and
// removed with it.

import { promises as fs } from 'node:fs'
import path from 'node:path'
import { isValidId } from '../../shared/ids'
import type { Provider } from '../../shared/types'
import { readTextIfExists, withLock, writeFileAtomic } from './fsutil'

const DIR = 'api-chat'

export interface Transcript {
  /** The session the conversation belongs to: its id in sessions.json. */
  session: string
  provider: Provider
  /** The model the session runs on; another model starts a new session. */
  model: string
  /** The system prompt the session started with; what changed since comes with the messages. */
  system: string
  /** The messages so far, in the form of the provider's API. */
  items: unknown[]
}

function transcriptFile(roomDir: string, personaId: string): string {
  if (!isValidId(personaId)) throw new Error(`Invalid persona id: ${personaId}`)
  return path.join(roomDir, DIR, `${personaId}.json`)
}

function isTranscript(value: unknown): value is Transcript {
  if (!value || typeof value !== 'object') return false
  const t = value as Record<string, unknown>
  return (
    typeof t.session === 'string' &&
    (t.provider === 'anthropic' || t.provider === 'openai') &&
    typeof t.model === 'string' &&
    typeof t.system === 'string' &&
    Array.isArray(t.items)
  )
}

/** The conversation of the persona in the room; null when there is none or it cannot be read. */
export async function readTranscript(roomDir: string, personaId: string): Promise<Transcript | null> {
  const text = await readTextIfExists(transcriptFile(roomDir, personaId))
  if (!text) return null
  try {
    const value: unknown = JSON.parse(text)
    return isTranscript(value) ? value : null
  } catch {
    console.warn(`The API chat of ${personaId} in ${roomDir} is invalid; it starts a new session.`)
    return null
  }
}

export async function saveTranscript(roomDir: string, personaId: string, transcript: Transcript): Promise<void> {
  const file = transcriptFile(roomDir, personaId)
  await withLock(path.resolve(file), () => writeFileAtomic(file, `${JSON.stringify({ version: 1, ...transcript })}\n`))
}

export async function removeTranscript(roomDir: string, personaId: string): Promise<void> {
  const file = transcriptFile(roomDir, personaId)
  await withLock(path.resolve(file), () => fs.rm(file, { force: true }))
}
