// The engine lets the personas of a room answer: Claude personas through
// Claude Code, OpenAI personas through Codex, with your subscription or with
// your API key, and personas in the work mode API chat directly through the
// API of their provider. A post of yours starts a turn for every persona in the room,
// all at once and from the same state. A persona that is still busy answers
// again right after its turn, with the posts it has not read yet. When the
// limit of a plan is reached, a persona with a fallback goes on with your API
// key or with the other provider until the limit resets. The engine also runs
// the approval cards, the stop button and the live view in the chat, and
// writes the log entries of a turn: the post, tools, approvals and usage.

import { randomUUID } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { PermissionResult, PermissionUpdate, SDKRateLimitInfo } from '@anthropic-ai/claude-agent-sdk'
import { ACCESS_LABELS, accessOf, isApiAccess, personaAccess } from '../../shared/agents'
import { mergeLimits, nameWithTitle } from '../../shared/labels'
import { findMentions } from '../../shared/mentions'
import { DEFAULT_MODEL, defaultEffortFor, effortsFor, findModel, otherProvider, withTurnEffort } from '../../shared/models'
import { costOf } from '../../shared/prices'
import { describeRule, formatRule, isCommandRule, isCommandTool, isTopicRule, parseRule } from '../../shared/rules'
import { DEFAULT_TEXTS, isPass, textOf, type AppTexts } from '../../shared/texts'
import type {
  AccessId,
  AgentEvent,
  AgentStatus,
  ApprovalChoice,
  ApprovalRequest,
  InstructionsMode,
  LiveTurn,
  LogEntry,
  Persona,
  PlanLimits,
  Provider,
  ProviderLimits,
  Room,
  RoomFlowState,
  SupervisorNote,
  TokenCounts,
  Topic,
  TurnReason
} from '../../shared/types'
import { isInside, localIso, readTextIfExists } from '../store/fsutil'
import { memoryDir } from '../store/personas'
import { APP_AUTHOR, APP_NAME, USER_AUTHOR, type AuthorLabel, type NewEntry, type RoomTarget, type Store } from '../store/store'
import { circleOrderOf, topicDir } from '../store/topics'
import {
  ClaudeTurn,
  rulesFromSuggestions,
  usesSubscription,
  withApiKey,
  withCompactWindow,
  withHourCache,
  type ClaudeSandbox,
  type ClaudeTurnHandlers,
  type ClaudeTurnResult,
  type PermissionAsk,
  type QueryFn
} from './claude'
import { isDeleteCommand, sandboxOptions, type SandboxCheck, type SandboxHost, type SandboxLaunch } from './wsl/launch'
import type { LinuxPlace } from './wsl/paths'
import {
  blackBoxSystemPrompt,
  buildBlackBoxPrompt,
  buildPromptSections,
  buildTurnPrompt,
  instructionsUpdate,
  isBlackBox,
  sectionHashes,
  leavePrompt,
  readUpTo,
  sceneOf,
  searchEndPrompt,
  selectPosts,
  sessionEndPrompt,
  toolsEndPrompt,
  type PostSelection,
  type PromptSection,
  type TurnContext
} from './context'
import { codexSetup, codexToolLabels, withCodexApiKey } from './codex/config'
import { codexDenied } from './codex/lock'
import type { SpawnCodex } from './codex/rpc'
import { CodexTurn, type CodexTurnHandlers } from './codex/turn'
import { limitLines, reachedLimit } from './codex/usage'
import { readSession, saveSession, type SessionRecord } from '../store/sessions'
import { readTranscript, saveTranscript } from '../store/transcripts'
import { saveContext, type ContextPart } from '../store/contextlog'
import { RoomFlows, type CircleTurn, type TurnOutcome } from './flow'
import { activityFor, FILE_READ_TOOLS, FILE_WRITE_TOOLS, leavesWorkFolder, lockedReason, summarizeTool, toolsFor, type Locks } from './tools'
import { appToolsFingerprint, appToolsFor, isAppTool, type AppTool, type InterRoomTarget } from './apptools'
import { ApiChatTurn, sessionWindow, type ChatProviderFactory } from './apichat/turn'
import type { SupervisorCheck, SupervisorVerdict } from './supervisor'
import { NO_SCRIPTS, readScripts, type ScriptPlace } from './scripts'

/** How many log entries a turn reads to find the posts it has not seen. */
const LOG_WINDOW = 2000
/** Command output in the log is shortened to about this many characters. */
const MAX_OUTPUT = 2000
const EMIT_INTERVAL_MS = 80
/** Usage limits are asked for again after this long; they are the same for all personas of the account. */
const LIMITS_MAX_AGE_MS = 60_000
/** A session whose context fills this share of the model's context window ends after the turn. */
export const SESSION_FULL = 0.8
/**
 * The tools that bring results from the web. Claude Code keeps what they
 * found in its session, and every later request sends it again, so a session
 * of Claude Code ends after a turn that used one of them, once the AI has
 * kept its notes.
 */
const WEB_TOOLS = new Set(['WebSearch', 'WebFetch'])

/** Why a session ends after a turn: its context is this full (a share of the window), or Claude Code searched the web. */
type SessionEnd = number | 'search'

export interface TurnFinished {
  topicId: string
  roomId: string
  roomName: string
  personaName: string
  outcome: 'answer' | 'pass' | 'error' | 'stopped'
  /** The answer or the error, for a notification. */
  text: string
}

export interface ApprovalWaiting {
  topicId: string
  roomId: string
  roomName: string
  personaName: string
  action: string
  detail: string
  /** The live turn and the card, for an answer from the Windows notification. */
  turnId: string
  approvalId: string
  /** False for deleting, a place outside the work folder and the network of the sandbox: those you allow only on the card. */
  allowFromNotification: boolean
  /** The supervisor sent the card on to you: its sentence, or why it could not decide. */
  supervisor?: SupervisorNote
}

/** What the engine needs to start Codex for the OpenAI personas. */
export interface CodexDeps {
  /** Starts Codex; null when the program is missing. */
  spawn: SpawnCodex | null
  /** The environment for Codex. */
  env(): Record<string, string | undefined>
  /** The app's version, for Codex's hello. */
  version: string
  platform: NodeJS.Platform
  /** More arguments for Codex, e.g. a test model. */
  extraArgs?: string[]
  /** Codex's own folder, for the lock of its sandbox. */
  home?: string
  /** The folders Codex runs from, which its sandbox must read. */
  program?: string[]
  /** Files the app keeps open with the right to delete them, which the lock must not name. */
  inUse?: string[]
  /** Whether Codex isolates the commands with the process isolation of Windows itself (MXC) on this computer. */
  mxc?(): Promise<boolean>
}

export interface EngineDeps {
  store: Store
  loadQuery(): Promise<QueryFn>
  /** The environment for Claude Code. */
  env(): Record<string, string | undefined>
  /** Your API key of a provider, from the Windows Credential Manager; null when none is saved. */
  apiKey?(provider: Provider): Promise<string | null>
  codex?: CodexDeps
  /** The way to the API of a provider, for the work mode API chat. */
  chat?: ChatProviderFactory
  /** The Claude sandbox on this computer, in WSL2; missing where the app offers none. */
  claudeSandbox?: SandboxHost
  onEvent(event: AgentEvent): void
  onStatus(status: AgentStatus): void
  onFinished?(info: TurnFinished): void
  onApproval?(info: ApprovalWaiting): void
  /** The card was answered or withdrawn: its notification can go. */
  onApprovalClosed?(approvalId: string): void
  /**
   * The archivist's recap of the posts of a room before the given one, the
   * oldest post a new session gets in full; brought up to date first. Null
   * when there is none.
   */
  recap?(topicId: string, roomId: string, before: string): Promise<string | null>
  /**
   * The supervisor's decision on a card of a persona with “Supervisor
   * approves”. Without it, such a card comes to you with a note.
   */
  supervise?(check: SupervisorCheck, signal: AbortSignal): Promise<SupervisorVerdict>
}

type ApprovalOutcome = 'allowed' | 'denied' | 'always' | 'withdrawn'
/** Where you answered: on the card in the app or with a button of the Windows notification. */
export type ApprovalVia = 'app' | 'notification'

interface Pending {
  request: ApprovalRequest
  input: Record<string, unknown>
  /** The rules "Always allow" adds. */
  rules: string[]
  /** Whether a button of the Windows notification may allow it, not only deny it. */
  allowFromNotification: boolean
  settle(result: PermissionResult, outcome: ApprovalOutcome, via?: ApprovalVia): void
}

interface Target {
  topic: Topic
  room: Room
  persona: Persona
  /** The personas in the room, this one included. */
  participants: Persona[]
  /** Your name from the settings; empty when not set. */
  userName: string
}

interface Run {
  key: string
  topicId: string
  roomId: string
  personaId: string
  live: LiveTurn
  target: Target | null
  /** The running turn of Claude Code, of Codex or of API chat. */
  turn: ClaudeTurn | CodexTurn | ApiChatTurn | null
  approvals: Map<string, Pending>
  /** Tool calls that have not returned yet. */
  calls: Map<string, { name: string; input: Record<string, unknown> }>
  /** For a turn in a circle: the names of the AIs that answered before it this time round. */
  circleBefore: string[]
  /** Tool calls you denied; their results are not logged as tool runs. */
  denied: Set<string>
  /** Finished text blocks and the one that is streaming. */
  blocks: string[]
  current: string
  limits: Map<string, SDKRateLimitInfo>
  /** Signed in with a subscription; null until Claude Code says. Codex uses one unless the turn runs on your API key. */
  subscription: boolean | null
  /** How the turn reaches the AI: on the persona's own access or on its fallback. */
  route: Route | null
  /** Why the fallback of the persona could not take over when the limit was reached; for the note. */
  fallbackProblem: string | null
  /** Log entries of the turn are written one after the other. */
  logChain: Promise<void>
  /** The post of yours the turn belongs to. */
  round: number
  /** The entry its round began with: the AI reads up to there (see TurnWhy). */
  until: string | null
  queued: boolean
  /** Why the queued turn runs; the stronger reason wins when several come together. */
  queuedWhy: TurnWhy
  /** How the turn ended, for the course of the room. */
  outcome: TurnOutcome
  /** AIs of the room the post of the turn calls with @Name. */
  mentions: string[]
  stopped: boolean
  ended: boolean
  emitTimer: NodeJS.Timeout | null
  /** What the app sent for the turn, kept at its end for “What did … see?”. */
  sent: SentContext | null
  /** The course of the room knows the turn is over; notes before a new session may still follow. */
  reported: boolean
  /** The text of the turn is not shown while it streams: the notes before a new session. */
  quiet: boolean
  /** Notes in the session of a persona that left the room or the topic, instead of a turn. */
  leaving: 'room' | 'topic' | null
  /** It left meanwhile: once this turn is over, it keeps notes. */
  leaveAfter: 'room' | 'topic' | null
  /** The texts of the app for the turn, with your changes, read when it starts. */
  texts: AppTexts
  /** Claude Code runs in the Claude sandbox for this turn. */
  sandboxed: boolean
  /** In the sandbox: the work folder and home in Linux, and how its paths map onto those of the app. */
  linux: LinuxPlace | null
  /** The AI searched the web or opened a web page in this turn. */
  searched: boolean
  /** Decisions of the supervisor on cards of the turn that are under way; a stop ends them. */
  checks: Set<AbortController>
}

/** Where and with what a turn runs. */
interface TurnSetup {
  workFolder: string
  /** The instructions; null for a black box. */
  sections: PromptSection[] | null
  appTools: AppTool[]
  blackBox: boolean
  /** For a Claude persona that runs in the Claude sandbox: whether it can run there; null in Windows. */
  sandbox: SandboxCheck | null
}

/** What the app sent to the AI for a turn. */
interface SentContext {
  prompt: string
  resumed: boolean
  mode: InstructionsMode
  parts: ContextPart[]
  update: string | null
  tools: string[]
  appTools: string[]
}

/** A queued turn keeps the strongest reason: your post or a turn in a circle, then leading a round, the reaction round, the summary, a handover. */
const REASON_RANK: Record<TurnReason, number> = { post: 5, circle: 5, lead: 4, reaction: 3, summary: 2, handover: 1, 'session-end': 0 }

/** A post of an AI to another room that waits until the round there is over. */
interface HeldPost {
  fromRoomId: string
  personaId: string
  text: string
  label: AuthorLabel
}

/**
 * Who answers a post in a room, in order: the AIs it names with @Name, or every
 * AI. In a circle they answer in its order, and without @Name only the AIs of
 * the circle, or every AI if all of them sit out.
 */
export function answering(room: Room, candidates: Persona[], called: string[]): string[] {
  const ids = candidates.map((p) => p.id)
  if (!room.circle) return called.length ? ids.filter((id) => called.includes(id)) : ids
  const order = circleOrderOf(room.circleOrder, ids)
  if (called.length) return order.filter((id) => called.includes(id))
  const circle = order.filter((id) => !room.circleOut.includes(id))
  return circle.length ? circle : order
}

/** Why a turn runs: the reason, the post of yours it belongs to and who called with @Name. */
interface TurnWhy {
  reason: TurnReason
  round: number
  calledBy: string
  /** For a reaction: its reaction round, from 1. */
  reactionRound?: number
  /** For a turn in a circle: how many times it went round, and who answered before it this time round. */
  circle?: CircleTurn
  /**
   * The newest entry of the room when the turn was asked for. The AI reads up
   * to there, also with look_up: answers of the others to the same post or in
   * the same reaction round come with its next turn.
   */
  until?: string | null
}

