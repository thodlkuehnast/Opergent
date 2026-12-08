import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readHistory } from '../../src/main/store/history'
import { fold, lookUpEntries, parseLookUp, parseWhen } from '../../src/main/store/lookup'
import { addNote, changeNote, corePath, keepLineEnds, noteDate } from '../../src/main/store/memory'
import { defaultPersonaInput } from '../../src/main/store/personas'
import { saveSession, sessionPersonas } from '../../src/main/store/sessions'
import { Store } from '../../src/main/store/store'
import type { LogEntry } from '../../src/shared/types'

describe('notes in a memory file', () => {
  it('adds dated items after the heading and keeps the list together', () => {
    const first = addNote(null, 'Memory of Mira', 'Likes short answers.', '2026-12-01')
    expect(first).toBe('# Memory of Mira\n\n- 2026-12-01: Likes short answers.\n')
    const second = addNote(first, 'ignored', 'Two lines:\nthe second one', '2026-12-02')
    expect(second).toBe('# Memory of Mira\n\n- 2026-12-01: Likes short answers.\n- 2026-12-02: Two lines:\n  the second one\n')
    expect(addNote('# Memory\n\nSome text.\r\n', 'x', 'New.', '2026-12-03')).toBe('# Memory\n\nSome text.\n\n- 2026-12-03: New.\n')
  })

  it('replaces the one note that contains a piece, in its place and with the new date', () => {
    const memory = [
      '# Mira in the topic Relaunch',
      '',
      '- 2026-12-01: In WSL there is python3.',
      '- 2026-12-01: Open points:',
      '  (1) the logo',
      '  (2) the **texts**',
      '- 2026-12-02: The client prefers blue.',
      ''
    ].join('\n')
    const changed = changeNote(memory, 'in wsl there is', 'Commands run in Git Bash on Windows, without python3.', '2026-12-08')
    expect(changed).toEqual({
      text: memory.replace('- 2026-12-01: In WSL there is python3.', '- 2026-12-08: Commands run in Git Bash on Windows, without python3.'),
      before: '2026-12-01: In WSL there is python3.'
    })
    // A note of several lines, found by a piece across its lines and without the marks of bold text; the new one has lines too.
    expect(changeNote(memory, '(1) the logo (2) the texts', 'Open points:\n(1) the texts', '2026-12-08')).toEqual({
      text: memory.replace('- 2026-12-01: Open points:\n  (1) the logo\n  (2) the **texts**', '- 2026-12-08: Open points:\n  (1) the texts'),
      before: '2026-12-01: Open points:\n(1) the logo\n(2) the **texts**'
    })
    // The heading is no note, and a piece must fit exactly one note.
    expect(changeNote(memory, 'Mira in the topic', 'x', '2026-12-08')).toEqual({ problem: 'none', count: 0 })
    expect(changeNote(memory, '2026-12-01', 'x', '2026-12-08')).toEqual({ problem: 'several', count: 2 })
    expect(changeNote(memory, ' a ', 'x', '2026-12-08')).toEqual({ problem: 'short', count: 0 })
  })

  it('removes a note without leaving two empty lines, also under the headings of the archivist', () => {
    const memory = '# Memory of Mira\r\n\r\n### Work\r\n- Tables over lists.\r\n  - Also in mails.\r\n\r\n- Short answers.\r\n\r\n### People\r\nAlex is the client.\r\n'
    expect(changeNote(memory, 'also in mails', null, '2026-12-08')).toEqual({
      text: '# Memory of Mira\n\n### Work\n\n- Short answers.\n\n### People\nAlex is the client.\n',
      before: 'Tables over lists.\n- Also in mails.'
    })
    expect(changeNote(memory, 'Alex is the client', null, '2026-12-08')).toMatchObject({
      text: '# Memory of Mira\n\n### Work\n- Tables over lists.\n  - Also in mails.\n\n- Short answers.\n\n### People\n'
    })
    expect(changeNote('# Memory of Mira\n\n- 2026-12-01: Only note.\n', 'only note', null, '2026-12-08')).toMatchObject({ text: '# Memory of Mira\n' })
  })

  it('keeps the line ends of the file and finds the date of a time', () => {
    expect(keepLineEnds('a\r\nb', 'a\nb\nc\n')).toBe('a\r\nb\r\nc\r\n')
    expect(keepLineEnds(null, 'a\n')).toBe('a\n')
    expect(noteDate('2026-12-01T20:31:05.123+01:00')).toBe('2026-12-01')
  })

  it('allows only Markdown files inside the memory core', () => {
    expect(corePath('projects.md')).toBe('projects.md')
    expect(corePath('people\\Alex.md')).toBe('people/Alex.md')
    expect(corePath('../secret.md')).toBeNull()
    expect(corePath('.hidden.md')).toBeNull()
    expect(corePath('notes.txt')).toBeNull()
    expect(corePath('a/b/c/d/e.md')).toBeNull()
  })
})

