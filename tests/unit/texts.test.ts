import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { appToolSchema, appToolsFingerprint, appToolsFor } from '../../src/main/agents/apptools'
import {
  blackBoxSystemPrompt,
  buildBlackBoxPrompt,
  buildPromptSections,
  buildSystemPrompt,
  buildTurnPrompt,
  instructionsUpdate,
  leavePrompt,
  searchEndPrompt,
  sectionHashes,
  sessionEndPrompt,
  toolsEndPrompt,
  type TurnContext,
  type TurnOptions
} from '../../src/main/agents/context'
import { previewTexts } from '../../src/main/agents/preview'
import { Store } from '../../src/main/store/store'
import { defaultPersonaInput } from '../../src/shared/defaults'
import { appTexts, checkText, DEFAULT_TEXTS, fillText, isPass, parseSavedTexts, TEXT_KEYS, TEXT_WINDOWS, type SavedTexts, type TextKey } from '../../src/shared/texts'
import type { LogEntry, Persona, Room, Topic } from '../../src/shared/types'

function persona(id: string, name: string, changes: Partial<Persona> = {}): Persona {
  return { ...defaultPersonaInput(name), id, memoryPath: `personas/${id}/memory`, extra: '', ...changes }
}

const mira = persona('mira', 'Mira', { task: 'Software architect of the team.\nSecond line.', expertise: 'TypeScript', rules: '- Keep it short.' })
const kim = persona('kim', 'Kim', { task: '- Reviewer. Checks drafts for gaps.', title: 'Reviewer' })
const nova = persona('nova', 'Nova', { provider: 'openai' })

const topic: Topic = {
  id: 'abc123def456',
  title: 'Website relaunch',
  description: 'New design and faster pages.',
  participants: ['mira', 'kim', 'nova'],
  workFolder: '/tmp/work',
  alwaysAllowed: [],
  icon: '',
  iconColor: '',
  iconBy: '',
  iconIdeas: [],
  created: '',
  formerParticipants: [],
  blackBox: false,
  interRoom: false,
  interRoomRounds: 5
}

const room: Room = {
  id: 'main',
  name: 'Main room',
  isMain: true,
  participants: ['mira', 'kim', 'nova'],
  hasMemory: false,
  summary: '',
  reactions: 1,
  reactionsBy: {},
  circle: false,
  circleOrder: ['mira', 'kim', 'nova'],
  circleOut: [],
  circles: 1,
  created: ''
}

const ALL_TOOLS = ['remember', 'change_note', 'read_memory', 'look_up', 'record_decision', 'post_to_main_room']

function context(overrides: Partial<TurnContext> = {}): TurnContext {
  return {
    rules: '# General Rules\n\n- Answer in English.',
    roomRules: '',
    persona: mira,
    memory: '# Memory of Mira\n\nLikes short answers.',
    topic,
    decisions: '# Decisions\n\n- Use React.',
    topicMemory: '# Mira in the topic Website relaunch\n\nWorks on the home page.',
    room,
    roomMemory: null,
    participants: [mira, kim, nova],
    userName: 'Alex',
    tools: ALL_TOOLS,
    ...overrides
  }
}

let counter = 0
function entry(partial: Partial<LogEntry>): LogEntry {
  counter++
  return {
    id: `e-${String(counter).padStart(4, '0')}`,
    kind: 'message',
    time: '2026-12-01T15:20:11.123+01:00',
    room: 'main',
    author: 'user',
    authorName: 'Alex',
    keywords: [],
    text: 'Hello',
    ...partial
  }
}

const posts = [
  entry({ text: 'Which framework do we take?' }),
  entry({ author: 'kim', authorName: 'Kim', authorTitle: 'Reviewer', model: 'Claude Opus 5.5', text: 'React, as decided.' }),
  entry({ author: 'nova', authorName: 'Nova', model: 'GPT-6.2', fromRoom: 'design', text: 'The design is ready.' })
]