/** The access and persona the tokens of a turn belong to, and on an API key what they cost. */
type UsedBy = { access: AccessId; persona: string; cost?: number }

/** How a turn reaches the AI. */
interface Route {
  /** The persona as the turn runs it: with its own provider and model, or with those of its fallback. */
  persona: Persona
  access: AccessId
  /** Your API key of the provider, for a turn on the key; null on the subscription. */
  apiKey: string | null
  /** The turn runs on the fallback of the persona, because the limit of its plan is reached. */
  fallback: boolean
}

/** How long a reached limit counts when its reset is not known; then the subscription is tried again. */
const UNKNOWN_RESET_MS = 15 * 60_000

export function modelName(id: string): string {
  return findModel('anthropic', id)?.name ?? findModel('openai', id)?.name ?? id
}

/** Title, model and effort of the persona a turn runs as, for each of its entries in the log. */
function authorLabel(persona: Persona): Pick<NewEntry, 'authorTitle' | 'model' | 'effort'> {
  return { authorTitle: persona.title || undefined, model: modelName(persona.model), effort: persona.effort || undefined }
}

/** Reads what a persona needs for a turn: rules, memories, decisions and the room. */
export async function loadTurnContext(
  store: Store,
  topic: Topic,
  room: Room,
  persona: Persona,
  participants: Persona[],
  tools: AppTool[] = [],
  texts: AppTexts = DEFAULT_TEXTS
): Promise<TurnContext> {
  const memoryRoot = memoryDir(store.layout, persona)
  const read = async (file: string) => (await readTextIfExists(file)) ?? ''
  const settings = await store.getSettings()
  return {
    rules: await store.getRules(),
    persona,
    memory: await read(path.join(memoryRoot, 'Memory.md')),
    topic,
    decisions: await read(path.join(topicDir(store.layout, topic.id), 'DECISIONS.md')),
    topicMemory: await read(path.join(memoryRoot, 'topics', topic.id, 'Memory.md')),
    room,
    roomRules: await store.getRoomRules(topic.id, room.id),
    roomMemory: room.hasMemory ? await read(path.join(store.roomFolder(topic.id, room.id), 'Memory.md')) : null,
    participants,
    userName: settings.userName,
    stepSentences: settings.stepSentences,
    tools: tools.map((t) => t.name),
    texts
  }
}

export class AgentEngine {
  private readonly runs = new Map<string, Run>()
  private closed = false
  /** The usage limits of each subscription as last reported, for all its personas. */
  private readonly planLimits = new Map<Provider, { at: number; value: PlanLimits | null }>()
  /** The newest usage limits in the logs, read once: what was known before this start. */
  private limitsInLogs: Promise<ProviderLimits> | null = null
  private limitsFromLogs: ProviderLimits = {}
  /** The personas as last read, for names and labels before a turn has loaded them. */
  private readonly personas = new Map<string, Persona>()
  /** Until when the limit of each plan counts as reached, and whether its reset is known: personas with a fallback use it until then. */
  private readonly limitUntil = new Map<Provider, { until: number; known: boolean }>()
  /** The window of a reached limit for which each persona was told about its fallback. */
  private readonly fallbackNoted = new Map<string, number>()
  /** Personas the room learned of that they run in Windows until the Claude sandbox is set up; once per start of the app. */
  private readonly sandboxNoted = new Set<string>()
  private readonly flows: RoomFlows
  /** With inter-room work: the rounds the AIs of each topic started since your last post there. */
  private readonly aiRounds = new Map<string, number>()
  /** Posts of AIs to rooms where a round was under way, by room, in the order they came. */
  private readonly heldPosts = new Map<string, HeldPost[]>()
  /** Rounds of AIs that are about to start: they count as running, so the app is not idle in between. */
  private starting = 0
  /** Rooms where an AI is about to start a round, with a post from another room or as the leader; other posts wait. */
  private readonly claimed = new Set<string>()

  constructor(private readonly deps: EngineDeps) {
    this.flows = new RoomFlows({
      request: (topicId, roomId, personaId, reason, round, calledBy, reactionRound, circle) =>
        this.request(topicId, roomId, personaId, {
          reason,
          round,
          calledBy: calledBy ?? '',
          reactionRound,
          circle,
          until: this.deps.store.latestEntryId(topicId, roomId)
        }),
      note: (topicId, roomId, text) => void this.roomNote(topicId, roomId, text),
      led: (topicId, roomId, personaId, mentions) => void this.led(topicId, roomId, personaId, mentions),
      nameOf: (id) => this.personas.get(id)?.name ?? id,
      changed: (state) => this.flowChanged(state)
    })
  }

  // ------------------------------------------------------------ starting turns

  /** Your post: the AIs it calls with @Name answer, without @Name every AI in the room. The AIs may start rounds again. */
  async onUserPost(topicId: string, roomId: string, text: string): Promise<void> {
    if (this.closed) return
    this.aiRounds.delete(topicId)
    const { room, participants } = await this.deps.store.roomTarget(topicId, roomId)
    for (const persona of participants) this.personas.set(persona.id, persona)
    const targets = answering(room, participants, findMentions(text, participants))
    const summary = participants.find((p) => p.id === room.summary)
    this.flows.userPost(topicId, roomId, targets, summary?.id ?? '', { all: room.reactions, by: room.reactionsBy }, room.circle ? room.circles : 0)
  }

  /** New numbers of reaction rounds for a room: they count from the next reaction round on. */
  setReactions(topicId: string, room: Room): void {
    this.flows.setReactions(topicId, room.id, { all: room.reactions, by: room.reactionsBy })
  }

  /** “Continue without …”: the reaction round starts without waiting for this AI. */
  continueWithout(topicId: string, roomId: string, personaId: string): void {
    this.flows.skip(topicId, roomId, personaId)
  }

  /** Your answer after five handovers between the AIs. */
  continueHandovers(topicId: string, roomId: string, go: boolean): void {
    this.flows.release(topicId, roomId, go)
    this.deliverHeld(topicId, roomId)
  }

  // ------------------------------------------------------------ inter-room work

  /**
   * post_to_room of an AI: its post goes to another of its rooms in the topic and
   * starts a round there, as yours does. While a round is under way there, the
   * post waits until it is over. Returns what the AI is told.
   */
  private async postToRoom(
    topicId: string,
    fromRoomId: string,
    personaId: string,
    label: AuthorLabel,
    toRoomId: string,
    text: string
  ): Promise<string> {
    const { topic, room } = await this.deps.store.roomTarget(topicId, toRoomId)
    if (!topic.interRoom) throw new Error('Inter-room work is off in this topic; only the user can switch it on.')
    if (!room.participants.includes(personaId)) throw new Error('You do not take part in that room.')
    if (this.roomBusy(topicId, toRoomId)) {
      const key = runKey(topicId, toRoomId, '')
      this.heldPosts.set(key, [...(this.heldPosts.get(key) ?? []), { fromRoomId, personaId, text, label }])
      return `A round is under way in the room “${room.name}”. Your post goes there once it is over.`
    }
    return this.deliver(topicId, fromRoomId, personaId, label, toRoomId, text)
  }

  /** Writes the post of an AI to the other room and starts the round there, if one may start. */
  private async deliver(
    topicId: string,
    fromRoomId: string,
    personaId: string,
    label: AuthorLabel,
    toRoomId: string,
    text: string
  ): Promise<string> {
    const key = runKey(topicId, toRoomId, '')
    this.claimed.add(key)
    try {
      await this.deps.store.postToRoom(topicId, fromRoomId, toRoomId, personaId, text, label)
      const { topic, room, participants } = await this.deps.store.roomTarget(topicId, toRoomId)
      const where = `the room “${room.name}”`
      if (!this.mayStartRound(topic)) {
        await this.roomNote(topicId, toRoomId, this.noRoundNote(topic, personaId))
        return `Posted to ${where}. No further round may start without the user, so it starts none there; the others read it at their next turn there.`
      }
      // The user wrote there in the meantime: that round goes on, and the post starts none of its own.
      if (this.roundUnderWay(topicId, toRoomId)) {
        return `Posted to ${where}. A round began there in the meantime, so your post starts none; the others read it at their next turn there.`
      }
      if (!this.startAiRound(topicId, room, participants, personaId, findMentions(text, participants.filter((p) => p.id !== personaId)))) {
        return `Posted to ${where}. No other AI that you named takes part there, so it starts no round.`
      }
      return `Posted to ${where}. It starts a round there; when the round is over, you take the next turn there, to go on or to finish.`
    } finally {
      this.claimed.delete(key)
      // The next post that waited for the room goes in once the room is free.
      this.deliverHeld(topicId, toRoomId)
    }
  }

  /**
   * A round an AI starts with a post: the AIs it names answer, or all others of the
   * room, then it leads on. False when no one is there to answer.
   */
  private startAiRound(topicId: string, room: Room, participants: Persona[], personaId: string, called: string[]): boolean {
    for (const p of participants) this.personas.set(p.id, p)
    const targets = answering(room, participants.filter((p) => p.id !== personaId), called)
    if (!targets.length) return false
    this.aiRounds.set(topicId, (this.aiRounds.get(topicId) ?? 0) + 1)
    const summary = participants.find((p) => p.id === room.summary)
    this.flows.aiPost(topicId, room.id, personaId, targets, summary?.id ?? '', { all: room.reactions, by: room.reactionsBy }, room.circle ? room.circles : 0)
    return true
  }

  /** The AI that leads a round answered after it: its post starts the next round there, if one may start. */
  private async led(topicId: string, roomId: string, personaId: string, mentions: string[]): Promise<void> {
    if (this.closed) return
    // Its round goes before the posts from other rooms that wait for this one.
    const key = runKey(topicId, roomId, '')
    this.claimed.add(key)
    this.starting++
    try {
      const { topic, room, participants } = await this.deps.store.roomTarget(topicId, roomId)
      if (!room.participants.includes(personaId)) return
      // You wrote in the room meanwhile: your round goes first.
      if (this.roundUnderWay(topicId, roomId)) return
      if (!this.mayStartRound(topic)) {
        await this.roomNote(topicId, roomId, this.noRoundNote(topic, personaId))
        return
      }
      this.startAiRound(topicId, room, participants, personaId, mentions)
    } catch (err) {
      console.warn('Could not go on with the round:', err)
    } finally {
      this.claimed.delete(key)
      this.starting--
      this.emitStatus()
      this.deliverHeld(topicId, roomId)
    }
  }

  /** Whether the AIs of the topic may start another round: inter-room work is on, and the limit is not reached. */
  private mayStartRound(topic: Topic): boolean {
    if (!topic.interRoom) return false
    return topic.interRoomRounds === null || (this.aiRounds.get(topic.id) ?? 0) < topic.interRoomRounds
  }

  /** The note when the post of an AI starts no round. */
  private noRoundNote(topic: Topic, personaId: string): string {
    const name = this.personas.get(personaId)?.name ?? personaId
    if (!topic.interRoom) return `Inter-room work is off in this topic, so the post of ${name} starts no round.`
    const limit = topic.interRoomRounds ?? 0
    return `The AIs started ${limit === 1 ? '1 round' : `${limit} rounds`} without you, as many as this topic allows, so the post of ${name} starts no round. Write to let them go on.`
  }

  /** Whether a round is under way in the room or an AI has a turn there. */
  private roundUnderWay(topicId: string, roomId: string): boolean {
    return !this.flows.isIdle(topicId, roomId) || [...this.runs.values()].some((run) => run.topicId === topicId && run.roomId === roomId)
  }

  /** Whether a post from another room has to wait: a round is under way there, or an AI is about to start one. */
  private roomBusy(topicId: string, roomId: string): boolean {
    return this.claimed.has(runKey(topicId, roomId, '')) || this.roundUnderWay(topicId, roomId)
  }

  /** A post of an AI that waited for the room goes in once the room is free. */
  private deliverHeld(topicId: string, roomId: string): void {
    const key = runKey(topicId, roomId, '')
    const held = this.heldPosts.get(key)
    if (this.closed || !held?.length || this.roomBusy(topicId, roomId)) return
    const next = held.shift()!
    if (!held.length) this.heldPosts.delete(key)
    this.starting++
    void this.deliver(topicId, next.fromRoomId, next.personaId, next.label, roomId, next.text)
      .catch(async (err) => {
        console.warn('Could not deliver a post to another room:', err)
        await this.roomNote(topicId, next.fromRoomId, `A post of ${this.personas.get(next.personaId)?.name ?? next.personaId} to another room could not go there: ${errorText(err)}`)
      })
      .finally(() => {
        this.starting--
        this.emitStatus()
      })
  }

  /** The tools of a turn get post_to_room when inter-room work is on in the topic and the persona takes part in other rooms. */
  private async interRoomFor(run: Run, room: RoomTarget, persona: Persona): Promise<InterRoomTarget | undefined> {
    if (!room.topic.interRoom) return undefined
    const rooms = (await this.deps.store.listRooms(room.topic.id)).filter((r) => r.id !== room.room.id && r.participants.includes(persona.id))
    if (!rooms.length) return undefined
    const label = { model: modelName(persona.model), effort: persona.effort }
    return {
      rooms: rooms.map((r) => ({ id: r.id, name: r.name })),
      post: (toRoomId, text) => this.postToRoom(run.topicId, run.roomId, persona.id, label, toRoomId, text)
    }
  }

  flowStates(): RoomFlowState[] {
    return this.flows.states()
  }

  /** Whether the persona has a turn, in the topic or anywhere; a queued one counts. */
  isWorking(personaId: string, topicId?: string): boolean {
    return [...this.runs.values()].some((run) => run.personaId === personaId && (topicId === undefined || run.topicId === topicId))
  }