describe('look-up', () => {
  const entry = (id: string, time: string, text: string, kind: LogEntry['kind'] = 'message'): LogEntry => ({
    id,
    kind,
    time,
    room: 'main',
    author: 'mira',
    authorName: 'Mira',
    keywords: id === 'b' ? ['pricing'] : [],
    text
  })
  const entries = [
    entry('a', '2026-11-29T10:00:00.000+01:00', 'We use Markdown for all data.'),
    entry('b', '2026-11-30T14:05:00.000+01:00', 'The price list is ready.'),
    entry('c', '2026-11-30T15:00:00.000+01:00', 'Ran a command: npm test', 'tool'),
    entry('d', '2026-12-01T09:00:00.000+01:00', 'Müller likes the Markdown export.')
  ]

  it('reads days and times as local time', () => {
    expect(parseWhen('2026-11-30', false)).toBe(new Date(2026, 10, 30).getTime())
    expect(parseWhen('2026-11-30', true)).toBe(new Date(2026, 11, 1).getTime() - 1)
    expect(parseWhen('2026-11-30 14:00', true)).toBe(new Date(2026, 10, 30, 14, 1).getTime() - 1)
    expect(() => parseWhen('30.11.2026', false)).toThrow(/2026-11-30/)
    expect(() => parseWhen('2026-02-30', false)).toThrow(/Unknown date/)
    expect(() => parseWhen('2026-11-30 12:99', false)).toThrow(/Unknown time/)
    expect(() => parseWhen('2026-11-30 24:00', true)).toThrow(/Unknown time/)
    expect(() => parseWhen('2026-11-30 12:00:60', false)).toThrow(/Unknown time/)
    expect(parseWhen('2026-11-30 23:59:59', false)).toBe(new Date(2026, 10, 30, 23, 59, 59).getTime())
  })

  it('checks what the AI asks for', () => {
    expect(() => parseLookUp({})).toThrow(/words to look for/)
    expect(parseLookUp({ query: 'Markdown  MÜLLER', limit: 500 })).toEqual({ words: ['markdown', 'muller'], from: null, to: null, limit: 50 })
    expect(() => parseLookUp({ from: '2026-12-01', to: '2026-11-30' })).toThrow(/after the end/)
    expect(fold('Ärger Über')).toBe('arger uber')
  })

  it('finds posts with all words, in the time, newest first up to the limit', () => {
    expect(lookUpEntries(entries, parseLookUp({ query: 'markdown' })).entries.map((e) => e.id)).toEqual(['a', 'd'])
    expect(lookUpEntries(entries, parseLookUp({ query: 'markdown muller' })).entries.map((e) => e.id)).toEqual(['d'])
    // Keywords count; tool output never does.
    expect(lookUpEntries(entries, parseLookUp({ query: 'pricing' })).entries.map((e) => e.id)).toEqual(['b'])
    expect(lookUpEntries(entries, parseLookUp({ query: 'npm' })).total).toBe(0)
    expect(lookUpEntries(entries, parseLookUp({ from: '2026-11-30', to: '2026-11-30' })).entries.map((e) => e.id)).toEqual(['b'])
    const limited = lookUpEntries(entries, parseLookUp({ query: 'the', limit: 1 }))
    expect(limited).toMatchObject({ total: 2, entries: [{ id: 'd' }] })
  })
})

