// The archivist keeps the memories of the AIs healthy. It runs by time, when a
// memory reaches its fixed size, and by button. A run condenses the memories
// that are full, removes what is noted twice in those that changed since it
// last went through them, shortens the decisions of a topic when they are too
// long, and gives the new posts of the rooms keywords for “look up”. It works
// through Claude Code or Codex like a persona, but only with tools of its own,
// in an empty folder and without a session, or on your API key directly with
// the API of the provider, as in API chat. Every change it makes is a step in
// the history of the memory. For a new session of an AI it also keeps a recap
// of the earlier posts of each room, the older the shorter. And it suggests an
// icon and a color for a topic from its title and description.

import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { ARCHIVIST_RUNS_SHOWN, MEMORY_SIZES } from '../../shared/defaults'
import { ACCESS_LABELS, archivistAccess } from '../../shared/agents'
import { modelsFor, withTurnEffort } from '../../shared/models'
import { ICON_COLOR_NAMES, ICON_COLORS, ICON_NAMES, iconIdeas, iconLabel, isIconName, MAX_ICON_IDEAS } from '../../shared/topicIcons'
import type { ArchivistSettings, ArchivistStatus, IconSubject, IconSuggestion, LogEntry, MemoryChange, Provider, TokenCounts } from '../../shared/types'
import { intervalMs, type ArchivistState } from '../store/archivist'
import { decisionBlocks, replaceDecisionTexts, withoutMarkers } from '../store/decisions'
import { localIso } from '../store/fsutil'
import { corePath } from '../store/memory'
import type { ArchivistMemory, AuthorLabel, CoreAddition, MemoryChanger, Store } from '../store/store'
import { ApiChatTurn, sessionWindow, type ChatProviderFactory } from './apichat/turn'
import { ClaudeTurn, type ClaudeTurnHandlers, type ClaudeTurnResult, type QueryFn } from './claude'
import type { CodexSetup } from './codex/config'
import { CodexTurn, type CodexTurnHandlers } from './codex/turn'
import { CHARS_PER_TOKEN } from './context'
import { isAppTool, type AppTool, type AppToolResult } from './apptools'
import type { CodexDeps } from './engine'

/** A condensed memory fills about this share of its size, so that new notes have room. */
const FILL_TARGET = 0.6
/** The archivist may hand back at most this share when it condenses. */
const FILL_MAX = 0.8

/** How long the archivist waits after a memory became full, for more to come. */
const FULL_DELAY_MS = 30_000
/** The first look at the clock after the start, then once a minute. */
const FIRST_TICK_MS = 120_000
const TICK_MS = 60_000

/** Posts that get keywords: when a room is new to the archivist, its last ones; then all new ones, up to a limit per run. */
const FIRST_POSTS = 50
const MAX_POSTS_PER_RUN = 200
const POSTS_PER_CALL = 40
const CHARS_PER_CALL = 30_000
const POST_CHARS = 1500
const MIN_POST_CHARS = 20
const MAX_KEYWORDS = 8
const KEYWORD_CHARS = 40

/** A memory with fewer items has nothing worth tidying up. */
const MIN_ITEMS_TO_TIDY = 4

/** The recap of a room: at most this many tokens, which a new session reads before the latest posts. */
export const RECAP_TOKENS = 2000
/** Posts folded into the recap at once, and how much of a long post. */
const RECAP_CHARS_PER_CALL = 60_000
const RECAP_POST_CHARS = 3000

export const ARCHIVIST_INTRO = 'You are the archivist of Opergent'

/** Codex without commands, web or anything about the computer: only the archivist's tools. */
export const CODEX_SETUP: CodexSetup = { sandbox: 'read-only', approvalPolicy: 'never', shell: false, web: false, sandboxed: false, blackBox: true }

export type ArchivistTrigger = 'time' | 'full' | 'button'

/** What a task needs of the settings of the archivist or of the supervisor: the model and how to reach it. */
export type TaskSettings = Pick<ArchivistSettings, 'provider' | 'auth' | 'model' | 'effort'>

/** What a turn of the archivist shows while it runs, for its chat. */
export interface AskLive {
  /** A piece of the answer while it streams. */
  onTextDelta(text: string): void
  /** A text block of the answer ended; a tool may come before the next one. */
  onTextEnd(): void
  /** Tokens of the turn so far. */
  onTokens(tokens: TokenCounts): void
  /** The turn started; stop ends it. */
  onStart(stop: () => void): void
}

export interface ArchivistDeps {
  store: Store
  loadQuery(): Promise<QueryFn>
  /** The environment for Claude Code. */
  env(): Record<string, string | undefined>
  codex?: CodexDeps
  /** Your saved API key of a provider; null when none is saved. */
  apiKey?(provider: Provider): Promise<string | null>
  /** The way to the APIs, for a run on your API key. */
  chat?: ChatProviderFactory
  onStatus(status: ArchivistStatus): void
  /** Milliseconds since 1970; the tests set their own clock. */
  now?(): number
  /** How long to wait after a memory became full; the tests wait less. */
  fullDelayMs?: number
}

export function memoryLimit(memory: Pick<ArchivistMemory, 'kind'>): number {
  return MEMORY_SIZES[memory.kind] * CHARS_PER_TOKEN
}