  /** Whether any AI has a turn in the topic. */
  isBusy(topicId: string): boolean {
    return [...this.runs.values()].some((run) => run.topicId === topicId)
  }

  /** The topic is gone, archived or deleted: its rooms forget their course. */
  forgetTopic(topicId: string): void {
    this.flows.forget(topicId)
  }

  private request(topicId: string, roomId: string, personaId: string, why: TurnWhy): void {
    if (this.closed) return
    const run = this.runs.get(runKey(topicId, roomId, personaId))
    if (!run) {
      this.start(topicId, roomId, personaId, why)
      return
    }
    // Also after a stop: a new post of yours is answered once the stopped turn has ended.
    // A queued turn keeps the stronger reason; the newer one wins when they are equal.
    if (!run.queued || REASON_RANK[why.reason] >= REASON_RANK[run.queuedWhy.reason]) run.queuedWhy = why
    if (run.queued) return
    run.queued = true
    run.live.queued = true
    this.emitTurn(run, true)
  }

  private start(topicId: string, roomId: string, personaId: string, why: TurnWhy, leaving: Run['leaving'] = null): void {
    const { reason, calledBy } = why
    const persona = this.personas.get(personaId)
    const label = {
      name: persona?.name ?? personaId,
      title: persona?.title ?? '',
      model: persona ? modelName(persona.model) : '',
      provider: persona?.provider ?? 'anthropic',
      effort: persona?.effort ?? ''
    }
    const key = runKey(topicId, roomId, personaId)
    const run: Run = {
      key,
      topicId,
      roomId,
      personaId,
      live: {
        id: randomUUID(),
        topicId,
        roomId,
        personaId,
        personaName: label.name,
        personaTitle: label.title,
        model: label.model,
        provider: label.provider,
        effort: label.effort,
        started: localIso(),
        text: '',
        activity: 'Starting…',
        approvals: [],
        tokens: null,
        limits: null,
        queued: false,
        stopping: false,
        reason,
        calledBy: calledBy ? (this.personas.get(calledBy)?.name ?? calledBy) : '',
        reactionRound: reason === 'reaction' ? (why.reactionRound ?? 1) : 0,
        circleRound: reason === 'circle' ? (why.circle?.round ?? 1) : 0,
        canSkip: false
      },
      circleBefore: reason === 'circle' ? (why.circle?.before ?? []).map((id) => this.personas.get(id)?.name ?? id) : [],
      target: null,
      turn: null,
      approvals: new Map(),
      calls: new Map(),
      denied: new Set(),
      blocks: [],
      current: '',
      limits: new Map(),
      subscription: null,
      route: null,
      fallbackProblem: null,
      logChain: Promise.resolve(),
      round: why.round,
      until: why.until ?? null,
      queued: false,
      queuedWhy: why,
      outcome: 'pass',
      mentions: [],
      stopped: false,
      ended: false,
      emitTimer: null,
      sent: null,
      texts: DEFAULT_TEXTS,
      // Notes before leaving do not belong to the course of the room.
      reported: leaving !== null,
      quiet: false,
      leaving,
      leaveAfter: null,
      sandboxed: false,
      linux: null,
      searched: false,
      checks: new Set()
    }
    this.runs.set(key, run)
    this.emitTurn(run, true)
    this.emitStatus()
    void this.execute(run)
  }

  private async execute(run: Run): Promise<void> {
    try {
      if (run.leaving) await this.runLeave(run, run.leaving)
      else await this.runTurn(run)
    } catch (err) {
      console.warn(`The turn of ${run.personaId} failed:`, err)
      run.outcome = 'error'
      if (run.target) {
        try {
          await run.logChain
          await this.note(run, `${run.target.persona.name} could not answer: ${errorText(err)}`)
        } catch (logErr) {
          console.warn('Could not log the failed turn:', logErr)
        }
      }
    } finally {
      for (const pending of [...run.approvals.values()]) {
        pending.settle({ behavior: 'deny', message: 'The turn ended.', interrupt: true }, 'withdrawn')
      }
      await run.logChain.catch(() => undefined)
      run.ended = true
      if (run.emitTimer) clearTimeout(run.emitTimer)
      this.runs.delete(run.key)
      this.deps.onEvent({ type: 'end', turnId: run.live.id, topicId: run.topicId, roomId: run.roomId })
      this.emitStatus()
      // The queued turn starts first, so the course of the room queues anything new behind it.
      if (run.queued && !this.closed) this.start(run.topicId, run.roomId, run.personaId, run.queuedWhy)
      else if (run.leaveAfter && !this.closed) this.startLeave(run.topicId, run.roomId, run.personaId, run.leaveAfter)
      this.report(run)
      // A post of an AI from another room waited for the round here to be over.
      this.deliverHeld(run.topicId, run.roomId)
    }
  }

  /** Tells the course of the room that the turn is over, once. */
  private report(run: Run): void {
    if (run.reported || this.closed) return
    run.reported = true
    this.flows.turnEnded(run.topicId, run.roomId, {
      personaId: run.personaId,
      reason: run.live.reason,
      round: run.round,
      outcome: run.stopped ? 'stopped' : run.outcome,
      mentions: run.mentions
    })
  }

  private async runTurn(run: Run): Promise<void> {
    const { store } = this.deps
    const room = await store.roomTarget(run.topicId, run.roomId)
    for (const p of room.participants) this.personas.set(p.id, p)
    const persona = room.participants.find((p) => p.id === run.personaId)
    // The persona may have left the room meanwhile.
    if (!persona || run.stopped) return
    // Notes about the route, e.g. a missing API key, go to this room.
    run.target = { topic: room.topic, room: room.room, persona, participants: room.participants, userName: '' }
    let route = await this.ownRoute(persona)
    // The limit of its plan is still reached: a persona with a fallback goes on with it.
    if (!route.apiKey && this.limitReached(persona.provider)) {
      const fallback = await this.fallbackRoute(persona)
      if (fallback.route) {
        route = fallback.route
        await this.noteFallback(run, persona, route)
      }
    }
    await this.runOn(run, room, route, persona)
  }

  /** The turn on one route. When the limit of the plan is reached on the way, it starts again on the fallback of the persona. */
  private async runOn(run: Run, room: RoomTarget, route: Route, own: Persona): Promise<void> {
    const { store } = this.deps
    // A model without effort levels, such as an older Claude model, runs without one.
    const persona = withTurnEffort(route.persona)
    run.route = route
    // Texts you change on the page Rules apply from the next turn on.
    run.texts = await store.getAppTexts()
    const blackBox = isBlackBox(persona, room.topic)
    // The tools of the app: memory, look-up, decisions, main room and, with inter-room work, the other rooms. A black box gets none.
    const interRoom = blackBox ? undefined : await this.interRoomFor(run, room, persona)
    const appTools = blackBox
      ? []
      : appToolsFor({
          store,
          topicId: room.topic.id,
          roomId: room.room.id,
          isMainRoom: room.room.isMain,
          persona,
          label: { model: modelName(persona.model), effort: persona.effort },
          until: run.until,
          texts: run.texts,
          interRoom
        })
    const context = blackBox ? null : await loadTurnContext(store, room.topic, room.room, persona, room.participants, appTools, run.texts)
    if (context && interRoom) context.otherRooms = interRoom.rooms.map((r) => r.name)
    run.target = { topic: room.topic, room: room.room, persona, participants: room.participants, userName: context?.userName ?? '' }
    run.live.personaName = persona.name
    run.live.personaTitle = persona.title
    run.live.model = modelName(persona.model)
    run.live.provider = persona.provider
    run.live.effort = persona.effort
    this.emitTurn(run, true)

    // Commands run in the work folder; it must exist and may not hold a folder the AIs may not reach.
    // A black box works in an empty folder of its own.
    const workFolder = blackBox ? await store.blackBoxFolder() : await store.aiWorkFolder(room.topic.id)
    const roomDir = store.roomFolder(run.topicId, run.roomId)
    const entries = await store.readLog(run.topicId, run.roomId, LOG_WINDOW)
    const saved = await readSession(roomDir, persona.id)
    // A session of Claude Code cannot go on in Codex, nor a session of an agent in API chat, and the other way round:
    // the new one starts from the log. A session of Codex keeps the tools it started with, so one with other tools
    // starts again too; API chat sends the tools with every request.
    const apiChat = persona.mode === 'api-chat'
    const tools = appToolsFingerprint(appTools)
    const sameTools = persona.provider !== 'openai' || apiChat || (saved?.tools ?? appToolsFingerprint([])) === tools
    const sameKind = (saved?.provider ?? 'anthropic') === persona.provider && (saved?.mode ?? 'agent') === persona.mode
    // Claude Code runs in the Claude sandbox or in Windows; a session of one place cannot go on in the other.
    const sandbox = await this.sandboxFor(run, persona, blackBox)
    const samePlace = persona.provider !== 'anthropic' || apiChat || (saved?.place ?? null) === (sandbox ? 'sandbox' : null)
    const known = saved && sameKind && sameTools && samePlace ? saved : null
    // A session of Codex that starts again because the tools changed keeps notes first, if it can: with remember among its old tools.
    const retooled = saved && sameKind && samePlace && !sameTools && hasAppTool(saved.tools, 'remember') ? saved : null
    // A session that ended after a web search does not go on; its record still says what the AI has read.
    const record = known?.ended ? null : known
    const sections = context ? buildPromptSections(context) : null
    // A black box reads the posts as they are. Names come only when more than you and the user
    // write in the room, or when its own earlier posts are among them (a new session).
    const others = room.room.participants.some((id) => id !== persona.id)
    // Posts written here from another room name that room.
    const roomNames = new Map((await store.listRooms(room.topic.id)).map((r) => [r.id, r.name]))
    // Leading a round: whether its answer may start the next one.
    const lastRound = run.live.reason === 'lead' && !this.mayStartRound(room.topic)
    const prompt = (posts: PostSelection, newSession: boolean, recap: string | null = null) =>
      blackBox
        ? buildBlackBoxPrompt(posts, others || posts.posts.some((p) => p.author !== USER_AUTHOR))
        : buildTurnPrompt(posts, newSession, {
            reason: run.live.reason,
            calledBy: run.live.calledBy,
            reactionRound: run.live.reactionRound,
            circleRound: run.live.circleRound,
            circleBefore: run.circleBefore,
            lastRound,
            roomName: (id) => roomNames.get(id),
            recap,
            texts: run.texts,
            scene: sceneOf(persona, room.room, room.topic, context?.userName ?? '')
          })
    // A new session gets the latest posts in full and, before them, the archivist's recap of the earlier ones.
    const recapOf = (posts: PostSelection) => (blackBox ? Promise.resolve(null) : this.recap(run, posts))

    let resume = record?.session ?? null
    // The AI reads up to where its round began; everything up to there counts as read once the turn is done.
    const bounds = { messagesOnly: blackBox, until: run.until }
    let selection = selectPosts(entries, persona.id, known ? known.lastSeen : null, bounds)
    let snapshot = readUpTo(entries, known ? known.lastSeen : null, run.until)
    // A turn that was queued may find that an earlier turn already read everything.
    if (known && selection.posts.length === 0) return
    // The new session after a web search gets the latest posts and the recap, as every new session.
    if (known && !record) selection = selectPosts(entries, persona.id, null, bounds)

    const setup: TurnSetup = { workFolder, sections, appTools, blackBox, sandbox }
    const turn = (text: string, session: SessionRecord | null) => this.send(run, setup, text, session)
    if (retooled && !blackBox) await this.notesBeforeNewTools(run, retooled, roomDir, route, turn)
    let result = await turn(prompt(selection, resume === null, resume === null ? await recapOf(selection) : null), record)
    // A session that ran on another access, on the plan or on your API key, may not go on there.
    const otherAccess = record !== null && (record.access ?? accessOf(persona.provider, false)) !== route.access
    const refused = otherAccess && result.error?.kind === 'other' && !result.text.trim()
    if ((result.error?.kind === 'session' || refused) && resume && !run.stopped) {
      // The session is gone, e.g. because the work folder moved: start a new one from the log.
      await saveSession(roomDir, persona.id, null)
      resume = null
      selection = selectPosts(entries, persona.id, null, bounds)
      snapshot = readUpTo(entries, null, run.until)
      this.restart(run)
      result = await turn(prompt(selection, true, await recapOf(selection)), null)
    }
    // The limit of the plan is reached: the fallback of the persona takes the turn over. A fallback has no fallback of its own.
    if (result.error?.kind === 'rate-limit' && !route.apiKey && !run.stopped && !this.closed) {
      this.markLimitReached(persona.provider, run)
      const fallback = route.fallback ? { route: null, problem: null } : await this.fallbackRoute(own)
      if (fallback.route) {
        await this.noteFallback(run, own, fallback.route)
        this.restart(run)
        // The fallback reports its own limits, or none on your API key.
        run.limits.clear()
        return this.runOn(run, room, fallback.route, own)
      }
      run.fallbackProblem = fallback.problem
    }
    // Codex and API chat keep the instructions a session started with, Codex also its tools; the record remembers which it knows.
    const instructions = sections ? sectionHashes(sections) : undefined
    const kept = apiChat ? { instructions } : persona.provider === 'openai' ? { instructions, tools } : sandbox ? { place: 'sandbox' as const } : undefined
    await this.finish(run, result, roomDir, snapshot, kept)
    // A session that is nearly full ends here, and one of Claude Code after a web search: the AI keeps notes, and its next turn starts a new session.
    const end: SessionEnd | null = run.searched && endsAfterSearch(persona) ? 'search' : fullShare(result.tokens)
    if (end !== null && result.sessionId && !result.error && !run.stopped && !this.closed) {
      await this.endSession(run, end, result.sessionId, roomDir, blackBox ? null : turn)
    }
  }

