import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { withApiKey } from '../../src/main/agents/claude'
import { API_PROVIDER, CODEX_KEY_VARIABLE, codexArgs, withCodexApiKey, type CodexSetup } from '../../src/main/agents/codex/config'
import { createFakeCodex, fakeCodexState, type FakeCodexState } from '../../src/main/agents/codex/fake'
import { AgentEngine } from '../../src/main/agents/engine'
import { createFakeQuery } from '../../src/main/agents/fake'
import { ApiKeys, EMPTY_KEY, fakeKeyChecker, httpKeyChecker, keyProblem, memoryVault, type KeyVault } from '../../src/main/keys'
import { defaultPersonaInput } from '../../src/main/store/personas'
import { readSession, saveSession } from '../../src/main/store/sessions'
import { Store } from '../../src/main/store/store'
import { costOf, formatCost, priceOf } from '../../src/shared/prices'
import type { LogEntry, PersonaInput, Provider } from '../../src/shared/types'

const ANTHROPIC_KEY = `sk-ant-api03-${'a'.repeat(40)}`
const OPENAI_KEY = `sk-proj-${'b'.repeat(40)}`

describe('prices', () => {
  it('estimates a turn on Claude with cache writes and reads', () => {
    // Opus 5.5: $4 in, $20 out, $0.20 cache read, $5 cache write per million tokens.
    const tokens = { input: 800, cacheWrite: 200, output: 50, cache: 3000, context: 3850 }
    expect(costOf('anthropic', 'claude-opus-5-5', tokens)).toBeCloseTo((600 * 4 + 200 * 5 + 3000 * 0.2 + 50 * 20) / 1e6, 12)
  })

  it('takes twice the input for what is written to the cache for an hour', () => {
    // Opus 5.5: $8 per million tokens kept for an hour, $5 for five minutes.
    const tokens = { input: 800, cacheWrite: 200, cacheWriteHour: 150, output: 50, cache: 3000, context: 3850 }
    expect(costOf('anthropic', 'claude-opus-5-5', tokens)).toBeCloseTo((600 * 4 + 50 * 5 + 150 * 8 + 3000 * 0.2 + 50 * 20) / 1e6, 12)
    // Never more than what was written at all; long requests of Haiku cost five times as much here too.
    expect(costOf('anthropic', 'claude-opus-5-5', { ...tokens, cacheWriteHour: 900 })).toBeCloseTo((600 * 4 + 200 * 8 + 3000 * 0.2 + 50 * 20) / 1e6, 12)
    expect(costOf('anthropic', 'claude-haiku-5-5', { ...tokens, cacheWriteHour: 200, context: 150_000 })).toBeCloseTo(
      (600 * 0.5 + 200 * 1 + 3000 * 0.05 + 50 * 2.5) / 1e6,
      12
    )
  })

  it('takes the higher price of long requests', () => {
    const short = { input: 1000, output: 100, cache: 0, context: 200_000 }
    const long = { ...short, context: 300_000 }
    expect(costOf('openai', 'gpt-6.2-sol', short)).toBeCloseTo((1000 * 2 + 100 * 10) / 1e6, 12)
    expect(costOf('openai', 'gpt-6.2-sol', long)).toBeCloseTo((1000 * 4 + 100 * 15) / 1e6, 12)
    // Haiku costs five times as much above 100K input tokens.
    expect(costOf('anthropic', 'claude-haiku-5-5', { ...short, context: 150_000 })).toBeCloseTo((1000 * 0.5 + 100 * 2.5) / 1e6, 12)
  })

  it('has no price for unknown models', () => {
    expect(costOf('anthropic', 'claude-unknown', { input: 1, output: 1, cache: 0, context: 2 })).toBeNull()
    expect(priceOf('openai', 'constructor')).toBeNull()
    expect(priceOf('anthropic', 'toString')).toBeNull()
  })

  it('shows dollars and cents', () => {
    expect(formatCost(0)).toBe('$0.00')
    expect(formatCost(0.004)).toBe('< $0.01')
    expect(formatCost(1.236)).toBe('$1.24')
  })
})

