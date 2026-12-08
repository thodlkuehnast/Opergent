// The tools the app gives the AIs of a room: keep a note in a memory, change
// or remove a note of its own, read a memory, look up earlier posts of the
// room or of the other rooms of the topic, record a decision, write to the
// main room and, with inter-room work, write to another room and start a
// round there. Claude Code gets them from an MCP server inside the app, Codex
// as tools of its session; both end up here. A black box gets none.

import { createHash } from 'node:crypto'
import { z } from 'zod'
import { DEFAULT_TEXTS, TEXT_KEYS, TEXTS, textOf, type AppTexts, type TextKey } from '../../shared/texts'
import type { LogEntry, Persona } from '../../shared/types'
import { LOOK_UP_DEFAULT, LOOK_UP_MAX } from '../store/lookup'
import { targetForAI } from '../store/memory'
import type { AuthorLabel, Store } from '../store/store'
import { formatPost } from './context'

/** The name of the app's MCP server for Claude Code; its tools are called mcp__opergent__<name>. */
export const APP_TOOL_SERVER = 'opergent'
export const APP_TOOL_PREFIX = `mcp__${APP_TOOL_SERVER}__`

export interface AppToolResult {
  text: string
  isError: boolean
}

export interface AppTool {
  name: string
  description: string
  /** The input as zod fields; Claude Code and Codex get it as JSON Schema. */
  shape: z.ZodRawShape
  /** You changed its description or the description of a field. */
  edited?: boolean
  run(input: unknown): Promise<AppToolResult>
}

/** Who uses the tools, and where. */
export interface AppToolTarget {
  store: Store
  topicId: string
  roomId: string
  /** In the main room there is no tool to write to the main room. */
  isMainRoom: boolean
  persona: Persona
  /** Model and effort as the chat shows them, for the entries of the tools in the log. */
  label: AuthorLabel
  /** The persona left the room or the topic and keeps its last notes: only in its own memories. */
  left?: boolean
  /** The entry the round of the turn began with: look_up finds nothing after it. */
  until?: string | null
  /** The texts of the app, with your changes; the app's own when not given. */
  texts?: AppTexts
  /** Inter-room work, when it is on in the topic and the persona takes part in other rooms; without it there is no post_to_room. */
  interRoom?: InterRoomTarget
}

/** The other rooms of the topic the persona takes part in, and the way to write there. */
export interface InterRoomTarget {
  rooms: { id: string; name: string }[]
  /** Writes the post to the room and starts a round there, or holds it until the round there is over; returns what the AI is told. */
  post(roomId: string, text: string): Promise<string>
}

