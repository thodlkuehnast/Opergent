// Your chat with the archivist, on its page. You ask it what it changed, what
// a memory says or said before, and ask it for changes. It reads with tools of
// its own and proposes each change on a card, with the text before and after;
// only Apply changes the memory, as a step of its history. It never empties a
// memory, and what is not a memory stays out of its reach: profiles, rules,
// settings, posts, work folders, the private folder and black boxes. Each
// answer is one turn with the chat so far, so “New chat” starts over.

import { z } from 'zod'
import { archivistAccess } from '../../shared/agents'
import { modelsFor, withTurnEffort } from '../../shared/models'
import type {
  ArchivistChatLive,
  ArchivistChatState,
  ArchivistOutcome,
  ArchivistProposal,
  ArchivistSettings,
  LogEntry,
  TokenCounts
} from '../../shared/types'
import { ARCHIVIST_ID, ARCHIVIST_NAME } from '../store/archivist'
import { decisionBlocks, removeDecision, replaceDecisionTexts, withoutMarkers } from '../store/decisions'
import { localIso } from '../store/fsutil'
import { headingTime } from '../store/log'
import { corePath } from '../store/memory'
import { APP_AUTHOR, APP_NAME, type ArchivistMemory, type AuthorLabel, type Store } from '../store/store'
import type { AppTool, AppToolResult } from './apptools'
import { ARCHIVIST_INTRO, archivistLabel, memoryLimit, memorySize, type AskLive } from './archivist'
import type { ClaudeTurnResult } from './claude'

/** The chat the archivist reads with each message, at most; the oldest messages go first. */
const TRANSCRIPT_CHARS = 40_000
/** A file of a memory core, at most, as the archivist writes it. */
const MAX_CORE_CHARS = 100_000
const MAX_REASON = 200
/** Steps of a history and runs of the logbook the archivist reads at once. */
const DEFAULT_STEPS = 20
const MAX_STEPS = 100
/** How often the answer that comes goes to the window. */
const LIVE_MS = 100

export interface ArchivistChatDeps {
  store: Store
  /** One turn of the archivist with its tools, as in its runs. */
  ask(settings: ArchivistSettings, system: string, prompt: string, tools: AppTool[], live: AskLive): Promise<ClaudeTurnResult>
  /** The entries of the chat changed. */
  onChange(state: ArchivistChatState): void
  /** The answer that comes, about ten times a second; null when it is done. */
  onLive(live: ArchivistChatLive | null): void
  /** A change went into the logbook of the archivist. */
  onLogbook?(): void
  /** Milliseconds since 1970; the tests set their own clock. */
  now?(): number
}

/** What the archivist is told in its chat; your rules for it come last. */
export function archivistChatPrompt(rules: string): string {
  const parts = [
    `${ARCHIVIST_INTRO}, a chatroom app on the computer of its user, in which several AIs work together as a team. Each AI reads its memories at every turn, as part of its instructions: its own memory, its memory for the topic, the memory of the room and the decisions of the topic. You keep these memories healthy. Here the user talks to you in a chat.`,
    [
      'In this chat you:',
      '- Read the memories, the decisions and their history, your logbook and the recaps of the rooms with your tools, and answer from what you read.',
      '- Propose a change with propose_change, but only when the user asks for a change. The user sees each proposal on a card with the text before and after, and only “Apply” changes the memory. So never say that you changed something: say that the change waits on a card.',
      '- Undo a change when the user asks: find the step before it with read_history and propose that version with propose_change.'
    ].join('\n'),
    [
      'You never:',
      '- Empty a memory or remove all decisions. That is what “Clear memory” in the app is for; tell the user.',
      '- Reach for anything but the memories, the decisions, your logbook and the recaps. Profiles, rules, settings, posts, work folders, the private folder and black boxes are not yours; say so when you are asked.',
      '- Invent anything. What you say about a memory comes from what your tools show.'
    ].join('\n'),
    'Answer briefly, in the language of the user. When you change a memory, keep its language.'
  ]
  if (rules.trim()) parts.push(`Rules of the user for your work:\n${rules.trim()}`)
  return parts.join('\n\n')
}

function ok(text: string): AppToolResult {
  return { text, isError: false }
}

function no(text: string): AppToolResult {
  return { text, isError: true }
}

