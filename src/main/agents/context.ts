// What a persona reads at every turn, in the order the concept sets:
// 1 General Rules, 2 persona, 3 its memory, 4 topic, 5 decisions,
// 6 its memory for the topic, 7 room memory, 8 participants and how the room
// works, 9 the new posts since its last turn. Points 1 to 8 form the system
// prompt, point 9 is the message of the turn.

import { createHash } from 'node:crypto'
import { listNames, nameWithTitle } from '../../shared/labels'
import { block, DEFAULT_TEXTS, textOf, type AppTexts, type TextKey, type TextValues } from '../../shared/texts'
import { withoutMarkers } from '../store/decisions'
import { entriesUntil } from '../store/log'
import type { LogEntry, Persona, Room, Topic, TurnReason } from '../../shared/types'

/** Rough estimate that is good enough for budgets: about four characters per token. */
export const CHARS_PER_TOKEN = 4

/** Token budgets from the concept: 18,000 tokens for everything a persona reads per turn. */
export const BUDGETS = {
  rulesAndPersona: 2500,
  memory: 4500,
  topic: 6000,
  room: 1000,
  /** The last posts of the room at the start of a session. */
  history: 4000
} as const

/** Upper limit for the new posts of one turn, so a very long backlog cannot flood a turn. */
const NEW_POSTS_MAX_TOKENS = 12_000

const SHORTENED = '\n[…shortened to fit the context budget]'

export interface TurnContext {
  rules: string
  persona: Persona
  /** The persona's Memory.md. */
  memory: string
  topic: Topic
  decisions: string
  /** The persona's memory for this topic. */
  topicMemory: string
  room: Room
  /** Rules of the room; empty when it has none. */
  roomRules: string
  /** Room memory; null when the room has none. */
  roomMemory: string | null
  /** Personas in the room, including this one. */
  participants: Persona[]
  /** Your name from the settings; empty when not set. */
  userName: string
  /** The names of the app's tools the persona has; none for a black box. */
  tools?: string[]
  /** With inter-room work: the names of the other rooms of the topic the persona takes part in. */
  otherRooms?: string[]
  /** The switch “A sentence before each step” in the Settings: in the work mode Agent, the AI says each larger step in a sentence. */
  stepSentences?: boolean
  /** The texts of the app, with your changes; the app's own when not given. */
  texts?: AppTexts
}

function chars(tokens: number): number {
  return tokens * CHARS_PER_TOKEN
}

function cut(text: string, max: number): string {
  if (text.length <= max) return text
  return text.slice(0, Math.max(0, max - SHORTENED.length)).replace(/\s+$/, '') + SHORTENED
}

/** Shares a budget between texts: short ones keep everything, long ones share the rest. */
export function fitTexts(texts: string[], maxChars: number): string[] {
  const order = texts.map((t, i) => ({ i, len: t.length })).sort((a, b) => a.len - b.len)
  const result = [...texts]
  let left = maxChars
  order.forEach(({ i }, n) => {
    const share = Math.floor(left / (order.length - n))
    result[i] = cut(texts[i], share)
    left -= result[i].length
  })
  return result
}