/** Everything the app writes to the AIs, for every kind of turn, as the app wrote it before its texts became editable. */
function everything(): Record<string, unknown> {
  const contexts: Record<string, TurnContext> = {
    full: context(),
    alone: context({ participants: [mira], room: { ...room, participants: ['mira'] } }),
    noReactions: context({ room: { ...room, reactionsBy: { mira: 0 } } }),
    threeRounds: context({ room: { ...room, reactions: 3 } }),
    apiChat: context({ persona: { ...mira, mode: 'api-chat' } }),
    unnamed: context({ userName: '  ', roomMemory: '# Memory of the room\n\nWe ship on Fridays.', roomRules: '# Rules\n\n- English only.' }),
    bare: context({ persona: persona('mira', 'Mira', { title: 'Architect' }), memory: '', topicMemory: '', decisions: '', rules: '', tools: [] }),
    someTools: context({ tools: ['remember', 'look_up'], room: { ...room, id: 'r2', name: 'Design', isMain: false } }),
    noTopicText: context({ topic: { ...topic, description: '  ' } })
  }
  const system: Record<string, unknown> = {}
  for (const [name, ctx] of Object.entries(contexts)) {
    const sections = buildPromptSections(ctx)
    system[name] = {
      prompt: buildSystemPrompt(ctx),
      titles: sections.map((s) => s.title),
      hashes: sectionHashes(sections)
    }
  }

  const sections = buildPromptSections(contexts.full)
  const before = sectionHashes(sections)
  const changedSections = buildPromptSections(context({ decisions: '# Decisions\n\n- Use React.\n- Use Vite.', topicMemory: '' }))
  const updates = {
    first: instructionsUpdate(null, sections),
    same: instructionsUpdate(before, sections),
    changed: instructionsUpdate(before, changedSections)
  }

  const turns: Record<string, TurnOptions & { newSession?: boolean; omitted?: number; none?: boolean }> = {
    post: {},
    running: { reason: 'post' },
    reaction: { reason: 'reaction', reactionRound: 1 },
    reaction2: { reason: 'reaction', reactionRound: 2 },
    handover: { reason: 'handover', calledBy: 'Kim' },
    handoverUnknown: { reason: 'handover' },
    summary: { reason: 'summary' },
    newSession: { newSession: true },
    newSessionOmittedOne: { newSession: true, omitted: 1 },
    newSessionOmitted: { newSession: true, omitted: 5 },
    recap: { newSession: true, omitted: 5, recap: 'Alex asked for a new design. Kim reviewed it.' },
    nothingNew: { none: true },
    nothingNewSession: { newSession: true, none: true }
  }
  const messages: Record<string, string> = {}
  for (const [name, { newSession = false, omitted = 0, none = false, ...options }] of Object.entries(turns)) {
    messages[name] = buildTurnPrompt({ posts: none ? [] : posts, omitted }, newSession, {
      ...options,
      roomName: (id) => (id === 'design' ? 'Design' : undefined)
    })
  }

  const target = { store: {} as Store, topicId: topic.id, roomId: room.id, persona: mira, label: { model: 'Claude Opus 5.5', effort: 'high' } }
  const toolsOf = (isMainRoom: boolean) =>
    appToolsFor({ ...target, isMainRoom }).map((tool) => ({ name: tool.name, description: tool.description, schema: appToolSchema(tool) }))
  const tools = {
    main: toolsOf(true),
    otherRoom: toolsOf(false),
    fingerprints: [appToolsFingerprint(appToolsFor({ ...target, isMainRoom: true })), appToolsFingerprint(appToolsFor({ ...target, isMainRoom: false })), appToolsFingerprint([])]
  }

  const special = {
    leaveRoom: leavePrompt('room'),
    leaveTopic: leavePrompt('topic'),
    sessionEnd: sessionEndPrompt(85),
    searchEnd: searchEndPrompt(),
    toolsEnd: toolsEndPrompt(),
    blackBox: blackBoxSystemPrompt(mira),
    blackBoxPosts: buildBlackBoxPrompt({ posts, omitted: 0 }, true),
    blackBoxPostsWithoutNames: buildBlackBoxPrompt({ posts, omitted: 0 }, false)
  }
  return { system, updates, messages, tools, special }
}

