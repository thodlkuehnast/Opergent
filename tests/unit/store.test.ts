import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readHistory } from '../../src/main/store/history'
import { Store } from '../../src/main/store/store'
import { defaultPersonaInput } from '../../src/main/store/personas'
import { backupSize, isBackupDue, runBackup } from '../../src/main/store/backup'
import { startsProgram } from '../../src/main/store/explorer'
import { folderSize, monthKey } from '../../src/main/store/fsutil'
import { defaultBase } from '../../src/main/store/layout'
import { readSession, saveSession } from '../../src/main/store/sessions'
import { DEFAULT_SUPERVISOR, DEFAULT_SUPERVISOR_RULES } from '../../src/shared/supervisor'

let base: string
let store: Store

beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'opergent-store-'))
  store = new Store(base)
  await store.init()
})

afterEach(async () => {
  await rm(base, { recursive: true, force: true })
})

describe('data folder', () => {
  it('creates the documented layout', async () => {
    expect(existsSync(path.join(base, 'data', 'GENERAL_RULES.md'))).toBe(true)
    expect(existsSync(path.join(base, 'data', 'settings.json'))).toBe(true)
    expect(existsSync(path.join(base, 'data', 'personas'))).toBe(true)
    expect(existsSync(path.join(base, 'data', 'topics'))).toBe(true)
    expect(existsSync(path.join(base, 'data', 'private'))).toBe(true)
    expect(existsSync(path.join(base, 'private'))).toBe(false)
  })

  it('moves private, data_backup and blank of stage 4 to their new places once', async () => {
    const old = await mkdtemp(path.join(os.tmpdir(), 'opergent-old-'))
    try {
      await mkdir(path.join(old, 'data'), { recursive: true })
      await writeFile(path.join(old, 'data', 'GENERAL_RULES.md'), '# Mine\n')
      await mkdir(path.join(old, 'private'))
      await writeFile(path.join(old, 'private', 'diary.md'), '# Diary')
      await mkdir(path.join(old, 'data_backup'))
      await writeFile(path.join(old, 'data_backup', 'GENERAL_RULES.md'), '# Backup')
      await mkdir(path.join(old, 'blank'))
      const moved = new Store(old)
      await moved.init()
      expect(await readFile(path.join(old, 'data', 'private', 'diary.md'), 'utf8')).toBe('# Diary')
      expect(await readFile(path.join(old, 'data', 'backup', 'GENERAL_RULES.md'), 'utf8')).toBe('# Backup')
      expect(existsSync(path.join(old, 'work', 'blank'))).toBe(true)
      for (const gone of ['private', 'data_backup', 'blank']) expect(existsSync(path.join(old, gone))).toBe(false)
      expect(await moved.getRules()).toBe('# Mine\n')

      // A folder whose new place has files already stays where it is, and stays out of reach of the AIs.
      await mkdir(path.join(old, 'private'))
      await writeFile(path.join(old, 'private', 'other.md'), '# Other')
      const again = new Store(old)
      await again.init()
      expect(existsSync(path.join(old, 'private', 'other.md'))).toBe(true)
      expect(await again.protectedFolderOf(path.join(old, 'private', 'other.md'), { privateAccess: false })).toMatchObject({
        name: 'your private folder'
      })
    } finally {
      await rm(old, { recursive: true, force: true })
    }
  })

  it('puts the base folder in Documents, unless the one of earlier versions on the desktop holds data', async () => {
    const documents = path.join(base, 'Documents')
    const desktop = path.join(base, 'Desktop')
    expect(await defaultBase(documents, desktop)).toBe(path.join(documents, 'Opergent'))
    // A folder of that name with only the app in it is not enough.
    await mkdir(path.join(desktop, 'ai_lokal_chatroom', 'app'), { recursive: true })
    expect(await defaultBase(documents, desktop)).toBe(path.join(documents, 'Opergent'))
    await mkdir(path.join(desktop, 'ai_lokal_chatroom', 'data'))
    expect(await defaultBase(documents, desktop)).toBe(path.join(desktop, 'ai_lokal_chatroom'))
  })

  it('keeps existing rules and settings on a second start', async () => {
    await store.saveRules('# General Rules\n\n- Answer in English.')
    await store.saveSettings({ userName: 'Alex' })
    const again = new Store(base)
    await again.init()
    expect(await again.getRules()).toBe('# General Rules\n\n- Answer in English.\n')
    expect(await again.getSettings()).toEqual({ userName: 'Alex', userColor: '#FACC15', voice: 'turbo', notificationButtons: false, stepSentences: true, theme: 'system' })
  })
})

describe('settings', () => {
  it('saves only what is given and checks the color', async () => {
    expect((await store.getSettings()).userColor).toBe('#FACC15')
    await store.saveSettings({ userName: 'Alex' })
    const saved = { userName: 'Alex', userColor: '#3B82F6', voice: 'turbo', notificationButtons: false, stepSentences: true, theme: 'system' }
    expect(await store.saveSettings({ userColor: '#3b82f6' })).toEqual(saved)
    await expect(store.saveSettings({ userColor: 'red' })).rejects.toThrow(/color/)
    expect(await store.getSettings()).toEqual(saved)
    expect((await store.saveSettings({ notificationButtons: true })).notificationButtons).toBe(true)
    await expect(store.saveSettings({ notificationButtons: 'yes' })).rejects.toThrow(/notification/)
    expect((await store.getSettings()).notificationButtons).toBe(true)
  })

  it('keeps the sentence before each step on until you turn it off', async () => {
    expect((await store.getSettings()).stepSentences).toBe(true)
    expect((await store.saveSettings({ stepSentences: false })).stepSentences).toBe(false)
    await expect(store.saveSettings({ stepSentences: 'no' })).rejects.toThrow('Invalid choice for the sentence before each step.')
    expect((await store.saveSettings({ userName: 'Alex' })).stepSentences).toBe(false)
    expect(JSON.parse(await readFile(store.layout.settingsFile, 'utf8')).stepSentences).toBe(false)
    expect((await store.saveSettings({ stepSentences: true })).stepSentences).toBe(true)
  })

  it('keeps the colors of the system until you choose light or dark', async () => {
    expect((await store.getSettings()).theme).toBe('system')
    expect((await store.saveSettings({ theme: 'dark' })).theme).toBe('dark')
    await expect(store.saveSettings({ theme: 'blue' })).rejects.toThrow('Invalid choice for the theme.')
    expect((await store.saveSettings({ userName: 'Alex' })).theme).toBe('dark')
    expect(JSON.parse(await readFile(store.layout.settingsFile, 'utf8')).theme).toBe('dark')
    expect((await store.saveSettings({ theme: 'light' })).theme).toBe('light')
    // A value the app does not know counts as the system's colors.
    await writeFile(store.layout.settingsFile, JSON.stringify({ version: 1, theme: 'sepia' }))
    expect((await store.getSettings()).theme).toBe('system')
  })
})

