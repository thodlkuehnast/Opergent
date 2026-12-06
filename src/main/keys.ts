// The API keys you give the app, one for Anthropic and one for OpenAI. They
// are kept in the Windows Credential Manager, on other systems in their key
// store, and never in a file of the app. The app reads a key only for a turn
// on that key and for the check under Settings, and shows it nowhere.

import type { ApiKeyCheck, ApiKeyStatus, Provider } from '../shared/types'
import { windowsCredentials, type Credentials } from './wincred'

/** Where the keys are kept. */
export interface KeyVault {
  read(provider: Provider): Promise<string | null>
  write(provider: Provider, key: string): Promise<void>
  remove(provider: Provider): Promise<void>
}

/** The name of a key in the key store: in the Windows Credential Manager “Opergent: Anthropic API key”. */
const KEY_NAMES: Record<Provider, string> = {
  anthropic: 'Anthropic API key',
  openai: 'OpenAI API key'
}

const SERVICE = 'Opergent'

/** What the status says when the store holds a key's name but an empty key. */
export const EMPTY_KEY = 'The Windows Credential Manager keeps the name of the key but not the key itself.'

type Keyring = typeof import('@napi-rs/keyring')

/** The key store of the system: the Windows Credential Manager, the macOS keychain or the Secret Service. */
export function systemVault(): KeyVault {
  return process.platform === 'win32' ? windowsVault() : keyringVault()
}

/** The Windows Credential Manager, called directly; it lists the keys as “Opergent: Anthropic API key” and “Opergent: OpenAI API key”. */
export function windowsVault(load: () => Promise<Credentials> = windowsCredentials): KeyVault {
  let loaded: Promise<Credentials> | null = null
  const credentials = () => (loaded ??= load())
  const target = (provider: Provider) => `${SERVICE}: ${KEY_NAMES[provider]}`
  return {
    read: async (provider) => (await credentials()).read(target(provider)),
    write: async (provider, key) => (await credentials()).write(target(provider), KEY_NAMES[provider], key),
    remove: async (provider) => {
      const store = await credentials()
      store.remove(target(provider))
    }
  }
}

/** The macOS keychain or the Secret Service, through @napi-rs/keyring. */
function keyringVault(): KeyVault {
  let loaded: Promise<Keyring> | null = null
  const entry = async (provider: Provider) => {
    loaded ??= import('@napi-rs/keyring')
    const { AsyncEntry } = await loaded
    return new AsyncEntry(SERVICE, KEY_NAMES[provider])
  }
  return {
    read: async (provider) => (await entry(provider)).getPassword(),
    write: async (provider, key) => (await entry(provider)).setPassword(key),
    remove: async (provider) => {
      await (await entry(provider)).deleteCredential()
    }
  }
}

/** A store in memory, for the tests. */
export function memoryVault(initial: Partial<Record<Provider, string>> = {}): KeyVault {
  const keys = new Map<Provider, string>(Object.entries(initial) as [Provider, string][])
  return {
    read: async (provider) => keys.get(provider) ?? null,
    write: async (provider, key) => {
      keys.set(provider, key)
    },
    remove: async (provider) => {
      keys.delete(provider)
    }
  }
}

/** Asks the provider whether it takes the key; the answer says what the key reaches. */
export type KeyChecker = (provider: Provider, key: string) => Promise<{ ok: boolean; message: string }>

/** The form a key of each provider has: Anthropic keys start with sk-ant-, OpenAI keys with sk-. */
export function keyProblem(provider: Provider, key: string): string | null {
  if (!key) return 'Paste the key first.'
  if (/\s/.test(key)) return 'The key contains spaces or line breaks.'
  if (key.length < 20 || key.length > 400) return 'This does not look like an API key.'
  if (provider === 'anthropic' && !key.startsWith('sk-ant-')) return 'An Anthropic API key starts with sk-ant-.'
  if (provider === 'openai' && (!key.startsWith('sk-') || key.startsWith('sk-ant-'))) return 'An OpenAI API key starts with sk-.'
  return null
}

const ANTHROPIC_MODELS = 'https://api.anthropic.com/v1/models?limit=100'
const OPENAI_MODELS = 'https://api.openai.com/v1/models'

