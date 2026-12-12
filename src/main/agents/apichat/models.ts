// The Anthropic models your API key reaches, live from the Models API of
// Anthropic: with their names, the effort levels each takes and the most
// output tokens one answer may have. Asking costs nothing. Without a key, or
// when Anthropic does not answer, the app keeps its own list.

import { MODELS, type ModelInfo } from '../../../shared/models'

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']

/** How long a list holds before the app asks again: half an hour, as with Codex. */
const MODELS_TTL_MS = 30 * 60_000

/**
 * The entries of the Models API as the persona form shows them: the active
 * models in the order of the API, newest first, then the deprecated ones,
 * which Anthropic retires soon, under “More models”.
 */
export function anthropicModels(entries: unknown[]): ModelInfo[] {
  const seen = new Set<string>()
  const shown: ModelInfo[] = []
  const more: ModelInfo[] = []
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue
    const raw = entry as Record<string, unknown>
    const id = typeof raw.id === 'string' ? raw.id : ''
    if (!id || seen.has(id) || raw.lifecycle === 'retired') continue
    seen.add(id)
    const known = MODELS.anthropic.find((m) => m.id === id)
    const efforts = effortsOf(raw.capabilities) ?? known?.efforts ?? EFFORTS
    const wanted = known?.defaultEffort ?? 'medium'
    // A model without effort levels keeps “medium” in the file of the persona; its turns run without one.
    const defaultEffort = efforts.includes(wanted) ? wanted : efforts.includes('medium') ? 'medium' : (efforts[0] ?? 'medium')
    const name = typeof raw.display_name === 'string' && raw.display_name.trim() ? raw.display_name.trim() : id
    const maxOutput = outputLimitOf(raw.max_tokens) ?? known?.maxOutput
    const limit = maxOutput ? { maxOutput } : {}
    if (raw.lifecycle === 'deprecated') more.push({ id, name: `${name} (deprecated)`, efforts, defaultEffort, ...limit, more: true })
    else shown.push({ id, name, efforts, defaultEffort, ...limit })
  }
  return [...shown, ...more]
}

/** The most output tokens of a model, as the Models API names it in max_tokens; null when it does not say. */
function outputLimitOf(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null
}

/** The effort levels a model takes: none when it takes no effort, null when the API does not say. */
function effortsOf(capabilities: unknown): string[] | null {
  if (!capabilities || typeof capabilities !== 'object') return null
  const effort = (capabilities as Record<string, unknown>).effort
  if (!effort || typeof effort !== 'object') return null
  const levels = effort as Record<string, unknown>
  if (levels.supported !== true) return []
  return EFFORTS.filter((level) => (levels[level] as { supported?: unknown } | null | undefined)?.supported === true)
}

export interface LiveAnthropicModelsDeps {
  /** The saved Anthropic API key; null without one. */
  key(): Promise<string | null>
  /** The entries of the Models API for the key, every page. */
  load(key: string): Promise<unknown[]>
  /** The list each time it changes; null goes back to the app's own list. */
  onModels(models: ModelInfo[] | null): void
}

/** The list for the saved key: asked once, again after half an hour, and anew after the key changed. */
export class LiveAnthropicModels {
  private list: { at: number; models: ModelInfo[] } | null = null
  private loading: Promise<ModelInfo[] | null> | null = null
  /** Counts the changes of the key, so that an answer for the old key is dropped. */
  private generation = 0

  constructor(private readonly deps: LiveAnthropicModelsDeps) {}

  /** The models of the saved key; null without a key or when Anthropic did not answer the first time. */
  models(): Promise<ModelInfo[] | null> {
    if (this.list && Date.now() - this.list.at < MODELS_TTL_MS) return Promise.resolve(this.list.models)
    if (!this.loading) {
      const loading = this.load()
      this.loading = loading
      void loading.finally(() => {
        if (this.loading === loading) this.loading = null
      })
    }
    return this.loading
  }

  /** A key was saved or removed: the list of the old key no longer holds. */
  reset(): void {
    this.generation++
    this.list = null
    this.loading = null
    this.deps.onModels(null)
  }

  /**
   * The list of the saved key anew, also within the half hour, for the check
   * for new models; null without a key. Throws when Anthropic does not answer
   * or lists no model.
   */
  async fresh(): Promise<ModelInfo[] | null> {
    const generation = this.generation
    const key = await this.deps.key()
    if (!key) return null
    const models = anthropicModels(await this.deps.load(key))
    // The key changed while the app asked: the answer belongs to the old key.
    if (generation !== this.generation) throw new Error(KEY_CHANGED)
    if (!models.length) throw new Error('Anthropic listed no models.')
    this.list = { at: Date.now(), models }
    this.deps.onModels(models)
    return models
  }

  private async load(): Promise<ModelInfo[] | null> {
    try {
      return await this.fresh()
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err)
      if (text === KEY_CHANGED) return null
      console.warn('Could not load the list of Anthropic models:', text)
      return this.list?.models ?? null
    }
  }
}

const KEY_CHANGED = 'The API key changed while the app asked Anthropic.'