describe('personas', () => {
  it('creates persona.md and the memory folder', async () => {
    const mira = await store.createPersona({ ...defaultPersonaInput('Mira'), task: 'Architect' })
    expect(mira.id).toBe('mira')
    const dir = path.join(base, 'data', 'personas', 'mira')
    expect(await readFile(path.join(dir, 'persona.md'), 'utf8')).toContain('## Task\nArchitect')
    expect(existsSync(path.join(dir, 'memory', 'Memory.md'))).toBe(true)
    expect(existsSync(path.join(dir, 'memory', 'core'))).toBe(true)
    const second = await store.createPersona(defaultPersonaInput('Mira'))
    expect(second.id).toBe('mira-2')
    expect((await store.listPersonas()).map((p) => p.id)).toEqual(['mira', 'mira-2'])
  })

  it('never hands out reserved ids', async () => {
    expect((await store.createPersona(defaultPersonaInput('Archivist'))).id).toBe('archivist-2')
    expect((await store.createPersona(defaultPersonaInput('User'))).id).toBe('user-2')
    expect((await store.createPersona(defaultPersonaInput('Supervisor'))).id).toBe('supervisor-2')
  })

  it('keeps a persona that has the id of the supervisor from before', async () => {
    const dir = path.join(base, 'data', 'personas', 'supervisor')
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, 'persona.md'), '---\nid: supervisor\nname: Supervisor\n---\n## Task\nWatches the build\n')
    expect((await store.listPersonas()).map((p) => [p.id, p.task])).toEqual([['supervisor', 'Watches the build']])
  })

  it('updates without changing the id', async () => {
    await store.createPersona(defaultPersonaInput('Mira'))
    const updated = await store.updatePersona('mira', { ...defaultPersonaInput('Mira New'), provider: 'openai', model: 'gpt-6.2-astra' })
    expect(updated.id).toBe('mira')
    expect(updated.name).toBe('Mira New')
    expect((await store.listPersonas())[0].model).toBe('gpt-6.2-astra')
  })

  it('archives only personas that are in no topic', async () => {
    await store.createPersona(defaultPersonaInput('Mira'))
    await store.createTopic({ title: 'Website', description: '', participants: ['mira'], workFolder: '' })
    await expect(store.archivePersona('mira')).rejects.toThrow(/Website/)
    await store.createPersona(defaultPersonaInput('Kim'))
    await store.archivePersona('kim')
    expect((await store.listPersonas()).map((p) => p.id)).toEqual(['mira'])
    expect(existsSync(path.join(base, 'data', 'archive', 'personas'))).toBe(true)
  })
})

