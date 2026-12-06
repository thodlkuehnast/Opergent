// The models Codex offers on this computer, as the persona form shows them.

import type { ModelInfo } from '../../../shared/models'

/**
 * The effort levels the app offers. Codex also knows “ultra”, which hands
 * parts of the work to sub-agents of its own; the app turns those off.
 */
const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

/** Codex writes some names as “GPT-6.2-Sol” and some as “GPT-6.1 Terra”; the app uses the second form. */
export function modelLabel(name: string): string {
  return name.replace(/^(GPT-[\d.]+)-(?=\p{L})/u, '$1 ')
}

/**
 * The entries of Codex's model list without duplicates: first the models
 * Codex shows in its own list, then the ones it leaves out there. A model for
 * which Codex recommends a newer one is called “(older)”.
 */
export function codexModels(entries: unknown[]): ModelInfo[] {
  const seen = new Set<string>()
  const shown: ModelInfo[] = []
  const more: ModelInfo[] = []
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue
    const raw = entry as Record<string, unknown>
    const id = typeof raw.model === 'string' && raw.model ? raw.model : typeof raw.id === 'string' ? raw.id : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    const offered = Array.isArray(raw.supportedReasoningEfforts)
      ? raw.supportedReasoningEfforts.map((option) => (option as { reasoningEffort?: unknown } | null)?.reasoningEffort)
      : []
    const known = EFFORTS.filter((level) => offered.includes(level))
    const efforts = known.length ? known : ['medium']
    const wanted = typeof raw.defaultReasoningEffort === 'string' ? raw.defaultReasoningEffort : ''
    const defaultEffort = efforts.includes(wanted) ? wanted : efforts.includes('medium') ? 'medium' : efforts[0]
    let name = typeof raw.displayName === 'string' && raw.displayName.trim() ? modelLabel(raw.displayName.trim()) : id
    const upgrade = typeof raw.upgrade === 'string' ? raw.upgrade : ''
    if (upgrade && upgrade !== id && !/\(older\)$/i.test(name)) name = `${name} (older)`
    if (raw.hidden === true) more.push({ id, name, efforts, defaultEffort, more: true })
    else shown.push({ id, name, efforts, defaultEffort })
  }
  return [...shown, ...more]
}
