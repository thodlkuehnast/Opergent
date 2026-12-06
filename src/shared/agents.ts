// Which access each persona uses. Agents work through Claude Code or Codex,
// with your subscription or with your API key; API chat always runs on your
// API key, directly with the API of the provider.

import type { AccessId, AuthMethod, Persona, Provider } from './types'

export const ACCESS_ORDER: AccessId[] = ['claude-subscription', 'anthropic-api', 'chatgpt-subscription', 'openai-api']

export const ACCESS_LABELS: Record<AccessId, string> = {
  'claude-subscription': 'Claude subscription',
  'anthropic-api': 'Anthropic API key',
  'chatgpt-subscription': 'ChatGPT subscription',
  'openai-api': 'OpenAI API key'
}

/** How the app reaches the AI on this access. */
export const ACCESS_ROUTES: Record<AccessId, string> = {
  'claude-subscription': 'through Claude Code on this computer',
  'anthropic-api': 'with your API key, billed per use',
  'chatgpt-subscription': 'through Codex on this computer',
  'openai-api': 'with your API key, billed per use'
}

/** The access a persona is set up for. API chat always needs an API key. */
export function personaAccess(persona: Pick<Persona, 'provider' | 'auth' | 'mode'>): AccessId {
  return accessOf(persona.provider, persona.auth === 'api-key' || persona.mode === 'api-chat')
}

/** The access the archivist is set up for. */
export function archivistAccess(settings: { provider: Provider; auth: AuthMethod }): AccessId {
  return accessOf(settings.provider, settings.auth === 'api-key')
}

/** The provider whose tokens an access counts. */
export function accessProvider(access: AccessId): Provider {
  return access === 'chatgpt-subscription' || access === 'openai-api' ? 'openai' : 'anthropic'
}

/** The access of a subscription or an API key of a provider. */
export function accessOf(provider: Provider, apiKey: boolean): AccessId {
  if (provider === 'openai') return apiKey ? 'openai-api' : 'chatgpt-subscription'
  return apiKey ? 'anthropic-api' : 'claude-subscription'
}

/** Accesses through an API key: billed per use. */
export function isApiAccess(access: AccessId): boolean {
  return access === 'anthropic-api' || access === 'openai-api'
}