describe('topics and rooms', () => {
  beforeEach(async () => {
    await store.createPersona(defaultPersonaInput('Mira'))
    await store.createPersona(defaultPersonaInput('Kim'))
  })

  it('creates a topic with work folder, decisions and topic memory', async () => {
    const topic = await store.createTopic({ title: 'Website relaunch', description: 'New site', participants: ['mira'], workFolder: '' })
    expect(topic.id).toMatch(/^[a-z0-9]{12}$/)
    expect(topic.workFolder).toBe(path.join(base, 'work', topic.id))
    expect(existsSync(topic.workFolder)).toBe(true)
    const dir = path.join(base, 'data', 'topics', topic.id)
    expect(await readFile(path.join(dir, 'topic.md'), 'utf8')).toContain('title: Website relaunch')
    expect(existsSync(path.join(dir, 'DECISIONS.md'))).toBe(true)
    expect(existsSync(path.join(base, 'data', 'personas', 'mira', 'memory', 'topics', topic.id, 'Memory.md'))).toBe(true)
    // the main room only appears on the first open
    expect(existsSync(path.join(dir, 'rooms', 'main'))).toBe(false)
    const second = await store.createTopic({ title: 'Website relaunch', description: '', participants: [], workFolder: '' })
    expect(second.id).not.toBe(topic.id)
  })

  it('keeps id and folders when a topic is renamed', async () => {
    const topic = await store.createTopic({ title: 'Website', description: '', participants: ['mira'], workFolder: '' })
    await store.openTopic(topic.id)
    const renamed = await store.updateTopic(topic.id, { title: 'Shop', description: '', participants: ['mira'], workFolder: '' })
    expect(renamed.id).toBe(topic.id)
    expect(renamed.title).toBe('Shop')
    expect(renamed.workFolder).toBe(topic.workFolder)
    expect((await store.listTopics()).map((t) => [t.id, t.title])).toEqual([[topic.id, 'Shop']])
    expect((await store.readLog(topic.id, 'main')).length).toBe(1)
  })

  it('remembers what is always allowed in a topic and for a persona', async () => {
    const topic = await store.createTopic({ title: 'Website', description: '', participants: ['mira'], workFolder: '' })
    await store.addTopicRules(topic.id, ['WebSearch', 'WebFetch(domain:example.com)', 'Bash(ls)', 'WebSearch'])
    expect((await store.listTopics())[0].alwaysAllowed).toEqual(['WebSearch', 'WebFetch(domain:example.com)'])
    const kept = await store.updateTopic(topic.id, {
      title: 'Website',
      description: '',
      participants: ['mira'],
      workFolder: '',
      alwaysAllowed: ['WebSearch']
    })
    expect(kept.alwaysAllowed).toEqual(['WebSearch'])
    const mira = await store.addPersonaCommandRules('mira', ['Bash(npm test:*)', 'WebSearch'])
    expect(mira.allowedCommands).toEqual(['Bash(npm test:*)'])
    expect((await store.listPersonas()).find((p) => p.id === 'mira')?.allowedCommands).toEqual(['Bash(npm test:*)'])
  })

  it('refuses work folders inside the data or private folder', async () => {
    await expect(
      store.createTopic({ title: 'X', description: '', participants: [], workFolder: path.join(base, 'data', 'x') })
    ).rejects.toThrow(/data folder/)
    await expect(
      store.createTopic({ title: 'X', description: '', participants: [], workFolder: path.join(base, 'data', 'private') })
    ).rejects.toThrow(/data folder/)
    await expect(store.createTopic({ title: 'X', description: '', participants: [], workFolder: base })).rejects.toThrow(
      /may not contain the data folder/
    )
    await expect(store.createTopic({ title: 'X', description: '', participants: ['missing'], workFolder: '' })).rejects.toThrow(
      /does not exist/
    )
  })

  it('opens a topic: main room, log entry in data and work folder', async () => {
    const topic = await store.createTopic({ title: 'Website', description: '', participants: ['mira', 'kim'], workFolder: '' })
    const events: string[] = []
    store.onLogEntry((e) => events.push(`${e.roomId}:${e.entry.kind}`))
    const opened = await store.openTopic(topic.id)
    expect(opened.rooms.map((r) => r.id)).toEqual(['main'])
    expect(opened.rooms[0].name).toBe('Main room')
    expect(opened.rooms[0].participants).toEqual(['mira', 'kim'])
    expect(events).toEqual(['main:room'])
    const again = await store.openTopic(topic.id)
    expect(again.rooms).toHaveLength(1)
    expect(events).toHaveLength(1)

    const log = await store.readLog(topic.id, 'main')
    expect(log[0].text).toBe('Main room created. All participants of the topic are here: Mira, Kim.')
    const month = `${monthKey()}.md`
    expect(existsSync(path.join(base, 'data', 'topics', topic.id, 'rooms', 'main', month))).toBe(true)
    // The log is only in data: no copy in the work folder.
    expect(existsSync(path.join(topic.workFolder, 'Log'))).toBe(false)
  })

  it('posts your messages to the log with your name', async () => {
    const topic = await store.createTopic({ title: 'Website', description: '', participants: [], workFolder: '' })
    await store.openTopic(topic.id)
    const anonymous = await store.postUserMessage(topic.id, 'main', 'First')
    expect(anonymous.authorName).toBe('You')
    await store.saveSettings({ userName: 'Alex' })
    const posted = await store.postUserMessage(topic.id, 'main', '  Hello team!\r\nSecond line  ')
    expect(posted.author).toBe('user')
    expect(posted.authorName).toBe('Alex')
    expect(posted.text).toBe('Hello team!\nSecond line')
    const log = await store.readLog(topic.id, 'main')
    expect(log.at(-1)).toEqual(posted)
    await expect(store.postUserMessage(topic.id, 'main', '   ')).rejects.toThrow(/Empty/)
  })

  it('creates and changes rooms and logs it', async () => {
    const topic = await store.createTopic({ title: 'Website', description: '', participants: ['mira', 'kim'], workFolder: '' })
    await store.openTopic(topic.id)
    const room = await store.createRoom(topic.id, { name: 'Design review', participants: ['mira'], memory: true })
    expect(room.id).toBe('design-review')
    expect(room.hasMemory).toBe(true)
    expect(existsSync(path.join(base, 'data', 'topics', topic.id, 'rooms', 'design-review', 'Memory.md'))).toBe(true)
    await expect(store.createRoom(topic.id, { name: 'X', participants: ['missing'], memory: false })).rejects.toThrow(
      /not in the topic/
    )

    const updated = await store.updateRoom(topic.id, 'design-review', { name: 'Design', participants: ['kim'], memory: false })
    expect(updated.name).toBe('Design')
    expect(updated.id).toBe('design-review')
    const log = await store.readLog(topic.id, 'design-review')
    expect(log.map((e) => e.text)).toEqual([
      'Room “Design review” created. Participants: Mira.',
      'Room renamed to “Design”. Participants changed. Added: Kim. Removed: Mira.'
    ])
    expect((await store.listRooms(topic.id)).map((r) => r.id)).toEqual(['main', 'design-review'])
  })

  it('removes personas from rooms when they leave the topic', async () => {
    const topic = await store.createTopic({ title: 'Website', description: '', participants: ['mira', 'kim'], workFolder: '' })
    await store.openTopic(topic.id)
    await store.createRoom(topic.id, { name: 'Design', participants: ['mira', 'kim'], memory: false })
    await store.updateTopic(topic.id, { title: 'Website', description: '', participants: ['kim'], workFolder: topic.workFolder })
    const rooms = await store.listRooms(topic.id)
    expect(rooms.find((r) => r.id === 'design')?.participants).toEqual(['kim'])
    expect(rooms.find((r) => r.id === 'main')?.participants).toEqual(['kim'])
    const mainLog = await store.readLog(topic.id, 'main')
    expect(mainLog.at(-1)?.text).toBe('Topic participants changed. Removed: Mira.')
    const roomLog = await store.readLog(topic.id, 'design')
    expect(roomLog.at(-1)?.text).toBe('No longer in this room because they left the topic: Mira.')
    // nothing is deleted: Mira's topic memory stays
    expect(existsSync(path.join(base, 'data', 'personas', 'mira', 'memory', 'topics', topic.id, 'Memory.md'))).toBe(true)
  })

  it('keeps a participant with data grey and deletes its data only on request', async () => {
    const topic = await store.createTopic({ title: 'Website', description: '', participants: ['mira', 'kim'], workFolder: '' })
    await store.openTopic(topic.id)
    const roomDir = store.roomFolder(topic.id, 'main')
    await saveSession(roomDir, 'mira', { session: 's-1', lastSeen: '', updated: '' })
    const target = await store.roomTarget(topic.id, 'main')
    await store.appendToRoom(target.topic, target.room, { kind: 'message', author: 'mira', authorName: 'Mira', text: 'Hi' })
    const memory = path.join(base, 'data', 'personas', 'mira', 'memory', 'topics', topic.id)

    // Kim left nothing behind and simply goes; Mira turns grey and keeps her data.
    const left = await store.updateTopic(topic.id, { title: 'Website', description: '', participants: [], workFolder: '' })
    expect(left.participants).toEqual([])
    expect(left.formerParticipants).toEqual(['mira'])
    expect(await store.participantData(topic.id)).toEqual([{ personaId: 'mira', memory: false, sessions: 1, posts: 1 }])
    expect(existsSync(memory)).toBe(true)

    // Back in the topic, she is no longer grey; out again, grey again.
    const back = await store.updateTopic(topic.id, { title: 'Website', description: '', participants: ['mira'], workFolder: '' })
    expect(back.formerParticipants).toEqual([])
    await store.updateTopic(topic.id, { title: 'Website', description: '', participants: [], workFolder: '' })

    // Deleted for good: memory and sessions go, her posts stay.
    const gone = await store.updateTopic(topic.id, {
      title: 'Website',
      description: '',
      participants: [],
      formerParticipants: [],
      deleteData: ['mira'],
      workFolder: ''
    })
    expect(gone.formerParticipants).toEqual([])
    expect(existsSync(memory)).toBe(false)
    expect(await readSession(roomDir, 'mira')).toBeNull()
    const log = await store.readLog(topic.id, 'main')
    expect(log.some((e) => e.author === 'mira' && e.text === 'Hi')).toBe(true)
    expect(log.at(-1)?.text).toBe('Memory and sessions in this topic deleted for good: Mira. Their posts stay in the log.')
  })

  it('never deletes the data of a current participant', async () => {
    const topic = await store.createTopic({ title: 'Website', description: '', participants: ['mira'], workFolder: '' })
    await store.openTopic(topic.id)
    const roomDir = store.roomFolder(topic.id, 'main')
    await saveSession(roomDir, 'mira', { session: 's-1', lastSeen: '', updated: '' })
    await store.updateTopic(topic.id, { title: 'Website', description: '', participants: ['mira'], deleteData: ['mira'], workFolder: '' })
    expect((await readSession(roomDir, 'mira'))?.session).toBe('s-1')
  })

  it('keeps the reaction rounds of a room, for every AI and for single AIs', async () => {
    const topic = await store.createTopic({ title: 'Website', description: '', participants: ['mira', 'kim'], workFolder: '' })
    await store.openTopic(topic.id)
    const room = await store.createRoom(topic.id, { name: 'Design', participants: ['mira', 'kim'], memory: false })
    expect(room).toMatchObject({ reactions: 1, reactionsBy: {} })
    const file = path.join(base, 'data', 'topics', topic.id, 'rooms', 'design', 'room.md')
    // The default is not written into the file.
    expect(await readFile(file, 'utf8')).not.toMatch(/reactions/)

    // Numbers equal to the one for every AI, and AIs outside the room, are left out.
    const saved = await store.setRoomReactions(topic.id, 'design', { all: 2, by: { mira: 4, kim: 2, lena: 1 } })
    expect(saved).toMatchObject({ reactions: 2, reactionsBy: { mira: 4 } })
    expect(await readFile(file, 'utf8')).toMatch(/reactions: 2/)
    expect((await store.listRooms(topic.id)).find((r) => r.id === 'design')).toMatchObject({ reactions: 2, reactionsBy: { mira: 4 } })

    await expect(store.setRoomReactions(topic.id, 'design', { all: 6, by: {} })).rejects.toThrow(/whole number from 0 to 5/)
    await expect(store.setRoomReactions(topic.id, 'design', { all: 1.5, by: {} })).rejects.toThrow(/whole number/)
    await expect(store.setRoomReactions(topic.id, 'design', null)).rejects.toThrow(/Invalid reaction rounds/)

    // Quick clicks one after the other: the last one stays.
    await Promise.all([1, 2, 3].map((all) => store.setRoomReactions(topic.id, 'design', { all, by: {} })))
    expect((await store.listRooms(topic.id)).find((r) => r.id === 'design')?.reactions).toBe(3)

    // An AI that leaves the room takes its number along; the room's other settings stay.
    await store.setRoomReactions(topic.id, 'design', { all: 0, by: { mira: 3, kim: 1 } })
    const updated = await store.updateRoom(topic.id, 'design', { name: 'Design', participants: ['kim'], memory: false })
    expect(updated).toMatchObject({ reactions: 0, reactionsBy: { kim: 1 } })
  })

  it('keeps the circle of a room: on or off, its order, who sits out and how many times it goes round', async () => {
    await store.createPersona(defaultPersonaInput('Lena'))
    const topic = await store.createTopic({ title: 'Website', description: '', participants: ['mira', 'kim', 'lena'], workFolder: '' })
    await store.openTopic(topic.id)
    const room = await store.createRoom(topic.id, { name: 'Design', participants: ['mira', 'kim', 'lena'], memory: false })
    expect(room).toMatchObject({ circle: false, circleOrder: ['mira', 'kim', 'lena'], circleOut: [], circles: 1 })
    const file = path.join(base, 'data', 'topics', topic.id, 'rooms', 'design', 'room.md')
    // Nothing of it is written while it is as it comes.
    expect(await readFile(file, 'utf8')).not.toMatch(/circle/)

    // Ids twice or outside the room are left out, and AIs missing in the order come last.
    const saved = await store.setRoomCourse(topic.id, 'design', { circle: true, order: ['lena', 'nova', 'lena', 'mira'], out: ['kim', 'nova', 'kim'], circles: 3 })
    expect(saved).toMatchObject({ circle: true, circleOrder: ['lena', 'mira', 'kim'], circleOut: ['kim'], circles: 3 })
    expect(await readFile(file, 'utf8')).toMatch(/circle: true\ncircle_order:\n {2}- lena\n {2}- mira\n {2}- kim\ncircle_out:\n {2}- kim\ncircles: 3\n/)
    expect((await store.listRooms(topic.id)).find((r) => r.id === 'design')).toMatchObject(saved)
    // What is not given stays.
    expect(await store.setRoomCourse(topic.id, 'design', { circles: 2 })).toMatchObject({ circle: true, circleOrder: ['lena', 'mira', 'kim'], circles: 2 })

    await expect(store.setRoomCourse(topic.id, 'design', { circles: 0 })).rejects.toThrow('The circle goes round a whole number of times from 1 to 5.')
    await expect(store.setRoomCourse(topic.id, 'design', { circles: 6 })).rejects.toThrow(/from 1 to 5/)
    await expect(store.setRoomCourse(topic.id, 'design', { circle: 'yes' })).rejects.toThrow('Invalid choice for the circle.')
    await expect(store.setRoomCourse(topic.id, 'design', { order: 'lena' })).rejects.toThrow('Invalid order of the circle.')
    await expect(store.setRoomCourse(topic.id, 'design', { out: ['mira', 'kim', 'lena'] })).rejects.toThrow(
      'At least one AI of the room takes part in the circle.'
    )
    await expect(store.setRoomCourse(topic.id, 'design', null)).rejects.toThrow('Invalid course of the room.')

    // An AI that leaves the room leaves the circle; the circle stays.
    const updated = await store.updateRoom(topic.id, 'design', { name: 'Design', participants: ['mira', 'kim'], memory: false })
    expect(updated).toMatchObject({ circle: true, circleOrder: ['mira', 'kim'], circleOut: ['kim'], circles: 2 })
    // Off again, the order is kept for the next time.
    expect(await store.setRoomCourse(topic.id, 'design', { circle: false })).toMatchObject({ circle: false, circleOrder: ['mira', 'kim'] })
    // A new AI of the room comes last in the circle.
    const more = await store.updateRoom(topic.id, 'design', { name: 'Design', participants: ['lena', 'mira', 'kim'], memory: false })
    expect(more.circleOrder).toEqual(['mira', 'kim', 'lena'])
  })

  it('keeps rules for each room', async () => {
    const topic = await store.createTopic({ title: 'Website', description: '', participants: ['mira'], workFolder: '' })
    await store.openTopic(topic.id)
    expect(await store.getRoomRules(topic.id, 'main')).toBe('')
    expect(await store.saveRoomRules(topic.id, 'main', '- Be brief.\r\n- No lists.  \n\n')).toBe('- Be brief.\n- No lists.\n')
    expect(await readFile(path.join(base, 'data', 'topics', topic.id, 'rooms', 'main', 'RULES.md'), 'utf8')).toBe(
      '- Be brief.\n- No lists.\n'
    )
    expect(await store.saveRoomRules(topic.id, 'main', '   ')).toBe('')
    await expect(store.saveRoomRules(topic.id, 'missing', 'x')).rejects.toThrow()
    await expect(store.getRoomRules(topic.id, '../x')).rejects.toThrow(/Invalid/)
  })

  it('creates black box topics and keeps them so', async () => {
    const topic = await store.createTopic({ title: 'Box', description: '', participants: ['mira'], workFolder: '', blackBox: true })
    expect(topic.blackBox).toBe(true)
    const updated = await store.updateTopic(topic.id, { title: 'Box 2', description: '', participants: ['mira'], workFolder: '', blackBox: false })
    expect(updated.blackBox).toBe(true)
    expect((await store.listTopics())[0].blackBox).toBe(true)
    expect(await store.blackBoxFolder()).toBe(path.join(base, 'work', 'blank'))
  })

  it('keeps inter-room work and its rounds in topic.md, off and 5 rounds unless you choose otherwise', async () => {
    const plain = await store.createTopic({ title: 'Plain', description: '', participants: ['mira'], workFolder: '' })
    expect(plain).toMatchObject({ interRoom: false, interRoomRounds: 5 })
    const file = (id: string) => readFile(path.join(base, 'data', 'topics', id, 'topic.md'), 'utf8')
    expect(await file(plain.id)).not.toContain('inter_room')
    const input = { title: 'Team', description: '', participants: ['mira', 'kim'], workFolder: '', interRoom: true, interRoomRounds: 'unlimited' }
    const topic = await store.createTopic(input)
    expect(topic).toMatchObject({ interRoom: true, interRoomRounds: null })
    expect(await file(topic.id)).toContain('inter_room: true\ninter_room_rounds: unlimited\n')
    expect((await store.updateTopic(topic.id, { ...input, interRoomRounds: 2 })).interRoomRounds).toBe(2)
    // A number that is no choice of the window counts as the default.
    expect((await store.updateTopic(topic.id, { ...input, interRoomRounds: 3 })).interRoomRounds).toBe(5)
    expect((await store.listTopics()).find((t) => t.id === topic.id)).toMatchObject({ interRoom: true, interRoomRounds: 5 })
    expect((await store.updateTopic(topic.id, { ...input, interRoom: false })).interRoom).toBe(false)
  })

  it('writes the post of an AI to another of its rooms and keeps a line in the room it came from', async () => {
    const topic = await store.createTopic({ title: 'Team', description: '', participants: ['mira', 'kim'], workFolder: '' })
    await store.openTopic(topic.id)
    await store.createRoom(topic.id, { name: 'Office', participants: ['mira', 'kim'], memory: false })
    await store.createRoom(topic.id, { name: 'Lab', participants: ['kim'], memory: false })
    const post = await store.postToRoom(topic.id, 'main', 'office', 'mira', 'Please plan the launch.', { model: 'Claude Opus 5.5', effort: 'high' })
    expect(post).toMatchObject({ kind: 'message', author: 'mira', fromRoom: 'main', model: 'Claude Opus 5.5', effort: 'high', text: 'Please plan the launch.' })
    expect((await store.readLog(topic.id, 'office', 50)).at(-1)?.id).toBe(post.id)
    expect((await store.readLog(topic.id, 'main', 50)).at(-1)).toMatchObject({ kind: 'tool', author: 'mira', text: 'Wrote to the room “Office”:\n\nPlease plan the launch.' })
    await expect(store.postToRoom(topic.id, 'main', 'lab', 'mira', 'Hello')).rejects.toThrow('You do not take part in that room.')
    await expect(store.postToRoom(topic.id, 'office', 'office', 'mira', 'Hello')).rejects.toThrow('You are in this room already')
    await expect(store.postToRoom(topic.id, 'lab', 'main', 'mira', 'Hello')).rejects.toThrow('You are no longer in this room.')
  })

  it('keeps the icon of a topic in topic.md, and the topic keeps it when you save without one', async () => {
    const plain = await store.createTopic({ title: 'Website', description: '', participants: [], workFolder: '' })
    expect(plain).toMatchObject({ icon: '', iconColor: '', iconBy: '', iconIdeas: [] })
    const file = path.join(base, 'data', 'topics', plain.id, 'topic.md')
    expect(await readFile(file, 'utf8')).not.toContain('icon_color')
    const iconChoice = { name: 'globe', color: '#3b82f6', by: 'archivist', ideas: ['rocket', 'globe', 'no-such-icon', 'rocket', 'palette'] }
    const topic = await store.createTopic({ title: 'Shop', description: '', participants: [], workFolder: '', iconChoice })
    expect(topic).toMatchObject({ icon: 'globe', iconColor: '#3B82F6', iconBy: 'archivist', iconIdeas: ['rocket', 'palette'] })
    expect(await readFile(path.join(base, 'data', 'topics', topic.id, 'topic.md'), 'utf8')).toContain(
      'icon: globe\nicon_color: "#3B82F6"\nicon_by: archivist\nicon_ideas:\n  - rocket\n  - palette\n'
    )
    // Saved without an icon, as the window does while you leave it alone.
    const renamed = await store.updateTopic(topic.id, { title: 'Shop 2', description: '', participants: [], workFolder: topic.workFolder })
    expect(renamed).toMatchObject({ title: 'Shop 2', icon: 'globe', iconColor: '#3B82F6', iconBy: 'archivist' })
    // A topic as a whole, with its icon as a name, changes nothing about it either.
    expect(await store.updateTopic(topic.id, { ...renamed, title: 'Shop 3' })).toMatchObject({ title: 'Shop 3', icon: 'globe' })
    const chosen = await store.updateTopic(topic.id, { ...renamed, iconChoice: { name: 'rocket', color: '#A855F7', by: 'you', ideas: ['globe', 'palette'] } })
    expect(chosen).toMatchObject({ icon: 'rocket', iconColor: '#A855F7', iconBy: 'you', iconIdeas: ['globe', 'palette'] })
    expect((await store.listTopics()).find((t) => t.id === topic.id)).toMatchObject({ icon: 'rocket', iconBy: 'you' })
  })

  it('checks the icon from the window', async () => {
    const input = { title: 'Shop', description: '', participants: [], workFolder: '' }
    await expect(store.createTopic({ ...input, iconChoice: { name: 'no-such-icon', color: '#3B82F6', by: 'you', ideas: [] } })).rejects.toThrow(
      'There is no icon “no-such-icon”.'
    )
    await expect(store.createTopic({ ...input, iconChoice: { name: 'globe', color: 'blue', by: 'you', ideas: [] } })).rejects.toThrow(
      'Invalid color of the icon.'
    )
    await expect(store.createTopic({ ...input, iconChoice: 'globe' })).rejects.toThrow('Invalid icon.')
    expect(await store.listTopics()).toEqual([])
  })

  it('gives a topic the icon of the archivist only while it has none, when asked so', async () => {
    const topic = await store.createTopic({ title: 'Website', description: '', participants: [], workFolder: '' })
    const globe = { name: 'globe', color: '#3B82F6', by: 'archivist' as const, ideas: ['rocket'] }
    expect(await store.setTopicIcon(topic.id, globe, true)).toMatchObject({ icon: 'globe', iconBy: 'archivist', iconIdeas: ['rocket'] })
    // You chose one meanwhile: it stays.
    await store.updateTopic(topic.id, { ...topic, iconChoice: { name: 'house', color: '#22C55E', by: 'you', ideas: [] } })
    expect(await store.setTopicIcon(topic.id, globe, true)).toBeNull()
    expect((await store.listTopics())[0]).toMatchObject({ icon: 'house', iconColor: '#22C55E', iconBy: 'you' })
    expect(await store.setTopicIcon(topic.id, globe, false)).toMatchObject({ icon: 'globe' })
    // A topic that is gone does not come back with its icon.
    await store.deleteTopic(topic.id)
    await expect(store.setTopicIcon(topic.id, globe, true)).rejects.toThrow('does not exist')
    expect(existsSync(path.join(base, 'data', 'topics', topic.id))).toBe(false)
  })

  it('keeps the changes to a topic that come at the same time', async () => {
    const topic = await store.createTopic({ title: 'Website', description: '', participants: ['mira'], workFolder: '' })
    await Promise.all([
      store.setTopicIcon(topic.id, { name: 'globe', color: '#3B82F6', by: 'archivist', ideas: [] }, true),
      store.addTopicRules(topic.id, ['WebSearch']),
      store.addTopicRules(topic.id, ['WebFetch(domain:example.com)'])
    ])
    const saved = (await store.listTopics())[0]
    expect(saved.icon).toBe('globe')
    expect([...saved.alwaysAllowed].sort()).toEqual(['WebFetch(domain:example.com)', 'WebSearch'])
  })

  it('archives a topic but leaves the work folder alone', async () => {
    const topic = await store.createTopic({ title: 'Website', description: '', participants: [], workFolder: '' })
    await writeFile(path.join(topic.workFolder, 'note.txt'), 'stays')
    await store.archiveTopic(topic.id)
    expect(await store.listTopics()).toEqual([])
    expect(existsSync(path.join(base, 'data', 'archive', 'topics'))).toBe(true)
    expect(await readFile(path.join(topic.workFolder, 'note.txt'), 'utf8')).toBe('stays')
  })
})

