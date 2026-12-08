// The log: one markdown file per room and month, one section per
// entry. Each section starts with a hidden marker line that carries the
// metadata as JSON, followed by a line for human readers that starts with
// "##>" and the text.

import { promises as fs } from 'node:fs'
import path from 'node:path'
import { nameWithTitle } from '../../shared/labels'
import { ACCESS_ORDER } from '../../shared/agents'
import type {
  AccessId,
  ArchivistOutcome,
  ArchivistProposal,
  LimitWindow,
  LogEntry,
  LogEntryKind,
  LogTail,
  MemoryAction,
  MemoryTarget,
  PlanLimits,
  TokenCounts
} from '../../shared/types'
import { normalizeNewlines } from './frontmatter'
import { readTextIfExists, withLock, writeFileAtomic } from './fsutil'

export const ENTRY_MARKER = '<!-- opergent:entry '
/**
 * The start of the line under the marker that people read: when, who, and of
 * an AI its model and effort. “##>” is no Markdown heading, so a viewer shows
 * it as it is. Entries of earlier versions start with “### ” there.
 */
export const ENTRY_HEADING = '##> '
const OLD_HEADING = '### '

/**
 * The folder in the work folder of a topic in which earlier versions of the
 * app wrote a copy of its chat. The app writes none any more; an old one stays
 * locked until you remove it (see chatcopy.ts and Store.chatCopies).
 */
export const CHAT_COPY = 'Log'
/**
 * A file in an old copy of the chat that keeps ripgrep, the search of Claude
 * Code, out of it: `*` leaves out everything there. Of the files ripgrep
 * reads, this one comes first, so no such file elsewhere opens the copy again.
 */
export const CHAT_COPY_IGNORE = '.rgignore'
const MARKER_LINE = /^<!-- opergent:entry (\{.*\}) -->$/
/** A text line that would look like a marker or the start of an entry gets one leading backslash. */
const NEEDS_ESCAPE = /^\\*(<!-- opergent:|##>)/
const ESCAPED = /^\\+(<!-- opergent:|##>)/
const MONTH_FILE = /^\d{4}-\d{2}\.md$/

const KINDS: LogEntryKind[] = ['message', 'room', 'tool', 'approval', 'usage', 'memory', 'system']

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December'
]

/** "2026-12" -> "December 2026" */
export function monthLabel(key: string): string {
  const [year, month] = key.split('-').map(Number)
  return `${MONTHS[(month || 1) - 1]} ${year}`
}

/** "2026-12-01T11:26:19.123+01:00" -> "2026-12-01 11:26:19" (kept in the time zone it was written in) */
export function headingTime(iso: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})/.exec(iso)
  return m ? `${m[1]} ${m[2]}` : iso
}

