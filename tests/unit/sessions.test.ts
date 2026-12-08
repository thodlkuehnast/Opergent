import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Archivist, RECAP_TOKENS } from '../../src/main/agents/archivist'
import { buildTurnPrompt, searchEndPrompt, sessionEndPrompt } from '../../src/main/agents/context'
import { AgentEngine, fullShare } from '../../src/main/agents/engine'
import { createFakeCodex, fakeCodexState } from '../../src/main/agents/codex/fake'
import { createFakeQuery } from '../../src/main/agents/fake'
import { readRecap } from '../../src/main/store/archivist'
import { defaultPersonaInput } from '../../src/main/store/personas'
import { readSession, saveSession } from '../../src/main/store/sessions'
import { Store } from '../../src/main/store/store'
import type { LogEntry } from '../../src/shared/types'

// A session that is nearly full ends with notes of the AI, and a new session
// gets the latest posts in full and the archivist's recap of the earlier ones.
// A session of Claude Code also ends after a turn with a web search, with
// notes as well, and goes on when Claude Code condenses it.

let base: string
let store: Store
let engine: AgentEngine
let archivist: Archivist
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

const idle = async () => {
  await waitFor(() => engine.status().running === 0, 'the turns to end')
  await archivist.idle()
}
const log = (): Promise<LogEntry[]> => store.readLog(topicId, 'main', 1000)
const roomDir = () => store.roomFolder(topicId, 'main')

async function post(text: string): Promise<void> {
  await store.postUserMessage(topicId, 'main', text)
  await engine.onUserPost(topicId, 'main', text)
}

beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'opergent-sessions-'))
  store = new Store(base)
  await store.init()
  await store.saveSettings({ userName: 'Alex' })
  await store.createPersona({ ...defaultPersonaInput('Mira'), task: 'Architect' })
  const topic = await store.createTopic({ title: 'Website relaunch', description: '', participants: ['mira'] })
  topicId = topic.id
  await store.openTopic(topicId)
  const query = createFakeQuery({ delayMs: 1 })
  archivist = new Archivist({ store, loadQuery: async () => query, env: () => ({}), onStatus: () => undefined })
  engine = new AgentEngine({
    store,
    loadQuery: async () => query,
    env: () => ({}),
    onEvent: () => undefined,
    onStatus: () => undefined,
    recap: (t, r, before) => archivist.recap(t, r, before)
  })
})

afterEach(async () => {
  engine.shutdown()
  archivist.shutdown()
  await rm(base, { recursive: true, force: true })
})

