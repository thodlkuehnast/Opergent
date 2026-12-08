import { describe, expect, it } from 'vitest'
import {
  BUDGETS,
  CHARS_PER_TOKEN,
  blackBoxSystemPrompt,
  buildBlackBoxPrompt,
  buildSystemPrompt,
  buildTurnPrompt,
  fitTexts,
  formatPost,
  isBlackBox,
  memoryContent,
  readUpTo,
  selectPosts,
  type TurnContext
} from '../../src/main/agents/context'
import { defaultPersonaInput } from '../../src/shared/defaults'
import type { LogEntry, Persona, Room, Topic } from '../../src/shared/types'

function persona(id: string, name: string, task = ''): Persona {
  return { ...defaultPersonaInput(name), id, task, memoryPath: `personas/${id}/memory`, extra: '' }
}

const mira = persona('mira', 'Mira', 'Software architect of the team.\nSecond line.')
const kim = persona('kim', 'Kim', '- Reviewer. Checks drafts for gaps.')

const topic: Topic = {
  id: 'abc123def456',
  title: 'Website relaunch',
  description: 'New design and faster pages.',
  participants: ['mira', 'kim'],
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
  participants: ['mira', 'kim'],
  hasMemory: false,
  summary: '',
  reactions: 1,
  reactionsBy: {},
  circle: false,
  circleOrder: ['mira', 'kim'],
  circleOut: [],
  circles: 1,
  created: ''
}

