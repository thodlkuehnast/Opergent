import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Archivist } from '../../src/main/agents/archivist'
import { ArchivistChat, chatTranscript } from '../../src/main/agents/archivistChat'
import { createFakeChat } from '../../src/main/agents/apichat/fake'
import { createFakeCodex, fakeCodexState } from '../../src/main/agents/codex/fake'
import { createFakeQuery } from '../../src/main/agents/fake'
import { DEFAULT_ARCHIVIST } from '../../src/main/store/archivist'
import { pinnedIds } from '../../src/main/store/decisions'
import { readFileAt, readFileHistory, readHistory, withHistory } from '../../src/main/store/history'
import { formatEntry, parseLog } from '../../src/main/store/log'
import { defaultPersonaInput } from '../../src/main/store/personas'
import { Store } from '../../src/main/store/store'
import { foldDiff, lineDiff } from '../../src/shared/diff'
import type { ArchivistChatLive, ArchivistChatState, LogEntry } from '../../src/shared/types'

describe('the lines a proposal changes', () => {
  it('finds the lines that go and come and folds the ones that stay', () => {
    const before = ['# Memory', '', '- One.', '- Two.', '- Three.', '- Four.', '- Five.', '- Six.'].join('\n')
    const after = ['# Memory', '', '- One.', '- Two.', '- Three.', '- Four.', '- 5.', '- Six.', '- Seven.'].join('\n')
    const lines = lineDiff(before, after)
    expect(lines.filter((l) => l.kind !== 'same')).toEqual([
      { kind: 'removed', text: '- Five.' },
      { kind: 'added', text: '- 5.' },
      { kind: 'added', text: '- Seven.' }
    ])
    expect(foldDiff(lines, 1)).toEqual([
      { kind: 'gap', count: 5 },
      { kind: 'same', text: '- Four.' },
      { kind: 'removed', text: '- Five.' },
      { kind: 'added', text: '- 5.' },
      { kind: 'same', text: '- Six.' },
      { kind: 'added', text: '- Seven.' }
    ])
    expect(lineDiff('', 'New.')).toEqual([{ kind: 'added', text: 'New.' }])
  })
})

describe('what the chat keeps', () => {
  it('keeps proposals and what became of them in the log', () => {
    const entry: LogEntry = {
      id: 'e-20261202-120000000-abcd',
      kind: 'system',
      time: '2026-12-02T12:00:00.000+01:00',
      room: 'chat-20261202-115900000-wxyz',
      author: 'archivist',
      authorName: 'Archivist',
      keywords: [],
      text: 'Proposal 1: a change of the own memory of Mira',
      proposal: { number: 1, key: 'persona:mira', file: '', label: 'the own memory of Mira', reason: 'No more tea -->', before: '- Tea.\n- Blue.', after: '- Blue.' }
    }
    const outcome: LogEntry = { ...entry, id: 'e-20261202-120100000-efgh', proposal: undefined, outcome: { proposal: 1, result: 'applied' }, text: 'Applied.' }
    const parsed = parseLog(formatEntry(entry) + formatEntry(outcome))
    expect(parsed[0].proposal).toEqual(entry.proposal)
    expect(parsed[1].outcome).toEqual({ proposal: 1, result: 'applied' })
    expect(parsed[1].proposal).toBeUndefined()
  })

  it('tells the archivist what became of its proposals', () => {
    const base = { time: '2026-12-02T12:00:00.000+01:00', room: 'chat-1', keywords: [] }
    const entries: LogEntry[] = [
      { ...base, id: 'a', kind: 'message', author: 'user', authorName: 'Alex', text: 'Remove the tea.' },
      {
        ...base,
        id: 'b',
        kind: 'system',
        author: 'archivist',
        authorName: 'Archivist',
        text: 'Proposal 1',
        proposal: { number: 1, key: 'persona:mira', file: '', label: 'the own memory of Mira', reason: 'Remove the tea.', before: 'a', after: 'b' }
      },
      { ...base, id: 'c', kind: 'system', author: 'app', authorName: 'Opergent', text: 'Applied proposal 1.', outcome: { proposal: 1, result: 'applied' } }
    ]
    expect(chatTranscript(entries)).toBe('[Alex · 2026-12-02 12:00:00]\nRemove the tea.\n\n[Proposal 1 · the own memory of Mira · applied]\nRemove the tea.')
  })
})