describe('a session that is full', () => {
  it('counts as full from 80 % of the context window', () => {
    expect(fullShare({ input: 1, output: 1, cache: 1, context: 159_999, contextWindow: 200_000 })).toBeNull()
    expect(fullShare({ input: 1, output: 1, cache: 1, context: 160_000, contextWindow: 200_000 })).toBe(0.8)
    expect(fullShare({ input: 1, output: 1, cache: 1, context: 190_000 })).toBeNull()
    expect(fullShare(null)).toBeNull()
  })

  it('ends after the turn: the AI keeps notes for the topic, and its next turn starts a new session', async () => {
    await post('Please fill the context now.')
    await idle()
    const entries = await log()
    const answer = entries.find((e) => e.kind === 'message' && e.author === 'mira')
    expect(answer?.tokens).toMatchObject({ context: 170_000, contextWindow: 200_000 })
    // The notes come after the answer, through the tool, and only the note of the app says why.
    const note = entries.find((e) => e.kind === 'memory' && e.author === 'mira')
    expect(note?.memory).toEqual({ action: 'note', target: 'topic' })
    expect(note?.text).toContain('Before my new session: we were in the middle of the relaunch.')
    const end = entries.find((e) => e.kind === 'system' && e.text.startsWith('The session of Mira'))
    expect(end?.text).toBe('The session of Mira in this room was 85 % full. Its next turn starts a new session.')
    expect(end?.tokens?.input).toBeGreaterThan(0)
    expect(end?.persona).toBe('mira')
    expect(entries.filter((e) => e.kind === 'message' && e.author === 'mira')).toHaveLength(1)
    expect(entries.map((e) => e.id).indexOf(note!.id)).toBeLessThan(entries.map((e) => e.id).indexOf(end!.id))
    const topicMemory = await readFile(path.join(base, 'data', 'personas', 'mira', 'memory', 'topics', topicId, 'Memory.md'), 'utf8')
    expect(topicMemory).toContain('Before my new session: we were in the middle of the relaunch.')
    expect(await readSession(roomDir(), 'mira')).toBeNull()

    // What Mira saw for the notes: the same session, and why
    const seen = await store.turnContext(topicId, 'main', end!.turn)
    expect(seen.reason).toBe('session-end')
    expect(seen.resumed).toBe(true)
    expect(seen.prompt).toBe(sessionEndPrompt(85))
    expect(seen.earlier.map((turn) => turn.reason)).toEqual(['post'])

    // The next turn starts a new session that knows the notes
    await post('And now?')
    await idle()
    const last = (await log()).filter((e) => e.kind === 'message' && e.author === 'mira').at(-1)!
    const next = await store.turnContext(topicId, 'main', last.turn)
    expect(next.resumed).toBe(false)
    expect(next.prompt).toMatch(/^This is the start of your session in this room\. The latest posts of the room, oldest first:/)
    expect(next.instructions.find((p) => p.text.includes('Before my new session'))).toBeTruthy()
    expect(await readSession(roomDir(), 'mira')).not.toBeNull()
  })

  it('does the same with Codex, in the same thread', async () => {
    await store.createPersona({ ...defaultPersonaInput('Nova'), provider: 'openai', model: 'gpt-6.2-sol' })
    const current = (await store.listTopics()).find((t) => t.id === topicId)!
    await store.updateTopic(topicId, { ...current, participants: ['mira', 'nova'] })
    engine.shutdown()
    const query = createFakeQuery({ delayMs: 1 })
    engine = new AgentEngine({
      store,
      loadQuery: async () => query,
      env: () => ({}),
      codex: { spawn: createFakeCodex(fakeCodexState({ delayMs: 1 })), env: () => ({}), version: '0.0.0', platform: process.platform },
      onEvent: () => undefined,
      onStatus: () => undefined,
      recap: (t, r, before) => archivist.recap(t, r, before)
    })
    await post('@Nova fill the context now.')
    await idle()
    const entries = await log()
    const answer = entries.find((e) => e.kind === 'message' && e.author === 'nova')
    expect(answer?.tokens).toMatchObject({ context: 231_200, contextWindow: 272_000 })
    expect(entries.find((e) => e.kind === 'memory' && e.author === 'nova')?.text).toContain('Before my new session')
    const end = entries.find((e) => e.kind === 'system' && e.text.startsWith('The session of Nova'))!
    expect(end.text).toBe('The session of Nova in this room was 85 % full. Its next turn starts a new session.')
    const seen = await store.turnContext(topicId, 'main', end.turn)
    expect(seen).toMatchObject({ reason: 'session-end', resumed: true, update: null })
    expect(await readSession(roomDir(), 'nova')).toBeNull()
  })

  it('ends a full session of a black box without notes', async () => {
    await store.createPersona({ ...defaultPersonaInput('Box'), blackBox: true })
    const current = (await store.listTopics()).find((t) => t.id === topicId)!
    const topic = await store.updateTopic(topicId, { ...current, participants: ['mira', 'box'] })
    expect(topic.participants).toContain('box')
    await post('@Box fill the context now.')
    await idle()
    const entries = await log()
    expect(entries.some((e) => e.kind === 'memory')).toBe(false)
    expect(entries.find((e) => e.kind === 'system')?.text).toBe('The session of Box in this room was 85 % full. Its next turn starts a new session.')
    expect(await readSession(roomDir(), 'box')).toBeNull()
  })
})