/** Drops a heading line like "# Memory of Mira" and returns what is left, or '' when nothing is. */
export function memoryContent(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  if (lines.length && /^#\s/.test(lines[0])) lines.shift()
  return lines.join('\n').trim()
}

/** The first line of a text with something in it, without a bullet. */
export function firstLine(text: string): string {
  const line = text.split('\n').find((l) => l.trim()) ?? ''
  return line.trim().replace(/^[-*]\s+/, '')
}

export function userLabel(userName: string): string {
  return userName.trim() || 'The user'
}

/** The values every text of a turn can hold: the persona, its room and topic, and you. */
export function sceneOf(persona: Persona, room: Room, topic: Topic, userName: string): TextValues {
  return {
    persona: persona.name,
    title: persona.title.trim(),
    name: nameWithTitle(persona.name, persona.title),
    room: room.name,
    topic: topic.title,
    user: userLabel(userName)
  }
}

/** Rooms as the AIs read them in the headers of posts: “# Office and # Main room”. */
export function roomList(names: string[]): string {
  return listNames(names.map((name) => `# ${name}`))
}

/** The tools of the app in the order the line about them names them. */
const TOOL_USES: [string, TextKey][] = [
  ['remember', 'use.remember'],
  ['change_note', 'use.change_note'],
  ['read_memory', 'use.read_memory'],
  ['look_up', 'use.look_up'],
  ['record_decision', 'use.record_decision'],
  ['post_to_main_room', 'use.post_to_main_room'],
  ['post_to_room', 'use.post_to_room']
]

/** What the tools of the app are for, for {tools}: the lines of the tools the persona has, in a fixed order. */
export function toolUses(tools: string[], texts: AppTexts = DEFAULT_TEXTS): string {
  return TOOL_USES.filter(([name]) => tools.includes(name))
    .map(([, key]) => textOf(texts, key))
    .filter(Boolean)
    .join('; ')
}

/**
 * The parts of the system prompt under names that stay when you rename their
 * headings: a session of Codex is told by these which parts changed. They are
 * the headings of the app, as the sessions kept them before the texts became
 * editable.
 */
const SECTION_HEADINGS = {
  'Opergent chatroom': 'heading.intro',
  'General Rules': 'heading.rules',
  'Rules of this room': 'heading.roomRules',
  'Your persona': 'heading.persona',
  'Your memory': 'heading.memory',
  Topic: 'heading.topic',
  'Decisions in this topic': 'heading.decisions',
  'Your memory for this topic': 'heading.topicMemory',
  'Memory of this room': 'heading.roomMemory',
  'Participants of this room': 'heading.participants'
} as const satisfies Record<string, TextKey>

type SectionKey = keyof typeof SECTION_HEADINGS

/** "## Your memory" -> "Your memory" */
function headingTitle(heading: string): string {
  return heading.replace(/^#+\s*/, '').trim()
}

/** The heading of a part as the AI reads it now; its fixed name when the heading is empty. */
export function sectionTitle(key: string, texts: AppTexts, scene: TextValues): string {
  const heading = Object.hasOwn(SECTION_HEADINGS, key) ? SECTION_HEADINGS[key as SectionKey] : null
  return (heading && headingTitle(textOf(texts, heading, scene))) || key
}

/** A part of the system prompt with its heading; the first part is the introduction. */
export interface PromptSection {
  /** Its fixed name, which stays when you rename the heading. */
  key: string
  /** Its heading as the AI reads it. */
  title: string
  text: string
}

/** The names of the AIs of the circle of the room in its order; all AIs of the room when every one sits out. */
export function circleNames(ctx: Pick<TurnContext, 'room' | 'participants'>): string[] {
  const { room, participants } = ctx
  const known = (ids: string[]) => ids.map((id) => participants.find((p) => p.id === id)).filter((p): p is Persona => p !== undefined)
  const order = [...known(room.circleOrder), ...participants.filter((p) => !room.circleOrder.includes(p.id))]
  const taking = order.filter((p) => !room.circleOut.includes(p.id))
  return (taking.length ? taking : order).map((p) => p.name)
}

/** Points 1 to 8: appended to Claude Code's own system prompt, or Codex's developer instructions. */
export function buildSystemPrompt(ctx: TurnContext): string {
  return buildPromptSections(ctx)
    .map((s) => s.text)
    .join('\n\n')
}

/** Points 1 to 8 as parts, so a Codex session can be told which of them changed. */
export function buildPromptSections(ctx: TurnContext): PromptSection[] {
  const { persona, topic, room } = ctx
  const texts = ctx.texts ?? DEFAULT_TEXTS
  const scene = sceneOf(persona, room, topic, ctx.userName)
  const t = (key: TextKey, values: TextValues = {}) => textOf(texts, key, { ...scene, ...values })
  const lines = (...items: string[]) => items.filter(Boolean).join('\n')

  const personaParts = [lines(t('persona.name'), persona.title.trim() ? t('persona.title') : '')]
  if (persona.task.trim()) personaParts.push(block(t('persona.task'), persona.task))
  if (persona.expertise.trim()) personaParts.push(block(t('persona.expertise'), persona.expertise))
  if (persona.rules.trim()) personaParts.push(block(t('persona.rules'), persona.rules))
  const [rules, roomRules, personaText] = fitTexts(
    [memoryContent(ctx.rules), memoryContent(ctx.roomRules), personaParts.filter(Boolean).join('\n\n')],
    chars(BUDGETS.rulesAndPersona)
  )

  const [memory, topicMemory] = fitTexts(
    [memoryContent(ctx.memory), memoryContent(ctx.topicMemory)],
    chars(BUDGETS.memory)
  )

  const topicText = [t('topic.title'), topic.description.trim()].filter(Boolean).join('\n\n')
  const [topicPart, decisions] = fitTexts([topicText, memoryContent(withoutMarkers(ctx.decisions))], chars(BUDGETS.topic))

  const others = ctx.participants.filter((p) => p.id !== persona.id)
  const people = [t('participants.user'), t('participants.you')]
  for (const p of others) {
    const task = firstLine(p.task)
    const name = nameWithTitle(p.name, p.title)
    people.push(task ? t('participants.other', { name, task }) : t('participants.otherWithoutTask', { name }))
  }
  const rounds = room.reactionsBy[persona.id] ?? room.reactions
  const tools = ctx.tools ?? []
  const howTo = lines(
    t('howTo.speak'),
    t('howTo.headers'),
    t('howTo.reply'),
    t('howTo.pass'),
    ...(!others.length
      ? []
      : room.circle
        ? [t('howTo.circle', { order: listNames(circleNames(ctx)) }), room.circles > 1 ? t('howTo.circleRounds', { circles: room.circles }) : '']
        : [
            t('howTo.whoAnswers'),
            rounds <= 0 ? t('howTo.reactionsNone') : rounds === 1 ? t('howTo.reactionsOne') : t('howTo.reactionsMany', { rounds }),
            t('howTo.handover')
          ]),
    tools.includes('post_to_room') && ctx.otherRooms?.length ? t('howTo.otherRooms', { rooms: roomList(ctx.otherRooms) }) : '',
    persona.mode === 'api-chat' ? t('howTo.apiChat') : t('howTo.workFolder'),
    persona.mode !== 'api-chat' && ctx.stepSentences ? t('howTo.steps') : '',
    tools.length ? t('howTo.tools', { tools: toolUses(tools, texts) }) : ''
  )
  const [roomMemory, roomPart] = fitTexts(
    [
      ctx.roomMemory === null ? '' : memoryContent(ctx.roomMemory),
      [lines(...people), block(t('heading.howTo'), howTo)].filter(Boolean).join('\n\n')
    ],
    chars(BUDGETS.room)
  )

  const parts: PromptSection[] = []
  const add = (key: SectionKey, body: string) => {
    const heading = t(SECTION_HEADINGS[key])
    const text = block(heading, body)
    if (text) parts.push({ key, title: headingTitle(heading) || key, text })
  }
  add('Opergent chatroom', t('intro'))
  add('General Rules', rules)
  add('Rules of this room', roomRules)
  add('Your persona', personaText)
  add('Your memory', memory)
  add('Topic', topicPart)
  add('Decisions in this topic', decisions)
  add('Your memory for this topic', topicMemory)
  add('Memory of this room', roomMemory)
  add('Participants of this room', roomPart)
  return parts
}

/** A short fingerprint of every part, to see later which parts changed. */
export function sectionHashes(sections: PromptSection[]): Record<string, string> {
  const hashes: Record<string, string> = {}
  for (const s of sections) hashes[s.key] = createHash('sha256').update(s.text).digest('hex').slice(0, 16)
  return hashes
}

/**
 * The message that tells a running Codex session what changed in its
 * instructions: Codex keeps the instructions a session started with, so new
 * memories, decisions or rules reach the persona this way. Null when nothing
 * changed.
 */
export function instructionsUpdate(
  before: Record<string, string> | null,
  sections: PromptSection[],
  texts: AppTexts = DEFAULT_TEXTS,
  scene: TextValues = {}
): string | null {
  const now = sectionHashes(sections)
  const changed = sections.filter((s) => !before || before[s.key] !== now[s.key])
  const removed = before ? Object.keys(before).filter((key) => !(key in now)) : []
  if (!changed.length && !removed.length) return null
  const parts = [textOf(texts, 'changed.intro')]
  if (changed.length) parts.push(block(textOf(texts, 'changed.replace'), changed.map((s) => s.text).join('\n\n')))
  if (removed.length) {
    const names = removed.map((key) => `“${sectionTitle(key, texts, scene)}”`).join(', ')
    parts.push(textOf(texts, 'changed.removed', { parts: names }))
  }
  return parts.filter(Boolean).join('\n\n')
}

/** "2026-12-01T15:20:11.123+01:00" -> "2026-12-01 15:20" */
function postTime(iso: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(iso)
  return m ? `${m[1]} ${m[2]}` : iso
}

/**
 * A post as an AI reads it, with a header; a post from another room names it,
 * when the name is known. inRoom names the room of a post that look_up found
 * in another room than the one of the AI.
 */
export function formatPost(entry: LogEntry, roomName?: (id: string) => string | undefined, inRoom?: string): string {
  const head = [nameWithTitle(entry.authorName || entry.author, entry.authorTitle)]
  if (entry.model) head.push(entry.model)
  head.push(postTime(entry.time))
  if (inRoom) head.push(`in # ${inRoom}`)
  if (entry.fromRoom) {
    const name = roomName?.(entry.fromRoom)
    head.push(name ? `from # ${name}` : 'from another room')
  }
  return `[${head.join(' · ')}]\n${entry.text.trim()}`
}

/** Entries a persona reads: posts and room changes, not tool output, approvals or usage. */
export function isPost(entry: LogEntry): boolean {
  return entry.kind === 'message' || entry.kind === 'room'
}

export interface PostSelection {
  posts: LogEntry[]
  /** Posts that did not fit. */
  omitted: number
}

/**
 * The posts for a turn. A running session already knows everything up to
 * lastSeen, so it gets only what came after, without its own posts: those it
 * wrote here from another room it reads, as its session here did not write
 * them. A new session gets the last posts of the room up to the history budget.
 * Both end at until, the entry the round of the turn began with.
 */
export function selectPosts(
  entries: LogEntry[],
  personaId: string,
  lastSeen: string | null,
  options: { messagesOnly?: boolean; until?: string | null } = {}
): PostSelection {
  // A black box reads only what people and AIs wrote, no notes of the app.
  const wanted = (e: LogEntry) => (options.messagesOnly ? e.kind === 'message' : isPost(e))
  const readable = entriesUntil(entries, options.until)
  let candidates: LogEntry[]
  let maxChars: number
  if (lastSeen === null) {
    candidates = readable.filter(wanted)
    maxChars = chars(BUDGETS.history)
  } else {
    const index = entries.findIndex((e) => e.id === lastSeen)
    // Read past the end of the round already: nothing new.
    const after = index < 0 ? readable : index < readable.length ? readable.slice(index + 1) : []
    candidates = after.filter((e) => wanted(e) && (e.author !== personaId || e.fromRoom !== undefined))
    maxChars = chars(NEW_POSTS_MAX_TOKENS)
  }
  const posts = fitNewest(candidates, maxChars)
  return { posts, omitted: candidates.length - posts.length }
}

/** What a turn counts as read once it is done: up to the end of its round, never less than before. */
export function readUpTo(entries: LogEntry[], lastSeen: string | null, until: string | null | undefined): string {
  const readable = entriesUntil(entries, until)
  const end = readable.length ? readable[readable.length - 1].id : ''
  if (lastSeen === null) return end
  const before = entries.findIndex((e) => e.id === lastSeen)
  return before >= readable.length ? lastSeen : end
}

/** Keeps the newest posts that fit; a single post that is too long is shortened. */
function fitNewest(posts: LogEntry[], maxChars: number): LogEntry[] {
  const kept: LogEntry[] = []
  let used = 0
  for (let i = posts.length - 1; i >= 0; i--) {
    const size = formatPost(posts[i]).length + 2
    if (used + size > maxChars) {
      if (kept.length === 0) kept.unshift({ ...posts[i], text: cut(posts[i].text, maxChars - 100) })
      break
    }
    kept.unshift(posts[i])
    used += size
  }
  return kept
}

/** A black box persona, or any persona in a black box topic. */
export function isBlackBox(persona: Persona, topic: Topic): boolean {
  return persona.blackBox || topic.blackBox
}

/** The whole system prompt of a black box: its name and nothing else. */
export function blackBoxSystemPrompt(persona: Persona, texts: AppTexts = DEFAULT_TEXTS): string {
  return textOf(texts, 'blackBox', { persona: persona.name })
}

/**
 * The message of a black box turn: only the posts, without any text of the
 * app, times or models. Names come only when others than you write in the room.
 */
export function buildBlackBoxPrompt(selection: PostSelection, withNames: boolean): string {
  return selection.posts
    .map((post) => (withNames ? `[${post.authorName || post.author}]\n${post.text.trim()}` : post.text.trim()))
    .join('\n\n')
}

export interface TurnOptions {
  /** Why the turn runs; a post of yours needs no words. */
  reason?: TurnReason
  /** Who handed over with @Name. */
  calledBy?: string
  /** For a reaction: its reaction round, from 1. */
  reactionRound?: number
  /** For a turn in a circle: how many times it went round so far, from 1. */
  circleRound?: number
  /** For a turn in a circle: the names of the AIs that answered before it this time round. */
  circleBefore?: string[]
  /** For leading a round: no further round may start, so the answer starts none. */
  lastRound?: boolean
  /** Names of the rooms of the topic, for posts written from another room. */
  roomName?(id: string): string | undefined
  /** At the start of a session: the archivist's recap of the posts before the ones it gets in full. */
  recap?: string | null
  /** The texts of the app, with your changes; the app's own when not given. */
  texts?: AppTexts
  /** The persona, its room and topic, and you, for the placeholders of the texts. */
  scene?: TextValues
}

/** One line after the posts that says why it is your turn. */
export function turnHint(options: TurnOptions): string {
  const t = (key: TextKey, values: TextValues = {}) => textOf(options.texts ?? DEFAULT_TEXTS, key, { ...options.scene, ...values })
  switch (options.reason) {
    case 'reaction':
      if ((options.reactionRound ?? 1) > 1) return t('hint.reactionN', { round: options.reactionRound })
      return t('hint.reaction')
    case 'circle':
      if ((options.circleRound ?? 1) > 1) return t('hint.circleN', { round: options.circleRound })
      return options.circleBefore?.length ? t('hint.circle', { before: listNames(options.circleBefore) }) : ''
    case 'handover':
      return t('hint.handover', { caller: options.calledBy || 'another AI' })
    case 'summary':
      return t('hint.summary')
    case 'lead':
      return t(options.lastRound ? 'hint.leadLast' : 'hint.lead')
    default:
      return ''
  }
}

/** Point 9: the message of the turn. */
export function buildTurnPrompt(selection: PostSelection, newSession: boolean, options: TurnOptions = {}): string {
  const { posts, omitted } = selection
  const t = (key: TextKey, values: TextValues = {}) => textOf(options.texts ?? DEFAULT_TEXTS, key, { ...options.scene, ...values })
  const recap = newSession ? options.recap?.trim() ?? '' : ''
  const head: string[] = []
  if (recap) head.push(t('opening.recap'), `<recap>\n${recap}\n</recap>`)
  const intro = !newSession ? t('opening.running') : recap ? t('opening.afterRecap') : t('opening.newSession')
  const lines = [intro]
  if (omitted > 0 && !recap) lines.push(t(omitted === 1 ? 'omitted.one' : 'omitted.many', { count: omitted }))
  if (posts.length === 0) lines.push(t('none'))
  const hint = turnHint(options)
  return [...head, lines.filter(Boolean).join('\n'), ...posts.map((post) => formatPost(post, options.roomName)), hint]
    .filter(Boolean)
    .join('\n\n')
}

/** The message to a persona that left the room or the topic: it keeps notes before its session there ends. */
export function leavePrompt(what: 'room' | 'topic', texts: AppTexts = DEFAULT_TEXTS, scene: TextValues = {}): string {
  return [textOf(texts, what === 'topic' ? 'leave.topic' : 'leave.room', scene), textOf(texts, 'leave.notes', scene)].filter(Boolean).join('\n\n')
}

/** The message that ends a session that is nearly full: the AI keeps notes for its next one. */
export function sessionEndPrompt(percent: number, texts: AppTexts = DEFAULT_TEXTS, scene: TextValues = {}): string {
  return [textOf(texts, 'sessionEnd.now', { ...scene, percent }), textOf(texts, 'sessionEnd.notes', scene)].filter(Boolean).join('\n\n')
}

/** The message that ends a session of Claude Code after a turn on the web: the AI keeps notes for its next one. */
export function searchEndPrompt(texts: AppTexts = DEFAULT_TEXTS, scene: TextValues = {}): string {
  return [textOf(texts, 'sessionEnd.search', scene), textOf(texts, 'sessionEnd.notes', scene)].filter(Boolean).join('\n\n')
}

/** The message that ends a session of Codex whose tools of the app changed: the AI keeps notes for the new one. */
export function toolsEndPrompt(texts: AppTexts = DEFAULT_TEXTS, scene: TextValues = {}): string {
  return [textOf(texts, 'sessionEnd.tools', scene), textOf(texts, 'sessionEnd.notes', scene)].filter(Boolean).join('\n\n')
}