/** The check with the provider: its list of models, which every valid key may read and which costs nothing. */
export function httpKeyChecker(fetcher: typeof fetch): KeyChecker {
  return async (provider, key) => {
    const headers: Record<string, string> =
      provider === 'anthropic' ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' } : { authorization: `Bearer ${key}` }
    let response: Response
    try {
      response = await fetcher(provider === 'anthropic' ? ANTHROPIC_MODELS : OPENAI_MODELS, { headers, signal: AbortSignal.timeout(20_000) })
    } catch (err) {
      return { ok: false, message: `No answer from ${provider === 'anthropic' ? 'Anthropic' : 'OpenAI'}: ${err instanceof Error ? err.message : String(err)}` }
    }
    if (response.ok) {
      const body = (await response.json().catch(() => null)) as { data?: unknown[] } | null
      const count = Array.isArray(body?.data) ? body.data.length : 0
      return { ok: true, message: count ? `The key works and reaches ${count} models.` : 'The key works.' }
    }
    if (response.status === 401 || response.status === 403) return { ok: false, message: 'The key was refused. Check that you copied all of it and that it is still active.' }
    return { ok: false, message: `The check failed (HTTP ${response.status}). Try again later.` }
  }
}

/**
 * The keys as the app uses them: read from the store once and then kept in
 * memory while the app runs, with the last check of each.
 */
export class ApiKeys {
  private readonly cache = new Map<Provider, string | null>()
  private readonly checks = new Map<Provider, ApiKeyCheck>()
  /** Why the app cannot use the key in the store: an empty key, or a read that failed and that the next read tries again. */
  private readonly problems = new Map<Provider, string>()

  constructor(
    private readonly vault: KeyVault,
    private readonly checker: KeyChecker
  ) {}

  /** The key of a provider; null when none is saved or the store cannot be read, and then the status says why. */
  async get(provider: Provider): Promise<string | null> {
    if (this.cache.has(provider)) return this.cache.get(provider) ?? null
    try {
      const read = await this.vault.read(provider)
      const key = read || null
      this.cache.set(provider, key)
      if (read === '') this.problems.set(provider, EMPTY_KEY)
      else this.problems.delete(provider)
      return key
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      this.problems.set(provider, `The app cannot read the key from the Windows Credential Manager: ${reason}`)
      console.warn(`Could not read the ${KEY_NAMES[provider]} from the key store:`, reason)
      return null
    }
  }

  async status(): Promise<ApiKeyStatus[]> {
    const providers: Provider[] = ['anthropic', 'openai']
    return Promise.all(
      providers.map(async (provider) => {
        const saved = (await this.get(provider)) !== null
        return { provider, saved, check: this.checks.get(provider) ?? null, problem: this.problems.get(provider) ?? null }
      })
    )
  }

  /** Saves a key after the provider took it; a key the provider refuses is not saved. */
  async save(provider: Provider, raw: string): Promise<ApiKeyCheck> {
    const key = raw.trim()
    const problem = keyProblem(provider, key)
    if (problem) throw new Error(problem)
    const check = await this.runCheck(provider, key)
    if (!check.ok) return check
    await this.vault.write(provider, key)
    // A key counts as saved only when the store gives it back.
    let kept: string | null
    try {
      kept = await this.vault.read(provider)
    } catch (err) {
      return this.refuse(provider, `The Windows Credential Manager took the key but cannot give it back: ${err instanceof Error ? err.message : String(err)}`)
    }
    if (kept === '') return this.refuse(provider, EMPTY_KEY)
    if (kept === null) return this.refuse(provider, 'The Windows Credential Manager did not keep the key.')
    if (kept !== key) return this.refuse(provider, 'The Windows Credential Manager gave back a different key.')
    this.cache.set(provider, key)
    this.problems.delete(provider)
    return check
  }

  /** A save the store did not keep: the check says why, and the key counts as not saved. */
  private refuse(provider: Provider, message: string): ApiKeyCheck {
    const check: ApiKeyCheck = { ok: false, message, time: new Date().toISOString() }
    this.checks.set(provider, check)
    this.cache.delete(provider)
    return check
  }

  /** Checks the saved key again. */
  async check(provider: Provider): Promise<ApiKeyCheck> {
    const key = await this.get(provider)
    if (!key) throw new Error(`No ${KEY_NAMES[provider]} is saved.`)
    return this.runCheck(provider, key)
  }

  async remove(provider: Provider): Promise<void> {
    await this.vault.remove(provider)
    this.cache.set(provider, null)
    this.checks.delete(provider)
    this.problems.delete(provider)
  }

  private async runCheck(provider: Provider, key: string): Promise<ApiKeyCheck> {
    const answer = await this.checker(provider, key)
    const check: ApiKeyCheck = { ok: answer.ok, message: answer.message, time: new Date().toISOString() }
    this.checks.set(provider, check)
    return check
  }
}

/** A stand-in for the providers in the tests: keys that end in “-bad” are refused. */
export const fakeKeyChecker: KeyChecker = async (_provider, key) =>
  key.endsWith('-bad') ? { ok: false, message: 'The key was refused. Check that you copied all of it and that it is still active.' } : { ok: true, message: 'The key works and reaches 4 models.' }