  /**
   * Whether a turn of a Claude persona runs in the Claude sandbox: one that may
   * run commands, with the sandbox switch on and without “Work freely”. Until
   * the sandbox is set up on this computer it runs in Windows, where every
   * command comes as a card, and the room learns it once. Null for a turn in Windows.
   */
  private async sandboxFor(run: Run, persona: Persona, blackBox: boolean): Promise<SandboxCheck | null> {
    const host = this.deps.claudeSandbox
    const off = !persona.sandbox || persona.workFreely || persona.rights !== 'commands'
    if (!host || persona.provider !== 'anthropic' || persona.mode === 'api-chat' || blackBox || off) {
      return null
    }
    let check: SandboxCheck
    try {
      check = await host.check()
    } catch (err) {
      check = { state: 'broken', problem: errorText(err) }
    }
    if (check.state !== 'missing') return check
    if (!this.sandboxNoted.has(persona.id)) {
      this.sandboxNoted.add(persona.id)
      await this.note(
        run,
        `The Claude sandbox is not set up on this computer yet, so ${persona.name} runs commands in Windows, each with your approval. Set it up under Settings, at “Claude sandbox on this computer”.`
      )
    }
    return null
  }

  /** Clears what a turn showed before it starts again, e.g. in a new session or on the fallback. */
  private restart(run: Run): void {
    run.blocks = []
    run.current = ''
    run.live.text = ''
    run.live.tokens = null
    run.sent = null
    run.searched = false
  }

  // ------------------------------------------------------------ routes

  /** The persona's own route: its plan, or your API key when it signs in with one. */
  private async ownRoute(persona: Persona): Promise<Route> {
    const access = personaAccess(persona)
    if (!isApiAccess(access)) return { persona, access, apiKey: null, fallback: false }
    const apiKey = await this.apiKey(persona.provider)
    if (!apiKey) {
      const or = persona.mode === 'api-chat' ? 'API chat always runs on your key' : `or let ${persona.name} sign in with the subscription`
      throw new Error(`No ${ACCESS_LABELS[access]} is saved. Save one under Settings, ${or}.`)
    }
    return { persona, access, apiKey, fallback: false }
  }

  /**
   * The fallback of a persona whose plan reached its limit: your API key of
   * the same provider, or the other provider with the fallback model. Null
   * with the reason when it has none or cannot use it.
   */
  private async fallbackRoute(persona: Persona): Promise<{ route: Route | null; problem: string | null }> {
    if (persona.fallback === 'api-key') {
      const access = accessOf(persona.provider, true)
      const apiKey = await this.apiKey(persona.provider)
      if (!apiKey) return { route: null, problem: `Its fallback is the ${ACCESS_LABELS[access]}, but none is saved under Settings.` }
      return { route: { persona: { ...persona, auth: 'api-key' }, access, apiKey, fallback: true }, problem: null }
    }
    if (persona.fallback === 'other-provider') {
      const provider = otherProvider(persona.provider)
      const model = persona.fallbackModel || DEFAULT_MODEL[provider]
      const effort = effortsFor(provider, model).includes(persona.effort) ? persona.effort : defaultEffortFor(provider, model)
      const routed: Persona = { ...persona, provider, model, effort, auth: 'subscription' }
      return { route: { persona: routed, access: accessOf(provider, false), apiKey: null, fallback: true }, problem: null }
    }
    return { route: null, problem: null }
  }

  private async apiKey(provider: Provider): Promise<string | null> {
    try {
      return (await this.deps.apiKey?.(provider)) ?? null
    } catch (err) {
      console.warn('Could not read the API key:', err)
      return null
    }
  }

  /** Whether the limit of a plan counts as reached; after its reset the subscription is tried again. */
  private limitReached(provider: Provider): boolean {
    const reached = this.limitUntil.get(provider)
    if (reached === undefined) return false
    if (Date.now() < reached.until) return true
    this.limitUntil.delete(provider)
    return false
  }

  /** The limit of a plan is reached: until it resets, or for a quarter of an hour when the reset is not known. */
  private markLimitReached(provider: Provider, run: Run): void {
    const reset = this.limitReset(provider, run)
    const known = reset !== null && reset > Date.now()
    this.limitUntil.set(provider, { until: known ? reset : Date.now() + UNKNOWN_RESET_MS, known })
  }

  /** When the reached limit of a plan resets, in milliseconds; null when not known. */
  private limitReset(provider: Provider, run: Run): number | null {
    if (provider === 'anthropic') {
      const reached = [...run.limits.values()].find((l) => l.status === 'rejected')
      if (reached?.resetsAt) return reached.resetsAt < 1e12 ? reached.resetsAt * 1000 : reached.resetsAt
    }
    const known = reachedLimit(this.planLimits.get(provider)?.value ?? null)
    const time = known?.resetsAt ? Date.parse(known.resetsAt) : NaN
    return Number.isFinite(time) ? time : null
  }

  /** Tells the room once per reached limit that a persona goes on with its fallback, and until when. */
  private async noteFallback(run: Run, persona: Persona, route: Route): Promise<void> {
    const reached = this.limitUntil.get(persona.provider) ?? { until: 0, known: false }
    if (this.fallbackNoted.get(persona.id) === reached.until) return
    this.fallbackNoted.set(persona.id, reached.until)
    const plan = persona.provider === 'openai' ? 'your ChatGPT plan' : 'your Claude plan'
    const resets = reached.known
      ? ` until it resets ${formatReset(reached.until)}`
      : ' for now, and the app tries the plan again in a quarter of an hour'
    const how =
      route.persona.provider === persona.provider
        ? `with the ${ACCESS_LABELS[route.access]}, billed per use,`
        : `with ${route.persona.provider === 'openai' ? 'OpenAI' : 'Anthropic'} (${modelName(route.persona.model)}) in a new session,`
    await this.note(run, `The usage limit of ${plan} is reached. ${persona.name} goes on ${how}${resets}.`)
  }

  /** Sends one message to the AI, in its session or in a new one. */
  private send(run: Run, setup: TurnSetup, text: string, session: SessionRecord | null): Promise<ClaudeTurnResult> {
    const { persona } = run.target!
    const { workFolder, sections, appTools, blackBox } = setup
    run.sandboxed = false
    run.linux = null
    const openai = persona.provider === 'openai'
    const apiChat = persona.mode === 'api-chat'
    // Codex and API chat keep the instructions a session started with; what changed since comes with the message.
    const { topic, room, userName } = run.target!
    const update =
      (openai || apiChat) && session && sections
        ? instructionsUpdate(session.instructions ?? null, sections, run.texts, sceneOf(persona, room, topic, userName))
        : null
    run.sent = {
      prompt: text,
      resumed: session !== null,
      mode: apiChat ? 'system' : blackBox ? (openai ? 'base' : 'replace') : openai ? 'developer' : 'append',
      parts: sections ?? [{ title: 'System prompt', text: blackBoxSystemPrompt(persona, run.texts) }],
      update,
      // API chat has no tools of its own: no files, commands or web.
      tools: apiChat ? [] : openai ? codexToolLabels(codexSetup(persona, blackBox)) : blackBox ? [] : toolsFor(persona.rights),
      appTools: appTools.map((t) => t.name)
    }
    if (apiChat) return this.apiChatTurn(run, { sections, prompt: text, session, update, appTools })
    return openai
      ? this.codexTurn(run, { workFolder, sections, prompt: text, session, update, blackBox, appTools })
      : this.claudeTurn(run, {
          workFolder,
          systemPrompt: sections ? { append: joinSections(sections) } : { replace: blackBoxSystemPrompt(persona, run.texts) },
          prompt: text,
          resume: session?.session ?? null,
          blackBox,
          appTools,
          sandbox: setup.sandbox
        })
  }

  /**
   * A persona left the room, or the topic and with it the room: in its
   * session there it keeps what it still needs in its memory for the topic.
   * The session stays, in case it comes back.
   */
  private async runLeave(run: Run, what: 'room' | 'topic'): Promise<void> {
    const { store } = this.deps
    const roomDir = store.roomFolder(run.topicId, run.roomId)
    const record = await readSession(roomDir, run.personaId)
    // A session that ended after a web search has nothing to go on with.
    if (!record || record.ended || run.stopped) return
    const { topic, room, participants } = await store.roomTarget(run.topicId, run.roomId)
    const listed = (await store.listPersonas()).find((p) => p.id === run.personaId)
    if (!listed || isBlackBox(listed, topic)) return
    const persona = withTurnEffort(listed)
    if ((record.provider ?? 'anthropic') !== persona.provider || (record.mode ?? 'agent') !== persona.mode) return
    // The notes run where the session ran: on the plan or on your API key.
    const access = record.access ?? accessOf(persona.provider, false)
    const apiKey = isApiAccess(access) ? await this.apiKey(persona.provider) : null
    if (isApiAccess(access) && !apiKey) return
    // In the Claude sandbox too, when the session ran there.
    const sandbox = record.place === 'sandbox' ? ((await this.deps.claudeSandbox?.check().catch(() => null)) ?? null) : null
    if (record.place === 'sandbox' && sandbox?.state !== 'ready') return
    run.route = { persona, access, apiKey, fallback: false }
    run.texts = await store.getAppTexts()
    const appTools = appToolsFor({
      store,
      topicId: topic.id,
      roomId: room.id,
      isMainRoom: room.isMain,
      persona,
      label: { model: modelName(persona.model), effort: persona.effort },
      left: true,
      texts: run.texts
    })
    // A session of Codex knows only the tools it started with.
    const codex = persona.provider === 'openai' && persona.mode !== 'api-chat'
    if (codex && (record.tools ?? appToolsFingerprint([])) !== appToolsFingerprint(appTools)) return
    const context = await loadTurnContext(store, topic, room, persona, participants, appTools, run.texts)
    run.target = { topic, room, persona, participants, userName: context.userName }
    run.live.personaName = persona.name
    run.live.personaTitle = persona.title
    run.live.model = modelName(persona.model)
    run.live.provider = persona.provider
    run.live.effort = persona.effort
    run.quiet = true
    this.setActivity(run, 'Keeping notes before it leaves')
    const setup: TurnSetup = { workFolder: await store.aiWorkFolder(topic.id), sections: buildPromptSections(context), appTools, blackBox: false, sandbox }
    const result = await this.send(run, setup, leavePrompt(what, run.texts, sceneOf(persona, room, topic, context.userName)), record)
    await run.logChain
    const tokens = result.tokens ?? undefined
    const usedBy = this.usedBy(run, tokens)
    const seen = run.sent !== null && result.tokens !== null
    const text =
      result.error && !result.stopped
        ? `${persona.name} could not keep notes before leaving: ${result.error.message}`
        : `${persona.name} went through its session here before leaving.`
    const entry = await this.note(run, text, tokens, usedBy, seen ? run.live.id : undefined)
    if (seen) await this.keepContext(run, roomDir, run.live.id, run.live.started, entry?.id ?? null, result)
  }

  /**
   * A session of Codex keeps the tools it started with, so it starts again
   * when the tools of the app changed. Before that, the AI keeps what it still
   * needs in its memory for the topic, in the old session, where remember
   * still works; then the turn goes on in a new session.
   */
  private async notesBeforeNewTools(
    run: Run,
    record: SessionRecord,
    roomDir: string,
    route: Route,
    turn: (text: string, session: SessionRecord | null) => Promise<ClaudeTurnResult>
  ): Promise<void> {
    const { persona, room, topic, userName } = run.target!
    // The notes run where the session ran: on the plan or on your API key.
    if (run.stopped || (record.access ?? accessOf(persona.provider, false)) !== route.access) return
    const reason = run.live.reason
    const started = localIso()
    run.quiet = true
    run.live.reason = 'session-end'
    this.setActivity(run, 'Keeping notes for its next session')
    const result = await turn(toolsEndPrompt(run.texts, sceneOf(persona, room, topic, userName)), record)
    await run.logChain
    const tokens = result.tokens ?? undefined
    const usedBy = this.usedBy(run, tokens)
    const id = run.sent && result.tokens ? randomUUID() : null
    const text = `The tools of the app changed, so ${persona.name} starts a new session in this room.`
    const entry = await this.note(run, text, tokens, usedBy, id ?? undefined)
    if (id) await this.keepContext(run, roomDir, id, started, entry?.id ?? null, result)
    // The old session is over, also when the turn in the new one fails: no second round of notes.
    await saveSession(roomDir, persona.id, null)
    // The turn itself goes on in the new session.
    run.quiet = false
    run.live.reason = reason
    this.restart(run)
    this.setActivity(run, 'Starting…')
  }

  /** The archivist's recap for a new session, when the room has posts before the ones it gets in full. */
  private async recap(run: Run, selection: PostSelection): Promise<string | null> {
    const first = selection.posts[0]
    if (!first || selection.omitted === 0 || !this.deps.recap || run.stopped) return null
    this.setActivity(run, 'Waiting for the recap of the archivist')
    try {
      return await this.deps.recap(run.topicId, run.roomId, first.id)
    } catch (err) {
      console.warn('No recap for the new session:', err)
      return null
    } finally {
      this.setActivity(run, 'Starting…')
    }
  }