describe('memory', () => {
  it('lists, reads and saves the memories of a topic', async () => {
    await store.createPersona(defaultPersonaInput('Mira'))
    await store.createPersona(defaultPersonaInput('Kim'))
    const topic = await store.createTopic({ title: 'Website', description: '', participants: ['mira'], workFolder: '' })
    await store.openTopic(topic.id)
    await store.createRoom(topic.id, { name: 'Design review', participants: ['mira'], memory: true })
    const files = await store.listMemory(topic.id)
    expect(files.map((f) => f.key)).toEqual(['decisions', 'room:design-review', 'persona:mira', 'topic:mira'])
    expect(files[2].path).toBe(path.join('data', 'personas', 'mira', 'memory', 'Memory.md'))

    expect((await store.readMemory(topic.id, 'persona:mira')).text).toBe('# Memory of Mira\n\n')
    await store.writeMemory(topic.id, 'topic:mira', '# Mira in the topic Website\n\n- Prefers short answers.\n')
    expect(await readFile(path.join(base, 'data', 'personas', 'mira', 'memory', 'topics', topic.id, 'Memory.md'), 'utf8')).toContain(
      'Prefers short answers.'
    )
    await store.writeMemory(topic.id, 'decisions', '# Decisions\n\n- Blue logo.\n')
    expect(await readFile(path.join(base, 'data', 'topics', topic.id, 'DECISIONS.md'), 'utf8')).toContain('Blue logo.')

    // Only memories of the topic: Kim is not in it
    await expect(store.readMemory(topic.id, 'persona:kim')).rejects.toThrow(/does not exist/)
    await expect(store.writeMemory(topic.id, '../../GENERAL_RULES.md', 'x')).rejects.toThrow(/does not exist/)
  })

  it('lists the folders in which a persona keeps memories, and opens only those', async () => {
    await store.createPersona(defaultPersonaInput('Mira'))
    await store.createPersona(defaultPersonaInput('Kim'))
    const website = await store.createTopic({ title: 'Website', description: '', participants: ['mira', 'kim'], workFolder: '' })
    await store.openTopic(website.id)
    await store.createRoom(website.id, { name: 'Design review', participants: ['mira', 'kim'], memory: true })
    await store.createRoom(website.id, { name: 'Copy', participants: ['mira', 'kim'], memory: true })
    const budget = await store.createTopic({ title: 'Budget', description: '', participants: ['mira'], workFolder: '' })
    const old = await store.createTopic({ title: 'Old shop', description: '', participants: ['mira'], workFolder: '' })
    // Mira kept a note in the memory of Design review; Kim one in Copy
    await store.noteMemory(website.id, 'design-review', 'mira', 'room', 'Use the old logo.', 'agreed')
    await store.noteMemory(website.id, 'copy', 'kim', 'room', 'Short sentences.', 'agreed')
    await store.updateTopic(old.id, { title: 'Old shop', description: '', participants: [], workFolder: '' })
    await store.archiveTopic(old.id)

    const folders = await store.memoryFolders('mira')
    expect(folders.map((f) => [f.key, f.label, f.archived, f.path])).toEqual([
      ['own', 'Own memory', false, 'personas/mira/memory'],
      ['core', 'Memory core', false, 'personas/mira/memory/core'],
      [`topic:${budget.id}`, 'Topic “Budget”', false, `personas/mira/memory/topics/${budget.id}`],
      [`topic:${website.id}`, 'Topic “Website”', false, `personas/mira/memory/topics/${website.id}`],
      [`topic:${old.id}`, 'Topic “Old shop”', true, `personas/mira/memory/topics/${old.id}`],
      [`room:${website.id}:design-review`, 'Room “Design review” in “Website”', false, `topics/${website.id}/rooms/design-review`]
    ])
    expect((await store.memoryFolders('kim')).map((f) => f.key)).toEqual(['own', 'core', `topic:${website.id}`, `room:${website.id}:copy`])

    // Explorer opens a folder by its key, inside the data folder only
    expect(await store.memoryFolderPath('mira', `topic:${old.id}`)).toBe(path.join(base, 'data', 'personas', 'mira', 'memory', 'topics', old.id))
    expect(await store.memoryFolderPath('mira', `room:${website.id}:design-review`)).toBe(
      path.join(base, 'data', 'topics', website.id, 'rooms', 'design-review')
    )
    await expect(store.memoryFolderPath('mira', 'topic:../../..')).rejects.toThrow(/Unknown memory folder/)
    await expect(store.memoryFolderPath('mira', 'room:x')).rejects.toThrow(/Unknown memory folder/)
    await expect(store.memoryFolderPath('mira', 'topic:gone')).rejects.toThrow(/does not exist any more/)
    await expect(store.memoryFolderPath('../kim', 'own')).rejects.toThrow()
  })

  it('lists the folders of a topic for the overview, and opens only those that are there', async () => {
    await store.createPersona(defaultPersonaInput('Mira'))
    await store.createPersona(defaultPersonaInput('Kim'))
    const website = await store.createTopic({ title: 'Website', description: '', participants: ['mira', 'kim'], workFolder: '' })
    const data = path.join(base, 'data')
    const memory = (id: string) => path.join(data, 'personas', id, 'memory', 'topics', website.id)
    const backup = path.join(data, 'backup', 'topics', website.id)
    const folders = async () => (await store.topicFolders(website.id)).map((f) => [f.key, f.kind, f.personaId, f.path, f.exists])
    // The work folder, the folder in data, the memory of each AI for the topic, and its copy in the backup, which is not there yet
    expect(await folders()).toEqual([
      ['work', 'work', '', path.join(base, 'work', website.id), true],
      ['data', 'data', '', path.join(data, 'topics', website.id), true],
      ['memory:mira', 'memory', 'mira', memory('mira'), true],
      ['memory:kim', 'memory', 'kim', memory('kim'), true],
      ['backup', 'backup', '', backup, false]
    ])
    await expect(store.topicFolderPath(website.id, 'backup')).rejects.toThrow(/does not exist/)

    // Kim leaves with a note in its memory: its memory stays in the list. The backup copies the topic.
    await store.writeMemory(website.id, 'topic:kim', '# Kim in the topic Website\n\n- Short sentences.\n')
    await store.updateTopic(website.id, { title: 'Website', description: '', participants: ['mira'], workFolder: '' })
    await runBackup(store.layout)
    expect((await store.topicFolders(website.id)).map((f) => [f.key, f.exists])).toEqual([
      ['work', true],
      ['data', true],
      ['memory:mira', true],
      ['memory:kim', true],
      ['backup', true]
    ])
    expect(await store.topicFolderPath(website.id, 'memory:kim')).toBe(memory('kim'))
    expect(await store.topicFolderPath(website.id, 'backup')).toBe(backup)

    // Explorer opens a folder only by its key
    await expect(store.topicFolderPath(website.id, 'memory:../../..')).rejects.toThrow(/Unknown folder/)
    await expect(store.topicFolderPath(website.id, 'memory:lena')).rejects.toThrow(/Unknown folder/)
    await expect(store.topicFolderPath(website.id, data)).rejects.toThrow(/Unknown folder/)
    await expect(store.topicFolderPath('../x', 'work')).rejects.toThrow()
    // A work folder that is gone does not open
    await rm(path.join(base, 'work', website.id), { recursive: true })
    await expect(store.topicFolderPath(website.id, 'work')).rejects.toThrow(/does not exist/)

    // Once its data is deleted for good, Kim's memory is no longer a folder of the topic
    await store.updateTopic(website.id, { title: 'Website', description: '', participants: ['mira'], workFolder: '', deleteData: ['kim'] })
    expect((await store.topicFolders(website.id)).map((f) => f.key)).toEqual(['work', 'data', 'memory:mira', 'backup'])
  })

  it('gives the memories the new name after a rename, unless their heading was changed by hand', async () => {
    await store.saveSettings({ userName: 'Alex' })
    const persona = await store.createPersona(defaultPersonaInput('Ast 01'))
    const topic = await store.createTopic({ title: 'Website', description: '', participants: [persona.id], workFolder: '' })
    await store.openTopic(topic.id)
    await store.createRoom(topic.id, { name: 'Design', participants: [persona.id], memory: true })
    await store.writeMemory(topic.id, `persona:${persona.id}`, '# Memory of Ast 01\n\n- Likes tea.\n')
    await store.updatePersona(persona.id, { ...persona, name: 'Ast 02' })
    const read = async (key: string) => (await store.readMemory(topic.id, key)).text
    expect(await read(`persona:${persona.id}`)).toBe('# Memory of Ast 02\n\n- Likes tea.\n')
    expect(await read(`topic:${persona.id}`)).toBe('# Ast 02 in the topic Website\n\n')
    const own = await readHistory(path.join(base, 'data', 'personas', persona.id, 'memory'))
    expect(own[0]).toMatchObject({ author: 'Alex', message: 'Renamed: Memory of Ast 01 → Memory of Ast 02' })
    // A topic and a room renamed
    await store.updateTopic(topic.id, { ...(await store.listTopics())[0], title: 'Shop' })
    expect(await read(`topic:${persona.id}`)).toBe('# Ast 02 in the topic Shop\n\n')
    await store.updateRoom(topic.id, 'design', { name: 'Layout', participants: [persona.id], memory: true })
    expect(await read('room:design')).toBe('# Memory of the room Layout\n\n')
    // A heading of your own stays.
    await store.writeMemory(topic.id, `persona:${persona.id}`, '# Notes of the reviewer\n\n- Likes tea.\n')
    await store.updatePersona(persona.id, { ...persona, name: 'Ast 03' })
    expect(await read(`persona:${persona.id}`)).toBe('# Notes of the reviewer\n\n- Likes tea.\n')
  })

  it('reads a memory that does not exist yet as empty and creates it on save', async () => {
    await store.createPersona(defaultPersonaInput('Mira'))
    const topic = await store.createTopic({ title: 'Website', description: '', participants: ['mira'], workFolder: '' })
    const file = path.join(base, 'data', 'personas', 'mira', 'memory', 'topics', topic.id, 'Memory.md')
    await rm(file)
    expect(await store.readMemory(topic.id, 'topic:mira')).toEqual({ relPath: expect.any(String), text: '', modified: '' })
    await store.writeMemory(topic.id, 'topic:mira', 'New')
    expect(await readFile(file, 'utf8')).toBe('New')
  })
})

