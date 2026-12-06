// The supervisor's own folder, data/supervisor: its settings and your rules in
// settings.md, and a log of its decisions with their tokens, one file per
// month like the rooms, which the General page counts as well. It lies
// outside the folder of the personas, so that it can never be taken for the
// folder of a persona.

import path from 'node:path'
import type { AuthMethod, LogEntry, Provider, SupervisorSettings } from '../../shared/types'
import { DEFAULT_MODEL, defaultEffortFor } from '../../shared/models'
import { DEFAULT_SUPERVISOR, MAX_SUPERVISOR_RULES } from '../../shared/supervisor'
import { asString, parseMarkdown, parseSections, stringifyMarkdown, trimBlankLines } from './frontmatter'
import { readTextIfExists, writeFileAtomic } from './fsutil'
import type { Layout } from './layout'
import { appendEntry, monthLabel, readEntries } from './log'

export const SUPERVISOR_ID = 'supervisor'
export const SUPERVISOR_NAME = 'Supervisor'

const PROVIDERS: Provider[] = ['anthropic', 'openai']
const AUTHS: AuthMethod[] = ['subscription', 'api-key']

export function supervisorDir(layout: Layout): string {
  return path.join(layout.data, 'supervisor')
}

function settingsFile(layout: Layout): string {
  return path.join(supervisorDir(layout), 'settings.md')
}

export function supervisorLogDir(layout: Layout): string {
  return path.join(supervisorDir(layout), 'log')
}

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback
}

/** Checks settings that come from the window or the file. */
export function normalizeSupervisorSettings(raw: unknown): SupervisorSettings {
  if (!raw || typeof raw !== 'object') throw new Error('Invalid settings of the supervisor.')
  const r = raw as Record<string, unknown>
  const provider = pick(r.provider, PROVIDERS, DEFAULT_SUPERVISOR.provider)
  const auth = pick(r.auth, AUTHS, DEFAULT_SUPERVISOR.auth)
  const model = asString(r.model).trim() || (provider === DEFAULT_SUPERVISOR.provider ? DEFAULT_SUPERVISOR.model : DEFAULT_MODEL[provider])
  if (!/^[\w.:/-]{1,80}$/.test(model)) throw new Error('The model ID contains invalid characters.')
  const effort = asString(r.effort).trim() || defaultEffortFor(provider, model)
  if (!/^[a-z]{1,20}$/.test(effort)) throw new Error('Invalid effort level.')
  const rules = trimBlankLines(asString(r.rules))
  if (rules.length > MAX_SUPERVISOR_RULES) throw new Error(`The rules are too long (${MAX_SUPERVISOR_RULES} characters at most).`)
  return { provider, auth, model, effort, rules }
}

/** Its settings; its starting values until you save some. A file without the section Rules keeps the default rules. */
export async function readSupervisorSettings(layout: Layout): Promise<SupervisorSettings> {
  const text = await readTextIfExists(settingsFile(layout))
  if (text === null) return { ...DEFAULT_SUPERVISOR }
  try {
    const { data, body } = parseMarkdown(text)
    const rules = parseSections(body).sections.find((s) => s.title.trim().toLowerCase() === 'rules')?.content
    return normalizeSupervisorSettings({
      provider: data.provider,
      auth: data.auth,
      model: data.model,
      effort: data.effort,
      rules: rules ?? DEFAULT_SUPERVISOR.rules
    })
  } catch (err) {
    console.warn('The settings of the supervisor are invalid; it uses its defaults:', err)
    return { ...DEFAULT_SUPERVISOR }
  }
}

export async function saveSupervisorSettings(layout: Layout, raw: unknown): Promise<SupervisorSettings> {
  const settings = normalizeSupervisorSettings(raw)
  const data = {
    name: SUPERVISOR_NAME,
    provider: settings.provider,
    auth: settings.auth,
    model: settings.model,
    effort: settings.effort
  }
  await writeFileAtomic(settingsFile(layout), stringifyMarkdown(data, `## Rules\n${settings.rules}`))
  return settings
}

/** Writes a decision to the supervisor's log, one file per month like the rooms. */
export async function appendSupervisorDecision(layout: Layout, entry: LogEntry): Promise<void> {
  const month = entry.time.slice(0, 7)
  await appendEntry(path.join(supervisorLogDir(layout), `${month}.md`), `Log · ${SUPERVISOR_NAME} · ${monthLabel(month)}`, entry)
}

/** The newest decisions, newest first. */
export async function readSupervisorDecisions(layout: Layout, limit: number): Promise<LogEntry[]> {
  return (await readEntries(supervisorLogDir(layout), limit)).reverse()
}