describe('a session after a web search', () => {
  const answers = async (persona: string) => (await log()).filter((e) => e.kind === 'message' && e.author === persona)

  /** Answers the card of the running turn, here the one for the web, and waits for the turn to end. */
  async function decideCard(choice: 'allow' | 'deny'): Promise<void> {
    const turn = await waitFor(() => engine.liveTurns().find((t) => t.approvals.length > 0), 'an approval card')
    await engine.decide(turn.id, turn.approvals[0].id, choice)
    await idle()
  }

  it('ends after a turn of Claude Code with a web page, with notes, and the next turn starts a new session with the latest posts', async () => {
    await post('Hello Mira!')
    await idle()
    const first = (await readSession(roomDir(), 'mira'))!
    await post('Please open the page https://example.com/docs')
    await decideCard('allow')
    expect((await answers('mira')).at(-1)?.text).toBe('The page says: Hello from the page.')
    // In the same session Mira keeps notes for the topic first; the line of the app carries their tokens.
    const entries = await log()
    const note = entries.find((e) => e.kind === 'memory' && e.author === 'mira')
    expect(note?.memory).toEqual({ action: 'note', target: 'topic' })
    const end = entries.find((e) => e.kind === 'system' && e.text.startsWith('The session of Mira'))
    expect(end?.text).toBe('The session of Mira in this room ends because it used the web. Its next turn starts a new session.')
    expect(end?.tokens?.input).toBeGreaterThan(0)
    expect(entries.indexOf(note!)).toBeLessThan(entries.indexOf(end!))
    const notes = await store.turnContext(topicId, 'main', end!.turn!)
    expect(notes).toMatchObject({ reason: 'session-end', resumed: true, prompt: searchEndPrompt() })
    // The record still says what Mira has read, but the session does not go on.
    const ended = await readSession(roomDir(), 'mira')
    expect(ended).toMatchObject({ session: first.session, ended: true, lastSeen: entries.find((e) => e.text.startsWith('Please open'))?.id })

    await post('And what does it mean for us?')
    await idle()
    const next = await store.turnContext(topicId, 'main', (await answers('mira')).at(-1)!.turn!)
    expect(next.resumed).toBe(false)
    expect(next.prompt).toMatch(/^This is the start of your session in this room\. The latest posts of the room, oldest first:/)
    // Its own answer with what the page said is among the latest posts.
    expect(next.prompt).toContain('The page says: Hello from the page.')
    const now = await readSession(roomDir(), 'mira')
    expect(now?.session).not.toBe(first.session)
    expect(now?.ended).toBeUndefined()
  })

  it('ends after a web search too, and a turn that finds nothing new does not start the new session', async () => {
    await post('Please search the web for opening hours')
    await decideCard('allow')
    expect((await log()).some((e) => e.kind === 'tool' && e.text === 'Searched the web for “opening hours”.')).toBe(true)
    expect((await log()).filter((e) => e.kind === 'memory' && e.author === 'mira')).toHaveLength(1)
    const ended = await readSession(roomDir(), 'mira')
    expect(ended?.ended).toBe(true)
    // A turn for posts Mira has read already ends at once, as in a session that goes on.
    await engine.onUserPost(topicId, 'main', 'Please search the web for opening hours')
    await idle()
    expect(await answers('mira')).toHaveLength(1)
    expect(await readSession(roomDir(), 'mira')).toEqual(ended)
  })

  it('goes on when the web page was refused', async () => {
    await post('Please open the page https://example.com/docs')
    await decideCard('deny')
    expect((await readSession(roomDir(), 'mira'))?.ended).toBeUndefined()
    await post('Never mind.')
    await idle()
    expect((await store.turnContext(topicId, 'main', (await answers('mira')).at(-1)!.turn!)).resumed).toBe(true)
  })

  it('goes on in Codex, which keeps only the search in its thread and not what it found', async () => {
    await store.createPersona({ ...defaultPersonaInput('Nova'), provider: 'openai', model: 'gpt-6.2-sol' })
    const current = (await store.listTopics()).find((t) => t.id === topicId)!
    await store.updateTopic(topicId, { ...current, participants: ['mira', 'nova'] })
    engine.shutdown()
    const query = createFakeQuery({ delayMs: 1 })
    engine = new AgentEngine({
      store,
      loadQuery: async () => query,
      env: () => ({}),
      codex: { spawn: createFakeCodex(fakeCodexState({ delayMs: 1 })), env: () => ({}), version: '0.0.0', platform: process.platform },
      onEvent: () => undefined,
      onStatus: () => undefined,
      recap: (t, r, before) => archivist.recap(t, r, before)
    })
    await post('@Nova search the web for opening hours')
    await idle()
    expect((await answers('nova')).at(-1)?.text).toBe('The web says: One result on example.com.')
    expect((await log()).some((e) => e.kind === 'tool' && e.author === 'nova' && e.text === 'Searched the web for “opening hours”.')).toBe(true)
    expect((await readSession(roomDir(), 'nova'))?.ended).toBeUndefined()
    await post('@Nova and now?')
    await idle()
    expect((await store.turnContext(topicId, 'main', (await answers('nova')).at(-1)!.turn!)).resumed).toBe(true)
  })
})