describe('decisions', () => {
  it('pins a post as a decision of its topic and takes it out again', async () => {
    await store.saveSettings({ userName: 'Alex' })
    await store.createPersona(defaultPersonaInput('Mira'))
    const topic = await store.createTopic({ title: 'Website', description: '', participants: ['mira'], workFolder: '' })
    await store.openTopic(topic.id)
    const file = path.join(base, 'data', 'topics', topic.id, 'DECISIONS.md')
    const post = await store.postUserMessage(topic.id, 'main', 'We use React.')
    expect(await store.pinDecision(topic.id, 'main', post.id)).toEqual([post.id])
    expect(await store.pinDecision(topic.id, 'main', post.id)).toEqual([post.id])
    const text = await readFile(file, 'utf8')
    expect(text).toContain(`<!-- decision:${post.id} -->\n### `)
    expect(text).toContain(' · Alex · # Main room\n\nWe use React.\n')
    expect(await store.pinnedDecisions(topic.id)).toEqual([post.id])
    expect(await store.unpinDecision(topic.id, post.id)).toEqual([])
    expect(await readFile(file, 'utf8')).toBe('# Decisions\n')

    // Only posts, and only ones that exist
    const { topic: t, room } = await store.roomTarget(topic.id, 'main')
    const note = await store.appendToRoom(t, room, { kind: 'system', author: 'app', authorName: 'Opergent', text: 'A note.' })
    await expect(store.pinDecision(topic.id, 'main', note.id)).rejects.toThrow(/Only posts/)
    await expect(store.pinDecision(topic.id, 'main', 'e-20261201-000000000-zzzz')).rejects.toThrow(/Only posts/)
    await expect(store.pinDecision(topic.id, 'main', '../x')).rejects.toThrow(/Invalid post/)
  })
})