describe('the texts of the app', () => {
  it('stay byte for byte what the app wrote before they became editable', () => {
    expect(everything()).toMatchSnapshot()
  })
})

/** The texts of the app with some of yours. */
function edited(texts: Partial<Record<TextKey, string>>, passWord?: string) {
  const saved: SavedTexts = { version: 1, passWord, texts: {} }
  for (const [key, text] of Object.entries(texts) as [TextKey, string][]) saved.texts[key] = { text, base: DEFAULT_TEXTS.texts[key] }
  return appTexts(saved)
}

describe('texts you change', () => {
  it('are all on the page Rules, each in one window', () => {
    const shown = TEXT_WINDOWS.flatMap((w) => w.keys)
    expect([...shown].sort()).toEqual([...TEXT_KEYS].sort())
    expect(new Set(shown).size).toBe(shown.length)
  })

  it('get the values of the turn, and an empty one drops its line', () => {
    const texts = edited({
      intro: 'Du bist {persona} im Raum „{room}“ des Themas „{topic}“.',
      'howTo.headers': '',
      'howTo.pass': '- Wenn du nichts beitragen kannst, antworte genau mit {pass}.',
      'participants.user': '- {user} (Mensch, entscheidet)'
    }, 'PASSE')
    const prompt = buildSystemPrompt(context({ texts }))
    expect(prompt.startsWith('# Opergent chatroom\n\nDu bist Mira im Raum „Main room“ des Themas „Website relaunch“.\n\n## General Rules')).toBe(true)
    expect(prompt).toContain('- Alex (Mensch, entscheidet)\n- Mira (you)')
    expect(prompt).not.toContain('New posts reach you')
    expect(prompt).toContain('- Your reply is posted to the room as your post. Write it for the people in the room.\n- Wenn du nichts beitragen kannst, antworte genau mit PASSE.')
    // The pass word goes into every text that names it.
    expect(prompt).toContain('disagree or reply with PASSE.')
    expect(buildTurnPrompt({ posts, omitted: 0 }, false, { reason: 'reaction', reactionRound: 2, texts })).toContain('reply with exactly PASSE.')
  })

  it('keep the names of the parts for Codex when a heading changes, and name the parts by their new headings', () => {
    const before = sectionHashes(buildPromptSections(context()))
    const texts = edited({ 'heading.decisions': '## Beschlüsse', 'heading.topicMemory': '## Dein Gedächtnis zum Thema' })
    const renamed = buildPromptSections(context({ texts }))
    expect(renamed.map((s) => s.key)).toEqual(buildPromptSections(context()).map((s) => s.key))
    expect(renamed.find((s) => s.key === 'Decisions in this topic')).toMatchObject({ title: 'Beschlüsse', text: '## Beschlüsse\n\n- Use React.' })
    const update = instructionsUpdate(before, buildPromptSections(context({ texts, topicMemory: '' })), texts) ?? ''
    expect(update).toContain('These parts replace their earlier versions:\n\n## Beschlüsse\n\n- Use React.')
    expect(update).toContain('These parts no longer apply: “Dein Gedächtnis zum Thema”.')
    expect(update).not.toContain('## Your persona')
  })

  it('reach the special turns and the black box', () => {
    const texts = edited({
      'leave.room': 'Du hast {room} verlassen.',
      'sessionEnd.now': 'Deine Sitzung ist zu {percent} % voll.',
      blackBox: 'Du bist {persona}. Antworte kurz.'
    })
    expect(leavePrompt('room', texts, { room: 'Design' })).toBe(`Du hast Design verlassen.\n\n${DEFAULT_TEXTS.texts['leave.notes']}`)
    expect(sessionEndPrompt(85, texts).startsWith('Deine Sitzung ist zu 85 % voll.\n\nBefore that')).toBe(true)
    expect(blackBoxSystemPrompt(mira, texts)).toBe('Du bist Mira. Antworte kurz.')
  })

  it('put values in once, and leave placeholders without a value as they are', () => {
    expect(fillText('{persona} in {room}: {unknown}', { persona: 'Mira {room}', room: 'Main room' })).toBe('Mira {room} in Main room: {unknown}')
  })

  it('are checked for placeholders before they are saved', () => {
    expect(checkText('hint.handover', 'Your turn: {caler} handed over.')).toEqual({ unknown: ['caler'], missing: ['caller'], empty: false })
    expect(checkText('intro', 'Du bist {persona}.')).toEqual({ unknown: [], missing: ['room', 'topic'], empty: false })
    expect(checkText('blackBox', '  ')).toMatchObject({ empty: true })
    expect(checkText('howTo.headers', '')).toMatchObject({ empty: false })
  })

  it('change the tools, and start the sessions of Codex again only when you changed them', () => {
    const target = { store: {} as Store, topicId: topic.id, roomId: room.id, persona: mira, label: { model: 'Claude Opus 5.5', effort: 'high' }, isMainRoom: true }
    const own = appToolsFor(target)
    const texts = edited({ 'tool.remember': 'Notiere nur, was Alex entschieden hat.', 'tool.remember.reason': '' })
    const changed = appToolsFor({ ...target, texts })
    const remember = changed.find((t) => t.name === 'remember')!
    expect(remember.description).toBe('Notiere nur, was Alex entschieden hat.')
    expect((appToolSchema(remember).properties as Record<string, Record<string, unknown>>).reason.description).toBeUndefined()
    expect(changed.filter((t) => t.edited).map((t) => t.name)).toEqual(['remember'])
    expect(appToolsFingerprint(own)).toBe('3:change_note,look_up,read_memory,record_decision,remember')
    expect(appToolsFingerprint(changed)).toMatch(/^3:change_note,look_up,read_memory,record_decision,remember:[0-9a-f]{12}$/)
    expect(appToolsFingerprint(appToolsFor({ ...target, texts: edited({ 'tool.remember': 'Something else.' }) }))).not.toBe(appToolsFingerprint(changed))
  })

  it('know the pass word in any case', () => {
    expect(isPass(' [pass] ', '[PASS]')).toBe(true)
    expect(isPass('[PASS] and more', '[PASS]')).toBe(false)
    expect(isPass('passe', 'PASSE')).toBe(true)
  })

  it('come back from the file without what the app no longer has', () => {
    const saved = parseSavedTexts({
      version: 1,
      passWord: ' [SKIP] ',
      texts: { intro: { text: 'Hi {persona}.', base: 'old' }, gone: { text: 'x', base: 'y' }, none: { text: 3, base: '' } }
    })
    expect(saved).toEqual({ version: 1, passWord: '[SKIP]', texts: { intro: { text: 'Hi {persona}.', base: 'old' } } })
    expect(parseSavedTexts({ passWord: 'two\nlines', texts: [] })).toEqual({ version: 1, texts: {} })
  })

  it('are kept in data/APP_TEXTS.json, only what you changed', async () => {
    const base = await mkdtemp(path.join(os.tmpdir(), 'opergent-texts-'))
    try {
      const store = new Store(base)
      await store.init()
      const file = path.join(base, 'data', 'APP_TEXTS.json')
      expect(await store.getAppTexts()).toEqual(DEFAULT_TEXTS)
      await store.saveAppText('intro', 'Du bist {persona}.\r\n')
      await store.saveAppText('howTo.headers', '')
      await store.savePassWord('PASSE')
      expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({
        version: 1,
        texts: {
          intro: { text: 'Du bist {persona}.', base: DEFAULT_TEXTS.texts.intro },
          'howTo.headers': { text: '', base: DEFAULT_TEXTS.texts['howTo.headers'] }
        },
        passWord: 'PASSE'
      })
      expect((await store.getAppTexts()).texts['howTo.headers']).toBe('')
      await expect(store.saveAppText('blackBox', ' ')).rejects.toThrow('may not be empty')
      await expect(store.saveAppText('nothing', 'x')).rejects.toThrow('not one of the app')
      await expect(store.savePassWord('a\nb')).rejects.toThrow('one line')
      // The text of the app, or none, takes yours back; nothing left, no file.
      await store.saveAppText('intro', DEFAULT_TEXTS.texts.intro)
      await store.saveAppText('howTo.headers', null)
      await store.savePassWord('')
      expect(existsSync(file)).toBe(false)
      expect(await store.getAppTexts()).toEqual(DEFAULT_TEXTS)
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })
})

describe('the preview of the page Rules', () => {
  it('shows what an AI gets for each kind of turn, with texts that are not saved yet', async () => {
    const base = await mkdtemp(path.join(os.tmpdir(), 'opergent-preview-'))
    try {
      const store = new Store(base)
      await store.init()
      await store.createPersona({ ...defaultPersonaInput('Mira'), title: 'Architect' })
      await store.createPersona({ ...defaultPersonaInput('Kim'), task: 'Checks drafts for gaps.' })
      const created = await store.createTopic({ title: 'Website relaunch', description: '', participants: ['mira', 'kim'] })
      await store.openTopic(created.id)
      await store.saveAppText('hint.summary', 'Your turn: sum up in five points at most.')
      const request = { personaId: 'mira', topicId: created.id, roomId: 'main' }
      const post = await previewTexts(store, { ...request, kind: 'post' })
      expect(post.agent).toBe('claude')
      expect(post.system.map((s) => s.key)).toEqual(['Opergent chatroom', 'Your persona', 'Topic', 'Participants of this room'])
      expect(post.filled.intro).toBe('You are Mira, a participant in the chatroom app Opergent. You are in the room “Main room” of the topic “Website relaunch”.')
      expect(post.values.intro).toMatchObject({ persona: 'Mira', room: 'Main room', topic: 'Website relaunch', user: 'The user', pass: '[PASS]' })
      expect(post.filled['participants.other']).toBe('- Kim: Checks drafts for gaps.')
      expect(post.filled['hint.handover']).toBe('Your turn: Kim handed over to you with @Name.')
      expect(post.tools.map((t) => t.name)).toEqual(['remember', 'change_note', 'read_memory', 'look_up', 'record_decision'])
      expect(post.tools.find((t) => t.name === 'look_up')?.fields.find((f) => f.name === 'limit')?.description).toBe('How many posts at most; 20 when left out.')
      expect(post.budgets.find((b) => b.parts.includes('Your persona'))?.limit).toBe(2500)
      expect(post.message).toMatch(/^New posts in the room since your last turn, oldest first:/)
      const summary = await previewTexts(store, { ...request, kind: 'summary' })
      expect(summary.message?.endsWith('Your turn: sum up in five points at most.')).toBe(true)
      expect((await previewTexts(store, { ...request, kind: 'sessionEnd' })).message).toMatch(/^Your session in this room ends now: its context is 85 % full\./)
      expect((await previewTexts(store, { ...request, kind: 'recap' })).message).toMatch(/^This is the start of your session in this room\. First a recap/)
      // Texts that are not saved yet, and a pass word
      const drafts = await previewTexts(store, { ...request, kind: 'reaction2', drafts: { intro: 'Hi {persona}.' }, passWord: 'PASSE' })
      expect(drafts.system[0].text).toBe('# Opergent chatroom\n\nHi Mira.')
      expect(drafts.message?.endsWith('Your turn: reaction round 2. Read what the others wrote since your last post, then add something, disagree, or reply with exactly PASSE.')).toBe(true)
      await expect(previewTexts(store, { ...request, personaId: 'nobody', kind: 'post' })).rejects.toThrow('not in the room')
      // A black box: one line, no tools, and no turn of its own at the end of a session
      await store.createPersona({ ...defaultPersonaInput('Box'), blackBox: true })
      const topicNow = (await store.listTopics()).find((t) => t.id === created.id)!
      await store.updateTopic(created.id, { ...topicNow, participants: ['mira', 'kim', 'box'] })
      const box = await previewTexts(store, { ...request, personaId: 'box', kind: 'post' })
      expect(box).toMatchObject({ blackBox: true, system: [{ key: 'System prompt', text: 'You are Box.' }], tools: [], budgets: [] })
      expect((await previewTexts(store, { ...request, personaId: 'box', kind: 'sessionEnd' })).message).toBeNull()
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })
})