  /**
   * Ends a session after a turn: one whose context is nearly full, or one of
   * Claude Code after a web search, so that what it found is not sent again
   * with every request. The AI keeps what it still needs in its memory for
   * the topic, in the same session; then the session ends, and the archivist
   * brings the recap of the room up to date for the next one. The course of
   * the room goes on meanwhile: a new turn of this AI waits for the notes.
   * After a web search the record stays, ended, with what the AI has read.
   */
  private async endSession(
    run: Run,
    end: SessionEnd,
    sessionId: string,
    roomDir: string,
    turn: ((text: string, session: SessionRecord | null) => Promise<ClaudeTurnResult>) | null
  ): Promise<void> {
    const { persona } = run.target!
    const record = await readSession(roomDir, persona.id)
    // Only the session of this turn: none is kept when the persona left the room meanwhile.
    if (!record || record.session !== sessionId) return
    this.report(run)
    const percent = end === 'search' ? 0 : Math.floor(end * 100)
    let tokens: TokenCounts | undefined
    let usedBy: UsedBy | undefined
    let notes: { id: string; started: string; result: ClaudeTurnResult } | null = null
    if (turn && !run.stopped) {
      const started = localIso()
      run.quiet = true
      run.blocks = []
      run.current = ''
      run.live.text = ''
      run.live.tokens = null
      run.live.reason = 'session-end'
      this.setActivity(run, 'Keeping notes for its next session')
      const { room, topic, userName } = run.target!
      const scene = sceneOf(persona, room, topic, userName)
      const result = await turn(end === 'search' ? searchEndPrompt(run.texts, scene) : sessionEndPrompt(percent, run.texts, scene), record)
      await run.logChain
      tokens = result.tokens ?? undefined
      usedBy = this.usedBy(run, tokens)
      if (run.sent && result.tokens) notes = { id: randomUUID(), started, result }
    }
    // After a web search the record stays, ended: a turn for posts the AI has read already still does not run.
    if (end !== 'search') await saveSession(roomDir, persona.id, null)
    const text =
      end === 'search'
        ? `The session of ${persona.name} in this room ends because it used the web. Its next turn starts a new session.`
        : `The session of ${persona.name} in this room was ${percent} % full. Its next turn starts a new session.`
    const entry = await this.note(run, text, tokens, usedBy, notes?.id)
    if (notes) await this.keepContext(run, roomDir, notes.id, notes.started, entry?.id ?? null, notes.result)
    if (!turn) return
    // The recap for the next session is ready by then, if the archivist is quick.
    const latest = selectPosts(await this.deps.store.readLog(run.topicId, run.roomId, LOG_WINDOW), persona.id, null)
    const first = latest.posts[0]
    if (first && latest.omitted > 0 && this.deps.recap) {
      void this.deps.recap(run.topicId, run.roomId, first.id).catch((err) => console.warn('The recap failed:', err))
    }
  }

  private async claudeTurn(
    run: Run,
    params: {
      workFolder: string
      systemPrompt: { append: string } | { replace: string }
      prompt: string
      resume: string | null
      blackBox: boolean
      appTools: AppTool[]
      sandbox: SandboxCheck | null
    }
  ): Promise<ClaudeTurnResult> {
    const { persona, topic } = run.target!
    // Stopped before Claude Code started: nothing to start, and nothing counts as read.
    if (run.stopped) {
      return { sessionId: params.resume, text: '', error: null, usage: null, tokens: null, apiKeySource: null, stopped: true }
    }
    // In the sandbox, or with the problem instead of a turn without protection.
    let sandbox: ClaudeSandbox | null = null
    if (params.sandbox) {
      run.sandboxed = true
      const made =
        params.sandbox.state === 'ready'
          ? await this.sandboxTurn(params.sandbox.launch, persona, topic, params.workFolder)
          : { problem: params.sandbox.state === 'broken' ? params.sandbox.problem : 'It is not set up.' }
      if ('problem' in made) {
        const error = { kind: 'sandbox' as const, message: made.problem }
        return { sessionId: params.resume, text: '', error, usage: null, tokens: null, apiKeySource: null, stopped: false }
      }
      sandbox = made
      run.linux = made.place
    }
    const queryFn = await this.deps.loadQuery()
    const turn = new ClaudeTurn(
      queryFn,
      {
        cwd: params.workFolder,
        model: persona.model,
        effort: persona.effort,
        // A black box gets no tools: it reads nothing, runs nothing and finds out nothing about its place.
        tools: params.blackBox ? [] : toolsFor(persona.rights),
        appTools: params.appTools,
        allowedRules: params.blackBox ? [] : [...persona.allowedCommands, ...topic.alwaysAllowed],
        systemPrompt: params.systemPrompt,
        prompt: params.prompt,
        resume: params.resume,
        // On your API key, Claude Code bills the key instead of the subscription. The cache lasts an hour either way,
        // and the session is condensed at about 400,000 tokens.
        env: withCompactWindow(withHourCache(run.route?.apiKey ? withApiKey(this.deps.env(), run.route.apiKey) : this.deps.env())),
        locked: (tool, input, extra) => lockedReason(params.workFolder, tool, input, this.locksFor(persona), extra),
        sandbox
      },
      this.handlers(run)
    )
    run.turn = turn
    if (run.stopped) void turn.stop()
    try {
      const result = await turn.run()
      // The sandbox did not start: the next turn looks into WSL again rather than trusting the last look.
      if (sandbox && result.error?.kind === 'sandbox') this.deps.claudeSandbox?.failed?.()
      return result
    } finally {
      run.turn = null
    }
  }

  /** What Claude Code needs for a turn in the sandbox; the problem when the sandbox cannot reach the work folder. */
  private async sandboxTurn(launch: SandboxLaunch, persona: Persona, topic: Topic, workFolder: string): Promise<ClaudeSandbox | { problem: string }> {
    const work = launch.map.toLinux(workFolder)
    if (!work) {
      return { problem: `It cannot reach the work folder ${workFolder}: Linux sees only the drives of this computer, not folders on the network.` }
    }
    const privateFolder = persona.privateAccess ? launch.map.toLinux(this.deps.store.privateFolder()) : null
    const locked = (await this.sandboxLocked(persona)).map((folder) => launch.map.toLinux(folder)).filter((folder) => folder !== null)
    const { sandbox, settings } = sandboxOptions({ work, privateFolder, locked, allowRules: [...persona.allowedCommands, ...topic.alwaysAllowed] })
    return {
      spawn: (options) => launch.spawn(options),
      claudePath: launch.claudePath,
      sandbox,
      settings,
      place: { map: launch.map, cwd: work, home: launch.home },
      realPaths: (paths) => launch.realPaths(paths)
    }
  }

  /**
   * The folders no AI may reach, for the rules of a turn in the sandbox. For a
   * persona that may reach your private folder, the data folder is locked part
   * by part, so that the private folder in it stays open.
   */
  private async sandboxLocked(persona: Persona): Promise<string[]> {
    const { store } = this.deps
    const folders = [...store.protectedFolders(), ...(await store.chatCopies())].map((f) => f.folder)
    if (!persona.privateAccess) return folders
    const data = store.layout.data
    const privateDir = store.privateFolder()
    const parts = await readdir(data).catch(() => [] as string[])
    return [
      ...folders.filter((folder) => folder !== data),
      ...parts.map((name) => path.join(data, name)).filter((part) => !isInside(part, privateDir) && !isInside(privateDir, part))
    ]
  }

  private async codexTurn(
    run: Run,
    params: {
      workFolder: string
      sections: PromptSection[] | null
      prompt: string
      session: SessionRecord | null
      /** The changed parts of the instructions, for a session that goes on. */
      update: string | null
      blackBox: boolean
      appTools: AppTool[]
    }
  ): Promise<ClaudeTurnResult> {
    const { persona, topic } = run.target!
    const resume = params.session?.session ?? null
    if (run.stopped) {
      return { sessionId: resume, text: '', error: null, usage: null, tokens: null, apiKeySource: null, stopped: true }
    }
    const codex = this.deps.codex
    if (!codex?.spawn) {
      const error = { kind: 'other' as const, message: 'Codex is missing. Run the installer again (from source: “npm install” in the app folder) and start the app again.' }
      return { sessionId: resume, text: '', error, usage: null, tokens: null, apiKeySource: null, stopped: false }
    }
    const { sections } = params
    const setup = codexSetup(persona, params.blackBox)
    const apiKey = run.route?.apiKey ?? null
    const turn = new CodexTurn(
      codex.spawn,
      {
        cwd: params.workFolder,
        model: persona.model,
        effort: persona.effort,
        setup,
        // A black box gets only its name instead of Codex's own instructions.
        instructions: sections ? { developer: joinSections(sections) } : { base: blackBoxSystemPrompt(persona, run.texts) },
        update: params.update,
        prompt: params.prompt,
        resume,
        // Only a persona that may run commands gets commands without a card.
        allowedRules: params.blackBox || persona.rights !== 'commands' ? [] : [...persona.allowedCommands, ...topic.alwaysAllowed],
        locked: setup.sandboxed ? await this.codexLocked(persona) : [],
        mxc: setup.sandboxed && codex.platform === 'win32' ? ((await codex.mxc?.()) ?? false) : false,
        appTools: params.appTools,
        env: apiKey ? withCodexApiKey(codex.env(), apiKey) : codex.env(),
        apiKey: apiKey !== null,
        version: codex.version,
        platform: codex.platform
      },
      this.codexHandlers(run),
      codex.extraArgs
    )
    // Codex uses your ChatGPT plan, or your API key.
    run.subscription = apiKey === null
    run.turn = turn
    if (run.stopped) void turn.stop()
    try {
      return await turn.run()
    } finally {
      run.turn = null
    }
  }

  /** A turn in the work mode API chat: the app talks to the model directly, with your API key. */
  private async apiChatTurn(
    run: Run,
    params: { sections: PromptSection[] | null; prompt: string; session: SessionRecord | null; update: string | null; appTools: AppTool[] }
  ): Promise<ClaudeTurnResult> {
    const { persona } = run.target!
    const resume = params.session?.session ?? null
    const none: ClaudeTurnResult = { sessionId: resume, text: '', error: null, usage: null, tokens: null, apiKeySource: null, stopped: false }
    if (run.stopped) return { ...none, stopped: true }
    const apiKey = run.route?.apiKey ?? null
    const chat = this.deps.chat
    if (!apiKey || !chat) return { ...none, error: { kind: 'other', message: 'API chat is not available.' } }
    // The conversation of the session. A session of another model starts again: the thinking in it belongs to its model.
    const transcript = resume ? await readTranscript(this.deps.store.roomFolder(run.topicId, run.roomId), persona.id) : null
    const usable = transcript !== null && transcript.session === resume && transcript.provider === persona.provider && transcript.model === persona.model
    if (resume && !usable) return { ...none, error: { kind: 'session', message: 'The conversation of the session is gone or belongs to another model.' } }
    const turn = new ApiChatTurn(
      chat(persona.provider, apiKey),
      {
        provider: persona.provider,
        model: persona.model,
        effort: persona.effort,
        transcript,
        session: randomUUID(),
        // A black box gets only its name.
        system: params.sections ? joinSections(params.sections) : blackBoxSystemPrompt(persona, run.texts),
        prompt: params.prompt,
        update: params.update,
        tools: params.appTools,
        window: sessionWindow(persona.provider, persona.model)
      },
      this.handlers(run)
    )
    // API chat uses no plan: it is billed per use.
    run.subscription = false
    run.turn = turn
    if (run.stopped) void turn.stop()
    try {
      return await turn.run()
    } finally {
      run.turn = null
    }
  }

  private codexHandlers(run: Run): CodexTurnHandlers {
    const shared = this.handlers(run)
    return {
      onStart: () => {
        const limits = run.subscription ? this.planLimits.get('openai')?.value : null
        if (limits) {
          run.live.limits = limits
          this.emitTurn(run, true)
        }
      },
      onTextDelta: shared.onTextDelta,
      onText: shared.onText,
      onToolUse: shared.onToolUse,
      onToolResult: shared.onToolResult,
      onTokens: shared.onTokens,
      // A turn on your API key uses no plan.
      onLimits: (limits) => {
        if (run.subscription) this.updateLimits(run, limits)
      },
      limitsStale: () => this.limitsStale('openai'),
      onActivity: shared.onActivity,
      askPermission: shared.askPermission
    }
  }

  private limitsStale(provider: Provider): boolean {
    const known = this.planLimits.get(provider)
    return !known || Date.now() - known.at > LIMITS_MAX_AGE_MS
  }

  private handlers(run: Run): ClaudeTurnHandlers {
    const workFolder = run.target!.topic.workFolder
    return {
      onInit: ({ apiKeySource }) => {
        run.subscription = usesSubscription(apiKeySource)
        const limits = this.planLimits.get('anthropic')?.value
        if (run.subscription && limits) {
          run.live.limits = limits
          this.emitTurn(run, true)
        }
      },
      onTextDelta: (text) => {
        run.current += text
        this.updateText(run)
      },
      onText: (text) => {
        run.blocks.push(text.trim())
        run.current = ''
        this.updateText(run)
      },
      onToolUse: (id, name, input) => {
        run.calls.set(id, { name, input })
        this.setActivity(run, activityFor(name, input, workFolder))
      },
      onToolResult: (id, output, isError) => {
        const call = run.calls.get(id)
        run.calls.delete(id)
        if (call && !run.denied.has(id)) {
          const text = toolEntryText(call.name, call.input, output, isError, workFolder)
          if (text) this.log(run, { kind: 'tool', author: run.personaId, authorName: run.live.personaName, ...authorLabel(run.target!.persona), text })
          if (!isError && WEB_TOOLS.has(call.name)) run.searched = true
        }
        if (run.approvals.size === 0) this.setActivity(run, 'Thinking…')
      },
      onRateLimit: (info) => {
        run.limits.set(info.rateLimitType ?? 'limit', info)
      },
      onTokens: (tokens) => {
        run.live.tokens = tokens
        this.emitTurn(run)
      },
      onLimits: (limits) => this.updateLimits(run, limits),
      limitsStale: () => this.limitsStale('anthropic'),
      onActivity: (text) => {
        if (run.approvals.size === 0 || run.stopped) this.setActivity(run, text)
      },
      onCompacted: (before, after) => {
        this.log(run, { kind: 'system', author: APP_AUTHOR, authorName: APP_NAME, text: compactedText(run.live.personaName, before, after) })
      },
      askPermission: (ask) => this.permission(run, ask)
    }
  }