export function newEntryId(d: Date = new Date()): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0')
  const time = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${p(d.getMilliseconds(), 3)}`
  return `e-${time}-${Math.random().toString(36).slice(2, 6)}`
}

/** "##> 2026-12-01 11:26:19 · Mira, Architect · Claude Opus 5.5 · effort high" */
function entryHeading(entry: Pick<LogEntry, 'time' | 'authorName' | 'authorTitle' | 'model' | 'effort'>): string {
  const parts = [headingTime(entry.time), nameWithTitle(entry.authorName, entry.authorTitle)]
  if (entry.model) parts.push(entry.model)
  if (entry.effort) parts.push(`effort ${entry.effort}`)
  return `${ENTRY_HEADING}${parts.join(' · ')}`
}

export function formatEntry(entry: LogEntry): string {
  const meta: Record<string, unknown> = {
    id: entry.id,
    kind: entry.kind,
    time: entry.time,
    room: entry.room,
    author: entry.author,
    name: entry.authorName
  }
  if (entry.authorTitle) meta.title = entry.authorTitle
  if (entry.model) meta.model = entry.model
  if (entry.effort) meta.effort = entry.effort
  if (entry.tokens) meta.tokens = entry.tokens
  if (entry.limits) meta.limits = entry.limits
  if (entry.access) meta.access = entry.access
  if (entry.cost !== undefined) meta.cost = entry.cost
  if (entry.persona) meta.persona = entry.persona
  if (entry.memory) meta.memory = entry.memory
  if (entry.fromRoom) meta.fromRoom = entry.fromRoom
  if (entry.turn) meta.turn = entry.turn
  if (entry.proposal) meta.proposal = entry.proposal
  if (entry.outcome) meta.outcome = entry.outcome
  meta.keywords = entry.keywords
  const body = normalizeNewlines(entry.text)
    .split('\n')
    .map((line) => (NEEDS_ESCAPE.test(line) ? `\\${line}` : line))
    .join('\n')
    .replace(/\s+$/, '')
  // JSON.stringify escapes "<" nowhere, so a "-->" inside a value would end the
  // comment early. Escape it.
  const json = JSON.stringify(meta).replace(/-->/g, '--\\u003e')
  return `${ENTRY_MARKER}${json} -->\n${entryHeading(entry)}\n\n${body}\n\n`
}

function toEntry(meta: Record<string, unknown>, text: string): LogEntry | null {
  const str = (v: unknown) => (typeof v === 'string' ? v : '')
  const id = str(meta.id)
  if (!id) return null
  const kind = KINDS.includes(meta.kind as LogEntryKind) ? (meta.kind as LogEntryKind) : 'system'
  const entry: LogEntry = {
    id,
    kind,
    time: str(meta.time),
    room: str(meta.room),
    author: str(meta.author),
    authorName: str(meta.name),
    keywords: Array.isArray(meta.keywords) ? meta.keywords.filter((k): k is string => typeof k === 'string') : [],
    text
  }
  if (str(meta.title)) entry.authorTitle = str(meta.title)
  if (str(meta.model)) entry.model = str(meta.model)
  if (str(meta.effort)) entry.effort = str(meta.effort)
  const tokens = toTokens(meta.tokens)
  if (tokens) entry.tokens = tokens
  const limits = toLimits(meta.limits)
  if (limits) entry.limits = limits
  if (ACCESS_ORDER.includes(meta.access as AccessId)) entry.access = meta.access as AccessId
  if (typeof meta.cost === 'number' && Number.isFinite(meta.cost) && meta.cost >= 0) entry.cost = meta.cost
  if (str(meta.persona)) entry.persona = str(meta.persona)
  const memory = toMemory(meta.memory)
  if (memory) entry.memory = memory
  if (str(meta.fromRoom)) entry.fromRoom = str(meta.fromRoom)
  if (str(meta.turn)) entry.turn = str(meta.turn)
  const proposal = toProposal(meta.proposal)
  if (proposal) entry.proposal = proposal
  const outcome = toOutcome(meta.outcome)
  if (outcome) entry.outcome = outcome
  return entry
}

function toProposal(value: unknown): ArchivistProposal | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  const text = (x: unknown) => (typeof x === 'string' ? x : null)
  const number = count(v.number)
  const [key, file, label, reason, before, after] = [v.key, v.file, v.label, v.reason, v.before, v.after].map(text)
  if (!number || !key || file === null || label === null || reason === null || before === null || after === null) return null
  return { number, key, file, label, reason, before, after }
}

const OUTCOMES: ArchivistOutcome['result'][] = ['applied', 'discarded', 'outdated']

function toOutcome(value: unknown): ArchivistOutcome | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  const proposal = count(v.proposal)
  if (!proposal || !OUTCOMES.includes(v.result as ArchivistOutcome['result'])) return null
  return { proposal, result: v.result as ArchivistOutcome['result'] }
}

const MEMORY_ACTIONS: MemoryAction['action'][] = ['note', 'decision', 'condense', 'change']
const TARGETS: NonNullable<MemoryAction['target']>[] = ['personal', 'topic', 'room', 'decisions']

function toMemory(value: unknown): MemoryAction | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  if (!MEMORY_ACTIONS.includes(v.action as MemoryAction['action'])) return null
  const memory: MemoryAction = { action: v.action as MemoryAction['action'] }
  if (TARGETS.includes(v.target as MemoryTarget)) memory.target = v.target as MemoryAction['target']
  if (typeof v.owner === 'string' && v.owner) memory.owner = v.owner
  if (v.change === 'replace' || v.change === 'remove') memory.change = v.change
  return memory
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : null
}

function toTokens(value: unknown): TokenCounts | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  const input = count(v.input)
  const output = count(v.output)
  const cache = count(v.cache)
  if (input === null || output === null || cache === null) return null
  const tokens: TokenCounts = { input, output, cache, context: count(v.context) ?? 0 }
  const written = count(v.cacheWrite)
  if (written) tokens.cacheWrite = written
  const hour = count(v.cacheWriteHour)
  if (written && hour) tokens.cacheWriteHour = Math.min(hour, written)
  const window = count(v.contextWindow)
  if (window) tokens.contextWindow = window
  return tokens
}

function toWindow(value: unknown): LimitWindow | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  if (typeof v.used !== 'number' || !Number.isFinite(v.used)) return null
  return { used: Math.max(0, Math.min(100, v.used)), resetsAt: typeof v.resetsAt === 'string' ? v.resetsAt : '' }
}

function toLimits(value: unknown): PlanLimits | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  const limits: PlanLimits = {}
  const weekly = toWindow(v.weekly)
  const fiveHour = toWindow(v.fiveHour)
  if (weekly) limits.weekly = weekly
  if (fiveHour) limits.fiveHour = fiveHour
  return weekly || fiveHour ? limits : null
}

export function parseLog(content: string): LogEntry[] {
  const lines = normalizeNewlines(content).split('\n')
  const entries: LogEntry[] = []
  let meta: Record<string, unknown> | null = null
  let body: string[] = []
  let headingSkipped = false

  const flush = () => {
    if (!meta) return
    while (body.length && body[0].trim() === '') body.shift()
    while (body.length && body[body.length - 1].trim() === '') body.pop()
    const text = body.map((line) => (ESCAPED.test(line) ? line.slice(1) : line)).join('\n')
    const entry = toEntry(meta, text)
    if (entry) entries.push(entry)
  }

  for (const line of lines) {
    const marker = MARKER_LINE.exec(line)
    if (marker) {
      flush()
      try {
        const parsed: unknown = JSON.parse(marker[1])
        meta = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null
      } catch {
        meta = null
      }
      body = []
      headingSkipped = false
      continue
    }
    if (!meta) continue
    if (!headingSkipped) {
      if (line.trim() === '') continue
      headingSkipped = true
      if (line.startsWith(ENTRY_HEADING) || line.startsWith(OLD_HEADING)) continue
    }
    body.push(line)
  }
  flush()
  return entries
}

/** Appends an entry; creates the month file with a heading when it is new. */
export async function appendEntry(file: string, title: string, entry: LogEntry): Promise<void> {
  await withLock(path.resolve(file), async () => {
    await fs.mkdir(path.dirname(file), { recursive: true })
    let prefix = ''
    try {
      await fs.access(file)
    } catch {
      prefix = `# ${title}\n\n`
    }
    await fs.appendFile(file, prefix + formatEntry(entry), 'utf8')
  })
}