describe('overview', () => {
  it('shows the structure and adds up the tokens per access', async () => {
    await store.createPersona(defaultPersonaInput('Mira'))
    await store.createPersona({ ...defaultPersonaInput('Nova'), provider: 'openai', model: 'gpt-6.2-sol' })
    const topic = await store.createTopic({ title: 'Website', description: '', participants: ['mira', 'nova'], workFolder: '' })
    const { room } = await store.roomTarget(topic.id, (await store.openTopic(topic.id)).rooms[0].id)
    const tokens = { input: 100, output: 20, cache: 1000, context: 1120 }
    await store.appendToRoom(topic, room, {
      kind: 'message',
      author: 'mira',
      authorName: 'Mira',
      model: 'Claude Opus 5.5',
      tokens,
      access: 'claude-subscription',
      persona: 'mira',
      limits: { fiveHour: { used: 30, resetsAt: '' } },
      text: 'Hello'
    })
    // An older entry without the access, and a note of a turn without a post
    await store.appendToRoom(topic, room, { kind: 'message', author: 'mira', authorName: 'Mira', model: 'Claude Opus 5.5', tokens, text: 'Again' })
    await store.appendToRoom(topic, room, { kind: 'system', author: 'app', authorName: 'Opergent', tokens, text: 'Mira was stopped.' })

    const overview = await store.overview()
    expect(overview.topics.map((t) => [t.topic.title, t.rooms.map((r) => r.id)])).toEqual([['Website', ['main']]])
    expect(overview.personas.map((p) => p.id)).toEqual(['mira', 'nova'])
    const claude = overview.usage.find((u) => u.access === 'claude-subscription')!
    expect(claude.personas).toEqual(['mira'])
    expect(claude.tokens).toEqual({ turns: 3, input: 300, output: 60, cache: 3000, cost: 0 })
    expect(claude.byPersona.map((r) => [r.name, r.tokens.turns])).toEqual([
      ['Mira', 2],
      ['Turns without a post', 1]
    ])
    expect(claude.limits).toEqual({ fiveHour: { used: 30, resetsAt: '' } })
    expect(claude.lastUsed).not.toBeNull()
    const chatgpt = overview.usage.find((u) => u.access === 'chatgpt-subscription')!
    expect(chatgpt.personas).toEqual(['nova'])
    expect(chatgpt.tokens.turns).toBe(0)
    expect(overview.usage.map((u) => u.access)).toEqual(['claude-subscription', 'anthropic-api', 'chatgpt-subscription', 'openai-api'])

    // Archived topics still count
    await store.archiveTopic(topic.id)
    const later = await store.overview()
    expect(later.topics).toEqual([])
    expect(later.usage[0].tokens.turns).toBe(3)
  })

  it('once counts the turns an older version put under the Anthropic API key by mistake under the Claude subscription', async () => {
    await store.createPersona(defaultPersonaInput('Mira'))
    const topic = await store.createTopic({ title: 'Website', description: '', participants: ['mira'], workFolder: '' })
    const { room } = await store.roomTarget(topic.id, (await store.openTopic(topic.id)).rooms[0].id)
    const tokens = { input: 100, output: 20, cache: 1000, context: 1120 }
    const post = (access: 'anthropic-api' | 'claude-subscription', text: string) =>
      store.appendToRoom(topic, room, { kind: 'message', author: 'mira', authorName: 'Mira', tokens, access, persona: 'mira', text })
    await post('anthropic-api', 'Hello')
    await post('claude-subscription', 'Again')
    await post('anthropic-api', 'And once more, with --> in it')
    // Data of an older version
    const settingsFile = path.join(base, 'data', 'settings.json')
    await writeFile(settingsFile, JSON.stringify({ version: 1, userName: 'Alex' }))
    const logFile = path.join(base, 'data', 'topics', topic.id, 'rooms', room.id, `${monthKey()}.md`)
    const before = await readFile(logFile, 'utf8')

    const again = new Store(base)
    await again.init()
    const usage = (await again.overview()).usage
    expect(usage.find((u) => u.access === 'claude-subscription')!.tokens.turns).toBe(3)
    expect(usage.find((u) => u.access === 'anthropic-api')!.tokens.turns).toBe(0)
    // Only the access changed in the log
    expect(await readFile(logFile, 'utf8')).toBe(before.replace(/"access":"anthropic-api"/g, '"access":"claude-subscription"'))
    expect(JSON.parse(await readFile(settingsFile, 'utf8'))).toEqual({ version: 2, userName: 'Alex' })
    expect(await again.getSettings()).toMatchObject({ userName: 'Alex' })

    // Once: a turn through an API key from now on stays where it is, also after the next start and a saved setting
    await post('anthropic-api', 'Through an API key')
    await again.saveSettings({ userName: 'Alexandra' })
    const third = new Store(base)
    await third.init()
    expect((await third.overview()).usage.find((u) => u.access === 'anthropic-api')!.tokens.turns).toBe(1)
    expect(JSON.parse(await readFile(settingsFile, 'utf8')).version).toBe(2)
  })

  it('counts the tokens of each AI in a topic, in all its rooms, for the Topic line', async () => {
    await store.createPersona(defaultPersonaInput('Mira'))
    await store.createPersona(defaultPersonaInput('Lena'))
    const topic = await store.createTopic({ title: 'Website', description: '', participants: ['mira', 'lena'], workFolder: '' })
    const main = (await store.roomTarget(topic.id, (await store.openTopic(topic.id)).rooms[0].id)).room
    const research = await store.createRoom(topic.id, { name: 'Research', participants: ['mira'], memory: false })
    const tokens = (input: number) => ({ input, output: 10, cache: 100, context: input + 110 })
    // Entries of different rooms in the same millisecond have no order between them; real turns never are.
    const later = () => new Promise((resolve) => setTimeout(resolve, 3))
    const post = async (room: typeof main, author: string, input: number) => {
      await later()
      return store.appendToRoom(topic, room, { kind: 'message', author, authorName: author, persona: author, tokens: tokens(input), text: 'Hi' })
    }

    expect((await post(main, 'mira', 1000)).topicTokens).toBe(1110)
    expect((await post(research, 'mira', 2000)).topicTokens).toBe(1110 + 2110)
    expect((await post(main, 'lena', 500)).topicTokens).toBe(610)
    // A note of the app about a turn without a post counts for its AI
    await later()
    const note = await store.appendToRoom(topic, main, { kind: 'system', author: 'app', authorName: 'Opergent', persona: 'mira', tokens: tokens(0), text: 'Mira passed.' })
    expect(note.topicTokens).toBe(1110 + 2110 + 110)
    await store.appendToRoom(topic, main, { kind: 'message', author: 'user', authorName: 'Alex', text: 'Thanks' })

    // Read back, also by a store that counts from the logs
    const fresh = new Store(base)
    await fresh.init()
    for (const reader of [store, fresh]) {
      const log = await reader.readLog(topic.id, main.id, 100)
      expect(log.filter((e) => e.tokens).map((e) => [e.author, e.topicTokens])).toEqual([
        ['mira', 1110],
        ['lena', 610],
        ['app', 3330]
      ])
      expect(log.find((e) => e.text === 'Thanks')?.topicTokens).toBeUndefined()
    }
    expect((await post(research, 'mira', 0)).topicTokens).toBe(3330 + 110)
    expect((await fresh.appendToRoom(topic, main, { kind: 'message', author: 'lena', authorName: 'Lena', persona: 'lena', tokens: tokens(0), text: 'Hi' })).topicTokens).toBe(720)
    // The count stays out of the log files
    const files = await readFile(path.join(base, 'data', 'topics', topic.id, 'rooms', main.id, `${monthKey(new Date())}.md`), 'utf8')
    expect(files).not.toContain('topicTokens')
  })
})

