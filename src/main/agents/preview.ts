// What a persona gets from the app for a turn of a kind, for the page Rules:
// the system prompt, the tools of the app and the message of the turn, with
// the texts as you see them on the page, saved or not yet.

import { listNames, nameWithTitle } from '../../shared/labels'
import {
  appTexts,
  TEXT_KEYS,
  textOf,
  withDrafts,
  type TextKey,
  type TextPreview,
  type TextPreviewRequest,
  type TextValues
} from '../../shared/texts'
import { USER_AUTHOR, type Store } from '../store/store'
import { LOOK_UP_DEFAULT } from '../store/lookup'
import { appToolSchema, appToolsFor } from './apptools'
import {
  BUDGETS,
  CHARS_PER_TOKEN,
  blackBoxSystemPrompt,
  buildBlackBoxPrompt,
  buildPromptSections,
  buildTurnPrompt,
  circleNames,
  firstLine,
  isBlackBox,
  isPost,
  leavePrompt,
  roomList as roomListText,
  sceneOf,
  searchEndPrompt,
  sectionTitle,
  selectPosts,
  sessionEndPrompt,
  toolsEndPrompt,
  toolUses,
  type TurnOptions
} from './context'
import { loadTurnContext, modelName } from './engine'

/** The posts of the room a preview reads. */
const LOG_WINDOW = 2000
/** A running session gets the newest posts since its last turn; the preview takes the last few. */
const NEW_POSTS = 3
/** A session ends when its context is this full; the preview shows the session end with it. */
const EXAMPLE_PERCENT = 85
const EXAMPLE_RECAP = '(Here the archivist sums up the earlier posts of the room, the older the shorter.)'

/** The parts of the system prompt that share a budget. */
const SHARED_BUDGETS: { parts: string[]; limit: number }[] = [
  { parts: ['General Rules', 'Rules of this room', 'Your persona'], limit: BUDGETS.rulesAndPersona },
  { parts: ['Your memory', 'Your memory for this topic'], limit: BUDGETS.memory },
  { parts: ['Topic', 'Decisions in this topic'], limit: BUDGETS.topic },
  { parts: ['Memory of this room', 'Participants of this room'], limit: BUDGETS.room }
]