/** The month file an entry id belongs to, e.g. "2026-12.md"; null for an id of another form. */
function monthFileOf(id: string): string | null {
  const m = /^e-(\d{4})(\d{2})\d{2}-/.exec(id)
  return m ? `${m[1]}-${m[2]}.md` : null
}

/**
 * Changes the metadata of entries in one month file: `edit` gets the metadata
 * of each entry and returns true when it changed it. Only those marker lines
 * are written anew; the rest of the file stays as it is. Returns how many
 * entries changed.
 */
async function editMarkers(file: string, edit: (meta: Record<string, unknown>) => boolean): Promise<number> {
  return withLock(path.resolve(file), async () => {
    const text = await readTextIfExists(file)
    if (text === null) return 0
    const eol = text.includes('\r\n') ? '\r\n' : '\n'
    let count = 0
    const lines = text.split(/\r?\n/).map((line) => {
      const marker = MARKER_LINE.exec(line)
      if (!marker) return line
      let meta: Record<string, unknown>
      try {
        meta = JSON.parse(marker[1]) as Record<string, unknown>
      } catch {
        return line
      }
      if (!edit(meta)) return line
      count++
      return `${ENTRY_MARKER}${JSON.stringify(meta).replace(/-->/g, '--\\u003e')} -->`
    })
    if (count) await writeFileAtomic(file, lines.join(eol))
    return count
  })
}

/**
 * Gives entries their keywords, for “look up”: the marker lines of the
 * entries get the new keywords, the rest of the file stays as it is.
 * Returns how many entries changed.
 */
export async function setKeywords(dir: string, keywords: Map<string, string[]>): Promise<number> {
  const byFile = new Map<string, string[]>()
  for (const id of keywords.keys()) {
    const name = monthFileOf(id)
    if (name) byFile.set(name, [...(byFile.get(name) ?? []), id])
  }
  let changed = 0
  for (const name of byFile.keys()) {
    changed += await editMarkers(path.join(dir, name), (meta) => {
      const words = typeof meta.id === 'string' ? keywords.get(meta.id) : undefined
      if (!words) return false
      meta.keywords = words
      return true
    })
  }
  return changed
}

