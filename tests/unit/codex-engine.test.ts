import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createFakeCodex, fakeCodexState, type FakeCodexState } from '../../src/main/agents/codex/fake'
import { toolsEndPrompt } from '../../src/main/agents/context'
import { AgentEngine, type CodexDeps } from '../../src/main/agents/engine'
import { createFakeQuery } from '../../src/main/agents/fake'
import { readSession, saveSession } from '../../src/main/store/sessions'
import { defaultPersonaInput } from '../../src/main/store/personas'
import { Store } from '../../src/main/store/store'
import type { LiveTurn, LogEntry, PersonaInput } from '../../src/shared/types'

let base: string
let store: Store
let engine: AgentEngine
let codex: FakeCodexState
let topicId: string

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
const card = () => waitFor(() => engine.liveTurns().find((t) => t.approvals.length > 0), 'an approval card') as Promise<LiveTurn>
const notes = async () => (await log()).filter((e) => e.kind === 'system').map((e) => e.text)
const answers = async () => (await log()).filter((e) => e.kind === 'message' && e.author === 'nova')

async function post(text: string): Promise<void> {
  await store.postUserMessage(topicId, 'main', text)
  await engine.onUserPost(topicId, 'main', text)
}

function makeEngine(platform: NodeJS.Platform = 'linux', more: Partial<CodexDeps> = {}): AgentEngine {
  return new AgentEngine({
    store,
    loadQuery: async () => createFakeQuery({ delayMs: 1 }),
    env: () => ({}),
    codex: { spawn: createFakeCodex(codex), env: () => ({}), version: '0.0.0', platform, ...more },
    onEvent: () => undefined,
    onStatus: () => undefined
  })
}

/** Nova is an OpenAI persona; the test may change her settings. */
async function setUp(changes: Partial<PersonaInput> = {}, topic: { blackBox?: boolean } = {}): Promise<void> {
  await store.createPersona({ ...defaultPersonaInput('Nova'), provider: 'openai', model: 'gpt-6.2-sol', effort: 'high', task: 'Reviewer', ...changes })
  const created = await store.createTopic({ title: 'Codex test', description: '', participants: ['nova'], ...topic })
  topicId = created.id
  await store.openTopic(topicId)
}

beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'opergent-codex-'))
  store = new Store(base)
  await store.init()
  await store.saveSettings({ userName: 'Alex' })
  codex = fakeCodexState({ delayMs: 1 })
  engine = makeEngine()
})

afterEach(async () => {
  engine.shutdown()
  await rm(base, { recursive: true, force: true })
})