describe('supervisor', () => {
  it('starts with Claude Sonnet 5.5 at low effort and the default rules, and keeps what you save', async () => {
    expect(await store.supervisorSettings()).toEqual(DEFAULT_SUPERVISOR)
    expect(DEFAULT_SUPERVISOR).toMatchObject({ provider: 'anthropic', auth: 'subscription', model: 'claude-sonnet-5-5', effort: 'low' })
    const rules = '- Allow everything in the work folder.\n\n- Ask me before git push.'
    const saved = await store.saveSupervisorSettings({ ...DEFAULT_SUPERVISOR, effort: 'high', rules: `\n${rules}\n\n` })
    expect(saved).toEqual({ ...DEFAULT_SUPERVISOR, effort: 'high', rules })
    // In its own folder of the data, outside the folder of the personas
    const file = await readFile(path.join(base, 'data', 'supervisor', 'settings.md'), 'utf8')
    expect(file).toContain('effort: high\n')
    expect(file).toContain(`## Rules\n${rules}`)
    expect(await store.supervisorSettings()).toEqual(saved)
    // Empty rules stay empty; a file without the section keeps the default rules
    expect((await store.saveSupervisorSettings({ ...saved, rules: '' })).rules).toBe('')
    expect((await store.supervisorSettings()).rules).toBe('')
    await writeFile(path.join(base, 'data', 'supervisor', 'settings.md'), '---\nmodel: claude-haiku-5-5\n---\n')
    expect(await store.supervisorSettings()).toMatchObject({ model: 'claude-haiku-5-5', rules: DEFAULT_SUPERVISOR_RULES })
    await expect(store.saveSupervisorSettings({ ...saved, model: 'no such model!' })).rejects.toThrow('invalid characters')
    await expect(store.saveSupervisorSettings({ ...saved, rules: 'x'.repeat(6001) })).rejects.toThrow('too long')
  })

  it('logs its decisions, newest first, and the General page counts their tokens', async () => {
    const tokens = { input: 300, output: 40, cache: 0, context: 340 }
    await store.logSupervisorDecision({ kind: 'system', model: 'Claude Sonnet 5.5', tokens, access: 'claude-subscription', text: 'Allowed for Mira: one' })
    await store.logSupervisorDecision({ kind: 'system', model: 'Claude Sonnet 5.5', tokens, access: 'claude-subscription', text: 'Allowed for Mira: two' })
    const decisions = await store.supervisorDecisions(10)
    expect(decisions.map((d) => [d.author, d.authorName, d.text])).toEqual([
      ['supervisor', 'Supervisor', 'Allowed for Mira: two'],
      ['supervisor', 'Supervisor', 'Allowed for Mira: one']
    ])
    const claude = (await store.overview()).usage.find((u) => u.access === 'claude-subscription')!
    expect(claude.byPersona.map((r) => [r.personaId, r.name, r.tokens.turns])).toEqual([['supervisor', 'Supervisor', 2]])
  })
})