  // ------------------------------------------------------------ approvals

  /** What Codex's sandbox keeps from the commands of a persona: the folders no AI may reach and the copies of the chat, by their paths. */
  private async codexLocked(persona: Persona): Promise<string[]> {
    const { store, codex } = this.deps
    return codexDenied({
      locked: [...store.protectedFolders(), ...(await store.chatCopies())].map((f) => f.folder),
      program: codex?.program ?? [],
      codexHome: codex?.home ?? null,
      open: persona.privateAccess ? store.privateFolder() : null,
      inUse: codex?.inUse ?? []
    })
  }

  /** The folders no AI may reach, for one persona: the private folder is open to a persona that may read it. */
  private locksFor(persona: Persona): Locks {
    const { store } = this.deps
    return {
      of: (target) => store.protectedFolderOf(target, persona),
      within: (target) => store.protectedFolderWithin(target),
      copyWithin: (target) => store.chatCopyWithin(target)
    }
  }

  /** Decides whether a tool call needs a card. Inside the work folder files need none. */
  private async permission(run: Run, ask: PermissionAsk): Promise<PermissionResult> {
    const { persona, topic } = run.target!
    const work = topic.workFolder
    const allow: PermissionResult = { behavior: 'allow', updatedInput: ask.input }
    const { toolName, input } = ask
    // The tools of the app check for themselves what a persona may do.
    if (isAppTool(toolName)) return Promise.resolve(allow)

    // Codex asks with the tools it has; the rights of the persona decide what it may ask for at all.
    const refuse = (message: string): Promise<PermissionResult> => {
      run.denied.add(ask.toolUseId)
      return Promise.resolve({ behavior: 'deny', message })
    }
    if (FILE_WRITE_TOOLS.has(toolName) && (persona.rights === 'talk' || persona.rights === 'read')) {
      return refuse(`${persona.name} may not change files.`)
    }
    if (isCommandTool(toolName) && persona.rights !== 'commands') return refuse(`${persona.name} may not run commands.`)
    if (FILE_READ_TOOLS.has(toolName) || FILE_WRITE_TOOLS.has(toolName)) {
      // No card for the folders no AI may reach, also where a link in Linux leads.
      if (ask.lockedReason) return refuse(ask.lockedReason)
      const extra = [ask.blockedPath, ...(ask.extraPaths ?? [])]
      const locked = await lockedReason(work, toolName, input, this.locksFor(persona), extra)
      if (locked) return refuse(locked)
      // Also a link in the work folder that leads outside counts as outside, and a place only in Linux.
      const inside = !ask.outside && !(await leavesWorkFolder(work, toolName, input, extra))
      if (inside && toolName !== 'Delete') return allow
      return this.ask(run, ask, inside ? 'Deleting a file needs your approval.' : 'This is outside the work folder of the topic.', null, true)
    }
    // A command in the sandbox wants to reach a site you did not allow for the topic.
    if (toolName === 'SandboxNetworkAccess') {
      const host = typeof input.host === 'string' ? input.host.trim() : ''
      const rule = host ? formatRule('WebFetch', `domain:${host}`) : ''
      return this.ask(
        run,
        ask,
        'Commands in the sandbox reach only the sites you allowed for this topic.',
        rule && isTopicRule(rule) && !ask.suppressAlways
          ? { scope: 'topic', rules: [rule], covers: `the site ${host}, for commands in the sandbox and for web pages` }
          : null,
        true
      )
    }
    if (toolName === 'WebFetch' || toolName === 'WebSearch') {
      // With the sandbox the persona looks things up freely, and when it works freely.
      if (!persona.webBlockedWithoutSandbox || run.sandboxed || (await this.switches(run)).workFreely) return allow
      return this.ask(
        run,
        ask,
        'Without a sandbox, web access needs your approval (switch “No open web without sandbox”).',
        ask.suppressAlways ? null : { scope: 'topic', rules: webRules(toolName, input) }
      )
    }
    if (isCommandTool(toolName) && run.sandboxed) {
      // In the sandbox Claude Code asks only before a command that deletes, or for a reason of its own.
      const command = typeof input.command === 'string' ? input.command : ''
      if (isDeleteCommand(command)) return this.ask(run, ask, 'Deleting files needs your approval, also in the sandbox.', null, true)
      return this.ask(
        run,
        ask,
        ask.decisionReason ? `Claude Code asks for your approval: ${ask.decisionReason}` : 'Claude Code asks for your approval.',
        ask.suppressAlways ? null : { scope: 'persona', rules: commandRules(toolName, input, ask.suggestions) }
      )
    }
    if (isCommandTool(toolName)) {
      const command = typeof input.command === 'string' ? input.command : ''
      return this.ask(
        run,
        ask,
        commandReason(persona, ask.decisionReason),
        ask.suppressAlways ? null : { scope: 'persona', rules: commandRules(toolName, input, ask.suggestions) },
        isDeleteCommand(command)
      )
    }
    // A tool the app does not know: allowed only on the card.
    return this.ask(run, ask, ask.decisionReason || 'Claude Code asks for your approval.', null, true)
  }

  /**
   * Something that needs a card. With “Supervisor approves” the supervisor
   * decides first and sends on to you only what it sees a problem in; with
   * “Work freely” alone the AI goes on without a card. Both switches count as
   * they are now, so that you can turn them off while the AI works.
   */
  private async ask(
    run: Run,
    ask: PermissionAsk,
    reason: string,
    always: { scope: 'persona' | 'topic'; rules: string[]; covers?: string } | null,
    /** Deleting, outside the work folder, the network of the sandbox: the notification may only deny it. */
    risky = false
  ): Promise<PermissionResult> {
    const stopped: PermissionResult = { behavior: 'deny', message: 'The user stopped this turn.', interrupt: true }
    if (run.stopped) return stopped
    const { workFreely, supervised } = await this.switches(run)
    if (run.stopped) return stopped
    let supervisor: SupervisorNote | undefined
    if (supervised) {
      const verdict = await this.supervise(run, ask, reason)
      if (run.stopped || ask.signal.aborted) {
        run.denied.add(ask.toolUseId)
        return run.stopped ? stopped : { behavior: 'deny', message: 'The question was withdrawn.' }
      }
      if (verdict.allow) return { behavior: 'allow', updatedInput: ask.input }
      supervisor = { sentence: verdict.sentence, why: verdict.why, problem: verdict.problem }
    } else if (workFreely) {
      return { behavior: 'allow', updatedInput: ask.input }
    }
    return this.card(run, ask, reason, always, risky, supervisor)
  }

  /** “Work freely” and “Supervisor approves” as the profile says now; neither for a black box. */
  private async switches(run: Run): Promise<Pick<Persona, 'workFreely' | 'supervised'>> {
    const { persona, topic } = run.target!
    if (isBlackBox(persona, topic)) return { workFreely: false, supervised: false }
    try {
      const now = await this.deps.store.getPersona(persona.id)
      return { workFreely: now.workFreely, supervised: now.supervised }
    } catch {
      // Deleted meanwhile: as at the start of the turn.
      return { workFreely: persona.workFreely, supervised: persona.supervised }
    }
  }

  /** The supervisor's decision on a card, while the turn shows that it checks. */
  private async supervise(run: Run, ask: PermissionAsk, reason: string): Promise<SupervisorVerdict> {
    const supervise = this.deps.supervise
    if (!supervise) return { allow: false, sentence: '', why: '', problem: 'The supervisor is not available.' }
    const { persona, topic, room } = run.target!
    const { action, detail } = summarizeTool(ask.toolName, ask.input, topic.workFolder)
    const controller = new AbortController()
    const withdraw = () => controller.abort()
    ask.signal.addEventListener('abort', withdraw, { once: true })
    run.checks.add(controller)
    const before = run.live.activity
    run.live.activity = 'The supervisor checks…'
    this.emitTurn(run, true)
    try {
      const posts = await this.deps.store.readLog(run.topicId, run.roomId, 200).catch(() => [] as LogEntry[])
      const userPost = posts.findLast((e) => e.kind === 'message' && e.author === USER_AUTHOR)?.text ?? ''
      const command = typeof ask.input.command === 'string' ? ask.input.command : ''
      const scripts = isCommandTool(ask.toolName) && command ? await readScripts(ask.toolName, command, this.scriptPlace(run)) : NO_SCRIPTS
      const check: SupervisorCheck = {
        persona,
        topicTitle: topic.title,
        roomName: room.name,
        workFolder: topic.workFolder,
        sandboxed: run.sandboxed || (persona.provider === 'openai' && persona.mode !== 'api-chat' && codexSetup(persona, false).sandboxed),
        tool: ask.toolName,
        action,
        detail,
        scripts,
        reason,
        userPost,
        aiText: [...run.blocks, run.current].join('\n\n').trim()
      }
      return await supervise(check, controller.signal)
    } catch (err) {
      return { allow: false, sentence: '', why: '', problem: errorText(err) }
    } finally {
      ask.signal.removeEventListener('abort', withdraw)
      run.checks.delete(controller)
      if (!run.stopped && run.live.activity === 'The supervisor checks…') {
        run.live.activity = before
        this.emitTurn(run, true)
      }
    }
  }

  /** Where the commands of a turn run, for the scripts that the supervisor reads. */
  private scriptPlace(run: Run): ScriptPlace {
    const { persona, topic } = run.target!
    const linux = run.linux
    return {
      workFolder: topic.workFolder,
      tempFolder: os.tmpdir(),
      home: os.homedir(),
      platform: process.platform,
      ...(linux ? { linux: { cwd: linux.cwd, home: linux.home, toHost: (p: string) => linux.map.toHost(p) } } : {}),
      locked: async (file) => (await this.deps.store.protectedFolderOf(file, persona)) !== null
    }
  }

  /** The card for you. */
  private card(
    run: Run,
    ask: PermissionAsk,
    reason: string,
    always: { scope: 'persona' | 'topic'; rules: string[]; covers?: string } | null,
    risky: boolean,
    supervisor: SupervisorNote | undefined
  ): Promise<PermissionResult> {
    const { persona, topic, room } = run.target!
    const { action, detail } = summarizeTool(ask.toolName, ask.input, topic.workFolder)
    const rules = always?.rules ?? []
    const request: ApprovalRequest = {
      id: randomUUID(),
      personaId: persona.id,
      tool: ask.toolName,
      action,
      detail,
      reason,
      always:
        always && rules.length
          ? {
              scope: always.scope,
              label: always.scope === 'persona' ? `Always allow for ${persona.name}` : 'Always allow in this topic',
              covers: always.covers ?? rules.map(describeRule).join(', ')
            }
          : null,
      ...(supervisor ? { supervisor } : {})
    }
    return new Promise<PermissionResult>((resolve) => {
      let settled = false
      const onAbort = () => settle({ behavior: 'deny', message: 'The question was withdrawn.' }, 'withdrawn')
      const settle = (result: PermissionResult, outcome: ApprovalOutcome, via: ApprovalVia = 'app') => {
        if (settled) return
        settled = true
        ask.signal.removeEventListener('abort', onAbort)
        run.approvals.delete(request.id)
        run.live.approvals = run.live.approvals.filter((a) => a.id !== request.id)
        if (result.behavior === 'deny') run.denied.add(ask.toolUseId)
        if (run.approvals.size === 0 && !run.stopped) {
          run.live.activity = result.behavior === 'allow' ? activityFor(ask.toolName, ask.input, topic.workFolder) : 'Thinking…'
        }
        this.emitTurn(run, true)
        this.emitStatus()
        this.logApproval(run, request, outcome, rules, via)
        this.deps.onApprovalClosed?.(request.id)
        resolve(result)
      }
      ask.signal.addEventListener('abort', onAbort, { once: true })
      run.approvals.set(request.id, { request, input: ask.input, rules, allowFromNotification: !risky, settle })
      run.live.approvals = [...run.live.approvals, request]
      run.live.activity = 'Waiting for your approval'
      this.emitTurn(run, true)
      this.emitStatus()
      this.deps.onApproval?.({
        topicId: topic.id,
        roomId: room.id,
        roomName: room.name,
        personaName: persona.name,
        action,
        detail,
        turnId: run.live.id,
        approvalId: request.id,
        allowFromNotification: !risky,
        ...(supervisor ? { supervisor } : {})
      })
    })
  }