/** The size that counts: the decisions without the markers of the app, the others as they are. */
export function memorySize(memory: Pick<ArchivistMemory, 'kind'>, text: string): number {
  return memory.kind === 'decisions' ? withoutMarkers(text).trim().length : text.trim().length
}

/** The model and effort the archivist or the supervisor works with, for its entries in the logs. */
export function archivistLabel(settings: TaskSettings): AuthorLabel {
  return { model: modelsFor(settings.provider).find((m) => m.id === settings.model)?.name ?? settings.model, effort: settings.effort || undefined }
}

/** The key of a memory in the memory list of a topic, for the editor. */
export function editorChange(key: string): MemoryChange | null {
  const [kind, a, b] = key.split(':')
  if (kind === 'persona' && a) return { key: `persona:${a}`, topicId: null }
  if (kind === 'topic' && a && b) return { key: `topic:${b}`, topicId: a }
  if (kind === 'room' && a && b) return { key: `room:${b}`, topicId: a }
  if (kind === 'decisions' && a) return { key: 'decisions', topicId: a }
  return null
}

function fingerprint(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16)
}

function count(n: number): string {
  return n.toLocaleString('en-US')
}

/** The items of a memory below its heading: list items and lines of text. */
function itemCount(text: string): number {
  return text.split('\n').filter((line) => /^\s*[-*] |^\S/.test(line) && !/^#/.test(line)).length
}

function ok(text: string): AppToolResult {
  return { text, isError: false }
}

function no(text: string): AppToolResult {
  return { text, isError: true }
}

function tool<S extends z.ZodRawShape>(name: string, description: string, shape: S, run: (input: z.infer<z.ZodObject<S>>) => AppToolResult): AppTool {
  return {
    name,
    description,
    shape,
    async run(input) {
      const parsed = z.object(shape).safeParse(input ?? {})
      if (!parsed.success) return no(`Invalid input: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')}`)
      return run(parsed.data)
    }
  }
}

function addTokens(sum: TokenCounts | null, more: TokenCounts | null): TokenCounts | null {
  if (!more) return sum
  if (!sum) return { ...more }
  return {
    input: sum.input + more.input,
    output: sum.output + more.output,
    cache: sum.cache + more.cache,
    context: Math.max(sum.context, more.context),
    ...(more.contextWindow ? { contextWindow: more.contextWindow } : {})
  }
}

/** What the archivist is told for every task; your rules come last. */
export function archivistSystemPrompt(rules: string): string {
  const parts = [
    `${ARCHIVIST_INTRO}, a chatroom app on the computer of its user, in which several AIs work together as a team. Each AI reads its memories at every turn, as part of its instructions. You keep these memories healthy: short enough to fit, without what is said twice, and with nothing lost that may still matter. You also give the posts of the rooms keywords, so that the AIs find them again with their search, and suggest an icon for each new topic.`,
    'You work only with the tools you get for the task. You talk to no one; your final answer is one short line on what you did.',
    'Write in the language of the text you work on. Never invent anything: everything you keep must come from the text you get.'
  ]
  if (rules.trim()) parts.push(`Rules of the user for your work:\n${rules.trim()}`)
  return parts.join('\n\n')
}

interface Outcome {
  /** A line for the log of the run; null when there was nothing to do. */
  line: string | null
  error: string | null
}

export class Archivist {
  private running = false
  private activity = ''
  private closed = false
  private queued: ArchivistTrigger | null = null
  private readonly pendingFull = new Set<string>()
  private fullTimer: NodeJS.Timeout | null = null
  private firstTick: NodeJS.Timeout | null = null
  private ticker: NodeJS.Timeout | null = null
  private readonly turns = new Set<ClaudeTurn | CodexTurn | ApiChatTurn>()
  /** The run that goes on, so that tests and the end of the app can wait for it. */
  private current: Promise<void> | null = null
  private emitting: Promise<void> = Promise.resolve()
  /** Recaps that are being brought up to date, one per room at a time. */
  private readonly recaps = new Map<string, Promise<string | null>>()
  private recapActivity = ''

  constructor(private readonly deps: ArchivistDeps) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now()
  }

  /** Starts the clock: the archivist looks once a minute whether a run by time is due. */
  start(): void {
    void this.remember().catch((err) => console.warn('The archivist could not read its state:', err))
    this.firstTick = setTimeout(() => void this.tick(), FIRST_TICK_MS)
    this.ticker = setInterval(() => void this.tick(), TICK_MS)
  }

  /** Keeps the day the archivist began, so its first run by time comes one interval later. */
  private async remember(): Promise<void> {
    const { store } = this.deps
    await store.saveArchivistState(await store.archivistState(new Date(this.now())))
  }

  shutdown(): void {
    this.closed = true
    for (const timer of [this.firstTick, this.fullTimer]) if (timer) clearTimeout(timer)
    if (this.ticker) clearInterval(this.ticker)
    for (const turn of this.turns) void turn.stop()
  }

  /** Waits for the runs and recaps that go on, if any, and for the status sent last. */
  async idle(): Promise<void> {
    while (this.current || this.recaps.size) {
      await Promise.all([this.current, ...this.recaps.values()].map((p) => p?.catch(() => undefined)))
    }
    await this.emitting
  }

  status(): Promise<ArchivistStatus> {
    return this.statusOf(this.running || this.recaps.size > 0, this.activity || this.recapActivity)
  }

  private async statusOf(running: boolean, activity: string): Promise<ArchivistStatus> {
    const { store } = this.deps
    const settings = await store.archivistSettings()
    const state = await store.archivistState(new Date(this.now()))
    return { running, activity, nextRun: nextRun(settings, state), runs: await store.archivistRuns(ARCHIVIST_RUNS_SHOWN) }
  }

  /** Sends the status as it is now; one after the other, so the last one sent is the newest. */
  private emit(): void {
    const running = this.running || this.recaps.size > 0
    const activity = this.activity || this.recapActivity
    this.emitting = this.emitting
      .then(() => this.statusOf(running, activity))
      .then((status) => this.deps.onStatus(status))
      .catch((err) => console.warn('Could not read the status of the archivist:', err))
  }

  /** The settings changed: the next run by time may come at another time. */
  settingsChanged(): void {
    this.emit()
  }

  /** “Run now”. */
  runNow(): void {
    this.start_('button')
  }

  /** Runs by time when one is due. */
  async tick(): Promise<void> {
    if (this.closed || this.running) return
    try {
      const { store } = this.deps
      const next = nextRun(await store.archivistSettings(), await store.archivistState(new Date(this.now())))
      if (next !== null && this.now() >= Date.parse(next)) {
        this.start_('time')
        await this.idle()
      }
    } catch (err) {
      console.warn('The archivist could not look at its clock:', err)
    }
  }

  /** A memory changed: when it reached its fixed size, the archivist condenses it a little later. */
  async memoryChanged(key: string, by: MemoryChanger): Promise<void> {
    if (this.closed || by === 'archivist') return
    try {
      const { store } = this.deps
      if (!(await store.archivistSettings()).whenFull) return
      const memory = (await store.archivistMemories()).find((m) => m.key === key)
      if (!memory) return
      if (memorySize(memory, await store.readArchivistMemory(memory)) < memoryLimit(memory)) return
      this.pendingFull.add(key)
      if (this.fullTimer) clearTimeout(this.fullTimer)
      this.fullTimer = setTimeout(() => {
        this.fullTimer = null
        this.start_('full')
      }, this.deps.fullDelayMs ?? FULL_DELAY_MS)
    } catch (err) {
      console.warn('The archivist could not check a memory:', err)
    }
  }

  private start_(trigger: ArchivistTrigger): void {
    if (this.closed) return
    if (this.running) {
      // A run by time or button does all a full memory needs, and more.
      if (this.queued === null || this.queued === 'full') this.queued = trigger
      return
    }
    this.running = true
    this.current = this.run(trigger)
      .catch((err) => console.warn('The archivist stopped:', err))
      .finally(() => {
        this.current = null
        this.running = false
        this.activity = ''
        this.emit()
        const next = this.queued
        this.queued = null
        if (next && !this.closed && (next !== 'full' || this.pendingFull.size)) this.start_(next)
      })
  }

  private setActivity(text: string): void {
    this.activity = text
    this.emit()
  }

  private async run(trigger: ArchivistTrigger): Promise<void> {
    const { store } = this.deps
    const started = new Date(this.now())
    const lines: string[] = []
    let tokens: TokenCounts | null = null
    let error: string | null = null
    // A model without effort levels runs without one.
    const settings = withTurnEffort(await store.archivistSettings())
    const label = archivistLabel(settings)
    const state = await store.archivistState(started)
    this.setActivity('Starting')
    try {
      const only = trigger === 'full' ? new Set(this.pendingFull) : null
      this.pendingFull.clear()
      const ask = async (system: string, prompt: string, tools: AppTool[]) => {
        const result = await this.ask(settings, system, prompt, tools)
        tokens = addTokens(tokens, result.tokens)
        return result
      }
      const system = archivistSystemPrompt(settings.rules)
      for (const memory of await store.archivistMemories()) {
        if (this.closed) break
        if (only && !only.has(memory.key)) continue
        const text = await store.readArchivistMemory(memory)
        const full = memorySize(memory, text) >= memoryLimit(memory)
        const changed = state.seen[memory.key] !== fingerprint(text)
        const tidy = !only && !full && changed && memory.kind !== 'decisions' && itemCount(text) >= MIN_ITEMS_TO_TIDY
        if (full || tidy) {
          this.setActivity(`${full ? 'Condensing' : 'Tidying up'} ${memory.label}`)
          const outcome =
            memory.kind === 'decisions'
              ? await this.shortenDecisions(memory, text, system, ask, label)
              : await this.condense(memory, text, full ? 'condense' : 'tidy', system, ask, label)
          if (outcome.line) lines.push(outcome.line)
          if (outcome.error) {
            error = outcome.error
            break
          }
        }
        state.seen[memory.key] = fingerprint(await store.readArchivistMemory(memory))
      }
      if (!error && !only && !this.closed) {
        const result = await this.keywords(state, system, ask)
        lines.push(...result.lines)
        error = result.error
      }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
    }
    if (trigger !== 'full') state.lastRun = started.toISOString()
    await store.saveArchivistState(state)
    const access = archivistAccess(settings)
    const why = trigger === 'time' ? 'Run by time' : trigger === 'button' ? 'Run by button' : 'A memory was full'
    const head = error ? `${why}: stopped. ${error}` : lines.length ? `${why}:` : `${why}: nothing to do.`
    await store
      .logArchivistRun(
        {
          kind: 'system',
          ...label,
          ...(tokens ? { tokens, access } : {}),
          text: [head, ...lines.map((line) => `- ${line}`)].join('\n')
        },
        new Date(this.now())
      )
      .catch((err) => console.warn('Could not write the run of the archivist to its log:', err))
  }

  /**
   * One task for the model: the tools it calls decide what changes. With
   * live, the answer and the tokens show while they come, and it can be stopped.
   * The supervisor decides on its cards this way too; who names it in its errors.
   */
  async ask(
    settings: TaskSettings,
    system: string,
    prompt: string,
    tools: AppTool[],
    live?: AskLive,
    who = 'the archivist'
  ): Promise<ClaudeTurnResult> {
    const { store } = this.deps
    const cwd = await store.blackBoxFolder()
    const permission: ClaudeTurnHandlers['askPermission'] = async (ask) =>
      isAppTool(ask.toolName)
        ? { behavior: 'allow', updatedInput: ask.input }
        : { behavior: 'deny', message: `${who.charAt(0).toUpperCase()}${who.slice(1)} has only its own tools.` }
    const quiet = {
      onTextDelta: (text: string) => live?.onTextDelta(text),
      onText: () => live?.onTextEnd(),
      onToolUse: () => undefined,
      onToolResult: () => undefined,
      onTokens: (tokens: TokenCounts) => live?.onTokens(tokens),
      limitsStale: () => false,
      onActivity: () => undefined,
      askPermission: permission
    }
    let turn: ClaudeTurn | CodexTurn | ApiChatTurn
    if (settings.auth === 'api-key') {
      const fail = (message: string): ClaudeTurnResult => ({ sessionId: null, text: '', error: { kind: 'other', message }, usage: null, tokens: null, apiKeySource: null, stopped: false })
      const chat = this.deps.chat
      if (!chat) return fail('API chat is not available.')
      let apiKey: string | null = null
      try {
        apiKey = (await this.deps.apiKey?.(settings.provider)) ?? null
      } catch (err) {
        console.warn('Could not read the API key:', err)
      }
      if (!apiKey) return fail(`No ${ACCESS_LABELS[archivistAccess(settings)]} is saved. Save one under Settings, or let ${who} use the subscription.`)
      // Without Claude Code or Codex: the app talks to the API itself; the archivist has only its tools and no session.
      turn = new ApiChatTurn(
        chat(settings.provider, apiKey),
        {
          provider: settings.provider,
          model: settings.model,
          effort: settings.effort,
          transcript: null,
          session: randomUUID(),
          system,
          prompt,
          update: null,
          tools,
          window: sessionWindow(settings.provider, settings.model)
        },
        quiet
      )
    } else if (settings.provider === 'openai') {
      const codex = this.deps.codex
      if (!codex?.spawn) {
        return { sessionId: null, text: '', error: { kind: 'other', message: 'Codex is missing.' }, usage: null, tokens: null, apiKeySource: null, stopped: false }
      }
      const handlers: CodexTurnHandlers = { ...quiet, onStart: () => undefined, onLimits: () => undefined }
      turn = new CodexTurn(
        codex.spawn,
        {
          cwd,
          model: settings.model,
          effort: settings.effort,
          setup: CODEX_SETUP,
          instructions: { base: system },
          update: null,
          prompt,
          resume: null,
          allowedRules: [],
          locked: [],
          appTools: tools,
          env: codex.env(),
          version: codex.version,
          platform: codex.platform
        },
        handlers,
        codex.extraArgs
      )
    } else {
      const handlers: ClaudeTurnHandlers = { ...quiet, onInit: () => undefined, onRateLimit: () => undefined, onLimits: () => undefined }
      turn = new ClaudeTurn(
        await this.deps.loadQuery(),
        {
          cwd,
          model: settings.model,
          effort: settings.effort,
          tools: [],
          appTools: tools,
          allowedRules: [],
          systemPrompt: { replace: system },
          prompt,
          resume: null,
          env: this.deps.env()
        },
        handlers
      )
    }
    this.turns.add(turn)
    try {
      if (this.closed) void turn.stop()
      live?.onStart(() => void turn.stop())
      return await turn.run()
    } finally {
      this.turns.delete(turn)
    }
  }

  /**
   * An icon and a color for a topic, and more icons that would fit: from its
   * title and description, of a black box topic only from its title. The
   * archivist's page lists it with its runs. Throws when there is none.
   */
  async suggestIcon(subject: IconSubject): Promise<IconSuggestion> {
    const { store } = this.deps
    const settings = withTurnEffort(await store.archivistSettings())
    let suggestion: IconSuggestion | null = null
    const tools: AppTool[] = [
      tool(
        'set_icon',
        'Sets the icon of the topic, its color and more icons for the user to choose from.',
        {
          icon: z.string().describe('The name of the icon, as in the list.'),
          color: z.enum(ICON_COLOR_NAMES).describe('The color of the icon.'),
          ideas: z.array(z.string()).describe(`Up to ${MAX_ICON_IDEAS} more icons from the list that would fit, by name, the best first.`)
        },
        (input) => {
          const name = input.icon.trim()
          if (!isIconName(name)) return no(`There is no icon “${name}”. Choose one from the list.`)
          const color = ICON_COLORS.find((c) => c.name === input.color)?.hex ?? ICON_COLORS[0].hex
          suggestion = { name, color, ideas: iconIdeas(input.ideas.map((i) => i.trim()), name) }
          return ok(`The topic gets the icon “${name}” in ${input.color}.`)
        }
      )
    ]
    const title = subject.title.trim()
    const prompt = [
      'Task: icon',
      '',
      'Choose an icon and a color for the topic below. The app shows them next to the title of the topic, so that the user tells the topics apart at a glance.',
      '',
      'How:',
      '- The icon shows what the topic is about. Choose the one from the list below that fits best, by its name; a concrete thing is better than an abstract sign.',
      '- The color fits the subject where one does, such as green for a garden.',
      `- Also name up to ${MAX_ICON_IDEAS} more icons from the list that would fit, the best first, for the user to choose from.`,
      '- Call set_icon once.',
      '',
      'The topic:',
      '<title>',
      title,
      '</title>',
      ...(subject.blackBox ? [] : ['<description>', subject.description.trim() || '(none)', '</description>']),
      '',
      `The icons (${count(ICON_NAMES.length)}):`,
      '<icons>',
      ICON_NAMES.join(', '),
      '</icons>'
    ].join('\n')
    const result = await this.ask(settings, archivistSystemPrompt(settings.rules), prompt, tools)
    const found = suggestion as IconSuggestion | null
    const error = result.error ? result.error.message : found ? null : 'No icon came back.'
    const access = archivistAccess(settings)
    const what = found ? `${iconLabel(found.name)}, ${ICON_COLORS.find((c) => c.hex === found.color)?.name ?? found.color}.` : `stopped. ${error}`
    await store
      .logArchivistRun(
        {
          kind: 'system',
          ...archivistLabel(settings),
          ...(result.tokens ? { tokens: result.tokens, access } : {}),
          text: `Icon for the topic “${title}”: ${what}`
        },
        new Date(this.now())
      )
      .catch((err) => console.warn('Could not write the icon of the archivist to its log:', err))
    this.emit()
    if (!found) throw new Error(`The archivist suggested no icon: ${error}`)
    return found
  }

  /**
   * The recap of a room for a new session: what was said before the post
   * `before`, the oldest one the session gets in full, the older the shorter.
   * New posts are folded in first. Null when the room has none.
   */
  recap(topicId: string, roomId: string, before: string): Promise<string | null> {
    const key = `${topicId}/${roomId}`
    const previous = this.recaps.get(key) ?? Promise.resolve(null)
    const next = previous.catch(() => null).then(() => this.updateRecap(topicId, roomId, before))
    this.recaps.set(key, next)
    const done = () => {
      if (this.recaps.get(key) === next) this.recaps.delete(key)
      if (!this.recaps.size) this.recapActivity = ''
      this.emit()
    }
    next.then(done, done)
    return next
  }

  private async updateRecap(topicId: string, roomId: string, before: string): Promise<string | null> {
    const { store } = this.deps
    const current = await store.readRecap(topicId, roomId).catch(() => null)
    const known = current?.text.trim() || null
    if (this.closed) return known
    // Black box topics get no recap.
    const place = (await store.archivistRooms()).find((r) => r.topic.id === topicId && r.room.id === roomId)
    if (!place) return null
    const entries = await store.readLog(topicId, roomId, Number.POSITIVE_INFINITY)
    const end = entries.findIndex((e) => e.id === before)
    if (end < 0) return known
    // A recap that names a post the log no longer has starts again.
    const from = current?.until ? entries.findIndex((e) => e.id === current.until) : -1
    const fresh = current?.until && from < 0
    const posts = entries.slice(fresh ? 0 : from + 1, end).filter((e) => e.kind === 'message' && e.text.trim())
    if (!posts.length) return known

    const settings = withTurnEffort(await store.archivistSettings())
    const started = new Date(this.now())
    const where = `“${place.room.name}” in “${place.topic.title}”`
    this.recapActivity = `Recap of ${where}`
    this.emit()
    let text = fresh ? '' : current?.text.trim() ?? ''
    let until = fresh ? null : current?.until ?? null
    let covered = fresh ? 0 : current?.posts ?? 0
    let tokens: TokenCounts | null = null
    let error: string | null = null
    let folded = 0
    const max = RECAP_TOKENS * CHARS_PER_TOKEN
    try {
      for (const batch of recapBatches(posts)) {
        if (this.closed) break
        let written: string | null = null
        const tools: AppTool[] = [
          tool('write_recap', 'Saves the whole new recap of the room.', { text: z.string().describe('The whole recap.') }, (input) => {
            const next = input.text.trim()
            if (!next) return no('The recap is empty.')
            if (next.length > max) return no(`The recap has ${count(next.length)} characters; it may have at most ${count(max)}. Shorten it and call write_recap again.`)
            written = next
            return ok('Saved.')
          })
        ]
        const list = batch.map((e, i) => `[${i + 1}] ${e.authorName} · ${e.time.slice(0, 16).replace('T', ' ')}\n${clip(e.text.trim(), RECAP_POST_CHARS)}`).join('\n\n')
        const prompt = [
          'Task: recap',
          '',
          `You keep the recap of the room ${where}. An AI whose session in this room starts new reads it before the latest posts, which it gets in full; it finds every post with its search. Fold the new posts below into the recap:`,
          '',
          `- At most ${count(max)} characters, in the language of the posts.`,
          '- The older, the shorter: the newest part in the most detail, earlier parts shorter and shorter, the oldest in a few lines.',
          '- Oldest first, with the dates, and the times where they matter.',
          '- Keep what was decided, found out and made, open questions and tasks, and who wanted what and why. Name people and AIs by their names.',
          '- Leave out greetings, thanks, repetitions and whatever has no content.',
          '',
          'Call write_recap once with the whole new recap.',
          '',
          'The recap so far:',
          '<recap>',
          text || '(none yet)',
          '</recap>',
          '',
          'New posts, oldest first:',
          '<posts>',
          list,
          '</posts>'
        ].join('\n')
        const result = await this.ask(settings, archivistSystemPrompt(settings.rules), prompt, tools)
        tokens = addTokens(tokens, result.tokens)
        if (result.error) {
          error = result.error.message
          break
        }
        const next: string | null = written
        if (next === null) {
          error = 'No recap came back.'
          break
        }
        text = next
        until = batch[batch.length - 1].id
        covered += batch.length
        folded += batch.length
        await store.saveRecap(topicId, roomId, { until, posts: covered, updated: localIso(new Date(this.now())), text })
      }
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
    }
    const access = archivistAccess(settings)
    const line = folded ? `Recap of ${where}: ${folded === 1 ? '1 new post' : `${count(folded)} new posts`}, ${count(text.length)} characters` : null
    const head = error ? `Recap for a new session: stopped. ${error}` : 'Recap for a new session:'
    await store
      .logArchivistRun(
        {
          kind: 'system',
          ...archivistLabel(settings),
          ...(tokens ? { tokens, access } : {}),
          text: [head, ...(line ? [`- ${line}`] : [])].join('\n')
        },
        started
      )
      .catch((err) => console.warn('Could not write the recap to the log of the archivist:', err))
    return text || null
  }

  /** Condenses a memory that is full, or removes what is noted twice in one that changed. */
  private async condense(
    memory: ArchivistMemory,
    text: string,
    how: 'condense' | 'tidy',
    system: string,
    ask: (system: string, prompt: string, tools: AppTool[]) => Promise<ClaudeTurnResult>,
    label: AuthorLabel
  ): Promise<Outcome> {
    const { store } = this.deps
    const limit = memoryLimit(memory)
    const size = text.trim().length
    const target = Math.floor(limit * FILL_TARGET)
    const max = how === 'condense' ? Math.floor(limit * FILL_MAX) : size
    const own = memory.kind === 'persona' && memory.personaId !== null
    let written: string | null = null
    const core: CoreAddition[] = []
    const tools: AppTool[] = [
      tool(
        'write_memory',
        how === 'condense'
          ? `Saves the whole new memory, replacing the old one. At most ${count(max)} characters.`
          : 'Saves the whole memory without what is said twice, replacing the old one.',
        { text: z.string().describe('The whole memory in Markdown, starting with the heading of the file.') },
        (input) => {
          const next = input.text.replace(/\r\n?/g, '\n').trim()
          if (!next) return no('The memory may not be empty.')
          if (next.length > max) {
            return no(
              how === 'condense'
                ? `It has ${count(next.length)} characters; it may have at most ${count(max)}. Shorten it and call write_memory again.`
                : 'It is longer than before. Only remove what is said twice; call write_memory again.'
            )
          }
          written = next
          return ok(`Noted: the memory will have ${count(next.length)} characters.`)
        }
      )
    ]
    if (own && how === 'condense') {
      tools.push(
        tool(
          'add_to_core',
          'Adds text to the end of a file of the memory core, which the AI reads only when it needs it. Point to the file in the memory.',
          {
            file: z.string().describe('The file in the memory core, such as projects.md'),
            text: z.string().describe('What to add, in Markdown.')
          },
          (input) => {
            const rel = corePath(input.file.replace(/^core[\\/]/, ''))
            if (!rel) return no('Use a plain file name that ends in .md, such as projects.md.')
            if (!input.text.trim()) return no('The text is empty.')
            core.push({ file: rel, text: input.text })
            return ok(`Noted: it goes to core/${rel} when you save the memory with write_memory.`)
          }
        )
      )
    }
    const files = own ? await store.coreFileNames(memory.personaId ?? '') : []
    const lines =
      how === 'condense'
        ? [
            'Task: condense',
            '',
            `Condense ${memory.label}. ${memory.readers} It has ${count(size)} characters now and may have at most ${count(limit)}. Bring it to about ${count(target)} characters.`,
            '',
            'How:',
            '- Keep every fact, decision, preference, agreement and open point that may still matter. Drop only what is said twice, what a newer note replaces or makes obsolete, and words that add nothing.',
            '- Merge notes on the same subject into one item. When notes contradict each other, keep the newer one.',
            '- Keep the date of a fact that depends on time, such as “(2026-12-01)”.',
            '- Use Markdown: a list, grouped under a few headings with ###. Keep the first line, the heading of the file, as it is.',
            ...(own
              ? [
                  `- Move details that are not needed at every turn into files of the memory core with add_to_core, and point to them in the memory, such as “Details: core/projects.md”. The AI reads a file of its memory core with its tool read_memory when it needs it. Files of the memory core now: ${files.length ? files.map((f) => `core/${f}`).join(', ') : 'none'}.`
                ]
              : []),
            '- Call write_memory once with the whole new memory.'
          ]
        : [
            'Task: tidy',
            '',
            `Go through ${memory.label}. ${memory.readers} Remove only what is said twice and what a newer note replaces or makes obsolete; merge notes that say the same into one. Change nothing else: no new wording, no new order, and keep the first line, the heading of the file, as it is.`,
            '',
            'If there is nothing to remove, do not call write_memory. Otherwise call it once with the whole memory as it should be.'
          ]
    const prompt = [...lines, '', 'The memory:', '<memory>', text.trim(), '</memory>'].join('\n')
    const result = await ask(system, prompt, tools)
    if (result.error) return { line: null, error: result.error.message }
    const next: string | null = written
    if (next === null) return { line: how === 'condense' ? `Could not condense ${memory.label}: no new text came back.` : null, error: null }
    const sizes = await store.saveCondensed(memory, text, next, how, core, label)
    if (!sizes) return { line: `Left ${memory.label} as it is: it changed meanwhile. Next time.`, error: null }
    const moved = core.length ? `, details moved to ${[...new Set(core.map((c) => `core/${c.file}`))].join(', ')}` : ''
    return {
      line:
        how === 'condense'
          ? `Condensed ${memory.label}: ${count(sizes.before)} → ${count(sizes.after)} characters${moved}`
          : `Removed what was noted twice in ${memory.label}: ${count(sizes.before)} → ${count(sizes.after)} characters`,
      error: null
    }
  }

  /** Shortens the longest decisions of a topic; each stays where it is, with its pin. */
  private async shortenDecisions(
    memory: ArchivistMemory,
    text: string,
    system: string,
    ask: (system: string, prompt: string, tools: AppTool[]) => Promise<ClaudeTurnResult>,
    label: AuthorLabel
  ): Promise<Outcome> {
    const blocks = decisionBlocks(text)
    if (!blocks.length) return { line: `The decisions of ${memory.label.replace(/^the decisions of /, '')} are too long, but none of them can be shortened.`, error: null }
    const limit = memoryLimit(memory)
    const target = Math.floor(limit * FILL_TARGET)
    const texts = new Map<string, string>()
    const tools: AppTool[] = [
      tool(
        'shorten_decisions',
        'Gives decisions a shorter text. Tells you how long all decisions are then.',
        {
          decisions: z
            .array(z.object({ number: z.number().int().describe('The number of the decision.'), text: z.string().describe('Its new, shorter text.') }))
            .describe('The decisions you shorten.')
        },
        (input) => {
          for (const d of input.decisions) {
            const block = blocks[d.number - 1]
            if (!block) return no(`There is no decision ${d.number}.`)
            if (!d.text.trim()) return no(`The text of decision ${d.number} is empty.`)
          }
          for (const d of input.decisions) texts.set(blocks[d.number - 1].id, d.text.trim())
          const size = withoutMarkers(replaceDecisionTexts(text, texts)).trim().length
          return ok(`The decisions would have ${count(size)} characters then (at most ${count(limit)}, about ${count(target)} is the aim).`)
        }
      )
    ]
    const list = blocks.map((b, i) => `[${i + 1}] ${b.heading.replace(/^###\s*/, '')}\n${b.text}`).join('\n\n')
    const prompt = [
      'Task: decisions',
      '',
      `${memory.label.charAt(0).toUpperCase()}${memory.label.slice(1)} have ${count(memorySize(memory, text))} characters and may have at most ${count(limit)}. ${memory.readers} Shorten the longest ones so that all of them together have about ${count(target)} characters.`,
      '',
      'How:',
      '- A shortened decision says what was decided, by whom if it matters, and why in a few words. Keep names, numbers, dates and conditions exactly.',
      '- Leave out the talk around it: greetings, reasons given twice, examples.',
      '- Do not merge decisions and do not leave any out: each one stays where it is.',
      '- Call shorten_decisions with the numbers and new texts of the decisions you shorten. It tells you how long the decisions are then; call it again if they are still too long.',
      '',
      'The decisions, numbered:',
      '<decisions>',
      list,
      '</decisions>'
    ].join('\n')
    const result = await ask(system, prompt, tools)
    if (result.error) return { line: null, error: result.error.message }
    if (!texts.size) return { line: `Could not shorten ${memory.label}: no new texts came back.`, error: null }
    const sizes = await this.deps.store.saveDecisionTexts(memory, texts, label)
    if (!sizes) return { line: null, error: null }
    return {
      line: `Shortened ${texts.size === 1 ? 'a decision' : `${texts.size} decisions`} of ${memory.label.replace(/^the decisions of /, '')}: ${count(sizes.before)} → ${count(sizes.after)} characters`,
      error: null
    }
  }

  /** Keywords for the new posts of every room. */
  private async keywords(
    state: ArchivistState,
    system: string,
    ask: (system: string, prompt: string, tools: AppTool[]) => Promise<ClaudeTurnResult>
  ): Promise<{ lines: string[]; error: string | null }> {
    const { store } = this.deps
    const lines: string[] = []
    for (const { topic, room } of await store.archivistRooms()) {
      if (this.closed) break
      const key = `${topic.id}/${room.id}`
      const entries = await store.readLog(topic.id, room.id, 2000)
      const mark = state.keywords[key]
      const at = mark ? entries.findIndex((e) => e.id === mark) : -1
      const fresh = mark ? entries.slice(at + 1) : entries.slice(-FIRST_POSTS * 4)
      let posts = fresh.filter((e) => e.kind === 'message' && e.keywords.length === 0 && e.text.trim().length >= MIN_POST_CHARS)
      if (!mark) posts = posts.slice(-FIRST_POSTS)
      // More than a run takes: the rest comes next time.
      const capped = posts.length > MAX_POSTS_PER_RUN
      posts = posts.slice(0, MAX_POSTS_PER_RUN)
      if (!posts.length) {
        if (fresh.length) state.keywords[key] = fresh[fresh.length - 1].id
        continue
      }
      this.setActivity(`Keywords for the posts in “${room.name}” of “${topic.title}”`)
      let given = 0
      for (const batch of batches(posts)) {
        const found = new Map<string, string[]>()
        const tools: AppTool[] = [
          tool(
            'set_keywords',
            'Gives posts their keywords.',
            {
              posts: z
                .array(z.object({ number: z.number().int().describe('The number of the post.'), keywords: z.array(z.string()).describe('Its keywords.') }))
                .describe('The posts with their keywords.')
            },
            (input) => {
              for (const p of input.posts) {
                const post = batch[p.number - 1]
                if (!post) return no(`There is no post ${p.number}.`)
                const words = [...new Map(p.keywords.map((k) => k.replace(/\s+/g, ' ').trim()).filter((k) => k && k.length <= KEYWORD_CHARS).map((k) => [k.toLowerCase(), k])).values()]
                if (words.length) found.set(post.id, words.slice(0, MAX_KEYWORDS))
              }
              return ok(`Noted keywords for ${input.posts.length === 1 ? '1 post' : `${input.posts.length} posts`}.`)
            }
          )
        ]
        const list = batch.map((e, i) => `[${i + 1}] ${e.authorName} · ${e.time.slice(0, 16).replace('T', ' ')}\n${shorten(e.text.trim())}`).join('\n\n')
        const prompt = [
          'Task: keywords',
          '',
          'Give each post below 3 to 6 keywords, so that the AIs find it later with their search. Good keywords name the subjects of the post, also with words that are not in its text: an umbrella term, a synonym, the English word. Write them in lower case, in the language of the post. Leave out the names of the authors and words like “post” or “answer”. A post without content, such as a greeting, gets none.',
          '',
          'Call set_keywords once with the keywords of all posts.',
          '',
          `Posts in the room “${room.name}” of the topic “${topic.title}”:`,
          '<posts>',
          list,
          '</posts>'
        ].join('\n')
        const result = await ask(system, prompt, tools)
        if (result.error) {
          if (given) lines.push(`Keywords for ${given === 1 ? '1 post' : `${count(given)} posts`} in “${room.name}” of “${topic.title}”`)
          return { lines, error: result.error.message }
        }
        if (found.size) given += await store.setPostKeywords(topic.id, room.id, found)
        state.keywords[key] = batch[batch.length - 1].id
      }
      // What came after the last post that got keywords counts as seen as well.
      if (!capped) state.keywords[key] = fresh[fresh.length - 1].id
      if (given) lines.push(`Keywords for ${given === 1 ? '1 post' : `${count(given)} posts`} in “${room.name}” of “${topic.title}”`)
    }
    return { lines, error: null }
  }
}