/** The room of the topic with this name, as an AI writes it: letter case, quotes and a leading # do not matter. */
export function roomNamed<T extends { name: string }>(rooms: T[], name: string): T | undefined {
  const plain = (text: string) => text.trim().replace(/^#\s*/, '').replace(/^[“"'](.*)[”"']$/, '$1').trim().toLowerCase()
  const wanted = plain(name)
  return rooms.find((r) => plain(r.name) === wanted)
}

/** Characters of posts a look-up gives at most, and of one post. */
const LOOK_UP_CHARS = 40_000
const POST_CHARS = 6000
/** Characters of a memory read gives at most. */
const READ_CHARS = 60_000

const NOTE_MAX = 2000
/** A piece of a note by which an AI names the note it changes. */
const PIECE_MAX = 500
const REASON_MAX = 200
const DECISION_MAX = 4000
const POST_MAX = 20_000

export function isAppTool(name: string): boolean {
  return name.startsWith(APP_TOOL_PREFIX)
}

/** "mcp__opergent__remember" -> "remember" */
export function appToolName(name: string): string {
  return isAppTool(name) ? name.slice(APP_TOOL_PREFIX.length) : name
}

/** The activity line while an app tool runs. */
export function appToolActivity(name: string): string {
  switch (appToolName(name)) {
    case 'remember':
      return 'Taking a note'
    case 'change_note':
      return 'Changing a note'
    case 'read_memory':
      return 'Reading the memory'
    case 'look_up':
      return 'Looking up earlier posts'
    case 'record_decision':
      return 'Recording a decision'
    case 'post_to_main_room':
      return 'Writing to the main room'
    case 'post_to_room':
      return 'Writing to another room'
    default:
      return 'Using a tool of the app'
  }
}

/** The input of a tool as JSON Schema, as Codex wants it. */
export function appToolSchema(tool: AppTool): Record<string, unknown> {
  const schema = z.toJSONSchema(z.object(tool.shape)) as Record<string, unknown>
  delete schema.$schema
  return schema
}

function count(n: number): string {
  return n.toLocaleString('en-US')
}

function shorten(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max).replace(/\s+$/, '')}\n[…shortened]` : text
}

function failure(err: unknown): AppToolResult {
  return { text: err instanceof Error ? err.message : String(err), isError: true }
}

/**
 * The posts of a look-up, newest first until the budget is used, then shown
 * oldest first. A post of another room than roomId names it in its header.
 */
function lookUpText(entries: LogEntry[], total: number, roomName: (id: string) => string | undefined, roomId: string, where: string): string {
  if (total === 0) return `No posts in ${where} match.`
  const shown: string[] = []
  let used = 0
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]
    const inRoom = entry.room === roomId ? undefined : (roomName(entry.room) ?? 'another room')
    const text = formatPost({ ...entry, text: shorten(entry.text.trim(), POST_CHARS) }, roomName, inRoom)
    if (shown.length && used + text.length > LOOK_UP_CHARS) break
    shown.unshift(text)
    used += text.length + 2
  }
  const head =
    shown.length === total
      ? `${total === 1 ? '1 post matches' : `${count(total)} posts match`}, oldest first:`
      : `${count(total)} posts match; here are the newest ${count(shown.length)}, oldest first. Narrow the words or the time to see others.`
  return [head, ...shown].join('\n\n')
}

/** The texts of a tool in the catalog: its description and those of its fields. */
function toolTextKeys(name: string): TextKey[] {
  return TEXT_KEYS.filter((key) => key === `tool.${name}` || key.startsWith(`tool.${name}.`))
}

/** The tools for one persona in one room. */
export function appToolsFor(target: AppToolTarget): AppTool[] {
  const { store, topicId, roomId, persona, left = false, until = null } = target
  const texts = target.texts ?? DEFAULT_TEXTS
  /** A field with its description; an empty description is left out. */
  const field = <T extends z.ZodType>(schema: T, key: TextKey): T => {
    const text = textOf(texts, key, { default: LOOK_UP_DEFAULT })
    return text ? schema.describe(text) : schema
  }
  const tool = <S extends z.ZodRawShape>(
    name: string,
    shape: S,
    run: (input: z.infer<z.ZodObject<S>>) => Promise<string>
  ): AppTool => ({
    name,
    description: textOf(texts, `tool.${name}` as TextKey),
    shape,
    edited: toolTextKeys(name).some((key) => texts.texts[key] !== TEXTS[key].text),
    async run(input) {
      const parsed = z.object(shape).safeParse(input ?? {})
      if (!parsed.success) {
        const problems = parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')
        return { text: `Invalid input: ${problems}`, isError: true }
      }
      try {
        return { text: await run(parsed.data), isError: false }
      } catch (err) {
        return failure(err)
      }
    }
  })

  const tools: AppTool[] = [
    tool(
      'remember',
      {
        memory: field(z.enum(['personal', 'topic', 'room']), 'tool.remember.memory'),
        note: field(z.string().min(1).max(NOTE_MAX), 'tool.remember.note'),
        reason: field(z.string().min(1).max(REASON_MAX), 'tool.remember.reason')
      },
      async ({ memory, note, reason }) => {
        await store.noteMemory(topicId, roomId, persona.id, memory, note, reason, { left, label: target.label })
        return `Noted in ${targetForAI(memory)}.`
      }
    ),
    tool(
      'change_note',
      {
        memory: field(z.enum(['personal', 'topic']), 'tool.change_note.memory'),
        note: field(z.string().min(1).max(PIECE_MAX), 'tool.change_note.note'),
        text: field(z.string().min(1).max(NOTE_MAX).optional(), 'tool.change_note.text'),
        reason: field(z.string().min(1).max(REASON_MAX), 'tool.change_note.reason')
      },
      async ({ memory, note, text, reason }) => {
        await store.changeMemoryNote(topicId, roomId, persona.id, memory, note, text ?? null, reason, { left, label: target.label })
        return text === undefined ? `Removed the note from ${targetForAI(memory)}.` : `Changed the note in ${targetForAI(memory)}.`
      }
    ),
    tool(
      'read_memory',
      { file: field(z.string().max(200).optional(), 'tool.read_memory.file') },
      async ({ file }) => {
        if (!file?.trim()) {
          const items = await store.memoryOverview(topicId, roomId, persona.id)
          const lines = items.map((item) => `- ${item.name}: ${count(item.chars)} characters`)
          return ['What you can read:', ...lines, 'Give one of these names as file to read it.'].join('\n')
        }
        const memory = await store.readOwnMemory(topicId, roomId, persona.id, file)
        const text = memory.text.trim()
        return text ? shorten(text, READ_CHARS) : `${memory.name} is empty.`
      }
    ),
    tool(
      'look_up',
      {
        query: field(z.string().max(500).optional(), 'tool.look_up.query'),
        room: field(z.string().max(200).optional(), 'tool.look_up.room'),
        from: field(z.string().max(40).optional(), 'tool.look_up.from'),
        to: field(z.string().max(40).optional(), 'tool.look_up.to'),
        limit: field(z.number().int().min(1).max(LOOK_UP_MAX).optional(), 'tool.look_up.limit')
      },
      async ({ room, ...input }) => {
        const rooms = await store.listRooms(topicId)
        const names = new Map(rooms.map((r) => [r.id, r.name]))
        // This room, another room of the topic by its name, or all of them; a room named “all” comes first.
        const wanted = room?.trim() ?? ''
        const named = wanted ? roomNamed(rooms, wanted) : undefined
        const all = !named && wanted.toLowerCase() === 'all'
        if (wanted && !named && !all) {
          throw new Error(
            `This topic has no room named “${wanted}”. Its rooms: ${rooms.map((r) => r.name).join(', ')}. Or give all for every room.`
          )
        }
        const ids = all ? rooms.map((r) => r.id) : [named?.id ?? roomId]
        const result = await store.lookUp(topicId, roomId, persona.id, input, until, ids)
        const where = all ? 'the rooms of this topic' : named && named.id !== roomId ? `# ${named.name}` : 'this room'
        return lookUpText(result.entries, result.total, (id) => names.get(id), roomId, where)
      }
    ),
    tool(
      'record_decision',
      { text: field(z.string().min(1).max(DECISION_MAX), 'tool.record_decision.text') },
      async ({ text }) => {
        await store.recordDecision(topicId, roomId, persona.id, text, target.label)
        return 'Recorded as a decision of the topic. Every AI in the topic reads it from now on.'
      }
    )
  ]
  if (!target.isMainRoom) {
    tools.push(
      tool(
        'post_to_main_room',
        { text: field(z.string().min(1).max(POST_MAX), 'tool.post_to_main_room.text') },
        async ({ text }) => {
          await store.postToMainRoom(topicId, roomId, persona.id, text, target.label)
          return 'Posted to the main room.'
        }
      )
    )
  }
  const interRoom = target.interRoom
  if (interRoom && interRoom.rooms.length && !left) {
    tools.push(
      tool(
        'post_to_room',
        {
          room: field(z.string().min(1).max(200), 'tool.post_to_room.room'),
          text: field(z.string().min(1).max(POST_MAX), 'tool.post_to_room.text')
        },
        async ({ room, text }) => {
          const to = roomNamed(interRoom.rooms, room)
          if (!to) throw new Error(`You take part in no other room named “${room}”. Your other rooms: ${interRoom.rooms.map((r) => r.name).join(', ')}.`)
          return interRoom.post(to.id, text)
        }
      )
    )
  }
  return tools
}

/**
 * Goes up when the tools change, so that sessions of Codex start again with
 * the new ones. 2: in a namespace of their own. 3: look_up in other rooms.
 */
const APP_TOOLS_VERSION = 3

/** No tools, the same in every version: a session without them, such as a black box's, goes on. */
const NO_TOOLS = '1:'

/**
 * The tools a session of Codex starts with; it keeps them, so a session with
 * others starts again. Descriptions you changed count as well, so that it
 * reads your new ones; the app's own count through APP_TOOLS_VERSION.
 */
export function appToolsFingerprint(tools: AppTool[]): string {
  if (!tools.length) return NO_TOOLS
  // By code points, as before, so that the fingerprint does not depend on the language of the computer.
  const sorted = [...tools].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  const names = `${APP_TOOLS_VERSION}:${sorted.map((t) => t.name).join(',')}`
  if (!tools.some((t) => t.edited)) return names
  const described = JSON.stringify(sorted.map((t) => [t.name, t.description, appToolSchema(t)]))
  return `${names}:${createHash('sha256').update(described).digest('hex').slice(0, 12)}`
}