  /** Your answer on an approval card, or with a button of the Windows notification. */
  async decide(turnId: string, approvalId: string, choice: ApprovalChoice, via: ApprovalVia = 'app'): Promise<void> {
    const run = [...this.runs.values()].find((r) => r.live.id === turnId)
    const pending = run?.approvals.get(approvalId)
    if (!run || !run.target || !pending) throw new Error('This question is no longer open.')
    const { request, input, rules } = pending
    if (choice === 'deny') {
      const { persona, room, topic, userName } = run.target
      pending.settle({ behavior: 'deny', message: textOf(run.texts, 'denied', sceneOf(persona, room, topic, userName)) }, 'denied', via)
      return
    }
    if (via === 'notification' && (choice === 'always' || !pending.allowFromNotification)) {
      throw new Error('This question can be allowed only on the card in the app.')
    }
    if (choice === 'always') {
      if (!request.always) throw new Error('This question has no “Always allow”.')
      const { persona, topic } = run.target
      if (request.always.scope === 'persona') {
        run.target.persona = await this.deps.store.addPersonaCommandRules(persona.id, rules)
      } else {
        run.target.topic = await this.deps.store.addTopicRules(topic.id, rules)
      }
      run.turn?.allowRules(rules)
      pending.settle({ behavior: 'allow', updatedInput: input, updatedPermissions: sessionRules(rules) }, 'always')
      return
    }
    pending.settle({ behavior: 'allow', updatedInput: input }, 'allowed', via)
  }

  private logApproval(run: Run, request: ApprovalRequest, outcome: ApprovalOutcome, rules: string[], via: ApprovalVia): void {
    const target = run.target
    if (!target) return
    const by = (target.userName ? ` by ${target.userName}` : '') + (via === 'notification' ? ' from the Windows notification' : '')
    const asked = `${target.persona.name} asked to ${request.action}${request.detail ? `:${showDetail(request.detail)}` : '.'}`
    const supervisor = request.supervisor
    const note = supervisor
      ? supervisor.problem
        ? `\n\nThe supervisor could not decide: ${supervisor.problem}`
        : `\n\nThe supervisor asked you: ${supervisor.sentence}${supervisor.why ? `\n\nWhy: ${supervisor.why}` : ''}`
      : ''
    let result: string
    switch (outcome) {
      case 'allowed':
        result = `Allowed${by}.`
        break
      case 'denied':
        result = `Denied${by}.`
        break
      case 'always': {
        const scope = request.always?.scope === 'persona' ? `for ${target.persona.name}` : 'in this topic'
        result = `Always allowed${by} ${scope}: ${rules.map(describeRule).join(', ')}.`
        break
      }
      case 'withdrawn':
        result = 'The question was withdrawn because the turn ended.'
        break
    }
    this.log(run, { kind: 'approval', author: run.personaId, authorName: target.persona.name, ...authorLabel(target.persona), text: `${asked}${note}\n\n${result}` })
  }

  // ------------------------------------------------------------ stopping

  /** The stop button: every AI stops, queued turns are dropped. Returns how many were stopped. */
  stopAll(): number {
    this.flows.stopAll()
    // Posts of AIs that waited for another room do not go there any more.
    this.heldPosts.clear()
    let count = 0
    for (const run of this.runs.values()) {
      if (this.stopRun(run)) count++
    }
    this.emitStatus()
    return count
  }

  /**
   * Personas left rooms of the topic, or the topic itself: each keeps notes in
   * its session there, once a turn it still has is over.
   */
  async leave(topicId: string, left: { roomId: string; personaId: string; what: 'room' | 'topic' }[]): Promise<void> {
    const { store } = this.deps
    for (const { roomId, personaId, what } of left) {
      if (this.closed) return
      try {
        // Only a session that goes on has something to keep; a black box keeps nothing.
        const record = await readSession(store.roomFolder(topicId, roomId), personaId)
        if (!record || record.ended) continue
        const { topic } = await store.roomTarget(topicId, roomId)
        const persona = (await store.listPersonas()).find((p) => p.id === personaId)
        if (!persona || isBlackBox(persona, topic)) continue
        this.personas.set(persona.id, persona)
      } catch (err) {
        console.warn('Could not prepare the notes of a persona that left:', err)
        continue
      }
      const run = this.runs.get(runKey(topicId, roomId, personaId))
      if (run) run.leaveAfter = what
      else this.startLeave(topicId, roomId, personaId, what)
    }
  }

  private startLeave(topicId: string, roomId: string, personaId: string, what: 'room' | 'topic'): void {
    this.start(topicId, roomId, personaId, { reason: 'session-end', round: 0, calledBy: '' }, what)
  }

  /** Stops the turns of personas that are no longer participants of the topic, or of one room of it. */
  stopOutside(topicId: string, participants: string[], roomId?: string): void {
    let stopped = false
    for (const run of this.runs.values()) {
      if (run.topicId !== topicId || (roomId !== undefined && run.roomId !== roomId)) continue
      if (!participants.includes(run.personaId) && this.stopRun(run)) stopped = true
    }
    if (stopped) this.emitStatus()
  }

  private stopRun(run: Run): boolean {
    if (run.stopped) return false
    run.stopped = true
    run.queued = false
    run.live.queued = false
    run.live.stopping = true
    run.live.activity = 'Stopping…'
    for (const check of run.checks) check.abort()
    for (const pending of [...run.approvals.values()]) {
      pending.settle({ behavior: 'deny', message: 'The user stopped this turn.', interrupt: true }, 'withdrawn')
    }
    void run.turn?.stop()
    this.emitTurn(run, true)
    return true
  }

  /** Ends everything at once, e.g. when the app quits or the base folder changes. */
  shutdown(): void {
    this.closed = true
    for (const run of this.runs.values()) {
      run.stopped = true
      run.queued = false
      for (const check of run.checks) check.abort()
      for (const pending of [...run.approvals.values()]) {
        pending.settle({ behavior: 'deny', message: 'The app is closing.', interrupt: true }, 'withdrawn')
      }
      run.turn?.close()
    }
  }

  // ------------------------------------------------------------ end of a turn

  private async finish(
    run: Run,
    result: ClaudeTurnResult,
    roomDir: string,
    snapshot: string,
    kept?: { instructions?: Record<string, string>; tools?: string; place?: 'sandbox' }
  ): Promise<void> {
    const { persona, room, topic } = run.target!
    await run.logChain
    const text = stripHeader(result.text.trim(), persona.name, persona.title)
    const passed = isPass(text, run.texts.pass)
    const tokens: TokenCounts | undefined = result.tokens ?? undefined
    const limits = run.subscription && run.live.limits ? run.live.limits : undefined
    // Which access the tokens went to, for the General page, and on an API key what they cost.
    const usedBy = this.usedBy(run, tokens)
    // What the AI saw is kept for turns that reached it.
    const seen = run.sent !== null && (result.tokens !== null || result.text.trim() !== '')
    let post: LogEntry | null = null
    if (text && !passed) {
      run.outcome = 'answer'
      post = await this.deps.store.appendToRoom(topic, room, {
        kind: 'message',
        author: persona.id,
        authorName: persona.name,
        ...authorLabel(persona),
        tokens,
        limits,
        ...usedBy,
        turn: seen ? run.live.id : undefined,
        text
      })
      // The AIs the post calls with @Name take the next turn.
      run.mentions = findMentions(text, run.target!.participants.filter((p) => p.id !== persona.id))
    }

    let outcome: TurnFinished['outcome'] = 'answer'
    let note = ''
    if (result.stopped) {
      outcome = 'stopped'
      note = `${persona.name} was stopped.`
    } else if (result.error) {
      outcome = 'error'
      run.outcome = 'error'
      note = this.errorNote(persona, result.error, run)
    } else if (passed) {
      outcome = 'pass'
      note = `${persona.name} has nothing to add.`
    } else if (!text) {
      outcome = 'pass'
      note = `${persona.name} finished without a post.`
    }
    // Without a post, the note carries the tokens of the turn.
    const posted = Boolean(text) && !passed
    const noted = note ? await this.note(run, note, posted ? undefined : tokens, posted ? undefined : usedBy, !posted && seen ? run.live.id : undefined) : null
    if (seen) await this.keepContext(run, roomDir, run.live.id, run.live.started, post?.id ?? (posted ? null : noted?.id ?? null), result)

    const codexLimits = persona.provider === 'openai' ? limitLines(run.live.limits, (iso) => formatReset(Date.parse(iso))) : []
    const usage = usageText(persona, result, [...run.limits.values()], codexLimits)
    if (usage) await this.deps.store.appendToRoom(topic, room, { kind: 'usage', author: persona.id, authorName: persona.name, ...authorLabel(persona), text: usage })

    // A failed turn keeps the previous session, so its posts come again next time.
    // A persona that left the room meanwhile keeps no session there.
    const keep = result.sessionId && result.usage && (!result.error || result.stopped)
    if (keep && (await this.deps.store.isInRoom(topic.id, room.id, persona.id))) {
      // The conversation of an API chat first: a record never points past it.
      if (result.transcript) await saveTranscript(roomDir, persona.id, result.transcript)
      const record: SessionRecord = {
        session: result.sessionId!,
        lastSeen: snapshot,
        updated: localIso(),
        provider: persona.provider,
        access: usedBy?.access ?? run.route?.access ?? personaAccess(persona)
      }
      if (persona.mode === 'api-chat') record.mode = 'api-chat'
      if (kept?.instructions) record.instructions = kept.instructions
      if (kept?.tools) record.tools = kept.tools
      if (kept?.place) record.place = kept.place
      // After a web search the session of Claude Code ends, so what the AI found is not sent again with every request.
      if (run.searched && endsAfterSearch(persona)) record.ended = true
      await saveSession(roomDir, persona.id, record)
    }
    this.deps.onFinished?.({
      topicId: topic.id,
      roomId: room.id,
      roomName: room.name,
      personaName: persona.name,
      outcome,
      text: outcome === 'answer' ? text : note
    })
  }

  /** Keeps what the AI saw for a turn, for “What did … see?”. */
  private async keepContext(run: Run, roomDir: string, turn: string, time: string, entry: string | null, result: ClaudeTurnResult): Promise<void> {
    const sent = run.sent
    if (!sent) return
    const { persona } = run.target!
    await saveContext(
      roomDir,
      {
        turn,
        entry,
        persona: persona.id,
        personaName: persona.name,
        provider: persona.provider,
        model: persona.model,
        effort: persona.effort,
        time,
        reason: run.live.reason,
        session: result.sessionId ?? null,
        resumed: sent.resumed,
        mode: sent.mode,
        update: sent.update,
        prompt: sent.prompt,
        tools: sent.tools,
        appTools: sent.appTools,
        tokens: result.tokens ?? null
      },
      sent.parts
    ).catch((err) => console.warn('Could not keep what the AI saw:', err))
  }

  /**
   * New usage limits: kept for all personas of the subscription and shown on its running turns.
   * Null when Claude Code reports an API key at the start of the turn: the turn shows no limits.
   * How a turn is billed comes only from that start, not from the limits.
   */
  private updateLimits(run: Run, limits: PlanLimits | null): void {
    if (limits === null) {
      run.live.limits = null
      this.emitTurn(run, true)
      return
    }
    const provider = run.target?.persona.provider ?? 'anthropic'
    const value: PlanLimits = { ...(this.planLimits.get(provider)?.value ?? {}), ...limits }
    this.planLimits.set(provider, { at: Date.now(), value })
    for (const other of this.runs.values()) {
      if ((other === run || other.subscription) && other.target?.persona.provider === provider) {
        other.live.limits = value
        this.emitTurn(other, true)
      }
    }
    this.deps.onEvent({ type: 'limits', limits: this.knownLimits() })
  }

  /**
   * What is left of the usage limits of each subscription, for the head of the
   * chat: as reported since the app started, otherwise the newest in the logs.
   */
  async limits(): Promise<ProviderLimits> {
    this.limitsInLogs ??= this.deps.store.newestLimits().then(
      (found) => (this.limitsFromLogs = found),
      (err) => {
        console.warn('Could not read the usage limits from the logs:', err)
        return {}
      }
    )
    await this.limitsInLogs
    return this.knownLimits()
  }

  private knownLimits(): ProviderLimits {
    const reported: ProviderLimits = {}
    for (const [provider, known] of this.planLimits) if (known.value) reported[provider] = known.value
    return mergeLimits(this.limitsFromLogs, reported)
  }

  private errorNote(persona: Persona, error: NonNullable<ClaudeTurnResult['error']>, run: Run): string {
    // On your API key there is no plan: the key was refused, or it reached a limit of its account.
    const access = run.route?.access ?? personaAccess(persona)
    if (isApiAccess(access)) {
      const key = `the ${ACCESS_LABELS[access]}`
      switch (error.kind) {
        case 'auth':
          return `${persona.name} could not answer because ${key} was refused. Check it under Settings and post again.`
        case 'rate-limit':
          return `${persona.name} could not answer because ${key} reached a rate limit or has no credit left: ${clip(error.message, 300)}`
        case 'sandbox':
          break
        default:
          return `${persona.name} could not answer on ${key}: ${clip(error.message, 600)}`
      }
    }
    // The fallback of the persona could not take over, e.g. without a saved key.
    const fallback = run.fallbackProblem ? ` ${run.fallbackProblem}` : ''
    if (persona.provider === 'openai') {
      switch (error.kind) {
        case 'auth':
          return `${persona.name} could not answer because Codex is not signed in with ChatGPT. Sign in under Settings and post again.`
        case 'rate-limit': {
          const reached = reachedLimit(this.planLimits.get('openai')?.value ?? null)
          const resets = reached?.resetsAt ? ` It resets ${formatReset(Date.parse(reached.resetsAt))}.` : ''
          return `${persona.name} is paused because the usage limit of your ChatGPT plan is reached.${resets}${fallback}`
        }
        case 'sandbox':
          return `${persona.name} could not answer: ${error.message} Set it up under Settings, or switch off the sandbox in the profile of ${persona.name}.`
        default:
          return `${persona.name} could not answer: ${clip(error.message, 600)}`
      }
    }
    switch (error.kind) {
      case 'auth':
        return run.sandboxed
          ? `${persona.name} could not answer because Claude Code in the sandbox is not signed in. Sign in under Settings, at “Claude sandbox on this computer”, and post again.`
          : `${persona.name} could not answer because Claude Code is not signed in. Sign in under Settings and post again.`
      case 'sandbox':
        return `${persona.name} could not answer because the Claude sandbox did not start: ${clip(error.message, 600)} Check “Claude sandbox on this computer” under Settings, or switch off the sandbox in the profile of ${persona.name}.`
      case 'rate-limit': {
        const reached = [...run.limits.values()].find((l) => l.status === 'rejected')
        const resets = reached?.resetsAt ? ` It resets ${formatReset(reached.resetsAt)}.` : ''
        return `${persona.name} is paused because the usage limit of your Claude plan is reached.${resets}${fallback}`
      }
      default:
        return `${persona.name} could not answer: ${clip(error.message, 600)}`
    }
  }