export async function previewTexts(store: Store, request: TextPreviewRequest): Promise<TextPreview> {
  const texts = withDrafts(appTexts(await store.getSavedTexts()), request.drafts, request.passWord)
  const { topic, room, participants } = await store.roomTarget(request.topicId, request.roomId)
  const persona = participants.find((p) => p.id === request.personaId)
  if (!persona) throw new Error('This persona is not in the room.')
  const blackBox = isBlackBox(persona, topic)
  const roomList = await store.listRooms(topic.id)
  // With inter-room work, as a turn gets it; the preview writes nowhere.
  const otherRooms = topic.interRoom && !blackBox ? roomList.filter((r) => r.id !== room.id && r.participants.includes(persona.id)) : []
  const interRoom = otherRooms.length
    ? { rooms: otherRooms.map((r) => ({ id: r.id, name: r.name })), post: async () => 'The preview writes nowhere.' }
    : undefined
  const appTools = blackBox
    ? []
    : appToolsFor({
        store,
        topicId: topic.id,
        roomId: room.id,
        isMainRoom: room.isMain,
        persona,
        label: { model: modelName(persona.model), effort: persona.effort },
        texts,
        interRoom
      })
  const context = await loadTurnContext(store, topic, room, persona, participants, appTools, texts)
  if (interRoom) context.otherRooms = interRoom.rooms.map((r) => r.name)
  const scene = sceneOf(persona, room, topic, context.userName)
  const others = participants.filter((p) => p.id !== persona.id)
  const withTask = others.find((p) => firstLine(p.task))
  const other = withTask ?? others[0]
  const rounds = room.reactionsBy[persona.id] ?? room.reactions
  // Who answered before the persona in a circle: the AI before it in the order, or another AI of the room.
  const order = circleNames(context)
  const place = order.indexOf(persona.name)
  const before = place > 0 ? order[place - 1] : (other?.name ?? 'Kim')

  const entries = await store.readLog(topic.id, room.id, LOG_WINDOW)
  const fresh = { posts: entries.filter((e) => (blackBox ? e.kind === 'message' : isPost(e)) && e.author !== persona.id).slice(-NEW_POSTS), omitted: 0 }
  const start = selectPosts(entries, persona.id, null, { messagesOnly: blackBox })
  const roomNames = new Map(roomList.map((r) => [r.id, r.name]))

  // The values of each text, as the app puts them in at a turn; examples where the room has none.
  const values: Partial<Record<TextKey, TextValues>> = {
    'participants.other': { name: withTask ? nameWithTitle(withTask.name, withTask.title) : 'Kim, Reviewer', task: withTask ? firstLine(withTask.task) : 'Checks drafts for gaps.' },
    'participants.otherWithoutTask': { name: other ? nameWithTitle(other.name, other.title) : 'Kim, Reviewer' },
    'howTo.reactionsMany': { rounds: Math.max(2, rounds) },
    'howTo.circle': { order: listNames(circleNames(context).length > 1 ? circleNames(context) : ['Mira', 'Kim', 'Lena']) },
    'howTo.circleRounds': { circles: Math.max(2, room.circles) },
    'hint.circle': { before },
    'howTo.tools': { tools: toolUses(context.tools ?? [], texts) },
    'omitted.one': { count: 1 },
    'omitted.many': { count: start.omitted > 1 ? start.omitted : 3 },
    'hint.reactionN': { round: 2 },
    'hint.handover': { caller: other?.name ?? 'another AI' },
    'howTo.otherRooms': { rooms: roomListText(otherRooms.length ? otherRooms.map((r) => r.name) : ['Office']) },
    'sessionEnd.now': { percent: EXAMPLE_PERCENT },
    'changed.removed': { parts: `“${sectionTitle('Memory of this room', texts, scene)}”` },
    'tool.look_up.limit': { default: LOOK_UP_DEFAULT }
  }
  const filled = Object.fromEntries(TEXT_KEYS.map((key) => [key, textOf(texts, key, { ...scene, ...values[key] })])) as Record<TextKey, string>
  const valuesOf = (key: TextKey) =>
    Object.fromEntries(Object.entries({ ...scene, ...values[key], pass: texts.pass }).map(([name, value]) => [name, String(value)]))

  const sections = blackBox ? [] : buildPromptSections(context)
  const system = blackBox ? [{ key: 'System prompt', title: 'System prompt', text: blackBoxSystemPrompt(persona, texts) }] : sections
  const tokens = (parts: string[]) =>
    Math.ceil(sections.filter((s) => parts.includes(s.key)).reduce((sum, s) => sum + s.text.length, 0) / CHARS_PER_TOKEN)

  const options: TurnOptions = { roomName: (id) => roomNames.get(id), texts, scene }
  const message = (): string | null => {
    const kind = request.kind
    if (blackBox) {
      // A black box keeps no notes: it takes no turn at the end of a session or when it leaves.
      if (kind === 'sessionEnd' || kind === 'searchEnd' || kind === 'toolsEnd' || kind === 'leave') return null
      const selection = kind === 'newSession' || kind === 'recap' ? start : fresh
      return buildBlackBoxPrompt(selection, others.length > 0 || selection.posts.some((p) => p.author !== USER_AUTHOR))
    }
    switch (kind) {
      case 'post':
        return buildTurnPrompt(fresh, false, { ...options, reason: 'post' })
      case 'reaction':
        return buildTurnPrompt(fresh, false, { ...options, reason: 'reaction', reactionRound: 1 })
      case 'reaction2':
        return buildTurnPrompt(fresh, false, { ...options, reason: 'reaction', reactionRound: 2 })
      case 'circle':
        return buildTurnPrompt(fresh, false, { ...options, reason: 'circle', circleRound: 1, circleBefore: [before] })
      case 'circle2':
        return buildTurnPrompt(fresh, false, { ...options, reason: 'circle', circleRound: 2 })
      case 'handover':
        return buildTurnPrompt(fresh, false, { ...options, reason: 'handover', calledBy: other?.name })
      case 'summary':
        return buildTurnPrompt(fresh, false, { ...options, reason: 'summary' })
      case 'lead':
        return buildTurnPrompt(fresh, false, { ...options, reason: 'lead' })
      case 'newSession':
        return buildTurnPrompt(start, true, { ...options, reason: 'post' })
      case 'recap':
        return buildTurnPrompt(start, true, { ...options, reason: 'post', recap: EXAMPLE_RECAP })
      case 'sessionEnd':
        return sessionEndPrompt(EXAMPLE_PERCENT, texts, scene)
      case 'searchEnd':
        // Only a session of Claude Code ends after a turn on the web.
        return persona.provider === 'anthropic' && persona.mode !== 'api-chat' ? searchEndPrompt(texts, scene) : null
      case 'toolsEnd':
        // Only a session of Codex keeps the tools it started with.
        return persona.provider === 'openai' && persona.mode !== 'api-chat' ? toolsEndPrompt(texts, scene) : null
      case 'leave':
        return leavePrompt('room', texts, scene)
    }
  }

  return {
    filled,
    values: Object.fromEntries(TEXT_KEYS.map((key) => [key, valuesOf(key)])) as Record<TextKey, Record<string, string>>,
    agent: persona.mode === 'api-chat' ? 'api-chat' : persona.provider === 'openai' ? 'codex' : 'claude',
    blackBox,
    system: system.map(({ key, title, text }) => ({ key, title, text })),
    budgets: blackBox ? [] : SHARED_BUDGETS.map((b) => ({ ...b, tokens: tokens(b.parts) })),
    tools: appTools.map((tool) => {
      const properties = (appToolSchema(tool).properties ?? {}) as Record<string, { description?: string }>
      return {
        name: tool.name,
        description: tool.description,
        fields: Object.entries(properties).map(([name, field]) => ({ name, description: field.description ?? '' }))
      }
    }),
    message: message()
  }
}