function shorten(text: string): string {
  return text.length > POST_CHARS ? `${text.slice(0, POST_CHARS).replace(/\s+$/, '')} […]` : text
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max).replace(/\s+$/, '')} […]` : text
}

/** Posts for the recap in groups the model can take at once. */
function recapBatches(posts: LogEntry[]): LogEntry[][] {
  const groups: LogEntry[][] = []
  let group: LogEntry[] = []
  let chars = 0
  for (const post of posts) {
    const size = Math.min(post.text.length, RECAP_POST_CHARS) + 60
    if (group.length && chars + size > RECAP_CHARS_PER_CALL) {
      groups.push(group)
      group = []
      chars = 0
    }
    group.push(post)
    chars += size
  }
  if (group.length) groups.push(group)
  return groups
}

/** Posts in groups the model can take at once. */
function batches(posts: LogEntry[]): LogEntry[][] {
  const groups: LogEntry[][] = []
  let group: LogEntry[] = []
  let chars = 0
  for (const post of posts) {
    const size = Math.min(post.text.length, POST_CHARS) + 60
    if (group.length && (group.length >= POSTS_PER_CALL || chars + size > CHARS_PER_CALL)) {
      groups.push(group)
      group = []
      chars = 0
    }
    group.push(post)
    chars += size
  }
  if (group.length) groups.push(group)
  return groups
}

/** When the archivist runs next by time: one interval after its last run, or after it began. */
export function nextRun(settings: ArchivistSettings, state: ArchivistState): string | null {
  const interval = intervalMs(settings)
  if (interval === null) return null
  return new Date(Date.parse(state.lastRun ?? state.since) + interval).toISOString()
}