describe('API keys', () => {
  it('knows the form of the keys of each provider', () => {
    expect(keyProblem('anthropic', '')).toBe('Paste the key first.')
    expect(keyProblem('anthropic', `${ANTHROPIC_KEY} x`)).toBe('The key contains spaces or line breaks.')
    expect(keyProblem('anthropic', 'sk-ant-short')).toBe('This does not look like an API key.')
    expect(keyProblem('anthropic', OPENAI_KEY)).toBe('An Anthropic API key starts with sk-ant-.')
    expect(keyProblem('openai', ANTHROPIC_KEY)).toBe('An OpenAI API key starts with sk-.')
    expect(keyProblem('anthropic', ANTHROPIC_KEY)).toBeNull()
    expect(keyProblem('openai', OPENAI_KEY)).toBeNull()
  })

  it('saves a key only after the provider took it, and keeps it out of the status', async () => {
    const vault = memoryVault()
    const keys = new ApiKeys(vault, fakeKeyChecker)
    expect(await keys.status()).toEqual([
      { provider: 'anthropic', saved: false, check: null, problem: null },
      { provider: 'openai', saved: false, check: null, problem: null }
    ])
    await expect(keys.save('anthropic', 'nonsense')).rejects.toThrow('This does not look like an API key.')
    const refused = await keys.save('anthropic', `${ANTHROPIC_KEY}-bad`)
    expect(refused.ok).toBe(false)
    expect(await vault.read('anthropic')).toBeNull()

    const taken = await keys.save('anthropic', `  ${ANTHROPIC_KEY}\n`)
    expect(taken).toMatchObject({ ok: true, message: 'The key works and reaches 4 models.' })
    expect(await vault.read('anthropic')).toBe(ANTHROPIC_KEY)
    expect(await keys.get('anthropic')).toBe(ANTHROPIC_KEY)
    const status = await keys.status()
    expect(status[0]).toMatchObject({ provider: 'anthropic', saved: true, check: { ok: true } })
    expect(JSON.stringify(status)).not.toContain(ANTHROPIC_KEY)

    expect((await keys.check('anthropic')).ok).toBe(true)
    await expect(keys.check('openai')).rejects.toThrow('No OpenAI API key is saved.')
    await keys.remove('anthropic')
    expect(await vault.read('anthropic')).toBeNull()
    expect(await keys.get('anthropic')).toBeNull()
  })

  it('reads the key store once and reports a store it cannot read as no key', async () => {
    let reads = 0
    const vault: KeyVault = {
      read: async () => {
        reads++
        return ANTHROPIC_KEY
      },
      write: async () => undefined,
      remove: async () => undefined
    }
    const keys = new ApiKeys(vault, fakeKeyChecker)
    await keys.get('anthropic')
    await keys.get('anthropic')
    expect(reads).toBe(1)
    const broken = new ApiKeys({ ...vault, read: async () => Promise.reject(new Error('locked')) }, fakeKeyChecker)
    expect(await broken.get('openai')).toBeNull()
  })

  it('says why it could not read a key, and reads again until it can', async () => {
    let locked = true
    const vault: KeyVault = {
      read: async (provider) => {
        if (locked) throw new Error('Windows ERROR_NO_SUCH_LOGON_SESSION')
        return provider === 'anthropic' ? ANTHROPIC_KEY : null
      },
      write: async () => undefined,
      remove: async () => undefined
    }
    const keys = new ApiKeys(vault, fakeKeyChecker)
    const unreadable = 'The app cannot read the key from the Windows Credential Manager: Windows ERROR_NO_SUCH_LOGON_SESSION'
    expect(await keys.status()).toEqual([
      { provider: 'anthropic', saved: false, check: null, problem: unreadable },
      { provider: 'openai', saved: false, check: null, problem: unreadable }
    ])
    locked = false
    expect(await keys.status()).toEqual([
      { provider: 'anthropic', saved: true, check: null, problem: null },
      { provider: 'openai', saved: false, check: null, problem: null }
    ])

    // Saving a key, or removing it, ends the problem too.
    const written = new Map<Provider, string>()
    let broken = true
    const flaky: KeyVault = {
      read: async (provider) => {
        if (broken) throw new Error('locked')
        return written.get(provider) ?? null
      },
      write: async (provider, key) => {
        written.set(provider, key)
      },
      remove: async (provider) => {
        written.delete(provider)
      }
    }
    const other = new ApiKeys(flaky, fakeKeyChecker)
    await other.get('anthropic')
    await other.get('openai')
    broken = false
    expect((await other.save('anthropic', ANTHROPIC_KEY)).ok).toBe(true)
    await other.remove('openai')
    broken = true
    expect((await other.status()).map((s) => s.problem)).toEqual([null, null])
  })

  it('calls a key saved only when the store gives it back', async () => {
    // Windows with a policy against stored passwords keeps the name of a key and drops the key.
    const names = new Set<Provider>()
    const dropping: KeyVault = {
      read: async (provider) => (names.has(provider) ? '' : null),
      write: async (provider) => {
        names.add(provider)
      },
      remove: async (provider) => {
        names.delete(provider)
      }
    }
    const keys = new ApiKeys(dropping, fakeKeyChecker)
    const answer = await keys.save('anthropic', ANTHROPIC_KEY)
    expect(answer).toMatchObject({ ok: false, message: EMPTY_KEY })
    expect(await keys.get('anthropic')).toBeNull()
    expect((await keys.status())[0]).toMatchObject({ saved: false, check: { ok: false, message: EMPTY_KEY }, problem: EMPTY_KEY })

    // After a restart the status says so too, until the key is removed.
    const restarted = new ApiKeys(dropping, fakeKeyChecker)
    expect((await restarted.status())[0]).toEqual({ provider: 'anthropic', saved: false, check: null, problem: EMPTY_KEY })
    await restarted.remove('anthropic')
    expect((await restarted.status())[0]).toEqual({ provider: 'anthropic', saved: false, check: null, problem: null })

    const other = (read: KeyVault['read']) => new ApiKeys({ ...memoryVault(), read }, fakeKeyChecker)
    expect((await other(async () => OPENAI_KEY.replace('b', 'c')).save('openai', OPENAI_KEY)).message).toBe('The Windows Credential Manager gave back a different key.')
    expect((await other(async () => Promise.reject(new Error('locked'))).save('openai', OPENAI_KEY)).message).toBe(
      'The Windows Credential Manager took the key but cannot give it back: locked'
    )
  })

  it('checks a key with the list of models of the provider', async () => {
    const asked: { url: string; headers: Record<string, string> }[] = []
    const answer = (status: number, body: unknown) => async (url: string | URL | Request, init?: RequestInit) => {
      asked.push({ url: String(url), headers: init?.headers as Record<string, string> })
      return new Response(JSON.stringify(body), { status })
    }
    const ok = httpKeyChecker(answer(200, { data: [{}, {}, {}] }) as typeof fetch)
    expect(await ok('anthropic', ANTHROPIC_KEY)).toEqual({ ok: true, message: 'The key works and reaches 3 models.' })
    expect(asked[0].url).toBe('https://api.anthropic.com/v1/models?limit=100')
    expect(asked[0].headers).toEqual({ 'x-api-key': ANTHROPIC_KEY, 'anthropic-version': '2023-06-01' })
    await ok('openai', OPENAI_KEY)
    expect(asked[1].url).toBe('https://api.openai.com/v1/models')
    expect(asked[1].headers).toEqual({ authorization: `Bearer ${OPENAI_KEY}` })

    const refused = httpKeyChecker(answer(401, { error: {} }) as typeof fetch)
    expect((await refused('openai', OPENAI_KEY)).message).toContain('The key was refused.')
    const failing = httpKeyChecker(answer(500, {}) as typeof fetch)
    expect((await failing('openai', OPENAI_KEY)).message).toBe('The check failed (HTTP 500). Try again later.')
    const offline = httpKeyChecker((async () => Promise.reject(new Error('offline'))) as typeof fetch)
    expect(await offline('anthropic', ANTHROPIC_KEY)).toEqual({ ok: false, message: 'No answer from Anthropic: offline' })
  })
})

