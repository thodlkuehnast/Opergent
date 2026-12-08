import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { createFakeChat, fakeAnswers, fakeAnthropicModelList, type FakeChatOptions } from '../../src/main/agents/apichat/fake'
import { anthropicModels } from '../../src/main/agents/apichat/models'
import {
  ApiChatTurn,
  ChatError,
  outputLimit,
  sessionWindow,
  type ApiChatHandlers,
  type ChatProvider,
  type ChatRequest,
  type ChatStep,
  type ToolResult
} from '../../src/main/agents/apichat/turn'
import type { AppTool } from '../../src/main/agents/apptools'
import { AgentEngine } from '../../src/main/agents/engine'
import { createFakeQuery } from '../../src/main/agents/fake'
import { defaultPersonaInput } from '../../src/main/store/personas'
import { readSession } from '../../src/main/store/sessions'
import { Store } from '../../src/main/store/store'
import { readTranscript } from '../../src/main/store/transcripts'
import { setLiveModels } from '../../src/shared/models'
import { costOf } from '../../src/shared/prices'
import type { LiveTurn, LogEntry, PersonaInput, Provider, TokenCounts } from '../../src/shared/types'

const ANTHROPIC_KEY = `sk-ant-api03-${'a'.repeat(40)}`
const OPENAI_KEY = `sk-proj-${'b'.repeat(40)}`

describe('the output limit of an answer in API chat', () => {
  it('is that of the model, as the list of Anthropic names it, and 64,000 when the app does not know it', async () => {
    expect(outputLimit('anthropic', 'claude-fable-5-2')).toBe(128_000)
    expect(outputLimit('anthropic', 'claude-opus-5-5')).toBe(128_000)
    expect(outputLimit('anthropic', 'claude-unknown')).toBe(64_000)
    expect(outputLimit('openai', 'gpt-6.2-sol')).toBe(64_000)
    setLiveModels('anthropic', anthropicModels(await fakeAnthropicModelList()))
    try {
      expect(outputLimit('anthropic', 'claude-opus-5')).toBe(128_000)
      expect(outputLimit('anthropic', 'claude-haiku-4-5')).toBe(64_000)
    } finally {
      setLiveModels('anthropic', null)
    }
  })
})

describe('the session window of API chat', () => {
  it('is that of Claude Code and Codex, and never reaches the higher price of long requests', () => {
    expect(sessionWindow('anthropic', 'claude-opus-5-5')).toBe(200_000)
    expect(sessionWindow('anthropic', 'claude-haiku-5-5')).toBe(100_000)
    expect(sessionWindow('openai', 'gpt-6.2-sol')).toBe(272_000)
    expect(sessionWindow('anthropic', 'claude-unknown')).toBe(200_000)
  })
})

// ------------------------------------------------------------ the turn

type Scripted = ChatStep | ChatError | ((signal: AbortSignal) => Promise<ChatStep>)

/** A provider that answers from a script and keeps every request; its items are plain objects. */
function scripted(script: Scripted[]): ChatProvider & { requests: ChatRequest[] } {
  const requests: ChatRequest[] = []
  return {
    requests,
    userItems: (text, update) => [{ user: text, update }],
    resultItems: (results: ToolResult[]) => results.map((r) => ({ result: r.id, text: r.text, isError: r.isError })),
    async step(request, _events, signal) {
      requests.push({ ...request, items: structuredClone(request.items) })
      const next = script.shift()
      if (!next) throw new Error('The script has ended.')
      if (next instanceof ChatError) throw next
      return typeof next === 'function' ? next(signal) : next
    }
  }
}

const usage = (input: number, cacheRead: number, output: number, cacheWrite = 0) => ({ input, cacheWrite, cacheRead, output })

function answer(text: string, items: unknown[] = [{ said: text }]): ChatStep {
  return { texts: [text], calls: [], stop: 'end', usage: usage(50, 3800, 10), items }
}

