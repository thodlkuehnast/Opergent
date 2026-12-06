// What an AI got for each turn, for “What did Mira see?” in the chat. Every
// room folder keeps it in context/: one line per turn in a file per month,
// and the parts of the instructions once per text and persona, as they
// rarely change from turn to turn. It stays in the data folder like the log.

import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { isValidId } from '../../shared/ids'
import type { InstructionsMode, Provider, TokenCounts, TurnReason } from '../../shared/types'
import { readTextIfExists, withLock, writeFileAtomic } from './fsutil'

const DIR = 'context'
const PARTS = 'parts'

/** A part of the instructions, such as “Your memory”, as it was sent. */
export interface ContextPart {
  title: string
  text: string
}

/** One turn as it is kept: the texts of the instructions are in parts/<persona>/<hash>.md. */
export interface ContextRecord {
  /** The turn; posts and notes of the app with its tokens name it. */
  turn: string
  /** The post of the turn, or the note with its tokens. */
  entry: string | null
  persona: string
  personaName: string
  provider: Provider
  /** Model id and effort of the turn. */
  model: string
  effort: string
  /** When the turn started, local time. */
  time: string
  reason: TurnReason
  /** Session of Claude Code or thread of Codex after the turn. */
  session: string | null
  /** Whether the turn went on in an earlier session. */
  resumed: boolean
  mode: InstructionsMode
  parts: { title: string; hash: string }[]
  /** For Codex: the note with the changed parts of the instructions, sent with the message. */
  update: string | null
  /** The message of the turn: the new posts. */
  prompt: string
  /** Tools of Claude Code or Codex the persona had, and the tools of the app. */
  tools: string[]
  appTools: string[]
  tokens: TokenCounts | null
}

function hashOf(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 24)
}

function partFile(roomDir: string, personaId: string, hash: string): string {
  return path.join(roomDir, DIR, PARTS, personaId, `${hash}.md`)
}

function monthFile(roomDir: string, time: string): string {
  return path.join(roomDir, DIR, `${time.slice(0, 7)}.jsonl`)
}

/** Keeps what the AI got for a turn. */
export async function saveContext(roomDir: string, record: Omit<ContextRecord, 'parts'>, parts: ContextPart[]): Promise<void> {
  const stored: ContextRecord = { ...record, parts: [] }
  for (const part of parts) {
    const hash = hashOf(part.text)
    const file = partFile(roomDir, record.persona, hash)
    if ((await readTextIfExists(file)) === null) await writeFileAtomic(file, part.text)
    stored.parts.push({ title: part.title, hash })
  }
  const file = monthFile(roomDir, record.time)
  await withLock(path.resolve(file), async () => {
    await fs.mkdir(path.dirname(file), { recursive: true })
    await fs.appendFile(file, `${JSON.stringify(stored)}\n`, 'utf8')
  })
}

function isRecord(value: unknown): value is ContextRecord {
  if (!value || typeof value !== 'object') return false
  const r = value as Record<string, unknown>
  return typeof r.turn === 'string' && typeof r.persona === 'string' && typeof r.time === 'string' && typeof r.prompt === 'string' && Array.isArray(r.parts)
}

/** Every kept turn of the room, oldest first. */
export async function readContextRecords(roomDir: string): Promise<ContextRecord[]> {
  let names: string[]
  try {
    names = (await fs.readdir(path.join(roomDir, DIR))).filter((n) => /^\d{4}-\d{2}\.jsonl$/.test(n)).sort()
  } catch {
    return []
  }
  const records: ContextRecord[] = []
  for (const name of names) {
    const text = (await readTextIfExists(path.join(roomDir, DIR, name))) ?? ''
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      try {
        const value: unknown = JSON.parse(line)
        if (isRecord(value)) records.push(value)
      } catch {
        // A line cut short, e.g. by a crash: skip it.
      }
    }
  }
  return records.sort((a, b) => a.time.localeCompare(b.time))
}

/** The texts of the parts of a kept turn; a missing text shows as such. */
export async function partTexts(roomDir: string, record: ContextRecord): Promise<ContextPart[]> {
  const parts: ContextPart[] = []
  if (!isValidId(record.persona)) return parts
  for (const part of record.parts) {
    if (!/^[0-9a-f]+$/.test(part.hash)) continue
    const text = await readTextIfExists(partFile(roomDir, record.persona, part.hash))
    parts.push({ title: part.title, text: text ?? '(This part is no longer kept.)' })
  }
  return parts
}

/** Forgets what a persona got in the room, e.g. when it is deleted for good. */
export async function removePersonaContext(roomDir: string, personaId: string): Promise<void> {
  const dir = path.join(roomDir, DIR)
  let names: string[]
  try {
    names = (await fs.readdir(dir)).filter((n) => n.endsWith('.jsonl'))
  } catch {
    return
  }
  for (const name of names) {
    const file = path.join(dir, name)
    await withLock(path.resolve(file), async () => {
      const text = (await readTextIfExists(file)) ?? ''
      const lines = text.split('\n').filter((line) => {
        if (!line.trim()) return false
        try {
          return (JSON.parse(line) as { persona?: unknown }).persona !== personaId
        } catch {
          return true
        }
      })
      if (lines.length === 0) await fs.rm(file, { force: true })
      else await writeFileAtomic(file, `${lines.join('\n')}\n`)
    })
  }
  await fs.rm(path.join(dir, PARTS, personaId), { recursive: true, force: true })
}
