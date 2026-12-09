import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type JSX,
  type ReactNode
} from 'react'
import { accessProvider, personaAccess } from '../../../shared/agents'
import { USER_COLORS } from '../../../shared/defaults'
import { compactCount, listNames, nameWithTitle, percentLeft, totalTokens } from '../../../shared/labels'
import { formatCost, PRICES_DATE } from '../../../shared/prices'
import type {
  ApprovalChoice,
  ApprovalRequest,
  LimitWindow,
  LiveTurn,
  LogEntry,
  Persona,
  Provider,
  ProviderLimits,
  Room,
  TokenCounts,
  Topic
} from '../../../shared/types'
import { flowKey, useAgents, useStopAll } from '../agents'
import { api } from '../api'
import { useSettings } from '../settings'
import { HeightLine, useStoredSize } from '../split'
import { APP_COLOR, Avatar, PersonaAvatars } from './Avatar'
import { ClearMemoryDialog } from './ClearMemoryDialog'
import { Composer } from './Composer'
import { ContextInspector } from './ContextInspector'
import { MarkdownText } from './Markdown'
import { ProviderMark, providerLabel } from './ProviderMark'
import { useNotice } from './Notices'

interface Props {
  topic: Topic
  room: Room
  /** All rooms of the topic, for posts written from another room. */
  rooms: Room[]
  personas: Persona[]
  onEditRoom(): void
  /** The room was saved here, such as its reaction rounds: the workspace reads it again. */
  onRoomChanged(): void
  /** ⠿ to move the window and – to collapse it, from the workspace. */
  controls?: ReactNode
}

const dayFormat = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
const timeFormat = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })
const resetFormat = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

/** The time of a line of the chat, such as 08:15, and a space; nothing for a time that cannot be read. */
export function EntryTime({ time }: { time: string }) {
  const date = new Date(time)
  if (Number.isNaN(date.getTime())) return null
  return (
    <>
      <time className="entry-time" dateTime={time}>
        {timeFormat.format(date)}
      </time>{' '}
    </>
  )
}

function nameOfRoom(rooms: Room[], id: string): string {
  const room = rooms.find((r) => r.id === id)
  return room ? `# ${room.name}` : 'another room'
}

function dayKey(entry: LogEntry): string {
  return entry.time.slice(0, 10)
}

/** “Condensed the memory of Mira” -> “condensed the memory of Mira”, after the name of who did it. */
function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1)
}

/** "Ran a command:\n\n```bash\nnpm test\n```…" -> summary line and the rest. */
function splitToolText(text: string): { summary: string; command: string | null } {
  const summary = text.split('\n', 1)[0].replace(/:$/, '')
  const fenced = /^(`{3,})[\w-]*\n([\s\S]*?)\n\1/m.exec(text)
  return { summary, command: fenced ? fenced[2] : null }
}

/** The first line of a post as plain text, for a folded post. */
export function previewOf(text: string): string {
  const line = text
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l && !/^(`{3,}|-{3,}|\*{3,}|<!--)/.test(l))
  return (line ?? '')
    .replace(/^(#+|>|[-*+]|\d+\.)\s+/, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]/g, '')
}

/** A tool call or a note an AI kept: a step of its work, which the chat folds into one line with the steps around it. */
function isStep(entry: LogEntry): boolean {
  return entry.kind === 'tool' || (entry.kind === 'memory' && (entry.memory?.action ?? 'note') === 'note')
}

/** What you folded in each room while the app runs, by “topic/room”. */
interface Folds {
  /** Posts folded to one line. */
  posts: Set<string>
  /** Groups of steps that are open while steps are folded, or folded while they are open. */
  steps: Set<string>
}

const foldsByRoom = new Map<string, Folds>()
const CHAT_KEY = 'opergent.chat'

/** Whether the steps of the AIs are folded: your last “Collapse all” or “Expand all”, kept for the next start. */
function useStepsFolded(): [boolean, (folded: boolean) => void] {
  const [folded, setFolded] = useState(() => {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(CHAT_KEY) ?? '{}')
      return Boolean(stored && typeof stored === 'object' && (stored as { stepsFolded?: unknown }).stepsFolded === true)
    } catch {
      return false
    }
  })
  const change = useCallback((value: boolean) => {
    setFolded(value)
    try {
      localStorage.setItem(CHAT_KEY, JSON.stringify({ stepsFolded: value }))
    } catch {
      // Not kept; the next start shows the steps.
    }
  }, [])
  return [folded, change]
}

// ------------------------------------------------------------ token column

function full(n: number): string {
  return Math.round(n).toLocaleString('en-US')
}

