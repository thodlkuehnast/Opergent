// The models the persona form offers. For OpenAI, Codex reports the models it
// offers on this computer; for Anthropic, the Models API lists the models your
// API key reaches. Once the app has such a list, it replaces the one below,
// which holds without a key and without Codex.

import type { Provider } from './types'

export interface ModelInfo {
  id: string
  name: string
  efforts: string[]
  defaultEffort: string
  /** The most output tokens one answer may have, thinking included, as Anthropic names it; not known for the models of Codex. */
  maxOutput?: number
  /** Codex offers it but leaves it out of its own list, or Anthropic retires it soon; the app shows it under “More models”. */
  more?: boolean
}

const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
/** The output limit of the current Claude models when the answer streams, as API chat does. */
const CLAUDE_MAX_OUTPUT = 128_000
const OPENAI_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']

export const MODELS: Record<Provider, ModelInfo[]> = {
  anthropic: [
    { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', efforts: CLAUDE_EFFORTS, defaultEffort: 'medium', maxOutput: CLAUDE_MAX_OUTPUT },
    { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', efforts: CLAUDE_EFFORTS, defaultEffort: 'medium', maxOutput: CLAUDE_MAX_OUTPUT },
    { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', efforts: CLAUDE_EFFORTS, defaultEffort: 'medium', maxOutput: CLAUDE_MAX_OUTPUT },
    { id: 'claude-fable-5-2', name: 'Claude Fable 5.2', efforts: CLAUDE_EFFORTS, defaultEffort: 'high', maxOutput: CLAUDE_MAX_OUTPUT }
  ],
  openai: [
    { id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', efforts: OPENAI_EFFORTS, defaultEffort: 'medium' },
    { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', efforts: OPENAI_EFFORTS, defaultEffort: 'medium' },
    { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', efforts: OPENAI_EFFORTS, defaultEffort: 'medium' },
    { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', efforts: OPENAI_EFFORTS, defaultEffort: 'medium' },
    { id: 'gpt-6-luna', name: 'GPT-6 Luna', efforts: OPENAI_EFFORTS, defaultEffort: 'medium' },
    { id: 'gpt-6-astra', name: 'GPT-6 Astra (older)', efforts: OPENAI_EFFORTS, defaultEffort: 'medium' },
    { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol (older)', efforts: OPENAI_EFFORTS, defaultEffort: 'medium' }
  ]
}

export const DEFAULT_MODEL: Record<Provider, string> = {
  anthropic: 'claude-opus-5-5',
  openai: 'gpt-6.2-sol'
}

const live: Record<Provider, ModelInfo[]> = { anthropic: [], openai: [] }

/** The models Codex or the Models API of Anthropic reported; null or an empty list goes back to the list above. */
export function setLiveModels(provider: Provider, models: ModelInfo[] | null): void {
  live[provider] = models ?? []
}

export function modelsFor(provider: Provider): ModelInfo[] {
  return live[provider].length ? live[provider] : MODELS[provider]
}

export function findModel(provider: Provider, id: string): ModelInfo | undefined {
  return modelsFor(provider).find((m) => m.id === id) ?? MODELS[provider].find((m) => m.id === id)
}

/** Effort levels to offer for a model; none for a model that takes no effort level, the provider's full list for an unknown model ID. */
export function effortsFor(provider: Provider, modelId: string): string[] {
  return findModel(provider, modelId)?.efforts ?? (provider === 'anthropic' ? CLAUDE_EFFORTS : OPENAI_EFFORTS)
}

/** A persona as its turn runs: without an effort level when its model takes none, such as an older Claude model. */
export function withTurnEffort<T extends { provider: Provider; model: string; effort: string }>(persona: T): T {
  return persona.effort && !effortsFor(persona.provider, persona.model).length ? { ...persona, effort: '' } : persona
}

export function defaultEffortFor(provider: Provider, modelId: string): string {
  return findModel(provider, modelId)?.defaultEffort ?? 'medium'
}

export function otherProvider(provider: Provider): Provider {
  return provider === 'anthropic' ? 'openai' : 'anthropic'
}

/** Shades of each provider's color for the circles of the personas: orange for Claude, grey for OpenAI. */
export const PROVIDER_COLORS: Record<Provider, readonly string[]> = {
  anthropic: ['#D97757', '#B45309', '#F97316', '#9A3412', '#FB923C', '#C2410C', '#E8955F', '#EA580C'],
  openai: ['#4B5563', '#9CA3AF', '#6B7280', '#374151', '#A1A1AA', '#52525B', '#71717A', '#3F3F46']
}

/** A shade of the provider for a persona whose color you did not choose: the first one no other persona has. */
export function providerColor(provider: Provider, usedColors: readonly string[]): string {
  const shades = PROVIDER_COLORS[provider]
  const used = new Set(usedColors.map((c) => c.toUpperCase()))
  return shades.find((c) => !used.has(c)) ?? shades[usedColors.length % shades.length]
}