/**
 * Counts the tokens of entries under another access, to correct what an older
 * version of the app wrote. Returns how many entries changed.
 */
export async function replaceAccess(dir: string, from: AccessId, to: AccessId): Promise<number> {
  let names: string[]
  try {
    names = (await fs.readdir(dir)).filter((name) => MONTH_FILE.test(name))
  } catch {
    return 0
  }
  let changed = 0
  for (const name of names) {
    changed += await editMarkers(path.join(dir, name), (meta) => {
      if (meta.access !== from) return false
      meta.access = to
      return true
    })
  }
  return changed
}

/** Finds an entry by its id; the id tells the month file it is in. */
export async function findEntry(dir: string, id: string): Promise<LogEntry | null> {
  const m = /^e-(\d{4})(\d{2})\d{2}-/.exec(id)
  if (m) {
    const text = await readTextIfExists(path.join(dir, `${m[1]}-${m[2]}.md`))
    const found = text === null ? undefined : parseLog(text).find((e) => e.id === id)
    if (found) return found
  }
  return (await readEntries(dir, Number.POSITIVE_INFINITY)).find((e) => e.id === id) ?? null
}

/** How much of the end of a month the live view below the files reads. */
export const LOG_TAIL_BYTES = 64 * 1024

/** The end of the newest month file of a room folder, from the start of a line; null when there is none. */
export async function readTail(dir: string, max = LOG_TAIL_BYTES): Promise<LogTail | null> {
  let name: string | undefined
  try {
    name = (await fs.readdir(dir)).filter((n) => MONTH_FILE.test(n)).sort().pop()
  } catch {
    return null
  }
  if (!name) return null
  const handle = await fs.open(path.join(dir, name), 'r')
  try {
    const stat = await handle.stat()
    const start = Math.max(0, stat.size - max)
    const buffer = Buffer.alloc(stat.size - start)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, start)
    let text = buffer.subarray(0, bytesRead).toString('utf8')
    // A cut may split a line or a character: the text starts at the next line.
    if (start > 0) {
      const lineEnd = text.indexOf('\n')
      text = lineEnd >= 0 ? text.slice(lineEnd + 1) : ''
    }
    return { month: name.slice(0, 7), text: normalizeNewlines(text), cut: start > 0, modified: stat.mtime.toISOString() }
  } finally {
    await handle.close()
  }
}

/**
 * The entries up to the one the round of a turn began with: what came after,
 * such as the answers of the others to the same post, comes with the next turn.
 * Without that entry, all of them.
 */
export function entriesUntil(entries: LogEntry[], until: string | null | undefined): LogEntry[] {
  const end = until ? entries.findIndex((e) => e.id === until) : -1
  return end >= 0 ? entries.slice(0, end + 1) : entries
}

/** Whether the log of a room folder holds a note of the persona in the memory of the room. */
export async function hasRoomNote(dir: string, personaId: string): Promise<boolean> {
  let files: string[]
  try {
    files = (await fs.readdir(dir)).filter((name) => MONTH_FILE.test(name)).sort().reverse()
  } catch {
    return false
  }
  for (const name of files) {
    const text = await readTextIfExists(path.join(dir, name))
    // Most months hold no note in the memory of the room; those are not read entry by entry.
    if (text === null || !text.includes('"target":"room"')) continue
    const notes = parseLog(text).filter((e) => e.kind === 'memory' && e.memory?.action === 'note' && e.memory.target === 'room')
    if (notes.some((e) => e.author === personaId)) return true
  }
  return false
}

/** Reads the newest entries of a room folder, oldest first. */
export async function readEntries(dir: string, limit = 200): Promise<LogEntry[]> {
  let files: string[]
  try {
    files = (await fs.readdir(dir)).filter((name) => MONTH_FILE.test(name)).sort().reverse()
  } catch {
    return []
  }
  const collected: LogEntry[][] = []
  let count = 0
  for (const name of files) {
    const text = await readTextIfExists(path.join(dir, name))
    if (text === null) continue
    const entries = parseLog(text)
    collected.unshift(entries)
    count += entries.length
    if (count >= limit) break
  }
  const all = collected.flat()
  return all.slice(Math.max(0, all.length - limit))
}
