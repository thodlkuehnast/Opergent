import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Archivist, editorChange, memoryLimit, memorySize, nextRun } from '../../src/main/agents/archivist'
import { createFakeChat, type FakeChatOptions } from '../../src/main/agents/apichat/fake'
import { createFakeCodex, fakeCodexState } from '../../src/main/agents/codex/fake'
import { createFakeQuery, fakeArchivistUses } from '../../src/main/agents/fake'
import { DEFAULT_ARCHIVIST, intervalMs, normalizeArchivistSettings } from '../../src/main/store/archivist'
import { decisionBlocks, pinnedIds, replaceDecisionTexts, withoutMarkers } from '../../src/main/store/decisions'
import { readHistory } from '../../src/main/store/history'
import { readEntries, setKeywords } from '../../src/main/store/log'
import { defaultPersonaInput } from '../../src/main/store/personas'
import { Store } from '../../src/main/store/store'
import type { ArchivistStatus, LogEntry } from '../../src/shared/types'

describe('the settings of the archivist', () => {
  it('runs with Claude Sonnet 5.5 at medium effort, once a day and when a memory is full', () => {
    expect(DEFAULT_ARCHIVIST).toMatchObject({ provider: 'anthropic', model: 'claude-sonnet-5-5', effort: 'medium', every: 1, unit: 'days', whenFull: true })
    expect(intervalMs(DEFAULT_ARCHIVIST)).toBe(86_400_000)
    expect(intervalMs({ every: 0, unit: 'days' })).toBeNull()
    expect(intervalMs({ every: 30, unit: 'minutes' })).toBe(1_800_000)
  })

  it('checks what comes from the window', () => {
    expect(normalizeArchivistSettings({ provider: 'openai', every: '2', unit: 'hours', whenFull: false })).toMatchObject({
      provider: 'openai',
      model: 'gpt-6.2-sol',
      every: 2,
      unit: 'hours',
      whenFull: false
    })
    expect(() => normalizeArchivistSettings({ every: 5, unit: 'minutes' })).toThrow(/every 10 minutes/)
    expect(() => normalizeArchivistSettings({ every: -1 })).toThrow(/whole number/)
    expect(() => normalizeArchivistSettings({ model: 'a b' })).toThrow(/invalid characters/)
    expect(DEFAULT_ARCHIVIST.auth).toBe('subscription')
    expect(normalizeArchivistSettings({ auth: 'api-key' }).auth).toBe('api-key')
    expect(normalizeArchivistSettings({ auth: 'nonsense' }).auth).toBe('subscription')
  })
})