/** The tokens of a turn, in the column left of the posts. Counts up while the AI works. On an API key, what the turn cost. */
export function TokenCell({ tokens, live, topic, cost }: { tokens: TokenCounts; live?: boolean; topic?: TopicTokens; cost?: number }) {
  const total = totalTokens(tokens)
  const share = tokens.contextWindow ? Math.round((tokens.context / tokens.contextWindow) * 100) : null
  const contextHint = tokens.contextWindow
    ? `${full(tokens.context)} of ${full(tokens.contextWindow)} tokens (${share} %) are in the context of this session.`
    : `${full(tokens.context)} tokens are in the context of this session.`
  const rows: [string, number, string][] = [
    ['In', tokens.input, `${full(tokens.input)} new input tokens, including the ones written to the cache.`],
    ['Out', tokens.output, `${full(tokens.output)} output tokens, including thinking.${live ? ' Estimated until the answer is done.' : ''}`],
    ['Cache', tokens.cache, `${full(tokens.cache)} input tokens read from the cache.`],
    ['Σ', total, `${full(total)} tokens in all.`],
    ['Context', tokens.context, contextHint]
  ]
  if (topic) rows.push(['Topic', topic.tokens, `${full(topic.tokens)} tokens of ${topic.name} in this topic so far, in all its rooms.`])
  return (
    <dl className={`token-cell ${live ? 'live' : ''}`} data-testid="token-cell">
      {rows.map(([label, value, hint]) => (
        <div key={label} title={hint}>
          <dt>{label}</dt>
          <dd>{compactCount(value)}</dd>
        </div>
      ))}
      {cost !== undefined && (
        <div title={`About $${cost.toFixed(4)} on your API key, estimated from the tokens and the prices of ${PRICES_DATE}. The bill of the provider is what counts.`}>
          <dt>Cost</dt>
          <dd>{formatCost(cost)}</dd>
        </div>
      )}
    </dl>
  )
}

/** All tokens of an AI in the topic up to a post. */
interface TopicTokens {
  name: string
  tokens: number
}

/** A line of the chat: the token column on the left, the content on the right. */
export function Row({
  tokens,
  live,
  children,
  className,
  inspect,
  topic,
  cost
}: {
  tokens?: TokenCounts | null
  live?: boolean
  children: ReactNode
  className?: string
  /** A click on the tokens shows what the AI saw. */
  inspect?: Inspect
  topic?: TopicTokens
  /** On an API key: what the turn cost. */
  cost?: number
}) {
  const cell = tokens && <TokenCell tokens={tokens} live={live} topic={topic} cost={cost} />
  return (
    <div className={`row ${className ?? ''}`}>
      <div className="gutter">
        {cell && inspect ? (
          <button className="token-button" onClick={inspect.onOpen} aria-label={`What did ${inspect.name} see?`}>
            {cell}
          </button>
        ) : (
          cell
        )}
      </div>
      <div className="row-main">{children}</div>
    </div>
  )
}

/** Opens what an AI saw for the turn of a post. */
interface Inspect {
  name: string
  onOpen(): void
}

// ------------------------------------------------------------ meta line

function LimitText({ label, window: w }: { label: string; window: LimitWindow }) {
  const left = percentLeft(w)
  const reset = w.resetsAt ? ` Starts over ${resetFormat.format(new Date(w.resetsAt))}.` : ''
  return (
    <span className={`limit ${left <= 10 ? 'low' : ''}`} title={`${left} % of your ${label.toLowerCase()} limit is left.${reset}`}>
      <span className="limit-label">{label}</span> <span className="limit-value">{left}% left</span>
    </span>
  )
}

/** The subscription of each provider, whose usage limits the head of the chat shows. */
const SUBSCRIPTION = { anthropic: 'claude-subscription', openai: 'chatgpt-subscription' } as const

/** What is left of the usage limits of the subscriptions the AIs of a room use, next to their circles. */
function RoomLimits({ personas, limits }: { personas: Persona[]; limits: ProviderLimits }) {
  const now = Date.now()
  // A window that has started over since is not known any more.
  const current = (w: LimitWindow | undefined) => (w && (!w.resetsAt || Date.parse(w.resetsAt) > now) ? w : undefined)
  const shown = (['anthropic', 'openai'] as const)
    .filter((provider) => personas.some((p) => p.provider === provider && personaAccess(p) === SUBSCRIPTION[provider]))
    .map((provider) => ({ provider, weekly: current(limits[provider]?.weekly), fiveHour: current(limits[provider]?.fiveHour) }))
    .filter((l) => l.weekly || l.fiveHour)
  if (!shown.length) return null
  return (
    <span className="room-limits" data-testid="room-limits">
      {shown.map(({ provider, weekly, fiveHour }) => (
        <span key={provider} className="room-limit">
          <span className="meta-mark" title={`Your ${provider === 'openai' ? 'ChatGPT' : 'Claude'} plan`}>
            <ProviderMark provider={provider} size={13} />
          </span>
          {weekly && <LimitText label="Weekly" window={weekly} />}
          {fiveHour && <LimitText label="5h" window={fiveHour} />}
        </span>
      ))}
    </span>
  )
}

