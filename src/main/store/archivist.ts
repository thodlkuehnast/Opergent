// The archivist's own folder, data/personas/archivist: its settings in
// persona.md like a persona, what it has done so far in state.json, a log
// of its runs with their tokens, which the General page counts as well, and
// your chat with it, one file per month like the rooms.

import path from 'node:path'
import type { ArchivistSettings, ArchivistUnit, AuthMethod, LogEntry, Provider } from '../../shared/types'
import { DEFAULT_MODEL, defaultEffortFor } from '../../shared/models'
import { asBoolean, asString, parseMarkdown, parseSections, stringifyMarkdown, trimBlankLines } from './frontmatter'
import { readTextIfExists, withLock, writeFileAtomic } from './fsutil'
import type { Layout } from './layout'
import { appendEntry, monthLabel, readEntries } from './log'

export const ARCHIVIST_ID = 'archivist'
export const ARCHIVIST_NAME = 'Archivist'

const PROVIDERS: Provider[] = ['anthropic', 'openai']
const AUTHS: AuthMethod[] = ['subscription', 'api-key']
const UNITS: ArchivistUnit[] = ['minutes', 'hours', 'days']
const MAX_RULES = 4000

/** Claude Sonnet 5.5 at medium effort with the subscription, once a day and when a memory is full. */
export const DEFAULT_ARCHIVIST: ArchivistSettings = {
  provider: 'anthropic',
  auth: 'subscription',
  model: 'claude-sonnet-5-5',
  effort: 'medium',
  every: 1,
  unit: 'days',
  whenFull: true,
  rules: ''
}

/** What the archivist has done: when it last ran by time or button, how far it gave keywords, and the memories as it left them. */
export interface ArchivistState {
  /** When the archivist began, for its first run by time. */
  since: string
  lastRun: string | null
  /** Per room ("<topic id>/<room id>"): the last post that got keywords. */
  keywords: Record<string, string>
  /** Per memory: a fingerprint of its text when the archivist last went through it. */
  seen: Record<string, string>
}

export function archivistDir(layout: Layout): string {
  return path.join(layout.personas, ARCHIVIST_ID)
}

function settingsFile(layout: Layout): string {
  return path.join(archivistDir(layout), 'persona.md')
}

function stateFile(layout: Layout): string {
  return path.join(archivistDir(layout), 'state.json')
}

export function archivistLogDir(layout: Layout): string {
  return path.join(archivistDir(layout), 'log')
}

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback
}

/** Checks settings that come from the window or the file. */
export function normalizeArchivistSettings(raw: unknown): ArchivistSettings {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid settings of the archivist.')
  const r = raw as Record<string, unknown>
  const provider = pick(r.provider, PROVIDERS, DEFAULT_ARCHIVIST.provider)
  const auth = pick(r.auth, AUTHS, DEFAULT_ARCHIVIST.auth)
  const model = asString(r.model).trim() || (provider === DEFAULT_ARCHIVIST.provider ? DEFAULT_ARCHIVIST.model : DEFAULT_MODEL[provider])
  if (!/^[\w.:/-]{1,80}$/.test(model)) throw new Error('The model ID contains invalid characters.')
  const effort = asString(r.effort).trim() || defaultEffortFor(provider, model)
  if (!/^[a-z]{1,20}$/.test(effort)) throw new Error('Invalid effort level.')
  const every = typeof r.every === 'number' ? r.every : Number(asString(r.every, String(DEFAULT_ARCHIVIST.every)))
  if (!Number.isInteger(every) || every < 0 || every > 1000) throw new Error('“Every” must be a whole number from 0 to 1000.')
  const unit = pick(r.unit, UNITS, DEFAULT_ARCHIVIST.unit)
  if (every > 0 && unit === 'minutes' && every < 10) throw new Error('The archivist runs at most every 10 minutes.')
  const rules = trimBlankLines(asString(r.rules))
  if (rules.length > MAX_RULES) throw new Error(`The rules are too long (${MAX_RULES} characters at most).`)
  return { provider, auth, model, effort, every, unit, whenFull: r.whenFull !== false, rules }
}

export async function readArchivistSettings(layout: Layout): Promise<ArchivistSettings> {
  const text = await readTextIfExists(settingsFile(layout))
  if (text === null) return { ...DEFAULT_ARCHIVIST }
  try {
    const { data, body } = parseMarkdown(text)
    const rules = parseSections(body).sections.find((s) => s.title.trim().toLowerCase() === 'rules')?.content ?? ''
    return normalizeArchivistSettings({
      provider: data.provider,
      auth: data.auth,
      model: data.model,
      effort: data.effort,
      every: data.every,
      unit: data.unit,
      whenFull: asBoolean(data.when_full, true),
      rules
    })
  } catch (err) {
    console.warn('The settings of the archivist are invalid; it uses its defaults:', err)
    return { ...DEFAULT_ARCHIVIST }
  }
}

