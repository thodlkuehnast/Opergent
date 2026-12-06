// How names, token counts and usage limits read in the app.

import type { LimitWindow, PlanLimits, ProviderLimits, TokenCounts } from './types'

/** “Mira, Admin”, or only the name when there is no title. */
export function nameWithTitle(name: string, title?: string): string {
  const t = title?.trim()
  return t ? `${name}, ${t}` : name
}

/** “Mira”, “Mira and Kim”, “Mira, Kim and Lena” */
export function listNames(names: string[]): string {
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

/** All tokens of a turn: new input, output and cache reads. */
export function totalTokens(t: TokenCounts): number {
  return t.input + t.output + t.cache
}

/** 950 · 1,234 · 12.3k · 456k · 1.23M */
export function compactCount(n: number): string {
  const value = Math.max(0, Math.round(n))
  if (value < 10_000) return value.toLocaleString('en-US')
  if (value < 99_950) return `${(value / 1000).toFixed(1)}k`
  if (value < 999_500) return `${Math.round(value / 1000)}k`
  return `${(value / 1_000_000).toFixed(2)}M`
}

/** A size as Explorer shows it, in steps of 1024: 1 byte · 1,023 bytes · 1.50 KB · 12.4 MB · 124 MB · 1.21 GB */
export function fileSize(bytes: number): string {
  const value = Math.max(0, Math.round(bytes))
  if (value < 1024) return value === 1 ? '1 byte' : `${value.toLocaleString('en-US')} bytes`
  const units = ['KB', 'MB', 'GB', 'TB']
  let n = value / 1024
  let unit = 0
  // 999.5 KB and more reads as 0.98 MB, never as 1000 KB.
  while (n >= 999.5 && unit < units.length - 1) {
    n /= 1024
    unit++
  }
  return `${n.toFixed(n < 9.995 ? 2 : n < 99.95 ? 1 : 0)} ${units[unit]}`
}

/** What is left of a usage window, in whole percent. */
export function percentLeft(window: LimitWindow): number {
  return Math.max(0, Math.min(100, Math.round(100 - window.used)))
}

/** Usage limits of both plans, the newer ones over the older: a window only the older know stays. */
export function mergeLimits(older: ProviderLimits, newer: ProviderLimits): ProviderLimits {
  const merged: ProviderLimits = {}
  for (const provider of ['anthropic', 'openai'] as const) {
    const value: PlanLimits = { ...older[provider], ...newer[provider] }
    if (value.weekly || value.fiveHour) merged[provider] = value
  }
  return merged
}