function context(overrides: Partial<TurnContext> = {}): TurnContext {
  return {
    rules: '# General Rules\n\n- Answer in English.',
    roomRules: '',
    persona: { ...mira, expertise: 'TypeScript', rules: '- Keep it short.' },
    memory: '# Memory of Mira\n\n',
    topic,
    decisions: '# Decisions\n\n- Use React.',
    topicMemory: '# Mira in the topic Website relaunch\n\nWorks on the home page.',
    room,
    roomMemory: null,
    participants: [mira, kim],
    userName: 'Alex',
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

describe('system prompt', () => {
  it('has the parts in the order of the concept and leaves out empty ones', () => {
    const prompt = buildSystemPrompt(context())
    const order = [
      'You are Mira, a participant in the chatroom app Opergent. You are in the room “Main room” of the topic “Website relaunch”.',
      '## General Rules\n\n- Answer in English.',
      '## Your persona\n\nName: Mira',
      '### Expertise\n\nTypeScript',
      '### Rules\n\n- Keep it short.',
      '## Topic\n\nTitle: Website relaunch\n\nNew design and faster pages.',
      '## Decisions in this topic\n\n- Use React.',
      '## Your memory for this topic\n\nWorks on the home page.',
      '## Participants of this room'
    ]
    let at = -1
    for (const part of order) {
      const next = prompt.indexOf(part)
      expect(next, part).toBeGreaterThan(at)
      at = next
    }
    expect(prompt).not.toContain('## Your memory\n')
    expect(prompt).not.toContain('## Memory of this room')
    expect(prompt).not.toContain('# Memory of Mira')
  })

  it('lists the participants and how the room works', () => {
    const prompt = buildSystemPrompt(context())
    expect(prompt).toContain('- Alex (human, leads the conversation)')
    expect(prompt).toContain('- Mira (you)')
    expect(prompt).toContain('- Kim: Reviewer. Checks drafts for gaps.')
    expect(prompt).toContain('Speak only for yourself')
    expect(prompt).toContain('reply with exactly [PASS]')
    expect(prompt).toContain('need the approval of Alex')
  })

  it('explains @Name and the reaction round only when other AIs are in the room', () => {
    const prompt = buildSystemPrompt(context())
    expect(prompt).toContain('When Alex writes, the AIs named with @Name answer, or all AIs when nobody is named.')
    expect(prompt).toContain('When everyone has answered, a reaction round follows: you read the other answers and react once')
    // As many reaction rounds as the room sets, for all or for this AI
    expect(buildSystemPrompt(context({ room: { ...room, reactions: 3 } }))).toContain('up to 3 reaction rounds follow')
    expect(buildSystemPrompt(context({ room: { ...room, reactions: 3, reactionsBy: { mira: 0 } } }))).toContain('In this room you take no reaction round')
    expect(buildSystemPrompt(context({ room: { ...room, reactions: 0, reactionsBy: { mira: 2 } } }))).toContain('up to 2 reaction rounds follow')
    expect(prompt).toContain('Write @Name to hand over to another AI of the room: only that AI takes the next turn.')
    const alone = buildSystemPrompt(context({ participants: [mira], room: { ...room, participants: ['mira'] } }))
    expect(alone).not.toContain('@Name')
    expect(alone).toContain('reply with exactly [PASS]')
  })

  it('gives the pinned decisions without the lines of the app', () => {
    const decisions = '# Decisions\n\n<!-- decision:e-1 -->\n### 2026-12-01 18:48 · Alex · # Main room\n\nWe use React.\n<!-- /decision:e-1 -->\n'
    const prompt = buildSystemPrompt(context({ decisions }))
    expect(prompt).toContain('## Decisions in this topic\n\n### 2026-12-01 18:48 · Alex · # Main room\n\nWe use React.')
    expect(prompt).not.toContain('<!--')
  })

  it('calls you “The user” without a name and shows the room memory when there is one', () => {
    const prompt = buildSystemPrompt(context({ userName: '', roomMemory: '# Memory of the room\n\nWe meet daily.' }))
    expect(prompt).toContain('- The user (human, leads the conversation)')
    expect(prompt).toContain('## Memory of this room\n\nWe meet daily.')
  })

  it('shows titles and the rules of the room', () => {
    const prompt = buildSystemPrompt(
      context({
        persona: { ...mira, title: 'Admin' },
        participants: [{ ...mira, title: 'Admin' }, { ...kim, title: 'Reviewer' }],
        roomRules: '- Answer in three sentences at most.'
      })
    )
    expect(prompt).toContain('## Your persona\n\nName: Mira\nTitle: Admin')
    expect(prompt).toContain('- Mira, Admin (you)')
    expect(prompt).toContain('- Kim, Reviewer: Reviewer. Checks drafts for gaps.')
    const rules = prompt.indexOf('## General Rules')
    const roomRules = prompt.indexOf('## Rules of this room\n\n- Answer in three sentences at most.')
    expect(roomRules).toBeGreaterThan(rules)
    expect(roomRules).toBeLessThan(prompt.indexOf('## Your persona'))
    expect(buildSystemPrompt(context())).not.toContain('## Rules of this room')
  })

  it('names the tools of the app when the persona has them', () => {
    expect(buildSystemPrompt(context())).not.toContain('The app gives you tools')
    const prompt = buildSystemPrompt(context({ tools: ['remember', 'read_memory', 'look_up', 'record_decision'] }))
    expect(prompt).toContain(
      '- The app gives you tools: remember keeps a note in your memories; read_memory reads a memory in full or your memory core; look_up finds earlier posts of this room and of the other rooms of the topic; record_decision records a decision of the topic. Your memories change only through these tools; use them when something is worth keeping.'
    )
    expect(prompt).not.toContain('post_to_main_room')
  })

  it('explains the circle instead of the reaction rounds when the room runs one', () => {
    const lena = persona('lena', 'Lena')
    const circleRoom = { ...room, participants: ['mira', 'kim', 'lena'], circle: true, circleOrder: ['kim', 'mira', 'lena'], circleOut: ['lena'] }
    const prompt = buildSystemPrompt(context({ room: circleRoom, participants: [mira, kim, lena] }))
    expect(prompt).toContain(
      '- In this room the AIs answer one after another, in this order: Kim and Mira. Each one reads the answers before it. @Name starts no one here: the order says who speaks.'
    )
    expect(prompt).not.toContain('The circle goes round')
    expect(prompt).not.toContain('When Alex writes')
    expect(prompt).not.toContain('reaction round')
    expect(prompt).not.toContain('Write @Name to hand over')
    const twice = buildSystemPrompt(context({ room: { ...circleRoom, circles: 2 }, participants: [mira, kim, lena] }))
    expect(twice).toContain('Each one reads the answers before it. @Name starts no one here: the order says who speaks.\n- The circle goes round up to 2 times before Alex writes again.')
    // Every AI sits out: then all of them, in the order.
    const nobody = buildSystemPrompt(context({ room: { ...circleRoom, circleOut: ['kim', 'mira', 'lena'] }, participants: [mira, kim, lena] }))
    expect(nobody).toContain('in this order: Kim, Mira and Lena.')
    const alone = buildSystemPrompt(context({ participants: [mira], room: { ...circleRoom, participants: ['mira'] } }))
    expect(alone).not.toContain('circle')
  })

  it('asks for a sentence before each larger step in the work mode Agent while the switch is on', () => {
    const step = '- Before each larger step, such as a search, reading files or running a command, write one short sentence on what you do now.'
    const workFolder =
      '- The work folder of this topic is your working directory. Some actions need the approval of Alex; the app asks for it. If an action is denied, accept that and carry on without it.'
    expect(buildSystemPrompt(context({ stepSentences: true }))).toContain(`${workFolder}\n${step}`)
    expect(buildSystemPrompt(context({ stepSentences: true, tools: ['remember'] }))).toContain(`${step}\n- The app gives you tools: remember`)
    expect(buildSystemPrompt(context({ stepSentences: false }))).not.toContain(step)
    expect(buildSystemPrompt(context())).not.toContain(step)
    const apiChat = { ...context().persona, mode: 'api-chat' as const }
    expect(buildSystemPrompt(context({ persona: apiChat, stepSentences: true }))).not.toContain(step)
  })

  it('names the other rooms of the persona with inter-room work', () => {
    const tools = ['remember', 'post_to_room']
    const prompt = buildSystemPrompt(context({ tools, otherRooms: ['Office', 'Main room'] }))
    expect(prompt).toContain(
      '- You also take part in # Office and # Main room of this topic. When you see fit, write there with post_to_room: your post starts a round there, like a post of Alex, and when it is over you take the next turn there, to go on or to finish.'
    )
    expect(prompt).toContain('remember keeps a note in your memories; post_to_room writes to your other rooms and starts a round there.')
    expect(buildSystemPrompt(context({ tools, otherRooms: [] }))).not.toContain('You also take part in')
    expect(buildSystemPrompt(context({ tools: ['remember'], otherRooms: ['Office'] }))).not.toContain('You also take part in')
  })

  it('keeps every part within its budget', () => {
    const long = 'x'.repeat(100_000)
    const prompt = buildSystemPrompt(context({ rules: long, memory: long, topicMemory: long, decisions: long }))
    const limit = (BUDGETS.rulesAndPersona + BUDGETS.memory + BUDGETS.topic + BUDGETS.room) * CHARS_PER_TOKEN
    expect(prompt.length).toBeLessThan(limit + 2000)
    expect(prompt).toContain('[…shortened to fit the context budget]')
  })

  it('shares a budget so that short texts stay whole', () => {
    const [short, long] = fitTexts(['short', 'y'.repeat(1000)], 300)
    expect(short).toBe('short')
    expect(long.length).toBeLessThanOrEqual(295)
    expect(memoryContent('# Heading\n\nBody')).toBe('Body')
    expect(memoryContent('# Heading only\n')).toBe('')
  })
})

describe('posts of a turn', () => {
  const entries = [
    entry({ kind: 'room', author: 'app', authorName: 'Opergent', text: 'Main room created.' }),
    entry({ text: 'First question' }),
    entry({ author: 'mira', authorName: 'Mira', model: 'Claude Opus 5.5', text: 'My answer' }),
    entry({ kind: 'tool', author: 'mira', authorName: 'Mira', text: 'Ran a command' }),
    entry({ author: 'kim', authorName: 'Kim', model: 'GPT-6.2 Sol', text: 'Kim says hi' }),
    entry({ kind: 'usage', author: 'mira', authorName: 'Mira', text: 'tokens' }),
    entry({ text: 'Second question' })
  ]

  it('gives a new session the latest posts, own posts included', () => {
    const { posts, omitted } = selectPosts(entries, 'mira', null)
    expect(posts.map((p) => p.text)).toEqual(['Main room created.', 'First question', 'My answer', 'Kim says hi', 'Second question'])
    expect(omitted).toBe(0)
  })

  it('gives a running session only what came after its last turn, without its own posts', () => {
    const { posts } = selectPosts(entries, 'mira', entries[1].id)
    expect(posts.map((p) => p.text)).toEqual(['Kim says hi', 'Second question'])
  })

  it('ends where the round of the turn began: answers to the same post come with the next turn', () => {
    // Kim answers the first question late, when Mira's answer is in already: it reads up to the question.
    const question = entries[1].id
    expect(selectPosts(entries, 'kim', entries[0].id, { until: question }).posts.map((p) => p.text)).toEqual(['First question'])
    expect(selectPosts(entries, 'kim', null, { until: question }).posts.map((p) => p.text)).toEqual(['Main room created.', 'First question'])
    expect(readUpTo(entries, entries[0].id, question)).toBe(question)
    // In its reaction round, it reads Mira's answer.
    const reaction = entries[5].id
    expect(selectPosts(entries, 'kim', question, { until: reaction }).posts.map((p) => p.text)).toEqual(['My answer'])
    expect(readUpTo(entries, question, reaction)).toBe(reaction)
    // A turn that waited behind one that read further finds nothing new, and what it read stays.
    expect(selectPosts(entries, 'kim', reaction, { until: question }).posts).toEqual([])
    expect(readUpTo(entries, reaction, question)).toBe(reaction)
    // Without a known end, everything up to now.
    expect(selectPosts(entries, 'kim', question, { until: 'gone' }).posts.map((p) => p.text)).toEqual(['My answer', 'Second question'])
    expect(readUpTo(entries, question, null)).toBe(entries[6].id)
  })

  it('keeps the newest posts when the history is too long', () => {
    const many = Array.from({ length: 200 }, (_, i) => entry({ text: `Post ${i} ${'z'.repeat(200)}` }))
    const { posts, omitted } = selectPosts(many, 'mira', null)
    expect(omitted).toBeGreaterThan(0)
    expect(posts[posts.length - 1].text.startsWith('Post 199')).toBe(true)
    const size = posts.reduce((n, p) => n + formatPost(p).length + 2, 0)
    expect(size).toBeLessThanOrEqual(BUDGETS.history * CHARS_PER_TOKEN)
  })

  it('writes posts with a header and says when nothing is new', () => {
    expect(formatPost(entries[2])).toBe('[Mira · Claude Opus 5.5 · 2026-12-01 15:20]\nMy answer')
    const fromRoom = { ...entries[2], fromRoom: 'research' }
    expect(formatPost(fromRoom, (id) => (id === 'research' ? 'Research' : undefined))).toBe(
      '[Mira · Claude Opus 5.5 · 2026-12-01 15:20 · from # Research]\nMy answer'
    )
    expect(formatPost(fromRoom)).toBe('[Mira · Claude Opus 5.5 · 2026-12-01 15:20 · from another room]\nMy answer')
    const prompt = buildTurnPrompt({ posts: [entries[6]], omitted: 3 }, false)
    expect(prompt).toBe(
      'New posts in the room since your last turn, oldest first:\n(3 earlier posts are not shown.)\n\n[Alex · 2026-12-01 15:20]\nSecond question'
    )
    expect(buildTurnPrompt({ posts: [], omitted: 0 }, true)).toContain('(none)')
  })

  it('says after the posts why it is your turn', () => {
    const selection = { posts: [entries[6]], omitted: 0 }
    const plain = buildTurnPrompt(selection, false)
    expect(buildTurnPrompt(selection, false, { reason: 'post' })).toBe(plain)
    expect(buildTurnPrompt(selection, false, { reason: 'reaction' })).toBe(
      `${plain}\n\nYour turn: reaction round. Everyone has answered. Read the other answers, then add something, disagree, or reply with exactly [PASS].`
    )
    expect(buildTurnPrompt(selection, false, { reason: 'reaction', reactionRound: 1 })).toBe(
      buildTurnPrompt(selection, false, { reason: 'reaction' })
    )
    expect(buildTurnPrompt(selection, false, { reason: 'reaction', reactionRound: 2 })).toBe(
      `${plain}\n\nYour turn: reaction round 2. Read what the others wrote since your last post, then add something, disagree, or reply with exactly [PASS].`
    )
    expect(buildTurnPrompt(selection, false, { reason: 'circle', circleRound: 1, circleBefore: [] })).toBe(plain)
    expect(buildTurnPrompt(selection, false, { reason: 'circle', circleRound: 1, circleBefore: ['Kim', 'Lena'] })).toBe(
      `${plain}\n\nYour turn: the circle comes to you, after Kim and Lena. Read their answers, then give your own: build on them, disagree, or reply with exactly [PASS].`
    )
    expect(buildTurnPrompt(selection, false, { reason: 'circle', circleRound: 2, circleBefore: ['Kim'] })).toBe(
      `${plain}\n\nYour turn: circle, round 2. Read what the others wrote since your last post, then add something, disagree, or reply with exactly [PASS].`
    )
    expect(buildTurnPrompt(selection, false, { reason: 'handover', calledBy: 'Kim' })).toBe(
      `${plain}\n\nYour turn: Kim handed over to you with @Name.`
    )
    expect(buildTurnPrompt(selection, false, { reason: 'summary' })).toMatch(/\n\nYour turn: the summary\. Sum up briefly/)
    expect(buildTurnPrompt(selection, false, { reason: 'lead' })).toBe(
      `${plain}\n\nYour turn: the round you started here is over. To go on, write your next post: it starts another round here. When you are done, reply with exactly [PASS]; with post_to_room you take results to your other rooms.`
    )
    expect(buildTurnPrompt(selection, false, { reason: 'lead', lastRound: true, scene: { user: 'Alex' } })).toMatch(
      /\n\nYour turn: the round you started here is over, and no further round may start without Alex\. Sum up what came out of it, or reply with exactly \[PASS\]\./
    )
  })

  it('gives a running session its own posts that it wrote here from another room', () => {
    const more = [
      ...entries,
      entry({ author: 'mira', authorName: 'Mira', fromRoom: 'chef', text: 'Please plan the launch.' }),
      entry({ author: 'kim', authorName: 'Kim', text: 'Here is a plan.' }),
      entry({ author: 'mira', authorName: 'Mira', text: 'Next round, please.' })
    ]
    expect(selectPosts(more, 'mira', entries[6].id).posts.map((p) => p.text)).toEqual(['Please plan the launch.', 'Here is a plan.'])
  })
})

describe('black box', () => {
  const posts = [
    entry({ kind: 'room', author: 'app', authorName: 'Opergent', text: 'Main room created.' }),
    entry({ text: 'Who are you?' }),
    entry({ kind: 'tool', author: 'kim', authorName: 'Kim', text: 'Ran a command.' }),
    entry({ kind: 'usage', author: 'app', authorName: 'Opergent', text: 'Kim: 1.2 s' }),
    entry({ author: 'kim', authorName: 'Kim', authorTitle: 'Reviewer', model: 'GPT', text: 'I am Kim.' }),
    entry({ text: 'And you, box?' })
  ]

  it('reads only what people and AIs wrote', () => {
    const selection = selectPosts(posts, 'box', null, { messagesOnly: true })
    expect(selection.posts.map((p) => p.text)).toEqual(['Who are you?', 'I am Kim.', 'And you, box?'])
  })

  it('gets the posts as they are, with names only when needed', () => {
    const selection = selectPosts(posts, 'box', null, { messagesOnly: true })
    expect(buildBlackBoxPrompt(selection, false)).toBe('Who are you?\n\nI am Kim.\n\nAnd you, box?')
    expect(buildBlackBoxPrompt(selection, true)).toBe('[Alex]\nWho are you?\n\n[Kim]\nI am Kim.\n\n[Alex]\nAnd you, box?')
  })

  it('tells a black box its name and nothing else', () => {
    expect(blackBoxSystemPrompt({ ...mira, title: 'Admin', blackBox: true })).toBe('You are Mira.')
  })

  it('applies to black box personas and to everyone in a black box topic', () => {
    expect(isBlackBox(mira, topic)).toBe(false)
    expect(isBlackBox({ ...mira, blackBox: true }, topic)).toBe(true)
    expect(isBlackBox(mira, { ...topic, blackBox: true })).toBe(true)
  })

  it('shows the title in the header of a post', () => {
    expect(formatPost(posts[4])).toBe('[Kim, Reviewer · GPT · 2026-12-01 15:20]\nI am Kim.')
  })
})