describe('what the archivist works with', () => {
  const block = (id: string, text: string) => `<!-- decision:${id} -->\n### 2026-12-01 10:00 · Mira · # Main room\n\n${text}\n<!-- /decision:${id} -->`

  it('gives decisions a new text and keeps their markers, headings and the rest of the file', () => {
    const text = `# Decisions\n\nWritten by hand.\n\n${block('e-1', 'Long one. With more.')}\n\n${block('e-2', 'Second.')}\n`
    expect(decisionBlocks(text)).toEqual([
      { id: 'e-1', heading: '### 2026-12-01 10:00 · Mira · # Main room', text: 'Long one. With more.' },
      { id: 'e-2', heading: '### 2026-12-01 10:00 · Mira · # Main room', text: 'Second.' }
    ])
    const next = replaceDecisionTexts(text, new Map([['e-1', 'Short.'], ['gone', 'x']]))
    expect(next).toBe(`# Decisions\n\nWritten by hand.\n\n${block('e-1', 'Short.')}\n\n${block('e-2', 'Second.')}\n`)
    expect(pinnedIds(next)).toEqual(['e-1', 'e-2'])
  })

  it('writes keywords into the log and leaves the rest of it as it is', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'opergent-keywords-'))
    try {
      const marker = (id: string) => `<!-- opergent:entry {"id":"${id}","kind":"message","time":"2026-12-01T10:00:00.000+01:00","room":"main","author":"user","name":"Alex","keywords":[]} -->`
      await writeFile(path.join(dir, '2026-12.md'), `# Log\r\n\r\n${marker('e-20261201-100000000-aaaa')}\r\n### heading\r\n\r\nFirst.\r\n\r\n${marker('e-20261201-100000000-bbbb')}\r\n### heading\r\n\r\nSecond.\r\n`)
      expect(await setKeywords(dir, new Map([['e-20261201-100000000-bbbb', ['zweites', 'second']], ['e-20261101-1-x', ['gone']]]))).toBe(1)
      const entries = await readEntries(dir)
      expect(entries.map((e) => e.keywords)).toEqual([[], ['zweites', 'second']])
      expect(entries.map((e) => e.text)).toEqual(['First.', 'Second.'])
      expect(await readFile(path.join(dir, '2026-12.md'), 'utf8')).toContain('\r\n### heading\r\n\r\nSecond.\r\n')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('knows the fixed sizes and which editor shows a memory', () => {
    expect(memoryLimit({ kind: 'persona' })).toBe(9000)
    expect(memoryLimit({ kind: 'room' })).toBe(2400)
    expect(memorySize({ kind: 'decisions' }, `${block('e-1', 'Twelve chars')}`)).toBe(withoutMarkers(block('e-1', 'Twelve chars')).trim().length)
    expect(editorChange('topic:t1:mira')).toEqual({ key: 'topic:mira', topicId: 't1' })
    expect(editorChange('persona:mira')).toEqual({ key: 'persona:mira', topicId: null })
    expect(editorChange('room:t1:research')).toEqual({ key: 'room:research', topicId: 't1' })
    expect(editorChange('decisions:t1')).toEqual({ key: 'decisions', topicId: 't1' })
  })

  it('stands in for the model in the tests', () => {
    const tidy = fakeArchivistUses('Task: tidy\n<memory>\n# Memory\n\n- 2026-12-01: Blue.\n- 2026-12-02: Blue.\n- Red.\n</memory>')
    expect(tidy).toEqual([{ tool: 'write_memory', input: { text: '# Memory\n\n- 2026-12-01: Blue.\n- Red.' } }])
    expect(fakeArchivistUses('Task: tidy\n<memory>\n# Memory\n\n- Blue.\n</memory>')).toEqual([])
    expect(fakeArchivistUses('Task: icon\n<title>\nGarden\n</title>\n<description>\n(none)\n</description>')).toEqual([
      { tool: 'set_icon', input: { icon: 'sprout', color: 'green', ideas: ['flower-2', 'trees', 'shovel'] } }
    ])
    expect(fakeArchivistUses('Task: icon\n<title>\nMisc\n</title>')[0].input).toMatchObject({ icon: 'folder', color: 'slate' })
  })
})