describe('the keys in Claude Code and Codex', () => {
  it('gives Claude Code the key and has it keep the key from its commands', () => {
    expect(withApiKey({ PATH: '/bin' }, ANTHROPIC_KEY)).toEqual({ PATH: '/bin', ANTHROPIC_API_KEY: ANTHROPIC_KEY, CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1' })
  })

  it('runs Codex on a provider of its own for the key, and keeps the variables of the app from its commands', () => {
    const setup: CodexSetup = { sandbox: 'workspace-write', approvalPolicy: 'never', shell: true, web: true, sandboxed: true, blackBox: false }
    const plain = codexArgs(setup)
    expect(plain).toContain('shell_environment_policy.exclude=["OPERGENT_*"]')
    expect(plain).toContain('shell_environment_policy.ignore_default_excludes=false')
    expect(plain.some((a) => a.startsWith('model_provider='))).toBe(false)
    const keyed = codexArgs(setup, true)
    expect(keyed).toContain(`model_provider="${API_PROVIDER}"`)
    expect(keyed).toContain(`model_providers.${API_PROVIDER}.env_key="${CODEX_KEY_VARIABLE}"`)
    expect(keyed).toContain(`model_providers.${API_PROVIDER}.base_url="https://api.openai.com/v1"`)
    expect(keyed).toContain(`model_providers.${API_PROVIDER}.wire_api="responses"`)
    expect(CODEX_KEY_VARIABLE.startsWith('OPERGENT_')).toBe(true)
    expect(withCodexApiKey({ CODEX_HOME: '/c' }, OPENAI_KEY)).toEqual({ CODEX_HOME: '/c', [CODEX_KEY_VARIABLE]: OPENAI_KEY })
  })
})

describe('turns on your API keys', () => {
  let base: string
  let store: Store
  let engine: AgentEngine
  let codex: FakeCodexState
  let topicId: string
  let saved: Partial<Record<Provider, string>>

  async function waitFor<T>(check: () => T | undefined | null | false, what: string, timeout = 5000): Promise<T> {
    const until = Date.now() + timeout
    for (;;) {
      const value = check()
      if (value) return value
      if (Date.now() > until) throw new Error(`Timed out waiting for ${what}`)
      await new Promise((r) => setTimeout(r, 10))
    }
  }
  const idle = () => waitFor(() => engine.status().running === 0, 'the turns to end')
  const log = (): Promise<LogEntry[]> => store.readLog(topicId, 'main', 500)
  const notes = async () => (await log()).filter((e) => e.kind === 'system').map((e) => e.text)
  const answers = async (author: string) => (await log()).filter((e) => e.kind === 'message' && e.author === author)

  async function post(text: string): Promise<void> {
    await store.postUserMessage(topicId, 'main', text)
    await engine.onUserPost(topicId, 'main', text)
  }

  async function setUp(name: string, changes: Partial<PersonaInput>): Promise<string> {
    const persona = await store.createPersona({ ...defaultPersonaInput(name), ...changes })
    const topic = await store.createTopic({ title: 'Keys', description: '', participants: [persona.id] })
    topicId = topic.id
    await store.openTopic(topicId)
    return persona.id
  }

  beforeEach(async () => {
    base = await mkdtemp(path.join(os.tmpdir(), 'opergent-keys-'))
    store = new Store(base)
    await store.init()
    await store.saveSettings({ userName: 'Alex' })
    codex = fakeCodexState({ delayMs: 1 })
    saved = {}
    engine = new AgentEngine({
      store,
      loadQuery: async () => createFakeQuery({ delayMs: 1 }),
      env: () => ({}),
      codex: { spawn: createFakeCodex(codex), env: () => ({}), version: '0.0.0', platform: 'linux' },
      apiKey: async (provider) => saved[provider] ?? null,
      onEvent: () => undefined,
      onStatus: () => undefined
    })
  })

  afterEach(async () => {
    engine.shutdown()
    await rm(base, { recursive: true, force: true })
  })

  it('lets a Claude persona answer on your API key and shows what the turn cost', async () => {
    saved.anthropic = ANTHROPIC_KEY
    const id = await setUp('Mira', { auth: 'api-key' })
    await post('Hello Mira!')
    await idle()
    const [answer] = await answers(id)
    expect(answer.text).toBe('Hello, this is Mira. I read your post.')
    expect(answer.access).toBe('anthropic-api')
    expect(answer.limits).toBeUndefined()
    expect(answer.cost).toBeCloseTo(costOf('anthropic', 'claude-opus-5-5', answer.tokens!)!, 12)
    // Claude Code keeps the cache for an hour on the key too, and its writes cost twice the input.
    expect(answer.tokens).toMatchObject({ input: 800, cacheWrite: 200, cacheWriteHour: 200, cache: 3000, output: 50 })
    expect(answer.cost).toBeCloseTo((600 * 4 + 200 * 8 + 3000 * 0.2 + 50 * 20) / 1e6, 12)
    const usage = (await log()).find((e) => e.kind === 'usage')
    expect(usage?.text).toContain('billed through an API key (ANTHROPIC_API_KEY)')
    expect(usage?.text).not.toContain('limit')
    expect((await readSession(store.roomFolder(topicId, 'main'), id))?.access).toBe('anthropic-api')
    const overview = await store.overview()
    expect(overview.usage.find((u) => u.access === 'anthropic-api')?.tokens.cost).toBeCloseTo(answer.cost!, 12)
  })

  it('says where to save a key that is missing', async () => {
    await setUp('Mira', { auth: 'api-key' })
    await post('Hello Mira!')
    await idle()
    expect(await notes()).toEqual(['Mira could not answer: No Anthropic API key is saved. Save one under Settings, or let Mira sign in with the subscription.'])
  })

  it('says when the provider refuses the key', async () => {
    saved.anthropic = ANTHROPIC_KEY
    await setUp('Mira', { auth: 'api-key' })
    await post('fail login now')
    await idle()
    expect((await notes()).at(-1)).toBe('Mira could not answer because the Anthropic API key was refused. Check it under Settings and post again.')
  })

  it('goes on with the API key when the limit of the plan is reached, until it resets', async () => {
    saved.anthropic = ANTHROPIC_KEY
    const id = await setUp('Mira', { fallback: 'api-key' })
    await post('Please hit the claude limit.')
    await idle()
    const [note] = await notes()
    expect(note).toMatch(/^The usage limit of your Claude plan is reached\. Mira goes on with the Anthropic API key, billed per use, until it resets (on .+ )?at \d\d:\d\d\.$/)
    const [answer] = await answers(id)
    expect(answer.text).toBe('Hello, this is Mira. I read your post.')
    expect(answer.access).toBe('anthropic-api')
    expect(answer.cost).toBeGreaterThan(0)
    expect(answer.limits).toBeUndefined()

    // The next turn starts on the key right away, without another note.
    await post('And once more.')
    await idle()
    expect((await answers(id)).at(-1)?.access).toBe('anthropic-api')
    expect(await notes()).toHaveLength(1)
  })

  it('pauses and says why when the fallback has no key', async () => {
    const id = await setUp('Mira', { fallback: 'api-key' })
    await post('Please hit the claude limit.')
    await idle()
    expect(await answers(id)).toHaveLength(0)
    const note = (await notes()).at(-1)
    expect(note).toContain('Mira is paused because the usage limit of your Claude plan is reached. It resets ')
    expect(note).toContain('Its fallback is the Anthropic API key, but none is saved under Settings.')
  })

  it('switches to the other provider with the fallback model', async () => {
    const id = await setUp('Mira', { fallback: 'other-provider', fallbackModel: 'gpt-6.1-terra' })
    await post('Please hit the claude limit.')
    await idle()
    expect((await notes())[0]).toMatch(/^The usage limit of your Claude plan is reached\. Mira goes on with OpenAI \(GPT-6\.1 Terra\) in a new session, until it resets/)
    const [answer] = await answers(id)
    expect(answer.text).toBe('Hello, this is Mira. I read your post.')
    expect(answer.access).toBe('chatgpt-subscription')
    expect(answer.model).toBe('GPT-6.1 Terra')
    expect(answer.cost).toBeUndefined()
    expect((await readSession(store.roomFolder(topicId, 'main'), id))?.provider).toBe('openai')
  })

  it('pauses when the fallback reaches its limit too, without a fallback of the fallback', async () => {
    const id = await setUp('Mira', { fallback: 'other-provider' })
    await post('Please hit the claude limit, then hit the chatgpt limit.')
    await idle()
    expect(await answers(id)).toHaveLength(0)
    const all = await notes()
    expect(all).toHaveLength(2)
    expect(all[0]).toContain('Mira goes on with OpenAI (GPT-6.2 Sol) in a new session')
    expect(all[1]).toMatch(/^Mira is paused because the usage limit of your ChatGPT plan is reached\. It resets/)
  })

  it('lets an OpenAI persona answer through Codex on your API key, without a ChatGPT sign-in', async () => {
    saved.openai = OPENAI_KEY
    codex.signedIn = false
    const id = await setUp('Nova', { provider: 'openai', model: 'gpt-6.2-sol', auth: 'api-key' })
    await post('Hello Nova!')
    await idle()
    const [answer] = await answers(id)
    expect(answer.text).toBe('Hello, this is Nova. I read your post.')
    expect(answer.access).toBe('openai-api')
    expect(answer.limits).toBeUndefined()
    expect(answer.cost).toBeCloseTo(costOf('openai', 'gpt-6.2-sol', answer.tokens!)!, 12)
    expect((await readSession(store.roomFolder(topicId, 'main'), id))?.access).toBe('openai-api')
  })

  it('goes on with the OpenAI key when the limit of the ChatGPT plan is reached', async () => {
    saved.openai = OPENAI_KEY
    const id = await setUp('Nova', { provider: 'openai', model: 'gpt-6.2-sol', fallback: 'api-key' })
    await post('Please hit the chatgpt limit.')
    await idle()
    expect((await notes())[0]).toMatch(/^The usage limit of your ChatGPT plan is reached\. Nova goes on with the OpenAI API key, billed per use, until it resets/)
    const [answer] = await answers(id)
    expect(answer.access).toBe('openai-api')
    expect(answer.cost).toBeGreaterThan(0)
  })

  it('keeps the access of a session in its record', async () => {
    const dir = path.join(base, 'room')
    await saveSession(dir, 'mira', { session: 's1', lastSeen: 'e1', updated: '', provider: 'anthropic', access: 'anthropic-api' })
    expect((await readSession(dir, 'mira'))?.access).toBe('anthropic-api')
    await saveSession(dir, 'kim', { session: 's2', lastSeen: 'e2', updated: '', access: 'nonsense' as never })
    expect((await readSession(dir, 'kim'))?.access).toBeUndefined()
  })
})