function recorder() {
  const seen = { deltas: [] as string[], texts: [] as string[], uses: [] as string[], results: [] as string[], tokens: [] as TokenCounts[] }
  const handlers: ApiChatHandlers = {
    onTextDelta: (text) => seen.deltas.push(text),
    onText: (text) => seen.texts.push(text),
    onToolUse: (_id, name) => seen.uses.push(name),
    onToolResult: (_id, output, isError) => seen.results.push(`${isError ? 'error: ' : ''}${output}`),
    onTokens: (tokens) => seen.tokens.push(tokens),
    onActivity: () => undefined
  }
  return { seen, handlers }
}

function noteTool(run?: () => void): AppTool & { notes: string[] } {
  const notes: string[] = []
  return {
    notes,
    name: 'remember',
    description: 'Keep a note.',
    shape: { note: z.string().min(1) },
    async run(input) {
      run?.()
      const parsed = z.object({ note: z.string().min(1) }).safeParse(input)
      if (!parsed.success) return { text: 'Invalid input: note is missing', isError: true }
      notes.push(parsed.data.note)
      return { text: 'Noted.', isError: false }
    }
  }
}

const params = (tools: AppTool[] = []) => ({
  provider: 'anthropic' as Provider,
  model: 'claude-opus-5-5',
  effort: 'medium',
  transcript: null,
  session: 'session-1',
  system: 'You are Nova.',
  prompt: 'Hello',
  update: null,
  tools,
  window: 200_000
})