/** A post that folds to one line, and the click that changes it. */
interface Fold {
  folded: boolean
  onToggle(): void
}

function FoldButton({ fold }: { fold: Fold }) {
  return (
    <button
      className="fold-button"
      onClick={fold.onToggle}
      aria-expanded={!fold.folded}
      aria-label={fold.folded ? 'Expand this post' : 'Collapse this post'}
      title={fold.folded ? 'Expand' : 'Collapse to one line'}
    >
      {fold.folded ? '▸' : '▾'}
    </button>
  )
}

/** The text of a post, or its first line while it is folded: a click on that line opens it. */
function PostText({ text, fold, plain }: { text: string; fold: Fold; plain?: boolean }) {
  if (fold.folded) {
    return (
      <button className="folded-text" onClick={fold.onToggle} title="Expand" data-testid="folded-text">
        {previewOf(text)}
      </button>
    )
  }
  return plain ? <div className="text">{text}</div> : <MarkdownText text={text} />
}

/** Name, title, time, model and what the AI is doing. */
export function MetaLine(props: {
  name: string
  title?: string
  /** The provider the AI answers through, shown as its mark after the name. */
  provider?: Provider
  time?: string
  model?: string
  /** The effort level the AI thinks with. */
  effort?: string
  activity?: string
  /** A short label after the name, e.g. why a live turn runs. */
  reason?: string
  /** The room a post was written in, e.g. “# Research”, when an AI wrote it from another room. */
  from?: string
  /** A post that can be pinned as a decision. */
  pin?: Pin
  /** A post of an AI whose turn the app kept: what did it see? */
  inspect?: Inspect
  /** A post that folds to one line. */
  fold?: Fold
}) {
  const { pin, inspect, fold } = props
  return (
    <div className="meta">
      {fold && <FoldButton fold={fold} />}
      <span className="author">{nameWithTitle(props.name, props.title)}</span>
      {props.provider && (
        <span className="meta-mark" title={providerLabel(props.provider)}>
          <ProviderMark provider={props.provider} size={14} />
        </span>
      )}
      {props.reason && <span className="turn-reason">{props.reason}</span>}
      {props.from && (
        <span className="from-room" title={`Written in ${props.from} and posted here`}>
          from {props.from}
        </span>
      )}
      {props.time && <span className="time">{timeFormat.format(new Date(props.time))}</span>}
      {props.model && (
        <span className="time" title={props.effort ? `Model ${props.model}, effort ${props.effort}` : undefined}>
          {props.effort ? `${props.model} · ${props.effort}` : props.model}
        </span>
      )}
      {props.activity && (
        <span className="activity">
          <span className="pulse" aria-hidden="true" />
          {props.activity}
        </span>
      )}
      {pin && (!inspect || pin.pinned) && <PinButton pin={pin} />}
      {inspect && (
        <span className="post-actions">
          <button
            className="inspect-button"
            onClick={inspect.onOpen}
            title={`The instructions, the message, the tools and the tokens of this turn of ${inspect.name}`}
          >
            What did {inspect.name} see?
          </button>
          {pin && !pin.pinned && <PinButton pin={pin} />}
        </span>
      )}
    </div>
  )
}

function PinButton({ pin }: { pin: Pin }) {
  return (
    <button
      className={`pin-button ${pin.pinned ? 'on' : ''}`}
      onClick={pin.onToggle}
      aria-label={pin.pinned ? 'Unpin this decision' : 'Pin as a decision'}
      title={
        pin.pinned
          ? 'Pinned as a decision of the topic. Click to take it out of the decisions again.'
          : 'Pin as a decision: every AI in the topic reads it from now on.'
      }
    >
      📌{pin.pinned ? ' Decision' : ''}
    </button>
  )
}

/** Whether a post is a decision of the topic, and the click that changes it. */
interface Pin {
  pinned: boolean
  onToggle(): void
}

// ------------------------------------------------------------ your circle