describe('memories of the AIs', () => {
  let base: string
  let store: Store
  let topicId: string
  const memoryDir = (id: string) => path.join(base, 'data', 'personas', id, 'memory')

  beforeEach(async () => {
    base = await mkdtemp(path.join(os.tmpdir(), 'opergent-memory-'))
    store = new Store(base)
    await store.init()
    await store.saveSettings({ userName: 'Alex' })
    await store.createPersona({ ...defaultPersonaInput('Mira'), title: 'Architect' })
    await store.createPersona(defaultPersonaInput('Kim'))
    const topic = await store.createTopic({ title: 'Relaunch', description: '', participants: ['mira', 'kim'] })
    topicId = topic.id
    await store.openTopic(topicId)
    await store.createRoom(topicId, { name: 'Research', participants: ['mira'], memory: true })
  })

  afterEach(async () => {
    await rm(base, { recursive: true, force: true })
  })

  it('keeps a note in the memory for the topic, with a commit and a log entry', async () => {
    const entry = await store.noteMemory(topicId, 'main', 'mira', 'topic', 'Alex wants English texts.', 'Alex said so')
    const file = path.join(memoryDir('mira'), 'topics', topicId, 'Memory.md')
    expect(await readFile(file, 'utf8')).toMatch(/^# Mira in the topic Relaunch\n\n- \d{4}-\d{2}-\d{2}: Alex wants English texts\.\n$/)
    expect(entry).toMatchObject({ kind: 'memory', author: 'mira', authorTitle: 'Architect', memory: { action: 'note', target: 'topic' } })
    expect(entry.text).toBe('Noted in the topic memory:\n\nAlex wants English texts.\n\nReason: Alex said so')
    expect((await store.readLog(topicId, 'main')).at(-1)?.id).toBe(entry.id)
    // The heading the app wrote when Mira was invited comes first, as the text from before the history.
    const history = await readHistory(path.join(memoryDir('mira'), 'topics', topicId))
    expect(history.map((h) => `${h.author}: ${h.message}`)).toEqual(['Mira: Note: Alex said so', 'Opergent: Earlier changes'])
  })

  it('lets an AI change and remove notes of its own memories, with a commit and a log entry each', async () => {
    await store.noteMemory(topicId, 'main', 'mira', 'topic', 'In WSL there is python3.', 'checked')
    await store.noteMemory(topicId, 'main', 'mira', 'topic', 'Alex wants English texts.', 'Alex said so')
    const changed = await store.changeMemoryNote(topicId, 'main', 'mira', 'topic', 'In WSL', 'Commands run in Git Bash.', 'the shell changed')
    const file = path.join(memoryDir('mira'), 'topics', topicId, 'Memory.md')
    expect(await readFile(file, 'utf8')).toMatch(/^# Mira in the topic Relaunch\n\n- \d{4}-\d{2}-\d{2}: Commands run in Git Bash\.\n- \d{4}-\d{2}-\d{2}: Alex wants English texts\.\n$/)
    expect(changed).toMatchObject({ kind: 'memory', author: 'mira', authorTitle: 'Architect', memory: { action: 'note', target: 'topic', change: 'replace' } })
    expect(changed.text).toMatch(/^Changed a note in the topic memory:\n\nCommands run in Git Bash\.\n\nBefore:\n\n> \d{4}-\d{2}-\d{2}: In WSL there is python3\.\n\nReason: the shell changed$/)
    const removed = await store.changeMemoryNote(topicId, 'main', 'mira', 'topic', 'English texts', null, 'no longer true')
    expect(await readFile(file, 'utf8')).toMatch(/^# Mira in the topic Relaunch\n\n- \d{4}-\d{2}-\d{2}: Commands run in Git Bash\.\n$/)
    expect(removed).toMatchObject({ memory: { action: 'note', target: 'topic', change: 'remove' } })
    expect(removed.text).toMatch(/^Removed a note from the topic memory:\n\n> \d{4}-\d{2}-\d{2}: Alex wants English texts\.\n\nReason: no longer true$/)
    // The log keeps what kind of change it was.
    expect((await store.readLog(topicId, 'main')).slice(-2).map((e) => e.memory)).toEqual([
      { action: 'note', target: 'topic', change: 'replace' },
      { action: 'note', target: 'topic', change: 'remove' }
    ])
    const history = await readHistory(path.join(memoryDir('mira'), 'topics', topicId))
    expect(history.slice(0, 2).map((h) => `${h.author}: ${h.message}`)).toEqual(['Mira: Removed a note: no longer true', 'Mira: Changed a note: the shell changed'])
    // Its own memory too; the memory of a room belongs to everyone in it, and a note must be found.
    await store.noteMemory(topicId, 'research', 'mira', 'personal', 'Prefers tables.', 'seen twice')
    await store.changeMemoryNote(topicId, 'research', 'mira', 'personal', 'tables', 'Prefers short lists.', 'asked again')
    expect(await readFile(path.join(memoryDir('mira'), 'Memory.md'), 'utf8')).toContain(': Prefers short lists.')
    await store.noteMemory(topicId, 'research', 'mira', 'room', 'Sources go in /sources.', 'agreed')
    await expect(store.changeMemoryNote(topicId, 'research', 'mira', 'room', 'Sources', null, 'x')).rejects.toThrow(/belongs to everyone in it/)
    await expect(store.changeMemoryNote(topicId, 'main', 'mira', 'topic', 'purple', null, 'x')).rejects.toThrow(
      'No note in your memory for this topic contains “purple”. Give a piece of it as it is written there; read_memory shows the memory in full.'
    )
    await expect(store.changeMemoryNote(topicId, 'research', 'kim', 'topic', 'x', null, 'y')).rejects.toThrow(/no longer in this room/)
  })

  it('keeps the own memory in a history of its own, without the topics', async () => {
    await store.noteMemory(topicId, 'main', 'mira', 'topic', 'For the topic.', 'test')
    await store.noteMemory(topicId, 'main', 'mira', 'personal', 'Prefers tables.', 'seen twice')
    expect(await readFile(path.join(memoryDir('mira'), 'Memory.md'), 'utf8')).toContain('- ')
    const history = await readHistory(memoryDir('mira'))
    expect(history.map((h) => h.message)).toEqual(['Note: seen twice', 'Earlier changes'])
    expect(await readFile(path.join(memoryDir('mira'), '.gitignore'), 'utf8')).toContain('/topics/')
  })

  it('writes to the room memory only where the room has one, and only for its participants', async () => {
    await expect(store.noteMemory(topicId, 'main', 'mira', 'room', 'x', 'y')).rejects.toThrow(/no memory of its own/)
    await store.noteMemory(topicId, 'research', 'mira', 'room', 'Sources go in /sources.', 'agreed')
    const roomMemory = path.join(base, 'data', 'topics', topicId, 'rooms', 'research', 'Memory.md')
    expect(await readFile(roomMemory, 'utf8')).toContain('Sources go in /sources.')
    await expect(store.noteMemory(topicId, 'research', 'kim', 'topic', 'x', 'y')).rejects.toThrow(/no longer in this room/)
    await expect(store.noteMemory(topicId, 'main', 'mira', 'other', 'x', 'y')).rejects.toThrow(/Unknown memory/)
    await expect(store.noteMemory(topicId, 'main', 'mira', 'topic', ' ', 'y')).rejects.toThrow(/note is empty/)
    // The topic's history keeps the room memories and decisions, not the logs.
    const topicDir = path.join(base, 'data', 'topics', topicId)
    expect((await readHistory(topicDir))[0]).toMatchObject({ author: 'Mira', message: 'Note: agreed' })
  })

  it('lets an AI read its memories and its memory core', async () => {
    await mkdir(path.join(memoryDir('mira'), 'core', 'people'), { recursive: true })
    await writeFile(path.join(memoryDir('mira'), 'core', 'people', 'Alex.md'), '# Alex\n\nLikes tea.\n')
    const items = await store.memoryOverview(topicId, 'research', 'mira')
    expect(items.map((i) => i.name)).toEqual(['personal', 'topic', 'room', 'decisions', 'core/people/Alex.md'])
    expect((await store.readOwnMemory(topicId, 'research', 'mira', 'core/people/Alex.md')).text).toBe('# Alex\n\nLikes tea.\n')
    expect((await store.readOwnMemory(topicId, 'main', 'mira', 'personal')).text).toBe('# Memory of Mira\n\n')
    await expect(store.readOwnMemory(topicId, 'main', 'mira', 'room')).rejects.toThrow(/no memory of its own/)
    await expect(store.readOwnMemory(topicId, 'main', 'mira', 'core/../../kim/memory/Memory.md')).rejects.toThrow(/Unknown memory/)
    await expect(store.readOwnMemory(topicId, 'main', 'mira', 'core/missing.md')).rejects.toThrow(/no file/)
  })

  it('records a decision of an AI, which can be taken out and pinned again', async () => {
    const entry = await store.recordDecision(topicId, 'research', 'mira', 'All data stays in Markdown.')
    expect(entry).toMatchObject({ kind: 'memory', memory: { action: 'decision' }, text: 'All data stays in Markdown.' })
    const decisions = path.join(base, 'data', 'topics', topicId, 'DECISIONS.md')
    expect(await readFile(decisions, 'utf8')).toContain('· Mira, Architect · # Research\n\nAll data stays in Markdown.')
    expect(await store.pinnedDecisions(topicId)).toEqual([entry.id])
    expect(await store.unpinDecision(topicId, entry.id)).toEqual([])
    expect(await store.pinDecision(topicId, 'research', entry.id)).toEqual([entry.id])
    const history = await readHistory(path.join(base, 'data', 'topics', topicId))
    expect(history.map((h) => `${h.author}: ${h.message}`)).toEqual([
      'Alex: Decision pinned',
      'Alex: Decision taken out',
      'Mira: Decision recorded',
      'Opergent: Earlier changes'
    ])
  })

  it('posts to the main room from another room, and not from the main room', async () => {
    const post = await store.postToMainRoom(topicId, 'research', 'mira', 'Research is done.', { model: 'Claude Opus 5.5', effort: 'high' })
    const main = await store.readLog(topicId, 'main')
    expect(main.at(-1)).toMatchObject({ id: post.id, kind: 'message', author: 'mira', fromRoom: 'research', model: 'Claude Opus 5.5', effort: 'high', text: 'Research is done.' })
    expect((await store.readLog(topicId, 'research')).at(-1)).toMatchObject({ kind: 'tool', text: 'Wrote to the main room:\n\nResearch is done.' })
    await expect(store.postToMainRoom(topicId, 'main', 'mira', 'Hi')).rejects.toThrow(/main room already/)
  })

  it('keeps an edit from another program as a step of its own before the next change', async () => {
    await store.noteMemory(topicId, 'main', 'mira', 'personal', 'First.', 'one')
    const file = path.join(memoryDir('mira'), 'Memory.md')
    await writeFile(file, (await readFile(file, 'utf8')) + '- Typed in Notepad.\n')
    await store.noteMemory(topicId, 'main', 'mira', 'personal', 'Second.', 'two')
    const history = await readHistory(memoryDir('mira'))
    expect(history.map((h) => `${h.author}: ${h.message}`)).toEqual(['Mira: Note: two', 'Opergent: Earlier changes', 'Mira: Note: one', 'Opergent: Earlier changes'])
  })

  it('commits your edits of a memory, and a memory with only its history counts as empty', async () => {
    const before = await store.participantData(topicId)
    expect(before.find((d) => d.personaId === 'mira')?.memory).toBe(false)
    await store.writeMemory(topicId, `topic:mira`, '# Mira in the topic Relaunch\n\n- Edited by hand.\n')
    const dir = path.join(memoryDir('mira'), 'topics', topicId)
    expect((await readHistory(dir))[0]).toMatchObject({ author: 'Alex', message: 'Edited in the app' })
    expect((await store.participantData(topicId)).find((d) => d.personaId === 'mira')?.memory).toBe(true)
    await store.writeMemory(topicId, `topic:mira`, '# Mira in the topic Relaunch\n')
    expect(existsSync(path.join(dir, '.git'))).toBe(true)
    expect((await store.participantData(topicId)).find((d) => d.personaId === 'mira')?.memory).toBe(false)
  })
})

describe('deleting and clearing', () => {
  let base: string
  let store: Store
  let topicId: string
  let otherId: string
  const memoryDir = (id: string) => path.join(base, 'data', 'personas', id, 'memory')
  const roomDir = (topic: string, room: string) => path.join(base, 'data', 'topics', topic, 'rooms', room)
  const session = (id: string) => ({ session: `s-${id}`, lastSeen: 'e-1', updated: '2026-12-01T20:00:00.000+01:00' })
  const sessionsOf = (topic: string, room: string) => sessionPersonas(roomDir(topic, room))

  beforeEach(async () => {
    base = await mkdtemp(path.join(os.tmpdir(), 'opergent-clear-'))
    store = new Store(base)
    await store.init()
    await store.saveSettings({ userName: 'Alex' })
    await store.createPersona(defaultPersonaInput('Mira'))
    await store.createPersona(defaultPersonaInput('Kim'))
    topicId = (await store.createTopic({ title: 'Relaunch', description: '', participants: ['mira', 'kim'] })).id
    otherId = (await store.createTopic({ title: 'Shop', description: '', participants: ['mira'] })).id
    await store.openTopic(topicId)
    await store.openTopic(otherId)
    await store.createRoom(topicId, { name: 'Research', participants: ['mira'], memory: true })
    await store.noteMemory(topicId, 'main', 'mira', 'topic', 'Relaunch in March.', 'agreed')
    await store.noteMemory(otherId, 'main', 'mira', 'topic', 'Shop opens in May.', 'agreed')
    await store.noteMemory(topicId, 'main', 'mira', 'personal', 'Alex likes tables.', 'seen')
    await mkdir(path.join(memoryDir('mira'), 'core'), { recursive: true })
    await writeFile(path.join(memoryDir('mira'), 'core', 'people.md'), '# People\n')
    for (const room of ['main', 'research']) await saveSession(roomDir(topicId, room), 'mira', session(room))
    await saveSession(roomDir(topicId, 'main'), 'kim', session('kim'))
    await saveSession(roomDir(otherId, 'main'), 'mira', session('other'))
  })

  afterEach(async () => {
    await rm(base, { recursive: true, force: true })
  })

  it('clears the memory for one topic; the old text stays in the history', async () => {
    await store.clearMemory('mira', { topicId, own: false })
    const dir = path.join(memoryDir('mira'), 'topics', topicId)
    expect(await readFile(path.join(dir, 'Memory.md'), 'utf8')).toBe('# Mira in the topic Relaunch\n\n')
    expect((await readHistory(dir)).map((h) => `${h.author}: ${h.message}`)).toEqual(['Alex: Memory cleared', 'Mira: Note: agreed', 'Opergent: Earlier changes'])
    // Its own memory, its core and the other topic stay.
    expect(await readFile(path.join(memoryDir('mira'), 'Memory.md'), 'utf8')).toContain('Alex likes tables.')
    expect(existsSync(path.join(memoryDir('mira'), 'core', 'people.md'))).toBe(true)
    expect(await readFile(path.join(memoryDir('mira'), 'topics', otherId, 'Memory.md'), 'utf8')).toContain('Shop opens in May.')
    // Its sessions in the topic start new, the others keep theirs.
    expect(await sessionsOf(topicId, 'main')).toEqual(['kim'])
    expect(await sessionsOf(topicId, 'research')).toEqual([])
    expect(await sessionsOf(otherId, 'main')).toEqual(['mira'])
    for (const room of ['main', 'research']) {
      expect((await store.readLog(topicId, room)).at(-1)?.text).toBe('Memory of Mira for this topic cleared. Its sessions in this topic start new.')
    }
  })

  it('clears its own memory and core too, on request', async () => {
    await store.clearMemory('mira', { topicId, own: true })
    expect(await readFile(path.join(memoryDir('mira'), 'Memory.md'), 'utf8')).toBe('# Memory of Mira\n\n')
    expect(existsSync(path.join(memoryDir('mira'), 'core'))).toBe(true)
    expect(existsSync(path.join(memoryDir('mira'), 'core', 'people.md'))).toBe(false)
    expect((await readHistory(memoryDir('mira')))[0]).toMatchObject({ author: 'Alex', message: 'Memory cleared' })
    expect(await readFile(path.join(memoryDir('mira'), 'topics', otherId, 'Memory.md'), 'utf8')).toContain('Shop opens in May.')
  })

  it('clears every memory of the persona, also for archived topics', async () => {
    const archived = path.join(memoryDir('mira'), 'topics', 'oldtopic123')
    await mkdir(archived, { recursive: true })
    await writeFile(path.join(archived, 'Memory.md'), '# Mira in the topic Old\n\n- Something old.\n')
    await store.clearMemory('mira', { own: true })
    expect(await readFile(path.join(memoryDir('mira'), 'topics', topicId, 'Memory.md'), 'utf8')).toBe('# Mira in the topic Relaunch\n\n')
    expect(await readFile(path.join(memoryDir('mira'), 'topics', otherId, 'Memory.md'), 'utf8')).toBe('# Mira in the topic Shop\n\n')
    expect(await readFile(path.join(archived, 'Memory.md'), 'utf8')).toBe('# Mira in the topic Old\n\n')
    expect(await readFile(path.join(memoryDir('mira'), 'Memory.md'), 'utf8')).toBe('# Memory of Mira\n\n')
    expect(await sessionsOf(otherId, 'main')).toEqual([])
    expect((await store.readLog(otherId, 'main')).at(-1)?.text).toBe('Memory of Mira cleared: its own and for every topic. Its sessions start new.')
    // Kim is untouched.
    expect(await sessionsOf(topicId, 'main')).toEqual(['kim'])
  })

  it('deletes a topic for good, with the memories for it, but not the work folder', async () => {
    const topic = (await store.listTopics()).find((t) => t.id === topicId)!
    await store.deleteTopic(topicId)
    expect(existsSync(path.join(base, 'data', 'topics', topicId))).toBe(false)
    expect(existsSync(path.join(memoryDir('mira'), 'topics', topicId))).toBe(false)
    expect(existsSync(path.join(memoryDir('kim'), 'topics', topicId))).toBe(false)
    expect(existsSync(topic.workFolder)).toBe(true)
    expect((await store.listTopics()).map((t) => t.id)).toEqual([otherId])
    expect(existsSync(path.join(memoryDir('mira'), 'topics', otherId, 'Memory.md'))).toBe(true)
    await expect(store.deleteTopic(topicId)).rejects.toThrow(/does not exist/)
  })

  it('deletes a persona for good only once it has left every topic', async () => {
    await expect(store.deletePersona('mira')).rejects.toThrow(/still in “Relaunch”, “Shop”/)
    for (const id of [topicId, otherId]) {
      const topic = (await store.listTopics()).find((t) => t.id === id)!
      await store.updateTopic(id, { ...topic, participants: topic.participants.filter((p) => p !== 'mira') })
    }
    expect((await store.listTopics()).every((t) => t.formerParticipants.includes('mira'))).toBe(true)
    await store.deletePersona('mira')
    expect(existsSync(path.join(base, 'data', 'personas', 'mira'))).toBe(false)
    expect((await store.listPersonas()).map((p) => p.id)).toEqual(['kim'])
    expect((await store.listTopics()).some((t) => t.formerParticipants.includes('mira'))).toBe(false)
    expect(await sessionsOf(topicId, 'main')).toEqual(['kim'])
    expect(await sessionsOf(otherId, 'main')).toEqual([])
    // Its posts stay in the logs.
    expect((await store.readLog(topicId, 'main')).some((e) => e.author === 'mira')).toBe(true)
  })

  it('empties the trash at the start', async () => {
    const trash = path.join(base, 'data', '.trash', 'left_over')
    await mkdir(trash, { recursive: true })
    await new Store(base).init()
    expect(existsSync(path.join(base, 'data', '.trash'))).toBe(false)
  })
})