describe('a turn in API chat', () => {
  it('runs the tools the model calls and answers with what they said', async () => {
    const tool = noteTool()
    const chat = scripted([
      { texts: [], calls: [{ id: 'c1', name: 'remember', input: { note: 'May' } }], stop: 'tools', usage: usage(600, 3000, 30, 200), items: [{ call: 'c1' }] },
      answer('Done.')
    ])
    const { seen, handlers } = recorder()
    const result = await new ApiChatTurn(chat, params([tool]), handlers).run()
    expect(result.error).toBeNull()
    expect(result.text).toBe('Done.')
    expect(tool.notes).toEqual(['May'])
    expect(seen.uses).toEqual(['mcp__opergent__remember'])
    expect(seen.results).toEqual(['Noted.'])
    expect(result.usage).toMatchObject({ inputTokens: 650, outputTokens: 40, cacheReadTokens: 6800, cacheCreationTokens: 200 })
    expect(result.tokens).toEqual({ input: 850, cacheWrite: 200, output: 40, cache: 6800, context: 3860, contextWindow: 200_000 })
    expect(result.sessionId).toBe('session-1')
    // The second request carries the call and its result; the conversation keeps all of it.
    expect(chat.requests[1].items).toEqual([{ user: 'Hello', update: null }, { call: 'c1' }, { result: 'c1', text: 'Noted.', isError: false }])
    expect(result.transcript).toEqual({
      session: 'session-1',
      provider: 'anthropic',
      model: 'claude-opus-5-5',
      system: 'You are Nova.',
      items: [...chat.requests[1].items, { said: 'Done.' }]
    })
  })

  it('goes on in its session, with the instructions it started with and what changed since', async () => {
    const chat = scripted([answer('Again.')])
    const transcript = { session: 'old', provider: 'anthropic' as Provider, model: 'claude-opus-5-5', system: 'Old instructions.', items: [{ user: 'Hi' }, { said: 'Hi!' }] }
    const result = await new ApiChatTurn(chat, { ...params(), transcript, update: 'Your instructions changed.' }, recorder().handlers).run()
    expect(chat.requests[0].system).toBe('Old instructions.')
    expect(chat.requests[0].session).toBe('old')
    expect(chat.requests[0].items).toEqual([{ user: 'Hi' }, { said: 'Hi!' }, { user: 'Hello', update: 'Your instructions changed.' }])
    expect(result.sessionId).toBe('old')
    expect(result.transcript?.items).toHaveLength(4)
  })

  it('runs no tool of a cut-off answer', async () => {
    const tool = noteTool()
    const chat = scripted([{ texts: ['Let me'], calls: [{ id: 'c1', name: 'remember', input: { note: 'M' } }], stop: 'max-tokens', usage: usage(1, 1, 128_000), items: [] }])
    const result = await new ApiChatTurn(chat, params([tool]), recorder().handlers).run()
    // The answer may have as many tokens as the model allows.
    expect(chat.requests[0].maxTokens).toBe(128_000)
    expect(tool.notes).toEqual([])
    expect(result.error).toEqual({ kind: 'other', message: 'The answer reached the limit of 128,000 output tokens, thinking included, and was cut off.' })
    expect(result.text).toBe('Let me')
  })

  it('says when the model spent the whole limit on its thinking', async () => {
    const chat = scripted([{ texts: [], calls: [], stop: 'max-tokens', usage: usage(1, 1, 64_000), items: [{ thinking: '' }] }])
    const result = await new ApiChatTurn(chat, { ...params(), model: 'claude-unknown' }, recorder().handlers).run()
    expect(chat.requests[0].maxTokens).toBe(64_000)
    expect(result.error).toEqual({
      kind: 'other',
      message:
        'The answer reached the limit of 64,000 output tokens, thinking included, and was cut off before the model wrote any text. A lower effort, or the task in smaller steps, leaves room for the answer.'
    })
    expect(result.text).toBe('')
  })

  it('answers a call of an unknown tool and broken input with an error, so the model can try again', async () => {
    const tool = noteTool()
    const chat = scripted([
      {
        texts: [],
        calls: [
          { id: 'c1', name: 'delete_everything', input: {} },
          { id: 'c2', name: 'remember', input: null, invalid: '{"note": "Ma' },
          { id: 'c3', name: 'remember', input: {} }
        ],
        stop: 'tools',
        usage: usage(1, 1, 1),
        items: []
      },
      answer('Sorry.')
    ])
    const { seen, handlers } = recorder()
    await new ApiChatTurn(chat, params([tool]), handlers).run()
    expect(tool.notes).toEqual([])
    expect(seen.results).toEqual([
      'error: There is no tool named delete_everything.',
      'error: {"INVALID_JSON":"{\\"note\\": \\"Ma"}',
      'error: Invalid input: note is missing'
    ])
  })

  it('stops: the request is cancelled, and no tool runs after the stop', async () => {
    let turn: ApiChatTurn | null = null
    const tool = noteTool(() => void turn?.stop())
    const chat = scripted([
      { texts: [], calls: [{ id: 'c1', name: 'remember', input: { note: 'A' } }, { id: 'c2', name: 'remember', input: { note: 'B' } }], stop: 'tools', usage: usage(1, 1, 1), items: [{ calls: 2 }] }
    ])
    turn = new ApiChatTurn(chat, params([tool]), recorder().handlers)
    const result = await turn.run()
    expect(result.stopped).toBe(true)
    expect(result.error).toBeNull()
    expect(tool.notes).toEqual(['A'])
    // Every call has its result, so the conversation can go on.
    expect(result.transcript?.items.slice(-2)).toEqual([
      { result: 'c1', text: 'Noted.', isError: false },
      { result: 'c2', text: 'The user stopped this turn.', isError: true }
    ])

    const waiting = scripted([
      (signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new ChatError('aborted', 'cancelled'))))
    ])
    const slow = new ApiChatTurn(waiting, params(), recorder().handlers)
    const running = slow.run()
    await new Promise((r) => setTimeout(r, 10))
    await slow.stop()
    const stopped = await running
    expect(stopped).toMatchObject({ stopped: true, error: null, usage: null, text: '' })
  })

  it('starts the session again when the provider refuses the conversation, and tells the errors apart', async () => {
    const transcript = { session: 'old', provider: 'anthropic' as Provider, model: 'claude-opus-5-5', system: 'Old.', items: [] }
    const run = async (error: ChatError, earlier: typeof transcript | null) =>
      (await new ApiChatTurn(scripted([error]), { ...params(), transcript: earlier }, recorder().handlers).run()).error
    expect(await run(new ChatError('invalid', 'messages: bad'), transcript)).toEqual({ kind: 'session', message: 'messages: bad' })
    expect(await run(new ChatError('invalid', 'model: unknown'), null)).toEqual({ kind: 'other', message: 'model: unknown' })
    expect(await run(new ChatError('too-long', 'prompt is too long'), null)).toEqual({ kind: 'session', message: 'prompt is too long' })
    expect(await run(new ChatError('auth', 'invalid x-api-key'), null)).toEqual({ kind: 'auth', message: 'invalid x-api-key' })
    expect(await run(new ChatError('rate-limit', 'slow down'), null)).toEqual({ kind: 'rate-limit', message: 'slow down' })
  })

  it('ends a session that is too long for the model', async () => {
    const chat = scripted([{ texts: [], calls: [], stop: 'context-full', usage: usage(1, 1, 1), items: [] }])
    const result = await new ApiChatTurn(chat, params(), recorder().handlers).run()
    expect(result.error?.kind).toBe('session')
  })
})