describe('the history of one file', () => {
  it('reads the steps of a file and the file as it was', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'opergent-filehistory-'))
    try {
      const author = { name: 'Alex', email: 'alex@example.com' }
      await withHistory(dir, 'all', 'First', author, () => writeFile(path.join(dir, 'Memory.md'), 'One.\n'))
      await withHistory(dir, 'all', 'Other file', author, () => writeFile(path.join(dir, 'Other.md'), 'x\n'))
      await withHistory(dir, 'all', 'Second', author, () => writeFile(path.join(dir, 'Memory.md'), 'Two.\n'))
      const steps = await readFileHistory(dir, 'Memory.md')
      expect(steps.map((s) => s.message)).toEqual(['Second', 'First'])
      expect(await readFileAt(dir, steps[1].hash.slice(0, 10), 'Memory.md')).toBe('One.\n')
      expect(await readFileAt(dir, steps[1].hash, '../Memory.md')).toBeNull()
      expect(await readFileAt(dir, 'HEAD', 'Memory.md')).toBeNull()
      expect(await readFileHistory(dir, '../x')).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('the chat with the archivist', () => {
  let base: string
  let store: Store
  let topicId: string
  let archivist: Archivist
  let chat: ArchivistChat
  const states: ArchivistChatState[] = []
  const lives: (ArchivistChatLive | null)[] = []
  const memoryDir = (id: string) => path.join(base, 'data', 'personas', id, 'memory')
  const topicMemory = () => path.join(memoryDir('mira'), 'topics', topicId, 'Memory.md')
  const decisionsFile = () => path.join(base, 'data', 'topics', topicId, 'DECISIONS.md')

  function make(): ArchivistChat {
    archivist = new Archivist({
      store,
      loadQuery: async () => createFakeQuery({ delayMs: 0 }),
      env: () => ({}),
      codex: { spawn: createFakeCodex(fakeCodexState({ delayMs: 0 })), env: () => ({}), version: '0.0.0', platform: 'linux' },
      apiKey: async (provider) => (provider === 'anthropic' ? 'sk-ant-test' : null),
      chat: createFakeChat({ delayMs: 0 }),
      onStatus: () => undefined
    })
    return new ArchivistChat({
      store,
      ask: (settings, system, prompt, tools, live) => archivist.ask(settings, system, prompt, tools, live),
      onChange: (state) => states.push(state),
      onLive: (live) => lives.push(live)
    })
  }

  /** Sends a message and waits for the answer; the entries of the chat after it. */
  async function say(text: string): Promise<LogEntry[]> {
    await chat.send(text)
    await chat.idle()
    return store.archivistChat()
  }

  const proposals = (entries: LogEntry[]) => entries.filter((e) => e.proposal).map((e) => e.proposal!)

  beforeEach(async () => {
    states.length = 0
    lives.length = 0
    base = await mkdtemp(path.join(os.tmpdir(), 'opergent-archivist-chat-'))
    store = new Store(base)
    await store.init()
    await store.saveSettings({ userName: 'Alex' })
    await store.createPersona({ ...defaultPersonaInput('Mira'), title: 'Architect' })
    await store.createPersona({ ...defaultPersonaInput('Box'), blackBox: true })
    const topic = await store.createTopic({ title: 'Relaunch', description: '', participants: ['mira', 'box'] })
    topicId = topic.id
    await store.openTopic(topicId)
    await writeFile(topicMemory(), '# Mira in the topic Relaunch\n\n- 2026-11-01: Blue logo.\n- 2026-11-02: Short answers.\n')
    chat = make()
  })

  afterEach(async () => {
    chat.shutdown()
    archivist.shutdown()
    await rm(base, { recursive: true, force: true })
  })

  it('answers with what it read, with its tokens, model and effort', async () => {
    const entries = await say('list')
    expect(entries.map((e) => `${e.author}: ${e.kind}`)).toEqual(['user: message', 'archivist: message'])
    const answer = entries[1]
    expect(answer.text).toContain(`- topic:${topicId}:mira · the memory of Mira for the topic “Relaunch”`)
    expect(answer.text).toContain(`- ${topicId}/main · “Main room” in the topic “Relaunch”`)
    // Black boxes are not its to read.
    expect(answer.text).not.toContain('persona:box')
    expect(answer).toMatchObject({ persona: 'archivist', access: 'claude-subscription', model: 'Claude Sonnet 5.5', effort: 'medium' })
    expect(answer.tokens?.input).toBeGreaterThan(0)
    expect(lives.at(-1)).toBeNull()
    expect(states.at(-1)?.live).toBeNull()
    // Its tokens count on the General page like those of its runs.
    const usage = (await store.overview()).usage.find((u) => u.access === 'claude-subscription')
    expect(usage?.byPersona.find((r) => r.personaId === 'archivist')?.name).toBe('Archivist')
  })

  it('proposes a change on a card, and only Apply changes the memory, with every trace', async () => {
    const key = `topic:${topicId}:mira`
    const entries = await say(`remove blue logo from ${key}`)
    const [proposal] = proposals(entries)
    expect(proposal).toMatchObject({ number: 1, key, file: '', label: 'the memory of Mira for the topic “Relaunch”', reason: 'Remove what mentions “blue logo”.' })
    // The card names the model and effort that proposed it; the change takes them along, even after a change of the settings.
    expect(entries.find((e) => e.proposal?.number === 1)).toMatchObject({ author: 'archivist', model: 'Claude Sonnet 5.5', effort: 'medium' })
    await store.saveArchivistSettings({ ...DEFAULT_ARCHIVIST, provider: 'openai', model: 'gpt-6.2-sol', effort: 'low' })
    expect(proposal.after).toBe('# Mira in the topic Relaunch\n\n- 2026-11-02: Short answers.')
    expect(entries.at(-1)?.text).toContain('It waits on a card.')
    // Nothing changed yet.
    expect(await readFile(topicMemory(), 'utf8')).toContain('Blue logo')

    await chat.decide(1, true)
    expect(await readFile(topicMemory(), 'utf8')).toBe('# Mira in the topic Relaunch\n\n- 2026-11-02: Short answers.\n')
    const steps = await readHistory(path.dirname(topicMemory()))
    expect(`${steps[0].author}: ${steps[0].message}`).toBe('Archivist: On your request: Remove what mentions “blue logo”.')
    const logbook = (await store.archivistRuns(1))[0]
    expect(logbook.text).toMatch(/^On your request: Remove what mentions “blue logo”\.\n- Changed the memory of Mira for the topic “Relaunch”: \d+ → \d+ characters$/)
    expect(logbook).toMatchObject({ model: 'Claude Sonnet 5.5', effort: 'medium' })
    const line = (await store.readLog(topicId, 'main')).at(-1)
    expect(line).toMatchObject({ kind: 'memory', author: 'archivist', model: 'Claude Sonnet 5.5', effort: 'medium', memory: { action: 'change', target: 'topic', owner: 'mira' } })
    expect(line?.text.split('\n')[0]).toBe('Changed the memory of Mira for this topic on your request')
    expect((await store.archivistChat()).at(-1)?.outcome).toEqual({ proposal: 1, result: 'applied' })
    await expect(chat.decide(1, false)).rejects.toThrow(/decided already/)

    // It undoes its change on request: the version before it, again on a card.
    const asked = await say(`undo ${key}`)
    const undo = proposals(asked)
    expect(undo[1]).toMatchObject({ number: 2, reason: 'Undo the last change.' })
    expect(asked.find((e) => e.proposal?.number === 2)).toMatchObject({ model: 'GPT-6.2 Sol', effort: 'low' })
    expect(undo[1].after).toContain('Blue logo')
    await chat.decide(2, true)
    expect(await readFile(topicMemory(), 'utf8')).toContain('- 2026-11-01: Blue logo.')
  })

  it('leaves the memory alone when you discard, and when the text changed meanwhile', async () => {
    const key = `topic:${topicId}:mira`
    await say(`remove blue logo from ${key}`)
    await chat.decide(1, false)
    expect(await readFile(topicMemory(), 'utf8')).toContain('Blue logo')
    expect((await store.archivistChat()).at(-1)?.outcome).toEqual({ proposal: 1, result: 'discarded' })

    await say(`remove short answers from ${key}`)
    await writeFile(topicMemory(), '# Mira in the topic Relaunch\n\n- Edited by hand.\n')
    await chat.decide(2, true)
    expect(await readFile(topicMemory(), 'utf8')).toBe('# Mira in the topic Relaunch\n\n- Edited by hand.\n')
    expect((await store.archivistChat()).at(-1)).toMatchObject({ outcome: { proposal: 2, result: 'outdated' } })
  })

  it('does not empty a memory and does not reach black boxes', async () => {
    const cleared = await say(`clear topic:${topicId}:mira`)
    expect(proposals(cleared)).toEqual([])
    expect(cleared.at(-1)?.text).toMatch(/I cannot do that: .*Clear memory/)
    const box = await say('show persona:box')
    expect(box.at(-1)?.text).toContain('There is no memory “persona:box” that you look after.')
  })

  it('changes a decision by its number and keeps its markers', async () => {
    await store.recordDecision(topicId, 'main', 'mira', 'We use the blue logo. It tested best with the team.')
    const pinned = await store.pinnedDecisions(topicId)
    const entries = await say(`shorten decision 1 of decisions:${topicId}`)
    const [proposal] = proposals(entries)
    expect(proposal.after).toContain('We use the blue logo.\n<!-- /decision:')
    expect(proposal.after).not.toContain('It tested best')
    await chat.decide(1, true)
    const text = await readFile(decisionsFile(), 'utf8')
    expect(text).not.toContain('It tested best')
    expect(pinnedIds(text)).toEqual(pinned)
  })

  it('stops an answer, and a new chat starts over', async () => {
    await say('list')
    await chat.send('take your time')
    await new Promise((resolve) => setTimeout(resolve, 50))
    chat.stop()
    await chat.idle()
    expect((await store.archivistChat()).at(-1)?.text).toBe('Stopped.')
    await chat.newChat()
    expect((await store.archivistChat()).map((e) => e.text)).toEqual(['New chat'])
    // The next answer knows nothing of the chat before.
    const entries = await say('hello')
    expect(entries.map((e) => e.text)).toEqual(['New chat', 'hello', 'I read your message. Ask me about the memories.'])
  })

  it('works through Codex as well', async () => {
    await store.saveArchivistSettings({ ...DEFAULT_ARCHIVIST, provider: 'openai', model: 'gpt-6.2-sol', effort: 'low' })
    const entries = await say(`remove blue logo from topic:${topicId}:mira`)
    expect(proposals(entries)).toHaveLength(1)
    expect(entries.at(-1)).toMatchObject({ author: 'archivist', access: 'chatgpt-subscription', model: 'GPT-6.2 Sol', effort: 'low' })
  })

  it('answers on your API key, and its tokens count there', async () => {
    await store.saveArchivistSettings({ ...DEFAULT_ARCHIVIST, auth: 'api-key' })
    const entries = await say(`remove blue logo from topic:${topicId}:mira`)
    expect(proposals(entries)).toHaveLength(1)
    expect(entries.at(-1)).toMatchObject({ author: 'archivist', access: 'anthropic-api', model: 'Claude Sonnet 5.5' })
    const usage = (await store.overview()).usage.find((u) => u.access === 'anthropic-api')
    expect(usage?.byPersona.find((r) => r.personaId === 'archivist')?.name).toBe('Archivist')
  })
})
