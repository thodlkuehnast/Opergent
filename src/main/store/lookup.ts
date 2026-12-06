// "Look up": an AI finds earlier posts of its room by words and time, also ones
// that are no longer in its session. The whole log stays on disk, so details a
// summary leaves out can still be found.

import type { LogEntry } from '../../shared/types'

/** Posts a search gives at most, and when no number is given. */
export const LOOK_UP_MAX = 50
export const LOOK_UP_DEFAULT = 20

export interface LookUpQuery {
  /** Words that must all be found, folded (lower case, no accents). */
  words: string[]
  /** Times in milliseconds; null for open. */
  from: number | null
  to: number | null
  limit: number
}

export interface LookUpResult {
  /** The newest posts that match, oldest first. */
  entries: LogEntry[]
  /** How many posts match in all. */
  total: number
}

/** Lower case without accents, so "Muller" finds "Müller". */
export function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
}

const WHEN = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/

/**
 * A day or a time as the AIs write it, in local time: "2026-11-30" or
 * "2026-11-30 14:00". As an end it covers the whole day or minute.
 */
export function parseWhen(value: string, end: boolean): number {
  const m = WHEN.exec(value.trim())
  if (!m) throw new Error(`Unknown date “${value}”. Write it like 2026-11-30 or 2026-11-30 14:00.`)
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const hasTime = m[4] !== undefined
  const hasSeconds = m[6] !== undefined
  const [hour, minute, second] = [hasTime ? Number(m[4]) : 0, hasTime ? Number(m[5]) : 0, hasSeconds ? Number(m[6]) : 0]
  // 12:99 would roll over to 13:39 of the same day.
  if (hour > 23 || minute > 59 || second > 59) throw new Error(`Unknown time “${value}”. Write it like 2026-11-30 14:00.`)
  const date = new Date(year, month - 1, day, hour, minute, second)
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    throw new Error(`Unknown date “${value}”.`)
  }
  if (!end) return date.getTime()
  const span = hasSeconds ? 1000 : hasTime ? 60_000 : 24 * 3600_000
  // The last millisecond of the day (also on days with a clock change) or of the minute.
  if (!hasTime) return new Date(year, month - 1, day + 1).getTime() - 1
  return date.getTime() + span - 1
}

/** Checks what an AI asked for and turns it into a query. */
export function parseLookUp(raw: { query?: unknown; from?: unknown; to?: unknown; limit?: unknown }): LookUpQuery {
  const text = typeof raw.query === 'string' ? raw.query : ''
  if (text.length > 500) throw new Error('The search is too long.')
  const words = [...new Set(fold(text).split(/[\s,;]+/).map((w) => w.replace(/^["'„“”]+|["'„“”]+$/g, '')).filter(Boolean))]
  const from = typeof raw.from === 'string' && raw.from.trim() ? parseWhen(raw.from, false) : null
  const to = typeof raw.to === 'string' && raw.to.trim() ? parseWhen(raw.to, true) : null
  if (from !== null && to !== null && from > to) throw new Error('The start comes after the end.')
  if (!words.length && from === null && to === null) throw new Error('Give words to look for, a time, or both.')
  const asked = typeof raw.limit === 'number' && Number.isFinite(raw.limit) ? Math.floor(raw.limit) : LOOK_UP_DEFAULT
  return { words, from, to, limit: Math.max(1, Math.min(LOOK_UP_MAX, asked)) }
}

/** What a search looks through: the text, who wrote it and the keywords. */
function haystack(entry: LogEntry): string {
  return fold([entry.text, entry.authorName, entry.authorTitle ?? '', ...entry.keywords].join('\n'))
}

/** The posts of a room that match: posts and room changes, never tool output, approvals or usage. */
export function lookUpEntries(entries: LogEntry[], query: LookUpQuery): LookUpResult {
  const matches = entries.filter((entry) => {
    if (entry.kind !== 'message' && entry.kind !== 'room') return false
    const time = Date.parse(entry.time)
    if (query.from !== null && !(time >= query.from)) return false
    if (query.to !== null && !(time <= query.to)) return false
    if (!query.words.length) return true
    const text = haystack(entry)
    return query.words.every((word) => text.includes(word))
  })
  return { entries: matches.slice(Math.max(0, matches.length - query.limit)), total: matches.length }
}
