// Every persona has its own session per room. sessions.json in the room folder
// remembers the session to resume (of Claude Code, of Codex or of the app's own
// API chat) and the last log entry the persona has read, so the next turn gets
// only the posts after it. The conversation of an API chat goes with it. A
// session that ended after a web search stays as a record of what was read.

import path from 'node:path'
import { ACCESS_ORDER } from '../../shared/agents'
import type { AccessId, Provider, WorkMode } from '../../shared/types'
import { readTextIfExists, withLock, writeFileAtomic } from './fsutil'
import { removeTranscript } from './transcripts'

export interface SessionRecord {
  /** Session id of Claude Code, thread id of Codex, or the id of an API chat. */
  session: string
  /** Id of the newest log entry the persona has read. */
  lastSeen: string
  updated: string
  /** Whose session it is; records without it are Claude Code's. */
  provider?: Provider
  /** The access the session runs on; records without it run on the subscription. */
  access?: AccessId
  /** The work mode of the session; records without it are sessions of an agent. */
  mode?: WorkMode
  /** For Codex and API chat: fingerprints of the parts of the instructions the session knows. */
  instructions?: Record<string, string>
  /** For Codex: the tools of the app the session started with; it keeps them. */
  tools?: string
  /** Where Claude Code ran: in the Claude sandbox in Linux; records without it ran in Windows. */
  place?: 'sandbox'
  /** The session ended after a turn with a web search: the next turn starts a new one. lastSeen still counts. */
  ended?: true
}

const FILE = 'sessions.json'

function isRecord(value: unknown): value is SessionRecord {
  if (!value || typeof value !== 'object') return false
  const r = value as Record<string, unknown>
  return typeof r.session === 'string' && typeof r.lastSeen === 'string'
}

async function readAll(roomDir: string): Promise<Record<string, SessionRecord>> {
  const text = await readTextIfExists(path.join(roomDir, FILE))
  if (!text) return {}
  try {
    const parsed = JSON.parse(text) as { personas?: unknown }
    const personas = parsed.personas && typeof parsed.personas === 'object' ? (parsed.personas as Record<string, unknown>) : {}
    const result: Record<string, SessionRecord> = {}
    for (const [id, value] of Object.entries(personas)) {
      if (isRecord(value)) {
        const record: SessionRecord = { session: value.session, lastSeen: value.lastSeen, updated: String(value.updated ?? '') }
        if (value.provider === 'openai' || value.provider === 'anthropic') record.provider = value.provider
        if (typeof value.access === 'string' && ACCESS_ORDER.includes(value.access as AccessId)) record.access = value.access as AccessId
        if (value.mode === 'api-chat') record.mode = 'api-chat'
        if (value.instructions && typeof value.instructions === 'object' && !Array.isArray(value.instructions)) {
          const hashes = Object.entries(value.instructions as Record<string, unknown>).filter(([, h]) => typeof h === 'string')
          record.instructions = Object.fromEntries(hashes) as Record<string, string>
        }
        if (typeof value.tools === 'string') record.tools = value.tools
        if (value.place === 'sandbox') record.place = 'sandbox'
        if (value.ended === true) record.ended = true
        result[id] = record
      }
    }
    return result
  } catch {
    console.warn(`${FILE} in ${roomDir} is invalid; the personas start new sessions.`)
    return {}
  }
}

export async function readSession(roomDir: string, personaId: string): Promise<SessionRecord | null> {
  return (await readAll(roomDir))[personaId] ?? null
}

/** Saves the session of a persona; null ends it, and with it the conversation of an API chat. */
export async function saveSession(roomDir: string, personaId: string, record: SessionRecord | null): Promise<void> {
  const file = path.join(roomDir, FILE)
  await withLock(path.resolve(file), async () => {
    const all = await readAll(roomDir)
    if (record) all[personaId] = record
    else delete all[personaId]
    await writeFileAtomic(file, `${JSON.stringify({ version: 1, personas: all }, null, 2)}\n`)
  })
  if (!record) await removeTranscript(roomDir, personaId)
}

/** Ids of the personas that have a session in the room. */
export async function sessionPersonas(roomDir: string): Promise<string[]> {
  return Object.keys(await readAll(roomDir))
}

/** Forgets the sessions of these personas in the room, and their conversations of an API chat; they start new ones. */
export async function removeSessions(roomDir: string, personaIds: string[]): Promise<void> {
  for (const id of personaIds) await removeTranscript(roomDir, id)
  const file = path.join(roomDir, FILE)
  await withLock(path.resolve(file), async () => {
    const all = await readAll(roomDir)
    if (!personaIds.some((id) => id in all)) return
    for (const id of personaIds) delete all[id]
    await writeFileAtomic(file, `${JSON.stringify({ version: 1, personas: all }, null, 2)}\n`)
  })
}