describe('OpenAI personas through Codex', () => {
  it('answers, counts the tokens of each turn and keeps the session', async () => {
    await setUp()
    await post('Hello Nova!')
    await idle()
    const [first] = await answers()
    expect(first.text).toBe('Hello, this is Nova. I read your post.')
    expect(first.model).toBe('GPT-6.2 Sol')
    expect(first.effort).toBe('high')
    expect(first.access).toBe('chatgpt-subscription')
    expect(first.tokens).toMatchObject({ input: 600, cache: 1800, contextWindow: 272_000 })
    expect(first.limits).toMatchObject({ fiveHour: { used: 21 }, weekly: { used: 43 } })
    const usage = (await log()).find((e) => e.kind === 'usage')
    expect(usage?.text).toContain('Nova (GPT-6.2 Sol): ')
    expect(usage?.text).toContain('600 input tokens')
    expect(usage?.text).toContain('5-hour limit: 21 % used')
    const record = await readSession(store.roomFolder(topicId, 'main'), 'nova')
    expect(record?.provider).toBe('openai')
    expect(Object.keys(record?.instructions ?? {})).toContain('Your persona')

    // The next turn goes on in the same session and counts only its own tokens.
    await post('And again.')
    await idle()
    const second = (await answers())[1]
    expect(second.tokens).toMatchObject({ input: 600, cache: 1800 })
    expect((await readSession(store.roomFolder(topicId, 'main'), 'nova'))?.session).toBe(record?.session)
    expect(codex.threads.size).toBe(1)
  })

  it('tells a running session which parts of its instructions changed', async () => {
    await setUp()
    await post('Hello Nova!')
    await idle()
    await store.saveRoomRules(topicId, 'main', '# Rules\n\nAnswer in one sentence.')
    await post('what do you get')
    await idle()
    expect((await answers()).at(-1)?.text).toContain('Updates: Rules of this room.')
    const thread = [...codex.threads.values()][0]
    expect(thread.updates[0]).toContain('## Rules of this room')
    expect(thread.updates[0]).toContain('Answer in one sentence.')
    expect(thread.updates[0]).not.toContain('## Your persona')
    // Nothing changed since: no update.
    await post('what do you get again')
    await idle()
    expect(thread.updates).toHaveLength(1)
  })

  it('asks for a sentence before each step, and tells a running session when the switch goes off', async () => {
    const step = 'write one short sentence on what you do now.'
    await setUp()
    await post('Hello Nova!')
    await idle()
    const thread = [...codex.threads.values()][0]
    expect(thread.developer).toContain(step)
    await store.saveSettings({ stepSentences: false })
    await post('what do you get')
    await idle()
    expect((await answers()).at(-1)?.text).toContain('Updates: Participants of this room.')
    expect(thread.updates[0]).toContain('## Participants of this room')
    expect(thread.updates[0]).not.toContain(step)
  })

  it('runs commands in the sandbox without a card', async () => {
    await setUp()
    await post('run a command')
    await idle()
    expect((await answers()).at(-1)?.text).toBe('The command printed hello.')
    const tool = (await log()).find((e) => e.kind === 'tool')
    expect(tool?.text).toContain('Ran a command')
    expect(tool?.text).toContain('echo hello')
    expect(tool?.text).toContain('hello')
  })

  it('asks before a command without sandbox and remembers “Always allow”', async () => {
    await setUp({ sandbox: false })
    await post('run a command')
    const turn = await card()
    const request = turn.approvals[0]
    expect(request.tool).toBe('Bash')
    expect(request.detail).toBe('echo hello')
    expect(request.reason).toBe('Without a sandbox, commands need your approval.')
    expect(request.always?.label).toBe('Always allow for Nova')
    expect(request.always?.covers).toBe('commands that start with “echo hello”')
    await engine.decide(turn.id, request.id, 'always')
    await idle()
    expect((await answers()).at(-1)?.text).toBe('The command printed hello.')
    expect((await store.listPersonas()).find((p) => p.id === 'nova')?.allowedCommands).toEqual(['Bash(echo hello:*)'])
    // Now the command needs no card.
    await post('run a command once more')
    await idle()
    expect((await answers()).at(-1)?.text).toBe('The command printed hello.')
  })

  it('runs a command without sandbox and without a card while the persona works freely', async () => {
    // The sandbox switch stays on, but does not count while it works freely.
    await setUp({ workFreely: true })
    await post('run a command')
    await idle()
    expect((await answers()).at(-1)?.text).toBe('The command printed hello.')
    expect((await log()).some((e) => e.kind === 'approval')).toBe(false)
    expect(codex.locked).toBeNull()
  })

  it('denies a command for a persona that may not run commands, without a card', async () => {
    await setUp({ sandbox: false, rights: 'write', allowedCommands: ['Bash(echo hello:*)'] })
    await post('run a command')
    await idle()
    expect((await answers()).at(-1)?.text).toBe('Understood, I carry on without the command.')
    expect((await log()).some((e) => e.kind === 'approval' || e.kind === 'tool')).toBe(false)
  })

  it('says how to sign in when Codex is not signed in', async () => {
    await setUp()
    codex.signedIn = false
    await post('Hello?')
    await idle()
    expect((await notes()).at(-1)).toBe('Nova could not answer because Codex is not signed in with ChatGPT. Sign in under Settings and post again.')
  })

  it('reports a sign-in that expired during the turn', async () => {
    await setUp()
    await post('fail login please')
    await idle()
    expect((await notes()).at(-1)).toContain('Codex is not signed in with ChatGPT')
  })

  it('needs the Windows sandbox for a persona with the sandbox switch on', async () => {
    engine.shutdown()
    engine = makeEngine('win32')
    codex.sandboxReady = false
    await setUp()
    await post('Hello?')
    await idle()
    expect((await notes()).at(-1)).toBe(
      'Nova could not answer: The Codex sandbox is not set up on this computer yet. Set it up under Settings, or switch off the sandbox in the profile of Nova.'
    )
    // A persona that only talks runs nothing and needs no sandbox.
    await store.updatePersona('nova', { ...(await store.listPersonas()).find((p) => p.id === 'nova'), rights: 'talk' })
    await post('Hello again?')
    await idle()
    expect((await answers()).at(-1)?.text).toBe('Hello, this is Nova. I read your post.')
  })

  it('keeps the folders no AI may reach from the commands in the sandbox', async () => {
    // The app's folders: its program with Codex's program in it, its folder in AppData with Codex's folder in it.
    const program = path.join(base, 'app')
    const codexProgram = path.join(program, 'node_modules', '@openai', 'codex-linux-x64')
    const appData = path.join(base, 'appdata')
    const home = path.join(appData, 'codex')
    for (const folder of [path.join(program, 'out'), codexProgram, path.join(appData, 'Local Storage'), path.join(home, 'sessions'), path.join(home, 'tmp'), path.join(home, '.sandbox-bin')]) {
      await mkdir(folder, { recursive: true })
    }
    await writeFile(path.join(home, 'auth.json'), '{}')
    await writeFile(path.join(home, 'state_5.sqlite'), '')
    // Electron's lock against a second start, which the app keeps open
    await writeFile(path.join(appData, 'lockfile'), '')
    engine.shutdown()
    store = new Store(base, [
      { folder: program, name: 'the program folder of the app' },
      { folder: appData, name: 'the folder of the app in your user profile' }
    ])
    await store.init()
    engine = makeEngine('linux', { home, program: [codexProgram], inUse: [path.join(appData, 'lockfile')] })
    await setUp()
    // An old copy of the chat that an earlier version wrote into the work folder
    const { workFolder } = (await store.listTopics())[0]
    await mkdir(path.join(workFolder, 'Log', 'main'), { recursive: true })
    await writeFile(path.join(workFolder, 'Log', 'main', '2026-12.md'), '# Log · Main room · Topic · December 2026\n')
    await post('what do you get')
    await idle()
    expect((await answers()).at(-1)?.text).toContain('Tools: commands (workspace-write, ')
    const locked = codex.locked ?? []
    for (const p of [path.join(base, 'data'), path.join(program, 'out'), path.join(appData, 'Local Storage'), path.join(home, 'sessions'), path.join(home, 'auth.json'), path.join(home, 'state_5.sqlite')]) {
      expect(locked).toContain(p)
    }
    // Codex runs its program from its folder in the program folder, and its sandbox needs its helpers.
    for (const p of [program, codexProgram, appData, home, path.join(home, 'tmp'), path.join(home, '.sandbox-bin')]) expect(locked).not.toContain(p)
    // MXC cannot start with a file in the lock that the app keeps open.
    expect(locked).not.toContain(path.join(appData, 'lockfile'))
    // The old copy of the chat in the work folder, but not the work folder itself
    expect(locked).toContain(path.join(workFolder, 'Log'))
    expect(locked).not.toContain(workFolder)
  })

  it('opens the private folder to a persona that may read it', async () => {
    await setUp({ privateAccess: true })
    await post('Hello Nova!')
    await idle()
    const locked = codex.locked ?? []
    expect(locked).toContain(path.join(base, 'data', 'personas'))
    expect(locked).toContain(path.join(base, 'data', 'topics'))
    expect(locked).not.toContain(path.join(base, 'data'))
    expect(locked).not.toContain(path.join(base, 'data', 'private'))
  })

  it('has no lock without the sandbox', async () => {
    await setUp({ sandbox: false })
    await post('Hello Nova!')
    await idle()
    expect((await answers()).at(-1)?.text).toBe('Hello, this is Nova. I read your post.')
    expect(codex.locked).toBeNull()
  })

  it('locks on Windows only with the sandbox set up with administrator rights', async () => {
    engine.shutdown()
    engine = makeEngine('win32')
    codex.sandboxMode = 'unelevated'
    await setUp()
    await post('Hello Nova!')
    await idle()
    expect((await answers()).at(-1)?.text).toBe('Hello, this is Nova. I read your post.')
    expect(codex.locked).toBeNull()
    codex.sandboxMode = 'elevated'
    await post('And now?')
    await idle()
    expect(codex.locked).toContain(path.join(base, 'data'))
  })

  it('locks on Windows with MXC, without a setup', async () => {
    engine.shutdown()
    engine = makeEngine('win32', { mxc: async () => true })
    codex.sandboxReady = false
    codex.mxc = true
    await setUp()
    await post('Hello Nova!')
    await idle()
    expect((await answers()).at(-1)?.text).toBe('Hello, this is Nova. I read your post.')
    expect(codex.locked).toContain(path.join(base, 'data'))
  })

  it('does not start the turn when Codex does not take the lock', async () => {
    await setUp()
    codex.takesProfiles = false
    await post('Hello Nova!')
    await idle()
    expect(await answers()).toHaveLength(0)
    expect((await notes()).at(-1)).toBe('Nova could not answer: Codex did not take the lock for the folders no AI may reach, so the turn did not start.')
  })

  it('gives a black box only its name, no tools and no web', async () => {
    await setUp({}, { blackBox: true })
    await post('what do you get')
    await idle()
    const text = (await log()).filter((e) => e.kind === 'message' && e.author !== 'user').at(-1)?.text ?? ''
    expect(text).toContain('Instructions: "You are Nova."')
    expect(text).toContain('Tools: none')
    expect(text).toContain('Web: disabled')
    expect(text).toContain('Message: "what do you get"')
  })

  it('stops a Codex turn', async () => {
    await setUp()
    await post('take your time')
    await waitFor(() => engine.liveTurns().find((t) => t.text.startsWith('Working on it')), 'the slow answer')
    expect(engine.stopAll()).toBe(1)
    await idle()
    expect((await notes()).at(-1)).toBe('Nova was stopped.')
  })

  it('starts a new session when Codex lost the old one or it belongs to Claude Code', async () => {
    await setUp()
    const room = store.roomFolder(topicId, 'main')
    await saveSession(room, 'nova', { session: 'gone', lastSeen: '', updated: '', provider: 'openai' })
    await post('Are you there?')
    await idle()
    const record = await readSession(room, 'nova')
    expect(record?.session).not.toBe('gone')
    expect((await answers()).length).toBe(1)
    // A session of Claude Code is not resumed in Codex.
    await saveSession(room, 'nova', { session: 'claude-session', lastSeen: '', updated: '' })
    await post('Still there?')
    await idle()
    expect(codex.threads.has('claude-session')).toBe(false)
    expect((await readSession(room, 'nova'))?.provider).toBe('openai')
  })
})