function tool<S extends z.ZodRawShape>(
  name: string,
  description: string,
  shape: S,
  run: (input: z.infer<z.ZodObject<S>>) => Promise<AppToolResult>
): AppTool {
  return {
    name,
    description,
    shape,
    async run(input) {
      const parsed = z.object(shape).safeParse(input ?? {})
      if (!parsed.success) return no(`Invalid input: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')}`)
      try {
        return await run(parsed.data)
      } catch (err) {
        return no(err instanceof Error ? err.message : String(err))
      }
    }
  }
}

function count(n: number): string {
  return n.toLocaleString('en-US')
}

function modelName(settings: ArchivistSettings): string {
  return modelsFor(settings.provider).find((m) => m.id === settings.model)?.name ?? settings.model
}

/** Text with plain line ends and no space at its end, to compare and to write. */
function trimmed(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/\s+$/, '')
}

/** A memory with nothing but headings is empty. */
function isEmptyMemory(text: string): boolean {
  return !text
    .split('\n')
    .filter((line) => !/^\s*#/.test(line))
    .join('')
    .trim()
}

/** The decisions numbered as the archivist reads them, with their headings. */
function numberedDecisions(text: string): string {
  const blocks = decisionBlocks(text)
  if (!blocks.length) return '(no decisions)'
  return blocks.map((b, i) => `[${i + 1}] ${b.heading || '(no heading)'}\n${b.text}`).join('\n\n')
}

/** What became of each proposal of the chat, by its number. */
function outcomes(entries: LogEntry[]): Map<number, ArchivistOutcome['result']> {
  const results = new Map<number, ArchivistOutcome['result']>()
  for (const entry of entries) if (entry.outcome) results.set(entry.outcome.proposal, entry.outcome.result)
  return results
}

const RESULT_WORDS: Record<ArchivistOutcome['result'], string> = {
  applied: 'applied',
  discarded: 'discarded',
  outdated: 'out of date, nothing changed'
}

/** The chat so far as the archivist reads it, without the newest message; the oldest messages go first when it is long. */
export function chatTranscript(entries: LogEntry[]): string {
  const results = outcomes(entries)
  const blocks: string[] = []
  for (const entry of entries) {
    const when = headingTime(entry.time)
    if (entry.proposal) {
      const p = entry.proposal
      const status = results.get(p.number)
      blocks.push(`[Proposal ${p.number} · ${p.label}${p.file ? ` · core/${p.file}` : ''} · ${status ? RESULT_WORDS[status] : 'waits for the user'}]\n${p.reason}`)
    } else if (entry.kind === 'message') {
      blocks.push(`[${entry.authorName} · ${when}]\n${entry.text}`)
    } else if (entry.kind === 'system' && !entry.outcome && entry.text !== 'New chat') {
      blocks.push(`[${entry.authorName} · ${when}]\n${entry.text}`)
    }
  }
  const kept: string[] = []
  let size = 0
  for (let i = blocks.length - 1; i >= 0; i--) {
    size += blocks[i].length + 2
    if (size > TRANSCRIPT_CHARS && kept.length) {
      kept.unshift('(The earlier messages of this chat are left out.)')
      break
    }
    kept.unshift(blocks[i])
  }
  return kept.join('\n\n')
}

/** The message for a turn: the chat so far and your newest message. */
export function chatMessage(entries: LogEntry[], newest: LogEntry): string {
  const before = chatTranscript(entries.filter((e) => e.id !== newest.id))
  return ['Task: chat', `<chat>\n${before || '(This is the first message of the chat.)'}\n</chat>`, `<message>\n${newest.text}\n</message>`].join('\n')
}

const MEMORY_KEY = z.string().describe('The key of the memory, as list_memories shows it, e.g. topic:<topic>:<persona>')
const CORE_FILE = z.string().optional().describe('A file of the memory core of a persona’s own memory, e.g. "projects/relaunch.md"; leave it out for the memory itself')

export class ArchivistChat {
  private chatId: string | null = null
  private live: ArchivistChatLive | null = null
  private stopTurn: (() => void) | null = null
  private answering: Promise<void> | null = null
  private queue: Promise<unknown> = Promise.resolve()
  private liveTimer: NodeJS.Timeout | null = null
  /** A text block of the answer ended: the next one starts a new paragraph. */
  private textBreak = false
  private lastNumber = 0
  private closed = false

  constructor(private readonly deps: ArchivistChatDeps) {}

  private now(): Date {
    return new Date(this.deps.now?.() ?? Date.now())
  }

  /** One change of the chat after the other. */
  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work)
    this.queue = next.catch(() => undefined)
    return next
  }

  async state(): Promise<ArchivistChatState> {
    return { entries: await this.deps.store.archivistChat(), live: this.live ? { ...this.live } : null }
  }

  private async changed(): Promise<void> {
    try {
      this.deps.onChange(await this.state())
    } catch (err) {
      console.warn('Could not read the chat with the archivist:', err)
    }
  }

  /** The answer that comes goes to the window at most every 100 ms. */
  private liveChanged(): void {
    if (this.liveTimer) return
    this.liveTimer = setTimeout(() => {
      this.liveTimer = null
      this.deps.onLive(this.live ? { ...this.live } : null)
    }, LIVE_MS)
  }

  private setActivity(text: string): void {
    if (!this.live) return
    this.live.activity = text
    this.liveChanged()
  }

  /** The id of the chat that goes on; a new one when there is none yet. */
  private async currentId(): Promise<string> {
    if (this.chatId) return this.chatId
    const last = (await this.deps.store.archivistChat()).at(-1)
    this.chatId = last?.room || this.deps.store.newArchivistChatId(this.now())
    return this.chatId
  }

  /** Your message. The archivist answers in the background: through onLive while it comes, then through onChange. */
  send(text: string): Promise<void> {
    return this.serial(async () => {
      if (this.closed) throw new Error('The app is closing.')
      if (this.live) throw new Error('The archivist is still answering. Wait for it, or stop it.')
      const { store } = this.deps
      const chatId = await this.currentId()
      const mine = await store.postToArchivistChat(chatId, text, this.now())
      // A model without effort levels runs without one.
      const settings = withTurnEffort(await store.archivistSettings())
      this.live = { started: localIso(this.now()), text: '', activity: 'Thinking', tokens: null, model: modelName(settings), effort: settings.effort, stopping: false }
      this.textBreak = false
      await this.changed()
      this.answering = this.answer(chatId, mine, settings)
        .catch((err) => console.warn('The archivist could not answer in its chat:', err))
        .finally(() => {
          this.answering = null
        })
    })
  }

  private async answer(chatId: string, mine: LogEntry, settings: ArchivistSettings): Promise<void> {
    const { store } = this.deps
    let result: ClaudeTurnResult | null = null
    let failure = ''
    try {
      const entries = await store.archivistChat()
      this.lastNumber = Math.max(0, ...entries.map((e) => e.proposal?.number ?? 0))
      result = await this.deps.ask(settings, archivistChatPrompt(settings.rules), chatMessage(entries, mine), this.tools(chatId, archivistLabel(settings)), {
        onTextDelta: (piece) => {
          if (!this.live) return
          if (this.textBreak && this.live.text.trim()) this.live.text = `${this.live.text.replace(/\s+$/, '')}\n\n`
          this.textBreak = false
          this.live.text += piece
          this.live.activity = ''
          this.liveChanged()
        },
        onTextEnd: () => {
          this.textBreak = true
        },
        onTokens: (tokens: TokenCounts) => {
          if (!this.live) return
          this.live.tokens = tokens
          this.liveChanged()
        },
        onStart: (stop) => {
          this.stopTurn = stop
          if (this.live?.stopping) stop()
        }
      })
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err)
    }
    this.stopTurn = null
    const text = (result?.text || this.live?.text || '').trim()
    const tokens = result?.tokens ?? null
    const access = archivistAccess(settings)
    const turn = { persona: ARCHIVIST_ID, model: modelName(settings), effort: settings.effort, ...(tokens ? { tokens, access } : {}) }
    const now = this.now()
    try {
      if (text) await store.appendArchivistChat(chatId, { kind: 'message', author: ARCHIVIST_ID, authorName: ARCHIVIST_NAME, ...turn, text }, now)
      const error = failure || result?.error?.message
      const note = result?.stopped ? 'Stopped.' : error ? `The archivist could not answer: ${error}` : text ? '' : 'The archivist gave no answer.'
      // Tokens without an answer go with the note, so that they count.
      if (note) await store.appendArchivistChat(chatId, { kind: 'system', author: APP_AUTHOR, authorName: APP_NAME, ...(text ? {} : turn), text: note }, now)
    } finally {
      this.live = null
      if (this.liveTimer) clearTimeout(this.liveTimer)
      this.liveTimer = null
      this.deps.onLive(null)
      await this.changed()
    }
  }

  /** Stops the answer that comes. */
  stop(): void {
    if (!this.live || this.live.stopping) return
    this.live.stopping = true
    this.liveChanged()
    this.stopTurn?.()
  }

  /** A new chat: the archivist forgets the one before. An answer that comes is stopped first. */
  newChat(): Promise<void> {
    return this.serial(async () => {
      if (this.live) {
        this.stop()
        await this.answering
      }
      const chatId = this.deps.store.newArchivistChatId(this.now())
      await this.deps.store.appendArchivistChat(chatId, { kind: 'system', author: APP_AUTHOR, authorName: APP_NAME, text: 'New chat' }, this.now())
      this.chatId = chatId
      await this.changed()
    })
  }

  /** Applies or discards a proposal of the chat, by its number. */
  decide(number: number, apply: boolean): Promise<void> {
    return this.serial(async () => {
      const { store } = this.deps
      const entries = await store.archivistChat()
      const card = entries.find((e) => e.proposal?.number === number)
      const proposal = card?.proposal
      if (!card || !proposal) throw new Error('This proposal is not in the chat.')
      if (outcomes(entries).has(number)) throw new Error('This proposal was decided already.')
      // The change goes into the logs with the model and effort that proposed it.
      const label: AuthorLabel = { model: card.model, effort: card.effort }
      const result: ArchivistOutcome['result'] = apply ? await store.applyArchivistProposal(proposal, this.now(), label) : 'discarded'
      const text =
        result === 'applied'
          ? `Applied proposal ${number}: ${proposal.label} changed.`
          : result === 'discarded'
            ? `Discarded proposal ${number}.`
            : `Proposal ${number} is out of date: ${proposal.label} changed meanwhile, so nothing was changed.`
      await store.appendArchivistChat(await this.currentId(), { kind: 'system', author: APP_AUTHOR, authorName: APP_NAME, outcome: { proposal: number, result }, text }, this.now())
      if (result === 'applied') this.deps.onLogbook?.()
      await this.changed()
    })
  }

  /** Waits for the answer that comes and the changes that wait, for the tests and the end of the app. */
  async idle(): Promise<void> {
    while (this.answering) await this.answering
    await this.queue
  }

  shutdown(): void {
    this.closed = true
    this.stop()
  }

  // ------------------------------------------------------------ its tools

  private async memory(key: string): Promise<ArchivistMemory> {
    const memory = await this.deps.store.archivistMemory(key)
    if (!memory) throw new Error(`There is no memory “${key}” that you look after. list_memories shows the keys.`)
    return memory
  }

  private tools(chatId: string, label: AuthorLabel): AppTool[] {
    const { store } = this.deps
    return [
      tool('list_memories', 'Lists the memories you look after, with their keys, sizes and who reads them, and the rooms with a recap.', {}, async () => {
        this.setActivity('Looking at the memories')
        const lines: string[] = []
        for (const memory of await store.archivistMemories()) {
          const text = (await store.readArchivistFile(memory, '')) ?? ''
          const size = `${count(memorySize(memory, text))} of ${count(memoryLimit(memory))} characters`
          let extra = ''
          if (memory.kind === 'decisions') extra = ` · ${decisionBlocks(text).length} decisions`
          if (memory.kind === 'persona' && memory.personaId) {
            const files = await store.coreFileNames(memory.personaId)
            extra = files.length ? ` · memory core: ${files.length} ${files.length === 1 ? 'file' : 'files'}` : ''
          }
          lines.push(`- ${memory.key} · ${memory.label} · ${size}${extra} · ${memory.readers}`)
        }
        const rooms = (await store.archivistRooms()).map(({ topic, room }) => `- ${topic.id}/${room.id} · “${room.name}” in the topic “${topic.title}”`)
        return ok(
          `The memories you look after:\n${lines.join('\n') || '(none)'}\n\nThe rooms, for read_recap:\n${rooms.join('\n') || '(none)'}`
        )
      }),
      tool(
        'read_memory',
        'Reads a memory as it is now, or a file of the memory core of a persona’s own memory. Decisions come numbered.',
        { memory: MEMORY_KEY, file: CORE_FILE },
        async ({ memory: key, file }) => {
          const memory = await this.memory(key)
          this.setActivity(`Reading ${memory.label}`)
          const text = await store.readArchivistFile(memory, file ?? '')
          if (file) {
            if (text === null) return no(`The memory core of ${memory.label} has no file “${file}”.`)
            return ok(`The file core/${corePath(file)} of ${memory.label}:\n<file>\n${text.trim() || '(empty)'}\n</file>`)
          }
          if (memory.kind === 'decisions') return ok(`${memory.label}, numbered:\n<decisions>\n${numberedDecisions(text ?? '')}\n</decisions>`)
          let core = ''
          if (memory.kind === 'persona' && memory.personaId) {
            const files = await store.coreFileNames(memory.personaId)
            core = files.length ? `\n\nFiles of its memory core: ${files.join(', ')}` : '\n\nIts memory core is empty.'
          }
          return ok(`${memory.label} (${memory.key}):\n<memory>\n${(text ?? '').trim() || '(empty)'}\n</memory>${core}`)
        }
      ),
      tool(
        'read_history',
        'Reads the steps of the history of a memory or of a file of a memory core, newest first: when, who and why. Each step starts with its id, for read_version and propose_change.',
        { memory: MEMORY_KEY, file: CORE_FILE, limit: z.number().int().min(1).max(MAX_STEPS).optional().describe(`How many steps, ${DEFAULT_STEPS} if left out`) },
        async ({ memory: key, file, limit }) => {
          const memory = await this.memory(key)
          this.setActivity(`Reading the history of ${memory.label}`)
          const steps = await store.archivistFileHistory(memory, file ?? '', limit ?? DEFAULT_STEPS)
          if (!steps.length) return ok(`${memory.label}${file ? `, core/${file},` : ''} has no history yet.`)
          const lines = steps.map((s) => `- ${s.hash.slice(0, 10)} · ${headingTime(s.time)} · ${s.author} · ${s.message}`)
          return ok(`The history of ${memory.label}${file ? `, core/${file}` : ''}, newest first:\n${lines.join('\n')}`)
        }
      ),
      tool(
        'read_version',
        'Reads a memory or a file of a memory core as it was at a step of its history.',
        { memory: MEMORY_KEY, file: CORE_FILE, step: z.string().describe('The id of the step, as read_history shows it') },
        async ({ memory: key, file, step }) => {
          const memory = await this.memory(key)
          this.setActivity(`Reading an earlier version of ${memory.label}`)
          const text = await store.archivistFileAt(memory, file ?? '', step.trim())
          if (text === null) return no(`There is no step “${step}” with this memory in its history.`)
          const shown = memory.kind === 'decisions' ? withoutMarkers(text) : text
          return ok(`${memory.label} at step ${step.trim()}:\n<version>\n${shown.trim() || '(empty)'}\n</version>`)
        }
      ),
      tool(
        'read_logbook',
        'Reads your logbook, newest first: your runs and the changes you made on request, with what you did.',
        { limit: z.number().int().min(1).max(MAX_STEPS).optional().describe(`How many entries, ${DEFAULT_STEPS} if left out`) },
        async ({ limit }) => {
          this.setActivity('Reading the logbook')
          const runs = await store.archivistRuns(limit ?? DEFAULT_STEPS)
          if (!runs.length) return ok('The logbook is empty.')
          return ok(runs.map((run) => `[${headingTime(run.time)}]\n${run.text}`).join('\n\n'))
        }
      ),
      tool(
        'read_recap',
        'Reads your recap of the earlier posts of a room, which a new session of an AI reads before the latest posts.',
        { room: z.string().describe('The room as "<topic>/<room>", as list_memories shows it') },
        async ({ room: wanted }) => {
          const found = (await store.archivistRooms()).find(({ topic, room }) => `${topic.id}/${room.id}` === wanted.trim())
          if (!found) return no(`There is no room “${wanted}” that you look after. list_memories shows the rooms.`)
          this.setActivity(`Reading the recap of “${found.room.name}”`)
          const recap = await store.readRecap(found.topic.id, found.room.id)
          if (!recap?.text.trim()) return ok(`“${found.room.name}” in the topic “${found.topic.title}” has no recap yet.`)
          const updated = recap.updated ? `, updated ${headingTime(recap.updated)}` : ''
          return ok(`The recap of “${found.room.name}” in the topic “${found.topic.title}”, over ${count(recap.posts)} posts${updated}:\n<recap>\n${recap.text}\n</recap>`)
        }
      ),
      tool(
        'propose_change',
        [
          'Proposes a change of a memory, only when the user asked for it. The user sees it on a card with the text before and after; nothing changes until they apply it.',
          'Give exactly one of: text, the whole new text of the memory or file; decisions, for the decisions: new texts by number, an empty text removes a decision; version, the id of a step of read_history, to set it back to how it was then.',
          'A memory is never emptied and the decisions are never all removed: that is what “Clear memory” is for.'
        ].join(' '),
        {
          memory: MEMORY_KEY,
          file: CORE_FILE,
          reason: z.string().describe('Why, in one sentence: what the user asked for'),
          text: z.string().optional().describe('The whole new text'),
          decisions: z
            .array(z.object({ number: z.number().int().min(1), text: z.string() }))
            .optional()
            .describe('For the decisions: the number of a decision and its new text; an empty text removes it'),
          version: z.string().optional().describe('The id of a step of read_history to go back to')
        },
        async (input) => this.propose(chatId, input, label)
      )
    ]
  }

  private async propose(
    chatId: string,
    input: { memory: string; file?: string; reason: string; text?: string; decisions?: { number: number; text: string }[]; version?: string },
    label: AuthorLabel
  ): Promise<AppToolResult> {
    const { store } = this.deps
    const memory = await this.memory(input.memory)
    const file = input.file?.trim() ? corePath(input.file) : ''
    if (file === null) return no(`“${input.file}” is not a file of a memory core.`)
    const reason = input.reason.replace(/\s+/g, ' ').trim()
    if (!reason) return no('Say why, in one sentence.')
    if (reason.length > MAX_REASON) return no(`The reason is too long (${MAX_REASON} characters at most).`)
    const given = [input.text !== undefined, input.decisions !== undefined, input.version !== undefined].filter(Boolean).length
    if (given !== 1) return no('Give exactly one of text, decisions and version.')
    if (input.decisions !== undefined && (memory.kind !== 'decisions' || file)) return no('decisions is only for the decisions of a topic.')
    if (input.text !== undefined && memory.kind === 'decisions') return no('Change the decisions by their numbers with decisions, or go back to a version.')
    this.setActivity(`Proposing a change of ${memory.label}`)

    const current = trimmed((await store.readArchivistFile(memory, file)) ?? '')
    let after: string
    if (input.version !== undefined) {
      const old = await store.archivistFileAt(memory, file, input.version.trim())
      if (old === null) return no(`There is no step “${input.version}” with this memory in its history.`)
      after = trimmed(old)
    } else if (input.decisions !== undefined) {
      const blocks = decisionBlocks(current)
      const texts = new Map<string, string>()
      const removed: string[] = []
      for (const change of input.decisions) {
        const block = blocks[change.number - 1]
        if (!block) return no(`There is no decision ${change.number}; there are ${blocks.length}.`)
        if (change.text.trim()) texts.set(block.id, change.text.trim())
        else removed.push(block.id)
      }
      if (blocks.length && removed.length === blocks.length) {
        return no('This would remove all decisions. The archivist does not empty them; to take them all out, unpin them in the chat or use “Clear memory”.')
      }
      let next = replaceDecisionTexts(current, texts)
      for (const id of removed) next = removeDecision(next, id)
      after = trimmed(next)
    } else {
      after = trimmed(input.text ?? '')
    }
    const shown = (text: string) => (memory.kind === 'decisions' ? withoutMarkers(text) : text)
    if (isEmptyMemory(shown(after))) {
      return no(
        file
          ? 'This would empty the file. The archivist does not empty anything; “Clear memory” removes the memory core with the memory.'
          : 'This would empty the memory. The archivist does not empty memories; that is what “Clear memory” is for.'
      )
    }
    if (after === current) return no('The text would stay as it is; there is nothing to propose.')
    if (file) {
      if (after.length > MAX_CORE_CHARS) return no(`The file would be too long (${count(MAX_CORE_CHARS)} characters at most).`)
    } else {
      const limit = memoryLimit(memory)
      const size = memorySize(memory, after)
      if (size > limit && size > memorySize(memory, current)) {
        return no(`${memory.label} would have ${count(size)} characters, more than its fixed size of ${count(limit)}. Propose a shorter text.`)
      }
    }

    const number = ++this.lastNumber
    const proposal: ArchivistProposal = { number, key: memory.key, file, label: memory.label, reason, before: current, after }
    await store.appendArchivistChat(
      chatId,
      {
        kind: 'system',
        author: ARCHIVIST_ID,
        authorName: ARCHIVIST_NAME,
        model: label.model,
        effort: label.effort,
        proposal,
        text: `Proposal ${number}: a change of ${memory.label}${file ? `, core/${file}` : ''}\n\n${reason}`
      },
      this.now()
    )
    await this.changed()
    return ok(`Proposal ${number} is on a card for the user, with the text before and after. Nothing changes until they apply it.`)
  }
}