describe('the archivist at work', () => {
  let base: string
  let store: Store
  let topicId: string
  let archivist: Archivist
  let now = Date.parse('2026-12-01T10:00:00Z')
  const statuses: ArchivistStatus[] = []
  const memoryDir = (id: string) => path.join(base, 'data', 'personas', id, 'memory')
  const topicMemory = () => path.join(memoryDir('mira'), 'topics', topicId, 'Memory.md')
  const decisionsFile = () => path.join(base, 'data', 'topics', topicId, 'DECISIONS.md')

  const requests: NonNullable<FakeChatOptions['requests']> = []
  const keys: Record<string, string> = {}

  function make(options: { provider?: 'openai'; fullDelayMs?: number } = {}): Archivist {
    return new Archivist({
      store,
      loadQuery: async () => createFakeQuery({ delayMs: 0 }),
      env: () => ({}),
      codex: { spawn: createFakeCodex(fakeCodexState({ delayMs: 0 })), env: () => ({}), version: '0.0.0', platform: 'linux' },
      apiKey: async (provider) => keys[provider] ?? null,
      chat: createFakeChat({ delayMs: 0, requests }),
      onStatus: (status) => statuses.push(status),
      now: () => now,
      fullDelayMs: options.fullDelayMs ?? 10
    })
  }

  /** A memory with notes, some of them there twice. */
  const notes = (count: number, width = 0) =>
    Array.from({ length: count }, (_, i) => `- 2026-11-${String((i % 28) + 1).padStart(2, '0')}: Note ${i}${'.'.repeat(width)}`).join('\n')

  async function lastRun(): Promise<LogEntry> {
    const runs = await store.archivistRuns(1)
    return runs[0]
  }

  beforeEach(async () => {
    now = Date.parse('2026-12-01T10:00:00Z')
    statuses.length = 0
    requests.length = 0
    for (const key of Object.keys(keys)) delete keys[key]
    base = await mkdtemp(path.join(os.tmpdir(), 'opergent-archivist-'))
    store = new Store(base)
    await store.init()
    await store.saveSettings({ userName: 'Alex' })
    await store.createPersona({ ...defaultPersonaInput('Mira'), title: 'Architect' })
    await store.createPersona(defaultPersonaInput('Kim'))
    await store.createPersona({ ...defaultPersonaInput('Box'), blackBox: true })
    const topic = await store.createTopic({ title: 'Relaunch', description: '', participants: ['mira', 'kim', 'box'] })
    topicId = topic.id
    await store.openTopic(topicId)
    await store.createRoom(topicId, { name: 'Research', participants: ['mira'], memory: true })
    const box = await store.createTopic({ title: 'Secret', description: '', participants: ['mira'], blackBox: true })
    await store.openTopic(box.id)
    archivist = make()
  })

  afterEach(async () => {
    archivist.shutdown()
    await rm(base, { recursive: true, force: true })
  })

  it('looks after the memories of the personas and topics that are not black boxes', async () => {
    const keys = (await store.archivistMemories()).map((m) => m.key)
    expect(keys).toEqual([
      'persona:kim',
      'persona:mira',
      `decisions:${topicId}`,
      `room:${topicId}:research`,
      `topic:${topicId}:mira`,
      `topic:${topicId}:kim`
    ])
  })

  it('keeps notes that came in meanwhile and leaves a memory alone that changed otherwise', async () => {
    const memory = (await store.archivistMemories()).find((m) => m.key === `topic:${topicId}:mira`)!
    const before = '# Mira in the topic Relaunch\n\n- One.\n- One.\n'
    const meanwhile = `${before}- Two, noted meanwhile.\n`
    await writeFile(topicMemory(), meanwhile)
    const sizes = await store.saveCondensed(memory, before, '- One.', 'tidy')
    // The heading stays, and the new note comes after the archivist's text.
    const after = '# Mira in the topic Relaunch\n\n- One.\n- Two, noted meanwhile.\n'
    expect(await readFile(topicMemory(), 'utf8')).toBe(after)
    expect(sizes).toEqual({ before: meanwhile.length, after: after.length })
    await writeFile(topicMemory(), '# Edited by hand\n')
    expect(await store.saveCondensed(memory, before, '- One.', 'tidy')).toBeNull()
    expect(await readFile(topicMemory(), 'utf8')).toBe('# Edited by hand\n')
    // The edit by hand is kept as a step of its own, after the archivist's.
    const history = await readHistory(path.dirname(topicMemory()))
    expect(history.slice(0, 2).map((h) => `${h.author}: ${h.message}`)).toEqual(['Opergent: Earlier changes', 'Archivist: Tidied up by the archivist'])
    const entry = (await store.readLog(topicId, 'main')).at(-1)
    expect(entry).toMatchObject({ kind: 'memory', author: 'archivist', authorName: 'Archivist', memory: { action: 'condense', target: 'topic', owner: 'mira' } })
    expect(entry?.text).toBe(
      `Removed what was noted twice in the memory of Mira for this topic\n\nFrom ${meanwhile.length} to ${after.length} characters. The earlier text is in the history of the memory.`
    )
  })

  it('condenses what is full, tidies up what changed, shortens decisions and gives keywords, by button', async () => {
    // Mira's own memory is full, her memory for the topic has a note twice.
    const own = `# Memory of Mira\n\n${notes(150, 50)}\n`
    await writeFile(path.join(memoryDir('mira'), 'Memory.md'), own)
    await writeFile(topicMemory(), '# Mira in the topic Relaunch\n\n- 2026-11-01: Blue logo.\n- 2026-11-02: Short answers.\n- 2026-11-03: Blue logo.\n- 2026-11-04: Tea.\n')
    // The decisions are too long.
    for (let i = 0; i < 12; i++) {
      await store.recordDecision(topicId, 'main', 'mira', `Decision ${i} is made. ${'More words about it. '.repeat(90)}`)
    }
    const pinned = await store.pinnedDecisions(topicId)
    await store.postUserMessage(topicId, 'main', 'Which colour should the new logo have?')
    await store.postUserMessage(topicId, 'main', 'ok')

    archivist.runNow()
    await archivist.idle()

    const run = await lastRun()
    expect(run.text.split('\n')[0]).toBe('Run by button:')
    expect(run.text).toMatch(/- Condensed the own memory of Mira: \d+,\d{3} → \d,\d{3} characters, details moved to core\/earlier\.md/)
    expect(run.text).toContain('- Removed what was noted twice in the memory of Mira for the topic “Relaunch”')
    expect(run.text).toMatch(/- Shortened 12 decisions of the topic “Relaunch”: [\d,]+ → [\d,]+ characters/)
    expect(run.text).toContain('- Keywords for 1 post in “Main room” of “Relaunch”')
    expect(run).toMatchObject({ author: 'archivist', persona: 'archivist', access: 'claude-subscription', model: 'Claude Sonnet 5.5', effort: 'medium' })
    expect(run.tokens?.input).toBeGreaterThan(0)

    // The own memory: the newest notes, a pointer and the rest in the memory core.
    const condensed = await readFile(path.join(memoryDir('mira'), 'Memory.md'), 'utf8')
    expect(condensed.length).toBeLessThanOrEqual(memoryLimit({ kind: 'persona' }) * 0.8)
    expect(condensed).toMatch(/^# Memory of Mira\n\n- Earlier notes: core\/earlier\.md\n/)
    expect(condensed).toContain('Note 149')
    expect(await readFile(path.join(memoryDir('mira'), 'core', 'earlier.md'), 'utf8')).toContain('Note 0.')
    expect((await readHistory(memoryDir('mira')))[0]).toMatchObject({ author: 'Archivist', message: 'Condensed by the archivist' })

    expect(await readFile(topicMemory(), 'utf8')).toBe('# Mira in the topic Relaunch\n\n- 2026-11-01: Blue logo.\n- 2026-11-02: Short answers.\n- 2026-11-04: Tea.\n')

    // Every decision is still there and pinned, with its first sentence.
    const decisions = await readFile(decisionsFile(), 'utf8')
    expect(pinnedIds(decisions)).toEqual(pinned)
    expect(decisionBlocks(decisions).map((b) => b.text)).toEqual(Array.from({ length: 12 }, (_, i) => `Decision ${i} is made.`))

    // Keywords for the post with content, none for "ok".
    const posts = (await store.readLog(topicId, 'main')).filter((e) => e.kind === 'message')
    expect(posts.map((p) => p.keywords)).toEqual([['colour', 'should', 'which'], []])
    // The chat of the main room shows what the archivist did there.
    const steps = (await store.readLog(topicId, 'main')).filter((e) => e.author === 'archivist')
    expect(steps.map((e) => e.text.split('\n')[0])).toEqual(['Shortened 12 decisions of this topic', 'Removed what was noted twice in the memory of Mira for this topic'])
    // With the model and effort the archivist worked with.
    for (const step of steps) expect(step).toMatchObject({ model: 'Claude Sonnet 5.5', effort: 'medium' })

    // The General page counts the archivist's tokens.
    const usage = (await store.overview()).usage.find((u) => u.access === 'claude-subscription')
    expect(usage?.byPersona.find((r) => r.personaId === 'archivist')?.name).toBe('Archivist')

    // Nothing changed since: the next run has nothing to do.
    now += 60_000
    archivist.runNow()
    await archivist.idle()
    expect((await lastRun()).text).toBe('Run by button: nothing to do.')
    expect(statuses.at(-1)).toMatchObject({ running: false, activity: '' })
  })

  it('condenses a memory that became full a little later, and only that one', async () => {
    await store.noteMemory(topicId, 'main', 'kim', 'topic', 'Kim likes tea.', 'said so')
    await writeFile(topicMemory(), `# Mira in the topic Relaunch\n\n${notes(160, 50)}\n`)
    const mira = (await store.archivistMemories()).find((m) => m.key === `topic:${topicId}:mira`)!
    // A change by the archivist itself starts nothing.
    await archivist.memoryChanged(mira.key, 'archivist')
    await new Promise((r) => setTimeout(r, 50))
    expect(await store.archivistRuns()).toEqual([])
    await archivist.memoryChanged(mira.key, 'ai')
    await new Promise((r) => setTimeout(r, 50))
    await archivist.idle()
    const run = await lastRun()
    expect(run.text.split('\n')[0]).toBe('A memory was full:')
    expect(run.text).toContain('Condensed the memory of Mira for the topic “Relaunch”')
    expect(run.text).not.toContain('Kim')
    expect(run.text).not.toContain('Keywords')
    expect((await readFile(topicMemory(), 'utf8')).length).toBeLessThan(memoryLimit({ kind: 'topic' }))
    // A run for a full memory does not move the clock of the runs by time.
    expect((await store.archivistState()).lastRun).toBeNull()
  })

  it('waits for “when a memory is full” to be on', async () => {
    await store.saveArchivistSettings({ ...DEFAULT_ARCHIVIST, whenFull: false })
    await writeFile(topicMemory(), `# Mira in the topic Relaunch\n\n${notes(160, 50)}\n`)
    await archivist.memoryChanged(`topic:${topicId}:mira`, 'user')
    await new Promise((r) => setTimeout(r, 50))
    expect(await store.archivistRuns()).toEqual([])
  })

  it('runs by time one interval after it began, then one after its last run', async () => {
    await store.saveArchivistSettings({ ...DEFAULT_ARCHIVIST, every: 2, unit: 'hours' })
    archivist.start()
    await new Promise((r) => setTimeout(r, 20))
    const state = await store.archivistState()
    expect(state.since).toBe('2026-12-01T10:00:00.000Z')
    expect(nextRun(await store.archivistSettings(), state)).toBe('2026-12-01T12:00:00.000Z')
    now = Date.parse('2026-12-01T11:59:00Z')
    await archivist.tick()
    expect(await store.archivistRuns()).toEqual([])
    now = Date.parse('2026-12-01T12:00:30Z')
    await archivist.tick()
    expect((await lastRun()).text.split('\n')[0]).toMatch(/^Run by time/)
    expect((await archivist.status()).nextRun).toBe('2026-12-01T14:00:30.000Z')
    await store.saveArchivistSettings({ ...DEFAULT_ARCHIVIST, every: 0 })
    expect((await archivist.status()).nextRun).toBeNull()
  })

  it('suggests an icon and a color for a topic, with more ideas, and lists it with its runs', async () => {
    const suggestion = await archivist.suggestIcon({ title: 'Relaunch', description: 'The new website of the shop.', blackBox: false })
    expect(suggestion).toEqual({
      name: 'globe',
      color: '#3B82F6',
      ideas: ['layout-template', 'monitor-smartphone', 'rocket', 'panels-top-left', 'megaphone', 'pen-line', 'palette', 'search', 'sparkles']
    })
    const run = await lastRun()
    expect(run).toMatchObject({ kind: 'system', access: 'claude-subscription', effort: 'medium' })
    expect(run.text).toBe('Icon for the topic “Relaunch”: Globe, blue.')
  })

  it('reads only the title of a black box topic', async () => {
    expect(await archivist.suggestIcon({ title: 'Secret', description: 'Our garden.', blackBox: true })).toMatchObject({ name: 'folder', color: '#64748B' })
    expect(await archivist.suggestIcon({ title: 'Secret', description: 'Our garden.', blackBox: false })).toMatchObject({ name: 'sprout', color: '#22C55E' })
  })

  it('says so when no icon comes back, and suggests through Codex as well', async () => {
    await expect(archivist.suggestIcon({ title: 'An unknown icon', description: '', blackBox: false })).rejects.toThrow(
      'The archivist suggested no icon: No icon came back.'
    )
    expect((await lastRun()).text).toBe('Icon for the topic “An unknown icon”: stopped. No icon came back.')
    await store.saveArchivistSettings({ ...DEFAULT_ARCHIVIST, provider: 'openai', model: 'gpt-6.2-sol', effort: 'low' })
    expect(await archivist.suggestIcon({ title: 'Trip to Japan', description: '', blackBox: false })).toMatchObject({ name: 'plane', color: '#EF4444' })
    expect(await lastRun()).toMatchObject({ access: 'chatgpt-subscription', model: 'GPT-6.2 Sol', text: 'Icon for the topic “Trip to Japan”: Plane, red.' })
  })

  it('works through Codex as well', async () => {
    await store.saveArchivistSettings({ ...DEFAULT_ARCHIVIST, provider: 'openai', model: 'gpt-6.2-sol', effort: 'low' })
    await writeFile(topicMemory(), '# Mira in the topic Relaunch\n\n- 2026-11-01: Blue logo.\n- 2026-11-02: Tea.\n- 2026-11-03: Blue logo.\n- 2026-11-04: Maps.\n')
    archivist.runNow()
    await archivist.idle()
    const run = await lastRun()
    expect(run).toMatchObject({ access: 'chatgpt-subscription', model: 'GPT-6.2 Sol', effort: 'low' })
    expect(run.text).toContain('Removed what was noted twice in the memory of Mira for the topic “Relaunch”')
    expect(await readFile(topicMemory(), 'utf8')).not.toMatch(/Blue logo[\s\S]*Blue logo/)
  })

  it('works on your API key directly with the API, without Claude Code or Codex', async () => {
    keys.anthropic = 'sk-ant-test'
    await store.saveArchivistSettings({ ...DEFAULT_ARCHIVIST, auth: 'api-key' })
    expect((await store.archivistSettings()).auth).toBe('api-key')
    await writeFile(topicMemory(), '# Mira in the topic Relaunch\n\n- 2026-11-01: Blue logo.\n- 2026-11-02: Tea.\n- 2026-11-03: Blue logo.\n- 2026-11-04: Maps.\n')
    archivist.runNow()
    await archivist.idle()
    const run = await lastRun()
    expect(run).toMatchObject({ access: 'anthropic-api', model: 'Claude Sonnet 5.5', effort: 'medium' })
    expect(run.tokens?.input).toBeGreaterThan(0)
    expect(run.text).toContain('Removed what was noted twice in the memory of Mira for the topic “Relaunch”')
    expect(await readFile(topicMemory(), 'utf8')).not.toMatch(/Blue logo[\s\S]*Blue logo/)
    expect(requests.length).toBeGreaterThan(0)
    expect(requests.every((r) => r.provider === 'anthropic' && r.apiKey === 'sk-ant-test' && r.model === 'claude-sonnet-5-5')).toBe(true)
    expect(requests[0].system).toMatch(/^You are the archivist of Opergent/)
    expect(requests[0].tools).toContain('write_memory')
  })

  it('suggests icons on the OpenAI API key as well', async () => {
    keys.openai = 'sk-openai-test'
    await store.saveArchivistSettings({ ...DEFAULT_ARCHIVIST, provider: 'openai', auth: 'api-key', model: 'gpt-6.2-sol', effort: 'low' })
    expect(await archivist.suggestIcon({ title: 'Trip to Japan', description: '', blackBox: false })).toMatchObject({ name: 'plane', color: '#EF4444' })
    expect(await lastRun()).toMatchObject({ access: 'openai-api', model: 'GPT-6.2 Sol' })
    expect(requests.map((r) => r.apiKey)).toContain('sk-openai-test')
  })

  it('says so when no API key is saved', async () => {
    await store.saveArchivistSettings({ ...DEFAULT_ARCHIVIST, auth: 'api-key' })
    await writeFile(topicMemory(), '# Mira in the topic Relaunch\n\n- A.\n- B.\n- A.\n- C.\n')
    archivist.runNow()
    await archivist.idle()
    expect((await lastRun()).text).toBe('Run by button: stopped. No Anthropic API key is saved. Save one under Settings, or let the archivist use the subscription.')
    expect(requests).toEqual([])
    expect(await readFile(topicMemory(), 'utf8')).toContain('- A.\n- B.\n- A.')
  })

  it('stops a run when the model cannot be reached, and says why', async () => {
    archivist = new Archivist({
      store,
      loadQuery: async () => createFakeQuery({ delayMs: 0 }),
      env: () => ({}),
      codex: { spawn: null, env: () => ({}), version: '0.0.0', platform: 'linux' },
      onStatus: () => undefined,
      now: () => now
    })
    await store.saveArchivistSettings({ ...DEFAULT_ARCHIVIST, provider: 'openai', model: 'gpt-6.2-sol' })
    await writeFile(topicMemory(), '# Mira in the topic Relaunch\n\n- A.\n- B.\n- A.\n- C.\n')
    archivist.runNow()
    await archivist.idle()
    expect((await lastRun()).text).toBe('Run by button: stopped. Codex is missing.')
    expect(existsSync(topicMemory())).toBe(true)
    expect(await readFile(topicMemory(), 'utf8')).toContain('- A.\n- B.\n- A.')
  })
})