  // ------------------------------------------------------------ course of the room

  private async roomNote(topicId: string, roomId: string, text: string): Promise<void> {
    try {
      const { topic, room } = await this.deps.store.roomTarget(topicId, roomId)
      await this.deps.store.appendToRoom(topic, room, { kind: 'system', author: APP_AUTHOR, authorName: APP_NAME, text })
    } catch (err) {
      console.warn('Could not write a note to the room:', err)
    }
  }

  /** The course of a room changed: the window learns it, and the turns there whether they can be skipped. */
  private flowChanged(state: RoomFlowState): void {
    this.deps.onEvent({ type: 'flow', flow: state })
    for (const run of this.runs.values()) {
      if (run.topicId === state.topicId && run.roomId === state.roomId) this.emitTurn(run, true)
    }
  }

  // ------------------------------------------------------------ state for the window

  liveTurns(): LiveTurn[] {
    return [...this.runs.values()].filter((r) => !r.ended).map((r) => this.copyTurn(r))
  }

  private copyTurn(run: Run): LiveTurn {
    const turn = copyTurn(run.live)
    turn.canSkip = !run.stopped && this.flows.canSkip(run.topicId, run.roomId, run.personaId)
    return turn
  }

  status(): AgentStatus {
    let waiting = 0
    for (const run of this.runs.values()) waiting += run.approvals.size
    return { running: this.runs.size + this.starting, waiting }
  }

  private updateText(run: Run): void {
    if (run.quiet) return
    run.live.text = [...run.blocks, run.current.trim()].filter(Boolean).join('\n\n')
    this.emitTurn(run)
  }

  private setActivity(run: Run, activity: string): void {
    if (run.stopped) return
    run.live.activity = activity
    this.emitTurn(run, true)
  }

  /** Sends the live turn to the window; text deltas are bundled. */
  private emitTurn(run: Run, now = false): void {
    if (run.ended) return
    if (!now) {
      if (run.emitTimer) return
      run.emitTimer = setTimeout(() => {
        run.emitTimer = null
        if (!run.ended) this.deps.onEvent({ type: 'turn', turn: this.copyTurn(run) })
      }, EMIT_INTERVAL_MS)
      return
    }
    if (run.emitTimer) {
      clearTimeout(run.emitTimer)
      run.emitTimer = null
    }
    this.deps.onEvent({ type: 'turn', turn: this.copyTurn(run) })
  }

  private emitStatus(): void {
    this.deps.onStatus(this.status())
  }

  /** Writes an entry of the turn after the ones before it. */
  private log(run: Run, entry: NewEntry): void {
    const target = run.target
    if (!target) return
    run.logChain = run.logChain
      .then(async () => {
        await this.deps.store.appendToRoom(target.topic, target.room, entry)
      })
      .catch((err) => console.warn('Could not write to the log:', err))
  }

  /** The access the tokens of a turn went to, and on an API key what they cost. */
  private usedBy(run: Run, tokens: TokenCounts | undefined): UsedBy | undefined {
    const persona = run.target?.persona
    if (!tokens || !persona) return undefined
    // Claude Code may use a key of its own settings: then the turn is billed per use as well.
    const access = run.subscription === false ? accessOf(persona.provider, true) : (run.route?.access ?? personaAccess(persona))
    const cost = isApiAccess(access) ? costOf(persona.provider, persona.model, tokens) : null
    return cost === null ? { access, persona: persona.id } : { access, persona: persona.id, cost }
  }

  private async note(run: Run, text: string, tokens?: TokenCounts, usedBy?: UsedBy, turn?: string): Promise<LogEntry | null> {
    const target = run.target
    if (!target) return null
    return this.deps.store.appendToRoom(target.topic, target.room, {
      kind: 'system',
      author: APP_AUTHOR,
      authorName: APP_NAME,
      tokens,
      ...usedBy,
      turn,
      text
    })
  }
}

// ------------------------------------------------------------ helpers

/** Whether a session with this fingerprint of the tools of the app had the tool, e.g. "3:look_up,remember" and remember. */
function hasAppTool(fingerprint: string | undefined, name: string): boolean {
  return (fingerprint?.split(':')[1] ?? '').split(',').includes(name)
}

/** Claude Code keeps what a web search or a web page brought in its session; Codex and API chat do not. */
function endsAfterSearch(persona: Persona): boolean {
  return persona.provider === 'anthropic' && persona.mode !== 'api-chat'
}

/** The line of the app when Claude Code condensed the session of a persona. */
export function compactedText(name: string, before: number, after: number | null): string {
  const size = (n: number) => n.toLocaleString('en-US')
  const span = after === null ? `at ${size(before)} tokens` : `from ${size(before)} to ${size(after)} tokens`
  return `Claude Code condensed the session of ${name} in this room ${span}. It goes on in the same session with a summary.`
}

/** The share of the context window a turn left filled, when the session is full enough to end; else null. */
export function fullShare(tokens: TokenCounts | null): number | null {
  if (!tokens?.contextWindow) return null
  const share = tokens.context / tokens.contextWindow
  return share >= SESSION_FULL ? share : null
}

/** Models sometimes start a reply with a post header like "[Mira · 15:20]"; the log has its own. */
export function stripHeader(text: string, name: string, title = ''): string {
  const first = text.split('\n', 1)[0].trim()
  const labels = [name, nameWithTitle(name, title)]
  const isHeader = labels.some((label) => first === `[${label}]` || (first.startsWith(`[${label} ·`) && first.endsWith(']')))
  return isHeader ? text.slice(text.indexOf(first) + first.length).trim() : text
}

function joinSections(sections: PromptSection[]): string {
  return sections.map((s) => s.text).join('\n\n')
}

/** Why a command needs a card: Claude has no sandbox yet, Codex asks for what leaves its sandbox. */
function commandReason(persona: Persona, codexReason: string | null): string {
  if (persona.provider !== 'openai') return 'Without a sandbox, every command needs your approval.'
  if (!persona.sandbox) return 'Without a sandbox, commands need your approval.'
  return codexReason ? `It would run outside the sandbox. Codex says: ${codexReason}` : 'It would run outside the sandbox.'
}

function runKey(topicId: string, roomId: string, personaId: string): string {
  return `${topicId}/${roomId}/${personaId}`
}

function copyTurn(turn: LiveTurn): LiveTurn {
  return { ...turn, approvals: turn.approvals.map((a) => ({ ...a, always: a.always ? { ...a.always } : null })) }
}

function errorText(err: unknown): string {
  return clip(err instanceof Error ? err.message : String(err), 600)
}

export function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text
}

/** Rules for "Always allow" on a web card: the site of the page, or web searches. */
export function webRules(tool: string, input: Record<string, unknown>): string[] {
  if (tool === 'WebSearch') return ['WebSearch']
  const url = typeof input.url === 'string' ? input.url : ''
  try {
    const host = new URL(url).hostname
    const rule = formatRule('WebFetch', `domain:${host}`)
    return host && isTopicRule(rule) ? [rule] : []
  } catch {
    return []
  }
}

/** Rules for "Always allow" on a command card: what Claude Code suggests, else the exact command. */
export function commandRules(tool: string, input: Record<string, unknown>, suggestions: PermissionUpdate[]): string[] {
  // One click never allows every command: rules without a command are left out.
  const suggested = rulesFromSuggestions(suggestions, tool).filter((rule) => isCommandRule(rule) && parseRule(rule)?.content)
  if (suggested.length) return suggested
  const command = typeof input.command === 'string' ? input.command.trim() : ''
  const rule = formatRule(tool, command)
  return command && isCommandRule(rule) ? [rule] : []
}

/** The rules as permission updates for the running Claude Code session. */
function sessionRules(rules: string[]): PermissionUpdate[] {
  const values = rules
    .map(parseRule)
    .filter((r) => r !== null)
    .map((r) => (r.content === null ? { toolName: r.tool } : { toolName: r.tool, ruleContent: r.content }))
  return values.length ? [{ type: 'addRules', rules: values, behavior: 'allow', destination: 'session' }] : []
}

/** A code fence that is longer than any run of backticks in the text. */
function fence(text: string, lang = ''): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length))
  const ticks = '`'.repeat(Math.max(3, longest + 1))
  return `${ticks}${lang}\n${text}\n${ticks}`
}

function inlineCode(text: string): string {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((m) => m[0].length))
  const ticks = '`'.repeat(longest + 1)
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : ''
  return `${ticks}${pad}${text}${pad}${ticks}`
}

/** A command, path or address in an approval entry: inline when short, as a block otherwise. */
function showDetail(detail: string): string {
  if (detail.includes('\n') || detail.length > 120) return `\n\n${fence(detail)}`
  return ` ${inlineCode(detail)}`
}

function clipOutput(output: string): string {
  if (output.length <= MAX_OUTPUT) return output
  const head = output.slice(0, Math.floor(MAX_OUTPUT * 0.3))
  const tail = output.slice(output.length - Math.floor(MAX_OUTPUT * 0.7))
  return `${head}\n[… ${(output.length - head.length - tail.length).toLocaleString('en-US')} characters left out …]\n${tail}`
}

/** The log entry for a tool call: commands with output, changed files, web pages and searches. */
export function toolEntryText(
  tool: string,
  input: Record<string, unknown>,
  output: string,
  isError: boolean,
  workFolder: string
): string | null {
  const { detail } = summarizeTool(tool, input, workFolder)
  switch (tool) {
    case 'Bash':
    case 'PowerShell': {
      const out = output.trim()
      return [
        `Ran a command${isError ? ', which failed' : ''}:`,
        fence(detail, tool === 'PowerShell' ? 'powershell' : 'bash'),
        out ? `Output:\n\n${fence(clipOutput(out))}` : 'No output.'
      ].join('\n\n')
    }
    case 'Write':
      return isError ? null : `Wrote ${inlineCode(detail)}.`
    case 'Edit':
    case 'NotebookEdit':
      return isError ? null : `Changed ${inlineCode(detail)}.`
    case 'Delete':
      return isError ? null : `Deleted ${inlineCode(detail)}.`
    case 'WebFetch':
      return isError ? null : `Opened ${detail}`
    case 'WebSearch':
      return isError ? null : `Searched the web for “${detail}”.`
    default:
      return null
  }
}

const LIMIT_LABELS: Record<string, string> = {
  five_hour: '5-hour limit',
  seven_day: 'weekly limit',
  seven_day_opus: 'weekly Opus limit',
  seven_day_sonnet: 'weekly Sonnet limit',
  seven_day_overage_included: 'weekly limit',
  overage: 'extra usage'
}

const timeFormat = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })
const dayFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' })

/** "at 18:00" today, "on 3 Dec at 18:00" later. Claude Code gives seconds since 1970. */
export function formatReset(resetsAt: number, now = new Date()): string {
  const date = new Date(resetsAt < 1e12 ? resetsAt * 1000 : resetsAt)
  const time = `at ${timeFormat.format(date)}`
  return date.toDateString() === now.toDateString() ? time : `on ${dayFormat.format(date)} ${time}`
}

function count(n: number): string {
  return n.toLocaleString('en-US')
}

/** The usage entry: duration, tokens and the limits as Claude Code or Codex report them. */
export function usageText(persona: Persona, result: ClaudeTurnResult, limits: SDKRateLimitInfo[], limitText: string[] = []): string {
  const parts: string[] = []
  // A turn that never reached the model (e.g. not signed in) has nothing to report.
  if (result.usage && (result.usage.inputTokens > 0 || result.usage.outputTokens > 0)) {
    const u = result.usage
    parts.push(`${(u.durationMs / 1000).toFixed(1)} s`)
    parts.push(`${count(u.inputTokens)} input tokens`, `${count(u.outputTokens)} output tokens`)
    if (u.cacheReadTokens) parts.push(`${count(u.cacheReadTokens)} read from cache`)
    if (u.cacheCreationTokens) parts.push(`${count(u.cacheCreationTokens)} written to cache`)
  }
  for (const info of limits) {
    const label = LIMIT_LABELS[info.rateLimitType ?? ''] ?? 'usage limit'
    const details: string[] = []
    if (typeof info.utilization === 'number') details.push(`${Math.round(info.utilization * 100)} % used`)
    if (info.status === 'rejected') details.push('reached')
    else if (info.status === 'allowed_warning') details.push('almost reached')
    if (info.resetsAt) details.push(`resets ${formatReset(info.resetsAt)}`)
    if (details.length) parts.push(`${label}: ${details.join(', ')}`)
  }
  parts.push(...limitText)
  if (result.apiKeySource && !usesSubscription(result.apiKeySource)) {
    parts.push(`billed through an API key (${result.apiKeySource})`)
  }
  return parts.length ? `${persona.name} (${modelName(persona.model)}): ${parts.join(' · ')}` : ''
}