/** Your circle: a click opens the colors; the choice is saved for later. */
function UserAvatar({ name }: { name: string }) {
  const notice = useNotice()
  const { settings, update } = useSettings()
  const [open, setOpen] = useState(false)
  const [spot, setSpot] = useState<{ top: number; left: number } | null>(null)
  const box = useRef<HTMLSpanElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  const popover = useRef<HTMLDivElement>(null)
  const timer = useRef<number | null>(null)

  // The colors float over the chat below your circle, or above it when there is no room below.
  const place = useCallback(() => {
    const anchor = button.current?.getBoundingClientRect()
    const own = popover.current
    if (!anchor || !own) return
    const { offsetWidth: width, offsetHeight: height } = own
    const below = anchor.bottom + 6
    const top = below + height <= window.innerHeight - 8 ? below : Math.max(8, anchor.top - 6 - height)
    const left = Math.max(8, Math.min(anchor.right - width, window.innerWidth - width - 8))
    setSpot((current) => (current && current.top === top && current.left === left ? current : { top, left }))
  }, [])

  useLayoutEffect(() => {
    if (!open) {
      setSpot(null)
      return
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open, place])

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  const pick = (color: string, close: boolean) => {
    if (timer.current) window.clearTimeout(timer.current)
    // The color picker reports every step while you drag; only the last one is saved.
    timer.current = window.setTimeout(() => update({ userColor: color.toUpperCase() }).catch(notice.error), close ? 0 : 250)
    if (close) setOpen(false)
  }

  return (
    <span className="user-avatar" ref={box}>
      <button
        ref={button}
        className="avatar-button"
        title="Your color: click to change it"
        aria-label="Change your color"
        onClick={() => setOpen((o) => !o)}
      >
        <Avatar name={name} color={settings.userColor} large />
      </button>
      {open && (
        <div
          className="color-popover"
          role="dialog"
          aria-label="Your color"
          ref={popover}
          style={spot ? { top: spot.top, left: spot.left } : { top: 0, left: 0, visibility: 'hidden' }}
        >
          <div className="swatches">
            {USER_COLORS.map((color) => (
              <button
                key={color}
                className={`swatch ${color === settings.userColor ? 'active' : ''}`}
                style={{ background: color }}
                title={color}
                aria-label={`Color ${color}`}
                onClick={() => pick(color, true)}
              />
            ))}
          </div>
          <label className="custom-color">
            <input type="color" value={settings.userColor.toLowerCase()} onChange={(e) => pick(e.target.value, false)} />
            <span>Other color …</span>
          </label>
        </div>
      )}
    </span>
  )
}

// ------------------------------------------------------------ approvals and live turns

function ApprovalCard({ turnId, request }: { turnId: string; request: ApprovalRequest }) {
  const notice = useNotice()
  const [busy, setBusy] = useState(false)
  const choose = async (choice: ApprovalChoice) => {
    setBusy(true)
    try {
      await api.agents.decide(turnId, request.id, choice)
    } catch (err) {
      notice.error(err)
      setBusy(false)
    }
  }
  const sentence = request.supervisor?.sentence ?? ''
  const why = request.supervisor?.why ?? ''
  const what = (
    <>
      <div className={sentence ? 'approval-what' : 'approval-title'}>Wants to {request.action}</div>
      {request.detail && <pre className="approval-detail">{request.detail}</pre>}
      <div className="hint">{request.reason}</div>
    </>
  )
  return (
    <div className="approval-card" role="group" aria-label="Approval">
      {sentence ? (
        // The supervisor sends it on: its sentence in plain words and why, the command under Details.
        <>
          <div className="approval-from">Supervisor</div>
          <div className="approval-title" data-testid="supervisor-sentence">
            {sentence}
          </div>
          {why && (
            <div className="approval-why" data-testid="supervisor-why">
              Why: {why}
            </div>
          )}
          <details className="approval-more">
            <summary>Details</summary>
            {what}
          </details>
        </>
      ) : (
        <>
          {what}
          {request.supervisor?.problem && <div className="hint">The supervisor could not decide: {request.supervisor.problem}</div>}
        </>
      )}
      <div className="approval-actions">
        <button className="btn primary small" disabled={busy} onClick={() => choose('allow')}>
          Allow
        </button>
        {request.always && (
          <button className="btn small" disabled={busy} onClick={() => choose('always')}>
            {request.always.label}
          </button>
        )}
        <button className="btn small danger" disabled={busy} onClick={() => choose('deny')}>
          Deny
        </button>
      </div>
      {request.always && (
        <div className="hint">
          “{request.always.label}” covers {request.always.covers}. You can remove it later in{' '}
          {request.always.scope === 'persona' ? 'the persona' : 'the topic settings'}.
        </div>
      )}
    </div>
  )
}

/** Why a turn runs, in a few words; nothing for an answer to your post. */
function reasonLabel(turn: LiveTurn): string {
  switch (turn.reason) {
    case 'reaction':
      return turn.reactionRound > 1 ? `Reaction ${turn.reactionRound}` : 'Reaction'
    case 'circle':
      return turn.circleRound > 1 ? `Circle, round ${turn.circleRound}` : 'Circle'
    case 'handover':
      return turn.calledBy ? `Called by ${turn.calledBy}` : 'Called'
    case 'summary':
      return 'Summary'
    case 'lead':
      return 'Leads the round'
    case 'session-end':
      return 'Session end'
    default:
      return ''
  }
}

function LiveBubble({ turn, color, provider }: { turn: LiveTurn; color: string; provider?: Provider }) {
  const notice = useNotice()
  const [skipping, setSkipping] = useState(false)
  const skip = () => {
    setSkipping(true)
    api.agents.continueWithout(turn.topicId, turn.roomId, turn.personaId).catch((err) => {
      notice.error(err)
      setSkipping(false)
    })
  }
  return (
    <Row tokens={turn.tokens} live>
      <div className="message live" data-testid="live-turn">
        <Avatar name={turn.personaName} title={nameWithTitle(turn.personaName, turn.personaTitle)} color={color} large />
        <div className="message-body">
          <MetaLine
            name={turn.personaName}
            title={turn.personaTitle}
            provider={provider}
            time={turn.started}
            model={turn.model}
            effort={turn.effort}
            activity={turn.activity}
            reason={reasonLabel(turn)}
          />
          {turn.text && <MarkdownText text={turn.text} />}
          {turn.approvals.map((request) => (
            <ApprovalCard key={request.id} turnId={turn.id} request={request} />
          ))}
          {turn.queued && !turn.stopping && <div className="hint">Answers again right after this, with the new posts.</div>}
          {turn.canSkip && (
            <div className="turn-actions">
              <button
                className="btn small"
                disabled={skipping}
                onClick={skip}
                title={`The others react now. ${turn.personaName} keeps working, and the answer comes later.`}
              >
                Continue without {turn.personaName}
              </button>
            </div>
          )}
        </div>
      </div>
    </Row>
  )
}

// ------------------------------------------------------------ the chat

export function Chat({ topic, room, rooms, personas, onEditRoom, onRoomChanged, controls }: Props) {
  const notice = useNotice()
  const { settings } = useSettings()
  const { turns, status, flows, limits } = useAgents()
  const [pinned, setPinned] = useState<Set<string>>(new Set())
  const [clearing, setClearing] = useState<Persona | null>(null)
  const [inspecting, setInspecting] = useState<{ turn: string; name: string } | null>(null)
  const stopAll = useStopAll()
  const [entries, setEntries] = useState<LogEntry[]>([])
  const inRoom = room.participants.map((id) => personas.find((p) => p.id === id)).filter((p): p is Persona => p !== undefined)
  const listRef = useRef<HTMLDivElement>(null)
  const [boxHeight, setBoxHeight] = useStoredSize('message-box', 76, 40, 4000)
  // Folded posts and groups of steps: kept for each room while the app runs.
  const roomKey = flowKey(topic.id, room.id)
  const [stepsFolded, setStepsFolded] = useStepsFolded()
  const [folds, setFoldsState] = useState<Folds>(() => foldsByRoom.get(roomKey) ?? { posts: new Set(), steps: new Set() })
  useEffect(() => setFoldsState(foldsByRoom.get(roomKey) ?? { posts: new Set(), steps: new Set() }), [roomKey])
  const setFolds = (next: Folds) => {
    foldsByRoom.set(roomKey, next)
    setFoldsState(next)
  }
  const flip = (set: Set<string>, id: string): Set<string> => {
    const next = new Set(set)
    if (!next.delete(id)) next.add(id)
    return next
  }
  const postFold = (id: string): Fold => ({
    folded: folds.posts.has(id),
    onToggle: () => setFolds({ ...folds, posts: flip(folds.posts, id) })
  })
  const stepsOpen = (key: string) => stepsFolded === folds.steps.has(key)
  const stickToBottom = useRef(true)

  const liveTurns = turns.filter((t) => t.topicId === topic.id && t.roomId === room.id)
  const flow = flows.get(flowKey(topic.id, room.id))
  const held = (flow?.held ?? []).map((id) => personas.find((p) => p.id === id)?.name ?? id)
  const [answering, setAnswering] = useState(false)
  const answerHandovers = async (go: boolean) => {
    setAnswering(true)
    try {
      await api.agents.continueHandovers(topic.id, room.id, go)
    } catch (err) {
      notice.error(err)
    } finally {
      setAnswering(false)
    }
  }

  useEffect(() => {
    let active = true
    setEntries([])
    stickToBottom.current = true
    api.log
      .read(topic.id, room.id, 300)
      .then((list) => active && setEntries(list))
      .catch(notice.error)
    const unsubscribe = api.log.onEntry((event) => {
      if (event.topicId !== topic.id || event.roomId !== room.id) return
      setEntries((list) => (list.some((e) => e.id === event.entry.id) ? list : [...list, event.entry]))
    })
    return () => {
      active = false
      unsubscribe()
    }
  }, [topic.id, room.id, notice])

  // The posts pinned as decisions of the topic; also when they change in another room or in the editor.
  useEffect(() => {
    let active = true
    const load = () =>
      api.decisions
        .pinned(topic.id)
        .then((ids) => active && setPinned(new Set(ids)))
        .catch(notice.error)
    setPinned(new Set())
    void load()
    const off = api.decisions.onChange((topicId) => {
      if (topicId === topic.id) void load()
    })
    return () => {
      active = false
      off()
    }
  }, [topic.id, notice])

  const togglePin = (entry: LogEntry) => {
    const change = pinned.has(entry.id) ? api.decisions.unpin(topic.id, entry.id) : api.decisions.pin(topic.id, room.id, entry.id)
    change.then((ids) => setPinned(new Set(ids))).catch(notice.error)
  }
  const pinOf = (entry: LogEntry): Pin => ({ pinned: pinned.has(entry.id), onToggle: () => togglePin(entry) })
  // The turn of a post or a note: what the AI saw. A note names no AI, so it goes by the persona of its tokens.
  const inspectOf = (entry: LogEntry): Inspect | undefined => {
    const turn = entry.turn
    if (!turn) return undefined
    const name = entry.author === 'app' ? personas.find((p) => p.id === entry.persona)?.name ?? 'the AI' : entry.authorName
    return { name, onOpen: () => setInspecting({ turn, name }) }
  }

  // Keeps the newest post in view while you are at the bottom, also while an AI writes.
  useLayoutEffect(() => {
    const el = listRef.current
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight
  })
  // And when the posts get less room, such as from a hint below the message box.
  useEffect(() => {
    const el = listRef.current
    if (!el) return
    const observer = new ResizeObserver(() => {
      if (stickToBottom.current) el.scrollTop = el.scrollHeight
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const onScroll = () => {
    const el = listRef.current
    if (el) stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60
  }

  /** Your post is in the log: it shows at once, and the chat goes to it. */
  const onSent = useCallback((entry: LogEntry) => {
    stickToBottom.current = true
    setEntries((list) => (list.some((e) => e.id === entry.id) ? list : [...list, entry]))
  }, [])

  const personaColor = (id: string) => personas.find((p) => p.id === id)?.color ?? APP_COLOR
  // A post names the access its tokens went to; older posts go by the persona.
  const postProvider = (entry: LogEntry): Provider | undefined =>
    entry.access ? accessProvider(entry.access) : personas.find((p) => p.id === entry.author)?.provider

  // All tokens of the AI in the topic up to this entry.
  const topicOf = (entry: LogEntry): TopicTokens | undefined => {
    if (entry.topicTokens === undefined) return undefined
    const id = entry.persona ?? entry.author
    return { name: personas.find((p) => p.id === id)?.name ?? entry.authorName, tokens: entry.topicTokens }
  }

  // The room a post of an AI was written in, when it was another room.
  const fromRoom = (entry: LogEntry): string | undefined =>
    entry.fromRoom ? nameOfRoom(rooms, entry.fromRoom) : undefined

  /** What an AI did with a tool or in a memory: one line, the rest opens with a click. */
  const toolEntry = (entry: LogEntry, memory = false, inGroup = false): JSX.Element => {
    const { summary, command } = splitToolText(entry.text)
    if (!entry.text.includes('\n')) {
      return (
        <Row key={entry.id} className={inGroup ? 'in-steps' : undefined}>
          <div className="tool-entry">
            <EntryTime time={entry.time} />
            <span className="tool-who">{entry.authorName}</span>
            <MarkdownText className="inline" text={entry.text} />
          </div>
        </Row>
      )
    }
    return (
      <Row key={entry.id} className={inGroup ? 'in-steps' : undefined}>
        <details className={`tool-entry ${memory ? 'memory-entry' : ''}`} data-testid={memory ? 'memory-entry' : undefined}>
          <summary>
            <EntryTime time={entry.time} />
            <span className="tool-who">{entry.authorName}</span> {lowerFirst(summary)}
            {!memory && command && <code className="tool-command">{command.split('\n', 1)[0]}</code>}
          </summary>
          <MarkdownText text={entry.text} />
        </details>
      </Row>
    )
  }

  const renderEntry = (entry: LogEntry): JSX.Element | null => {
    switch (entry.kind) {
      case 'usage':
        return null
      case 'tool':
        return toolEntry(entry)
      case 'memory': {
        if (entry.memory?.action !== 'decision') return toolEntry(entry, true)
        // A decision an AI recorded: in the decisions of the topic until you take it out with 📌.
        const pin = pinOf(entry)
        const fold = postFold(entry.id)
        return (
          <Row key={entry.id}>
            <div className={`message decision ${pin.pinned ? 'pinned' : ''}`} data-testid="decision-entry">
              <Avatar
                name={entry.authorName}
                title={nameWithTitle(entry.authorName, entry.authorTitle)}
                color={personaColor(entry.author)}
                large
              />
              <div className="message-body">
                <MetaLine
                  name={entry.authorName}
                  title={entry.authorTitle}
                  provider={postProvider(entry)}
                  time={entry.time}
                  reason="Recorded a decision"
                  pin={pin}
                  fold={fold}
                />
                <PostText text={entry.text} fold={fold} />
              </div>
            </div>
          </Row>
        )
      }
      case 'approval':
        return (
          <Row key={entry.id}>
            <div className="approval-entry">
              <EntryTime time={entry.time} />
              <MarkdownText text={entry.text} />
            </div>
          </Row>
        )
      case 'message':
        if (entry.author === 'user') {
          const fold = postFold(entry.id)
          return (
            <Row key={entry.id}>
              <div className={`message mine ${pinned.has(entry.id) ? 'pinned' : ''}`}>
                <div className="bubble">
                  <MetaLine name={entry.authorName} time={entry.time} pin={pinOf(entry)} fold={fold} />
                  <PostText text={entry.text} fold={fold} plain />
                </div>
                <UserAvatar name={entry.authorName} />
              </div>
            </Row>
          )
        }
        if (entry.author !== 'app') {
          const fold = postFold(entry.id)
          return (
            <Row key={entry.id} tokens={entry.tokens} cost={entry.cost} inspect={inspectOf(entry)} topic={topicOf(entry)}>
              <div className={`message ${pinned.has(entry.id) ? 'pinned' : ''}`}>
                <Avatar
                  name={entry.authorName}
                  title={nameWithTitle(entry.authorName, entry.authorTitle)}
                  color={personaColor(entry.author)}
                  large
                />
                <div className="message-body">
                  <MetaLine
                    name={entry.authorName}
                    title={entry.authorTitle}
                    provider={postProvider(entry)}
                    time={entry.time}
                    model={entry.model}
                    effort={entry.effort}
                    from={fromRoom(entry)}
                    pin={pinOf(entry)}
                    inspect={inspectOf(entry)}
                    fold={fold}
                  />
                  <PostText text={entry.text} fold={fold} />
                </div>
              </div>
            </Row>
          )
        }
        break
    }
    return (
      <Row key={entry.id} tokens={entry.tokens} cost={entry.cost} inspect={inspectOf(entry)} topic={topicOf(entry)}>
        <div className={`event ${entry.kind === 'system' ? 'system' : ''}`}>
          <EntryTime time={entry.time} />
          {entry.text}
        </div>
      </Row>
    )
  }

  /** Steps one after the other, of one AI or of several at once: one line that opens with a click. */
  const stepsGroup = (group: LogEntry[]): JSX.Element[] => {
    const key = `steps-${group[0].id}`
    const open = stepsOpen(key)
    const names = [...new Set(group.map((e) => e.authorName))]
    return [
      <Row key={key}>
        <button
          className="steps-toggle"
          aria-expanded={open}
          onClick={() => setFolds({ ...folds, steps: flip(folds.steps, key) })}
          data-testid="steps"
        >
          <span className="fold-mark" aria-hidden="true">
            {open ? '▾' : '▸'}
          </span>
          <EntryTime time={group[0].time} />
          {group.length} steps by {listNames(names)}
        </button>
      </Row>,
      ...(open ? group.map((e) => toolEntry(e, e.kind === 'memory', true)) : [])
    ]
  }

  /** The posts and lines of the room; the ids of what folds, for “Collapse all”. */
  const renderEntries = () => {
    const items: JSX.Element[] = []
    const posts: string[] = []
    const groups: string[] = []
    let lastDay = ''
    let group: LogEntry[] = []
    const endGroup = () => {
      if (group.length === 1) items.push(toolEntry(group[0], group[0].kind === 'memory'))
      if (group.length > 1) {
        groups.push(`steps-${group[0].id}`)
        items.push(...stepsGroup(group))
      }
      group = []
    }
    for (const entry of entries) {
      if (entry.kind === 'usage') continue
      const day = dayKey(entry)
      if (day !== lastDay) {
        endGroup()
        items.push(
          <Row key={`day-${day}`}>
            <div className="event">{dayFormat.format(new Date(entry.time))}</div>
          </Row>
        )
        lastDay = day
      }
      if (isStep(entry)) {
        group.push(entry)
        continue
      }
      endGroup()
      const element = renderEntry(entry)
      if (!element) continue
      if (entry.kind === 'message' ? entry.author !== 'app' : entry.memory?.action === 'decision') posts.push(entry.id)
      items.push(element)
    }
    endGroup()
    return { items, posts, groups }
  }
  // Drawn again only when the posts or what you folded or pinned change, not while an AI writes:
  // every post is Markdown, and a room has up to 300 of them.
  const shown = useMemo(renderEntries, [entries, folds, stepsFolded, pinned, personas, rooms, topic.id, room.id, roomKey, notice])
  const anyOpen = shown.posts.some((id) => !folds.posts.has(id)) || shown.groups.some(stepsOpen)
  /** “Collapse all” folds every post and every group of steps of the room; new steps stay folded until “Expand all”. */
  const foldAll = (fold: boolean) => {
    setStepsFolded(fold)
    setFolds({ posts: fold ? new Set(shown.posts) : new Set(), steps: new Set() })
  }

  return (
    <>
      <div className="column-head">
        {controls}
        <h2># {room.name}</h2>
        {(shown.posts.length > 0 || shown.groups.length > 0) && (
          <button
            className="btn small"
            onClick={() => foldAll(anyOpen)}
            title={anyOpen ? 'Folds every post and every group of steps to one line' : 'Opens every post and every group of steps'}
          >
            {anyOpen ? 'Collapse all' : 'Expand all'}
          </button>
        )}
        <RoomLimits personas={inRoom} limits={limits} />
        <PersonaAvatars ids={room.participants} personas={personas} onClick={setClearing} hint="Clear memory …" />
        <button className="btn small" title="Open your private folder" onClick={() => api.app.openFolder('private').catch(notice.error)}>
          Private folder
        </button>
        <button className="btn small icon" title="Edit room" aria-label="Edit room" onClick={onEditRoom}>
          ⚙
        </button>
      </div>
      {room.participants.length === 0 && (
        <div className="chat-banner">No personas in this room yet, so your posts only go to the log. Add some with ⚙.</div>
      )}
      <div
        className="messages"
        ref={listRef}
        onScroll={onScroll}
        data-testid="messages"
        style={{ '--user-color': settings.userColor } as CSSProperties}
      >
        {shown.items}
        {liveTurns.map((turn) => (
          <LiveBubble
            key={turn.id}
            turn={turn}
            color={personaColor(turn.personaId)}
            provider={personas.find((p) => p.id === turn.personaId)?.provider}
          />
        ))}
        {held.length > 0 && (
          <Row>
            <div className="approval-card handover-card" role="group" aria-label="Handovers">
              <div className="approval-title">The AIs handed over {flow?.handovers ?? 5} times without you.</div>
              <div className="hint">
                {listNames(held)} {held.length === 1 ? 'was' : 'were'} called next. Shall it go on?
              </div>
              <div className="approval-actions">
                <button className="btn primary small" disabled={answering} onClick={() => answerHandovers(true)}>
                  Continue
                </button>
                <button className="btn small" disabled={answering} onClick={() => answerHandovers(false)}>
                  Stop here
                </button>
              </div>
            </div>
          </Row>
        )}
      </div>
      {clearing && (
        <ClearMemoryDialog persona={clearing} topic={topic} onDone={() => setClearing(null)} onCancel={() => setClearing(null)} />
      )}
      {inspecting && (
        <ContextInspector
          topicId={topic.id}
          roomId={room.id}
          turnId={inspecting.turn}
          name={inspecting.name}
          onClose={() => setInspecting(null)}
        />
      )}
      <HeightLine
        label="Drag to change the height of the message box"
        testId="split-message"
        height={boxHeight}
        min={40}
        // The posts keep at least 120 pixels.
        max={() => boxHeight + Math.max(0, (listRef.current?.clientHeight ?? 0) - 120)}
        onHeight={setBoxHeight}
      />
      <Composer
        topic={topic}
        room={room}
        personas={personas}
        inRoom={inRoom}
        height={boxHeight}
        running={status.running > 0}
        onStopAll={stopAll}
        onSent={onSent}
        onRoomChanged={onRoomChanged}
      />
    </>
  )
}