// ------------------------------------------------------------ in the room

describe('API chat in the room', () => {
  let base: string
  let store: Store
  let engine: AgentEngine
  let topicId: string
  let saved: Partial<Record<Provider, string>>
  let requests: NonNullable<FakeChatOptions['requests']>
  let live: LiveTurn[]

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
  const roomDir = () => store.roomFolder(topicId, 'main')

  async function post(text: string): Promise<void> {
    await store.postUserMessage(topicId, 'main', text)
    await engine.onUserPost(topicId, 'main', text)
    await idle()
  }

  async function setUp(name: string, changes: Partial<PersonaInput>): Promise<string> {
    const persona = await store.createPersona({ ...defaultPersonaInput(name), mode: 'api-chat', ...changes })
    const topic = await store.createTopic({ title: 'Relaunch', description: '', participants: [persona.id] })
    topicId = topic.id
    await store.openTopic(topicId)
    return persona.id
  }

  beforeEach(async () => {
    base = await mkdtemp(path.join(os.tmpdir(), 'opergent-apichat-'))
    store = new Store(base)
    await store.init()
    await store.saveSettings({ userName: 'Alex' })
    saved = {}
    requests = []
    live = []
    engine = new AgentEngine({
      store,
      loadQuery: async () => createFakeQuery({ delayMs: 1 }),
      env: () => ({}),
      apiKey: async (provider) => saved[provider] ?? null,
      chat: createFakeChat({ delayMs: 1, requests }),
      onEvent: (event) => {
        if (event.type === 'turn') live.push(event.turn)
      },
      onStatus: () => undefined
    })
  })

  afterEach(async () => {
    engine.shutdown()
    await rm(base, { recursive: true, force: true })
  })

  it('answers on the API key of its provider and keeps the conversation with the session', async () => {
    saved.anthropic = ANTHROPIC_KEY
    const id = await setUp('Nova', {})
    await post('Hello Nova!')
    const [first] = await answers(id)
    expect(first.text).toBe('Hello, this is Nova. I read your post.')
    expect(first.access).toBe('anthropic-api')
    expect(first.cost).toBeCloseTo(costOf('anthropic', 'claude-opus-5-5', first.tokens!)!, 12)
    expect(first.tokens?.contextWindow).toBe(200_000)
    expect(requests[0]).toMatchObject({ provider: 'anthropic', apiKey: ANTHROPIC_KEY, model: 'claude-opus-5-5', effort: 'medium' })
    expect(requests[0].system).toContain('# Opergent chatroom')
    expect(requests[0].system).toContain('You work without files, commands or web access')
    expect(requests[0].tools).toEqual(['remember', 'change_note', 'read_memory', 'look_up', 'record_decision'])

    const record = await readSession(roomDir(), id)
    expect(record).toMatchObject({ mode: 'api-chat', access: 'anthropic-api', provider: 'anthropic' })
    expect(Object.keys(record?.instructions ?? {})).toContain('Your persona')
    const transcript = await readTranscript(roomDir(), id)
    expect(transcript).toMatchObject({ session: record?.session, provider: 'anthropic', model: 'claude-opus-5-5' })
    expect(transcript?.system).toBe(requests[0].system)
    expect(fakeAnswers(transcript!.items)).toEqual(['Hello, this is Nova. I read your post.'])

    // The next turn goes on in the conversation: only the new post comes with it.
    await post('And now?')
    expect(requests[1].items).toHaveLength(3)
    expect(JSON.stringify(requests[1].items[2])).not.toContain('Hello Nova!')
    expect((await readSession(roomDir(), id))?.session).toBe(record?.session)
    expect(fakeAnswers((await readTranscript(roomDir(), id))!.items)).toHaveLength(2)
    // What it saw: the whole system prompt, no tools of an agent.
    const seen = await store.turnContext(topicId, 'main', first.turn!)
    expect(seen).toMatchObject({ mode: 'system', tools: [], appTools: ['remember', 'change_note', 'read_memory', 'look_up', 'record_decision'], resumed: false })
  })

  it('tells a session that goes on what changed in its instructions', async () => {
    saved.openai = OPENAI_KEY
    const id = await setUp('Kim', { provider: 'openai', model: 'gpt-6.2-sol' })
    await post('remember topic: The launch is in May.')
    expect((await answers(id))[0].text).toBe('Done. Noted in your memory for this topic.')
    await post('what do you get')
    const [, second] = await answers(id)
    expect(second.text).toContain('Update: "Your instructions changed since your last turn.')
    expect(second.text).toContain('The launch is in May.')
    expect(requests.at(-1)?.system).toBe(requests[0].system)
    expect(second.access).toBe('openai-api')
    expect(second.cost).toBeGreaterThan(0)
  })

  it('starts a new session when the model changes', async () => {
    saved.anthropic = ANTHROPIC_KEY
    const id = await setUp('Nova', {})
    await post('Hello Nova!')
    const before = await readSession(roomDir(), id)
    const persona = (await store.listPersonas()).find((p) => p.id === id)!
    await store.updatePersona(id, { ...persona, model: 'claude-sonnet-5-5' })
    await post('Hello again!')
    const after = await readSession(roomDir(), id)
    expect(after?.session).not.toBe(before?.session)
    expect(await readTranscript(roomDir(), id)).toMatchObject({ model: 'claude-sonnet-5-5', session: after?.session })
    expect(requests.at(-1)?.items).toHaveLength(1)
    expect(await notes()).toEqual([])
  })

  it('runs a model without effort levels without one, as the Models API of the key lists it', async () => {
    saved.anthropic = ANTHROPIC_KEY
    setLiveModels('anthropic', anthropicModels(await fakeAnthropicModelList()))
    try {
      const id = await setUp('Nova', { model: 'claude-haiku-4-5', effort: 'medium' })
      await post('Hello Nova!')
      expect(requests[0]).toMatchObject({ model: 'claude-haiku-4-5', effort: '' })
      const [answer] = await answers(id)
      expect(answer.model).toBe('Claude Haiku 4.5')
      expect(answer.effort ?? '').toBe('')
    } finally {
      setLiveModels('anthropic', null)
    }
  })

  it('ends a full session with notes, and the next turn starts a new one', async () => {
    saved.anthropic = ANTHROPIC_KEY
    const id = await setUp('Nova', {})
    await post('Please fill the context.')
    expect(await notes()).toContain('The session of Nova in this room was 85 % full. Its next turn starts a new session.')
    expect(await readSession(roomDir(), id)).toBeNull()
    expect(await readTranscript(roomDir(), id)).toBeNull()
    expect((await store.readOwnMemory(topicId, 'main', id, 'topic')).text).toContain('we were in the middle of the relaunch')
  })

  it('gives an answer as many tokens as the model allows, and posts what it wrote before the limit', async () => {
    saved.anthropic = ANTHROPIC_KEY
    const id = await setUp('Fable', { model: 'claude-fable-5-2', effort: 'high' })
    await post('Please write without end.')
    expect(requests[0]).toMatchObject({ model: 'claude-fable-5-2', effort: 'high', maxTokens: 128_000 })
    expect((await answers(id)).map((a) => a.text)).toEqual(['Fable wrote this much, then the limit came.'])
    expect((await notes()).at(-1)).toBe(
      'Fable could not answer on the Anthropic API key: The answer reached the limit of 128,000 output tokens, thinking included, and was cut off.'
    )
    await post('Please think without end.')
    expect(await answers(id)).toHaveLength(1)
    expect((await notes()).at(-1)).toBe(
      'Fable could not answer on the Anthropic API key: The answer reached the limit of 128,000 output tokens, thinking included, and was cut off before the model wrote any text. A lower effort, or the task in smaller steps, leaves room for the answer.'
    )
  })

  it('says when no key is saved, and when the key is refused or reached a limit', async () => {
    await setUp('Nova', {})
    await post('Hello Nova!')
    expect(await notes()).toEqual(['Nova could not answer: No Anthropic API key is saved. Save one under Settings, API chat always runs on your key.'])
    saved.anthropic = ANTHROPIC_KEY
    await post('fail login now')
    expect((await notes()).at(-1)).toBe('Nova could not answer because the Anthropic API key was refused. Check it under Settings and post again.')
    await post('hit the key limit')
    expect((await notes()).at(-1)).toBe(
      'Nova could not answer because the Anthropic API key reached a rate limit or has no credit left: Number of requests per minute exceeded.'
    )
    // The limits of a plan do not apply.
    await post('hit the claude limit')
    expect((await answers('nova')).at(-1)?.text).toBe('Hello, this is Nova. I read your post.')
  })

  it('gives a black box only its name and the posts', async () => {
    saved.openai = OPENAI_KEY
    const id = await setUp('Box', { provider: 'openai', model: 'gpt-6.2-sol', blackBox: true })
    await post('what do you get')
    const [reply] = await answers(id)
    expect(reply.text).toBe('System prompt: "You are Box.". Tools: none. Message: "what do you get"')
    const seen = await store.turnContext(topicId, 'main', reply.turn!)
    expect(seen).toMatchObject({ mode: 'system', instructions: [{ title: 'System prompt', text: 'You are Box.' }], tools: [], appTools: [] })
  })

  it('stops a turn in API chat', async () => {
    saved.anthropic = ANTHROPIC_KEY
    const id = await setUp('Nova', {})
    await store.postUserMessage(topicId, 'main', 'take your time')
    await engine.onUserPost(topicId, 'main', 'take your time')
    await waitFor(() => live.find((t) => t.text.includes('Working on it')), 'the slow answer')
    expect(engine.stopAll()).toBe(1)
    await idle()
    expect(await notes()).toContain('Nova was stopped.')
    // The request did not end, so the posts come again with the next turn.
    expect(await readSession(roomDir(), id)).toBeNull()
  })

  it('starts a new session when a persona changes from agent to API chat', async () => {
    saved.anthropic = ANTHROPIC_KEY
    const id = await setUp('Mira', { mode: 'agent' })
    await post('Hello Mira!')
    const agent = await readSession(roomDir(), id)
    expect(agent?.mode).toBeUndefined()
    const persona = (await store.listPersonas()).find((p) => p.id === id)!
    await store.updatePersona(id, { ...persona, mode: 'api-chat' })
    await post('Hello again!')
    const chat = await readSession(roomDir(), id)
    expect(chat).toMatchObject({ mode: 'api-chat', access: 'anthropic-api' })
    expect(chat?.session).not.toBe(agent?.session)
    expect(JSON.stringify(requests[0].items)).toContain('This is the start of your session in this room.')
  })

  it('forgets the conversation with the memory of the persona', async () => {
    saved.anthropic = ANTHROPIC_KEY
    const id = await setUp('Nova', {})
    await post('Hello Nova!')
    expect(await readTranscript(roomDir(), id)).not.toBeNull()
    await store.clearMemory(id, { topicId, own: false })
    expect(await readTranscript(roomDir(), id)).toBeNull()
  })
})