describe('a session that Claude Code condenses', () => {
  it('goes on in the same session, and the chat shows how far Claude Code condensed it', async () => {
    // What the window shows while the turn runs.
    const activities: string[] = []
    engine.shutdown()
    const query = createFakeQuery({ delayMs: 1 })
    engine = new AgentEngine({
      store,
      loadQuery: async () => query,
      env: () => ({}),
      onEvent: (event) => {
        if (event.type === 'turn') activities.push(event.turn.activity)
      },
      onStatus: () => undefined,
      recap: (t, r, before) => archivist.recap(t, r, before)
    })
    await post('Hello Mira!')
    await idle()
    const first = (await readSession(roomDir(), 'mira'))!
    await post('Please condense the session.')
    await idle()
    const entries = await log()
    const line = entries.find((e) => e.kind === 'system' && e.text.startsWith('Claude Code condensed'))
    expect(line?.text).toBe('Claude Code condensed the session of Mira in this room from 371,452 to 23,118 tokens. It goes on in the same session with a summary.')
    // The line comes before the answer of the turn, and nothing else ends: no notes, the same session.
    const answer = entries.filter((e) => e.kind === 'message' && e.author === 'mira').at(-1)!
    expect(entries.indexOf(line!)).toBeLessThan(entries.indexOf(answer))
    expect(entries.some((e) => e.kind === 'memory')).toBe(false)
    const now = await readSession(roomDir(), 'mira')
    expect(now?.session).toBe(first.session)
    expect(now?.ended).toBeUndefined()
    const condensing = activities.indexOf('Condensing its session…')
    expect(condensing).toBeGreaterThan(0)
    expect(activities[condensing + 1]).toBe('Thinking…')
  })
})

describe('a persona that leaves', () => {
  const topicMemory = () => readFile(path.join(base, 'data', 'personas', 'mira', 'memory', 'topics', topicId, 'Memory.md'), 'utf8')

  it('keeps notes in its session when it leaves a room, and the session stays', async () => {
    await store.createRoom(topicId, { name: 'Research', participants: ['mira'], hasMemory: false })
    await store.postUserMessage(topicId, 'research', 'What did you find?')
    await engine.onUserPost(topicId, 'research', 'What did you find?')
    await idle()
    const before = await readSession(store.roomFolder(topicId, 'research'), 'mira')
    expect(before).not.toBeNull()
    await store.updateRoom(topicId, 'research', { name: 'Research', participants: [], hasMemory: false })
    await engine.leave(topicId, [{ roomId: 'research', personaId: 'mira', what: 'room' }])
    await idle()
    const entries = await store.readLog(topicId, 'research', 100)
    const note = entries.find((e) => e.kind === 'memory' && e.author === 'mira')
    expect(note?.memory).toEqual({ action: 'note', target: 'topic' })
    const end = entries.at(-1)!
    expect(end.text).toBe('Mira went through its session here before leaving.')
    expect(end.tokens?.input).toBeGreaterThan(0)
    const seen = await store.turnContext(topicId, 'research', end.turn)
    expect(seen.reason).toBe('session-end')
    expect(seen.resumed).toBe(true)
    expect(seen.prompt).toMatch(/^You have left this room; your session here ends now\./)
    expect(await topicMemory()).toContain('Before my new session')
    expect(await readSession(store.roomFolder(topicId, 'research'), 'mira')).toEqual(before)
  })

  it('keeps notes in each room when it leaves the topic, not without a session', async () => {
    await post('Hello!')
    await idle()
    const current = (await store.listTopics()).find((t) => t.id === topicId)!
    const topic = await store.updateTopic(topicId, { ...current, participants: [], formerParticipants: ['mira'] })
    expect(topic.formerParticipants).toEqual(['mira'])
    await engine.leave(topicId, [
      { roomId: 'main', personaId: 'mira', what: 'topic' },
      { roomId: 'gone', personaId: 'mira', what: 'topic' }
    ])
    await idle()
    const entries = await log()
    expect(entries.filter((e) => e.kind === 'memory' && e.author === 'mira')).toHaveLength(1)
    const seen = await store.turnContext(topicId, 'main', entries.at(-1)!.turn)
    expect(seen.prompt).toMatch(/^You have left this topic, and with it this room; your session here ends now\./)
    expect(await topicMemory()).toContain('Before my new session')
  })
})