export async function saveArchivistSettings(layout: Layout, raw: unknown): Promise<ArchivistSettings> {
  const settings = normalizeArchivistSettings(raw)
  const data = {
    id: ARCHIVIST_ID,
    name: ARCHIVIST_NAME,
    provider: settings.provider,
    auth: settings.auth,
    model: settings.model,
    effort: settings.effort,
    every: settings.every,
    unit: settings.unit,
    when_full: settings.whenFull
  }
  await writeFileAtomic(settingsFile(layout), stringifyMarkdown(data, `## Rules\n${settings.rules}`))
  return settings
}

export async function readArchivistState(layout: Layout, now: Date): Promise<ArchivistState> {
  const fresh: ArchivistState = { since: now.toISOString(), lastRun: null, keywords: {}, seen: {} }
  const text = await readTextIfExists(stateFile(layout))
  if (text === null) return fresh
  try {
    const raw = JSON.parse(text) as Record<string, unknown>
    const strings = (value: unknown): Record<string, string> => {
      const result: Record<string, string> = {}
      if (value && typeof value === 'object') {
        for (const [key, v] of Object.entries(value)) if (typeof v === 'string') result[key] = v
      }
      return result
    }
    const time = (value: unknown) => (typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null)
    return {
      since: time(raw.since) ?? fresh.since,
      lastRun: time(raw.lastRun),
      keywords: strings(raw.keywords),
      seen: strings(raw.seen)
    }
  } catch {
    return fresh
  }
}

export async function saveArchivistState(layout: Layout, state: ArchivistState): Promise<void> {
  const file = stateFile(layout)
  await withLock(path.resolve(file), () => writeFileAtomic(file, `${JSON.stringify(state, null, 2)}\n`))
}

/** Writes a run to the archivist's log, one file per month like the rooms. */
export async function appendArchivistRun(layout: Layout, entry: LogEntry): Promise<void> {
  const month = entry.time.slice(0, 7)
  await appendEntry(path.join(archivistLogDir(layout), `${month}.md`), `Log · ${ARCHIVIST_NAME} · ${monthLabel(month)}`, entry)
}

/** The newest runs, newest first. */
export async function readArchivistRuns(layout: Layout, limit: number): Promise<LogEntry[]> {
  return (await readEntries(archivistLogDir(layout), limit)).reverse()
}

/** Your chat with the archivist. Each chat has an id of its own in the room field of its entries. */
export function archivistChatDir(layout: Layout): string {
  return path.join(archivistDir(layout), 'chat')
}

/** How many entries of the chat files are read at most, for the chat that goes on. */
const CHAT_ENTRIES = 2000

export async function appendArchivistChat(layout: Layout, entry: LogEntry): Promise<void> {
  const month = entry.time.slice(0, 7)
  await appendEntry(path.join(archivistChatDir(layout), `${month}.md`), `Chat · ${ARCHIVIST_NAME} · ${monthLabel(month)}`, entry)
}

/** The chat that goes on: the newest entries with the id of the newest one, oldest first. */
export async function readArchivistChat(layout: Layout): Promise<LogEntry[]> {
  const entries = await readEntries(archivistChatDir(layout), CHAT_ENTRIES)
  const current = entries.at(-1)?.room
  return current === undefined ? [] : entries.filter((e) => e.room === current)
}

const RECAP_FILE = 'RECAP.md'

/** The archivist's recap of the earlier posts of a room, which a new session reads before the latest posts. */
export interface Recap {
  /** The last post it covers. */
  until: string | null
  /** How many posts it covers. */
  posts: number
  updated: string | null
  text: string
}

export async function readRecap(roomDir: string): Promise<Recap | null> {
  const raw = await readTextIfExists(path.join(roomDir, RECAP_FILE))
  if (raw === null) return null
  try {
    const { data, body } = parseMarkdown(raw)
    const posts = Number(data.posts)
    return {
      until: typeof data.until === 'string' && data.until ? data.until : null,
      posts: Number.isInteger(posts) && posts > 0 ? posts : 0,
      updated: typeof data.updated === 'string' ? data.updated : null,
      text: trimBlankLines(body)
    }
  } catch {
    return null
  }
}

export async function saveRecap(roomDir: string, recap: Recap): Promise<void> {
  const data = { until: recap.until ?? '', posts: recap.posts, updated: recap.updated ?? '' }
  await writeFileAtomic(path.join(roomDir, RECAP_FILE), stringifyMarkdown(data, recap.text))
}

/** How long “every” is, in milliseconds; null when the archivist does not run by time. */
export function intervalMs(settings: Pick<ArchivistSettings, 'every' | 'unit'>): number | null {
  if (settings.every <= 0) return null
  const unit = settings.unit === 'minutes' ? 60_000 : settings.unit === 'hours' ? 3_600_000 : 86_400_000
  return settings.every * unit
}