describe('tools of the app through Codex', () => {
  it('keeps a note and starts again when a session has other tools', async () => {
    await setUp()
    await post('remember personal: Prefers tables.')
    await idle()
    expect((await answers()).at(-1)?.text).toBe('Done. Noted in your own memory.')
    const note = (await log()).find((e) => e.kind === 'memory')
    expect(note).toMatchObject({ author: 'nova', memory: { action: 'note', target: 'personal' } })
    const room = store.roomFolder(topicId, 'main')
    const record = await readSession(room, 'nova')
    expect(record?.tools).toBe('3:change_note,look_up,read_memory,record_decision,remember')
    // In the app's own namespace, which Codex offers the model as calls of their own.
    expect(codex.threads.get(record!.session)?.tools).toEqual(
      ['remember', 'change_note', 'read_memory', 'look_up', 'record_decision'].map((name) => ({ namespace: 'opergent', name }))
    )
    // A session from before the tools (or with others) is not resumed: Codex keeps the tools a session started with.
    await saveSession(room, 'nova', { ...record!, tools: undefined })
    await post('Hello again.')
    await idle()
    const next = await readSession(room, 'nova')
    expect(next?.session).not.toBe(record?.session)
    expect(next?.tools).toBe(record?.tools)
    // Without remember among its old tools it could keep no notes: it starts again without a line.
    expect((await log()).some((e) => e.kind === 'system' && e.text.includes('tools of the app changed'))).toBe(false)
  })

  it('keeps notes in the old session before it starts again with new tools', async () => {
    await setUp()
    await post('Hello.')
    await idle()
    const room = store.roomFolder(topicId, 'main')
    const old = (await readSession(room, 'nova'))!
    // The tools of an earlier version of the app, remember among them.
    await saveSession(room, 'nova', { ...old, tools: '2:change_note,look_up,read_memory,record_decision,remember' })
    await post('Hello again.')
    await idle()
    const entries = await log()
    const note = entries.find((e) => e.kind === 'memory' && e.author === 'nova')
    expect(note).toMatchObject({ memory: { action: 'note', target: 'topic' } })
    const line = entries.find((e) => e.kind === 'system' && e.text.includes('tools of the app changed'))
    expect(line?.text).toBe('The tools of the app changed, so Nova starts a new session in this room.')
    expect(line?.tokens?.input).toBeGreaterThan(0)
    // The notes come in the old session, then the answer in a new one with the tools of now.
    expect(await store.turnContext(topicId, 'main', line!.turn!)).toMatchObject({ reason: 'session-end', resumed: true, prompt: toolsEndPrompt() })
    const answer = entries.filter((e) => e.kind === 'message' && e.author === 'nova').at(-1)!
    expect(entries.indexOf(note!)).toBeLessThan(entries.indexOf(answer))
    expect(answer.text).toBe('Hello, this is Nova. I read your post.')
    const next = await readSession(room, 'nova')
    expect(next?.session).not.toBe(old.session)
    expect(next?.tools).toBe(old.tools)
  })

  it('gives a black box no tools of the app', async () => {
    await setUp({}, { blackBox: true })
    await post('remember topic: Something.')
    await idle()
    expect((await answers()).at(-1)?.text).toBe('The tool said no: unsupported call: remember')
    expect((await log()).some((e) => e.kind === 'memory')).toBe(false)
  })
})