describe('explorer', () => {
  it('lists the work folder and stays inside it', async () => {
    const topic = await store.createTopic({ title: 'Website', description: '', participants: [], workFolder: '' })
    await mkdir(path.join(topic.workFolder, 'src'))
    await mkdir(path.join(topic.workFolder, '.git'))
    await writeFile(path.join(topic.workFolder, 'src', 'index.html'), '<h1>Hi</h1>')
    await writeFile(path.join(topic.workFolder, 'README.md'), '# Hi')
    const top = await store.listWorkFolder(topic.id, '')
    expect(top.map((e) => `${e.kind}:${e.name}`)).toEqual(['dir:src', 'file:README.md'])
    const inner = await store.listWorkFolder(topic.id, 'src')
    expect(inner[0].relPath).toBe('src/index.html')
    await expect(store.listWorkFolder(topic.id, '../../data')).rejects.toThrow(/outside/)
    await expect(store.resolveWorkPath(topic.id, 'src/../../x')).rejects.toThrow(/outside/)
  })

  it('does not start programs, scripts or shortcuts, only shows them', () => {
    for (const name of ['setup.exe', 'run.BAT', 'x.cmd', 'tool.ps1', 'a.vbs', 'b.js', 'c.hta', 'd.lnk', 'e.msi', 'f.py', 'g.sh', 'h.url', 'i.reg', 'j.scr', 'k.msix', 'l.appinstaller', 'm.diagcab', 'n.iso', 'o.vhdx', 'p.rdp', 'q.search-ms', 'r.xll', 'setup.exe.', 'setup.exe .']) {
      expect(startsProgram(path.join('C:', 'work', name)), name).toBe(true)
    }
    for (const name of ['README.md', 'report.pdf', 'photo.jpg', 'index.html', 'data.json', 'notes.txt', 'sheet.xlsx', 'jsdoc', 'archive.zip']) {
      expect(startsProgram(path.join('C:', 'work', name)), name).toBe(false)
    }
  })

  it('edits Markdown files and keeps their line ends', async () => {
    const topic = await store.createTopic({ title: 'Website', description: '', participants: [], workFolder: '' })
    const file = path.join(topic.workFolder, 'Notes.md')
    await writeFile(file, '\uFEFF# Notes\r\n\r\nFirst\r\n')
    const read = await store.readWorkText(topic.id, 'Notes.md')
    expect(read.text).toBe('# Notes\n\nFirst\n')
    const saved = await store.writeWorkText(topic.id, 'Notes.md', '# Notes\n\nFirst\nSecond\n')
    expect(saved.text).toBe('# Notes\n\nFirst\nSecond\n')
    expect(await readFile(file, 'utf8')).toBe('\uFEFF# Notes\r\n\r\nFirst\r\nSecond\r\n')
    await writeFile(path.join(topic.workFolder, 'plain.md'), 'a\nb')
    await store.writeWorkText(topic.id, 'plain.md', 'a\nb\nc')
    expect(await readFile(path.join(topic.workFolder, 'plain.md'), 'utf8')).toBe('a\nb\nc')
    await writeFile(path.join(topic.workFolder, 'run.sh'), 'echo')
    await expect(store.readWorkText(topic.id, 'run.sh')).rejects.toThrow(/Markdown/)
    await expect(store.writeWorkText(topic.id, '../outside.md', 'x')).rejects.toThrow(/outside/)
  })
})

describe('backup', () => {
  it('is due once per day', () => {
    const now = new Date(2026, 11, 1, 12, 0, 0)
    expect(isBackupDue(null, now)).toBe(true)
    expect(isBackupDue(new Date(2026, 11, 1, 8, 0, 0).toISOString(), now)).toBe(false)
    expect(isBackupDue(new Date(2026, 10, 30, 23, 0, 0).toISOString(), now)).toBe(true)
    expect(isBackupDue('broken', now)).toBe(true)
  })

  it('copies the data folder into its backup folder and replaces the previous backup', async () => {
    await store.saveRules('# Version 1')
    await writeFile(path.join(base, 'data', 'private', 'diary.md'), '# Diary')
    await runBackup(store.layout)
    const backup = path.join(base, 'data', 'backup')
    expect(await readFile(path.join(backup, 'GENERAL_RULES.md'), 'utf8')).toBe('# Version 1\n')
    await store.saveRules('# Version 2')
    await runBackup(store.layout)
    expect(await readFile(path.join(backup, 'GENERAL_RULES.md'), 'utf8')).toBe('# Version 2\n')
    // Not the backup in the backup, and not your private folder
    expect(existsSync(path.join(backup, 'backup'))).toBe(false)
    expect(existsSync(path.join(backup, 'private'))).toBe(false)
    expect(existsSync(path.join(base, 'data', 'backup.new'))).toBe(false)
    expect(existsSync(path.join(base, 'data', 'backup.old'))).toBe(false)
  })

  it('measures a folder: its files and those of its subfolders', async () => {
    const dir = path.join(base, 'measure')
    expect(await folderSize(dir)).toBeNull()
    await mkdir(path.join(dir, 'sub', 'empty'), { recursive: true })
    expect(await folderSize(dir)).toBe(0)
    await writeFile(path.join(dir, 'a.md'), 'hello')
    await writeFile(path.join(dir, 'sub', 'b.md'), 'x'.repeat(2000))
    expect(await folderSize(dir)).toBe(2005)
    expect(await folderSize(path.join(dir, 'a.md'))).toBeNull()
  })

  it('gives the size of the backup, without your private folder, and none before the first one', async () => {
    expect(await backupSize(store.layout)).toBeNull()
    await runBackup(store.layout)
    const first = await backupSize(store.layout)
    expect(first).toBeGreaterThan(0)
    await writeFile(path.join(base, 'data', 'notes.md'), 'x'.repeat(1000))
    await writeFile(path.join(base, 'data', 'private', 'diary.md'), 'y'.repeat(500))
    await runBackup(store.layout)
    expect(await backupSize(store.layout)).toBe(first! + 1000)
  })
})
