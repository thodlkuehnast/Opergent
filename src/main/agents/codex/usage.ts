// Tokens and usage limits as Codex reports them, in the form the chat shows.

import type { LimitWindow, PlanLimits, TokenCounts } from '../../../shared/types'

export interface CodexTokenBreakdown {
  totalTokens: number
  /** All input tokens, the cached ones included. */
  inputTokens: number
  cachedInputTokens: number
  cacheWriteInputTokens: number
  /** All output tokens, reasoning included. */
  outputTokens: number
  reasoningOutputTokens: number
}

/** One `thread/tokenUsage/updated`: the totals of the session and of the last request. */
export interface CodexTokenUpdate {
  turnId: string
  total: CodexTokenBreakdown
  last: CodexTokenBreakdown
  contextWindow: number | null
}

const n = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0)

export function breakdown(raw: unknown): CodexTokenBreakdown {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  return {
    totalTokens: n(r.totalTokens),
    inputTokens: n(r.inputTokens),
    cachedInputTokens: n(r.cachedInputTokens),
    cacheWriteInputTokens: n(r.cacheWriteInputTokens),
    outputTokens: n(r.outputTokens),
    reasoningOutputTokens: n(r.reasoningOutputTokens)
  }
}

/**
 * The tokens of one turn. Codex counts for the whole session, also across a
 * resume: the newest total of the turn minus the newest total that came
 * before it (a resumed session first reports its earlier total).
 */
export function turnTokens(updates: CodexTokenUpdate[], turnId: string | null): TokenCounts | null {
  if (!turnId) return null
  const own = updates.filter((u) => u.turnId === turnId)
  const latest = own[own.length - 1]
  if (!latest) return null
  const before = updates.filter((u) => u.turnId !== turnId)
  const base = before[before.length - 1]?.total ?? breakdown(null)
  const diff = (key: keyof CodexTokenBreakdown) => Math.max(0, latest.total[key] - base[key])
  const cache = diff('cachedInputTokens')
  const tokens: TokenCounts = {
    input: Math.max(0, diff('inputTokens') - cache),
    output: diff('outputTokens'),
    cache,
    context: latest.last.inputTokens + latest.last.outputTokens
  }
  if (latest.contextWindow) tokens.contextWindow = latest.contextWindow
  return tokens
}

const FIVE_HOURS = 300
const WEEK = 7 * 24 * 60

function windowOf(raw: unknown): { minutes: number; window: LimitWindow } | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.usedPercent !== 'number' || !Number.isFinite(r.usedPercent)) return null
  const resetsAt = typeof r.resetsAt === 'number' && r.resetsAt > 0 ? new Date(r.resetsAt < 1e12 ? r.resetsAt * 1000 : r.resetsAt).toISOString() : ''
  return {
    minutes: typeof r.windowDurationMins === 'number' ? r.windowDurationMins : 0,
    window: { used: Math.max(0, Math.min(100, r.usedPercent)), resetsAt }
  }
}

/**
 * The limits in a rate limit snapshot of Codex: its windows by their length,
 * five hours and a week. A window that is missing stays as it was.
 */
export function limitsFromSnapshot(raw: unknown): PlanLimits {
  const limits: PlanLimits = {}
  if (!raw || typeof raw !== 'object') return limits
  const snapshot = raw as Record<string, unknown>
  // Other buckets, e.g. for a single model, are not the limits of the plan.
  if (typeof snapshot.limitId === 'string' && snapshot.limitId !== 'codex') return limits
  for (const key of ['primary', 'secondary']) {
    const found = windowOf(snapshot[key])
    if (!found) continue
    if (found.minutes > 0 && found.minutes <= FIVE_HOURS) limits.fiveHour = found.window
    else if (found.minutes >= WEEK) limits.weekly = found.window
  }
  return limits
}

/** A limit that is used up, for the note when Codex stops: the one that resets last. */
export function reachedLimit(limits: PlanLimits | null): { label: string; resetsAt: string } | null {
  if (!limits) return null
  const full = [
    { label: 'weekly limit', window: limits.weekly },
    { label: '5-hour limit', window: limits.fiveHour }
  ].filter((l): l is { label: string; window: LimitWindow } => !!l.window && l.window.used >= 100)
  if (!full.length) return null
  full.sort((a, b) => (b.window.resetsAt || '').localeCompare(a.window.resetsAt || ''))
  return { label: full[0].label, resetsAt: full[0].window.resetsAt }
}

/** The limits for the usage line in the log, e.g. "5-hour limit: 12 % used, resets at 18:00". */
export function limitLines(limits: PlanLimits | null, formatReset: (iso: string) => string): string[] {
  if (!limits) return []
  const lines: string[] = []
  const add = (label: string, window: LimitWindow | undefined) => {
    if (!window) return
    const parts = [`${Math.round(window.used)} % used`]
    if (window.used >= 100) parts.push('reached')
    if (window.resetsAt) parts.push(`resets ${formatReset(window.resetsAt)}`)
    lines.push(`${label}: ${parts.join(', ')}`)
  }
  add('5-hour limit', limits.fiveHour)
  add('weekly limit', limits.weekly)
  return lines
}