describe('the recap of a room', () => {
  /** Posts of yours that fill more than the history a new session gets in full. */
  async function earlierPosts(n: number, from = 1): Promise<void> {
    for (let i = from; i < from + n; i++) {
      await store.postUserMessage(topicId, 'main', `Post ${i} on the relaunch of the website. ${'We talk about colours, fonts and the menu. '.repeat(8)}`)
    }
  }

  it('gives a new session the latest posts in full and the archivist’s recap of the earlier ones', async () => {
    await earlierPosts(60)
    await post('Where do we stand?')
    await idle()
    const entries = await log()
    const answer = entries.filter((e) => e.kind === 'message' && e.author === 'mira').at(-1)!
    const seen = await store.turnContext(topicId, 'main', answer.turn)
    expect(seen.resumed).toBe(false)
    expect(seen.prompt).toMatch(/^This is the start of your session in this room\. First a recap of the earlier posts of the room by the archivist/)
    expect(seen.prompt).toContain('<recap>\n- ')
    expect(seen.prompt).toContain(': Alex: Post 1 on the relaunch of the website.')
    expect(seen.prompt).toContain('</recap>\n\nThe latest posts of the room, oldest first:')
    expect(seen.prompt).not.toContain('not shown')
    expect(seen.prompt).toContain('Where do we stand?')

    // The recap covers the posts up to the first one the session got in full
    const recap = (await readRecap(roomDir()))!
    const first = /The latest posts of the room, oldest first:\n\n\[Alex · [^\]]*\]\n(Post \d+) /.exec(seen.prompt)![1]
    const firstIndex = entries.findIndex((e) => e.text.startsWith(`${first} `))
    const before = entries.slice(0, firstIndex).filter((e) => e.kind === 'message')
    expect(recap.until).toBe(before.at(-1)!.id)
    expect(recap.posts).toBe(before.length)
    expect(recap.text.length).toBeLessThanOrEqual(RECAP_TOKENS * 4)
    const runs = await store.archivistRuns()
    expect(runs[0].text).toBe(`Recap for a new session:\n- Recap of “Main room” in “Website relaunch”: ${before.length} new posts, ${recap.text.length.toLocaleString('en-US')} characters`)
    expect(runs[0].tokens?.input).toBeGreaterThan(0)
    expect(runs[0].access).toBe('claude-subscription')

    // A later new session only folds in what dropped out of the posts it gets in full
    await saveSession(roomDir(), 'mira', null)
    await earlierPosts(3, 61)
    await post('And now?')
    await idle()
    const again = (await readRecap(roomDir()))!
    expect(again.posts).toBeGreaterThan(recap.posts)
    expect(again.text.startsWith(recap.text.split('\n')[0])).toBe(true)
    const newer = (await store.archivistRuns())[0]
    expect(newer.text).toMatch(/^Recap for a new session:\n- Recap of “Main room” in “Website relaunch”: \d new posts?, /)
  })

  it('needs no recap while everything fits, and none in a black box topic', async () => {
    await post('Hello!')
    await idle()
    expect(existsSync(path.join(roomDir(), 'RECAP.md'))).toBe(false)
    expect(await store.archivistRuns()).toEqual([])
    const sealed = await store.createTopic({ title: 'Sealed', description: '', participants: ['mira'], blackBox: true })
    await store.openTopic(sealed.id)
    const entries = await store.readLog(sealed.id, 'main', 10)
    await store.postUserMessage(sealed.id, 'main', 'A post.')
    const last = (await store.readLog(sealed.id, 'main', 10)).at(-1)!
    expect(entries.length).toBeGreaterThanOrEqual(0)
    expect(await archivist.recap(sealed.id, 'main', last.id)).toBeNull()
  })

  it('writes the recap in the first message of a new session only', () => {
    const selection = { posts: [], omitted: 3 }
    expect(buildTurnPrompt(selection, true, { recap: 'Earlier: we chose blue.' })).toBe(
      'This is the start of your session in this room. First a recap of the earlier posts of the room by the archivist of the app, the older the shorter; look_up finds the posts themselves.\n\n<recap>\nEarlier: we chose blue.\n</recap>\n\nThe latest posts of the room, oldest first:\n(none)'
    )
    expect(buildTurnPrompt(selection, true, { recap: null })).toBe(
      'This is the start of your session in this room. The latest posts of the room, oldest first:\n(3 earlier posts are not shown.)\n(none)'
    )
    expect(buildTurnPrompt(selection, false, { recap: 'Earlier: we chose blue.' })).not.toContain('recap')
  })
})
