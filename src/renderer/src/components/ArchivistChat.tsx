import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type JSX, type KeyboardEvent } from 'react'
import { accessProvider } from '../../../shared/agents'
import { withoutMarkers } from '../../../shared/decisions'
import { foldDiff, lineDiff } from '../../../shared/diff'
import type { ArchivistChatLive, ArchivistChatState, ArchivistOutcome, ArchivistProposal, LogEntry } from '../../../shared/types'
import { api } from '../api'
import { useSettings } from '../settings'
import { APP_COLOR, Avatar } from './Avatar'
import { EntryTime, MetaLine, Row } from './Chat'
import { MarkdownText } from './Markdown'
import { useNotice } from './Notices'

const ARCHIVIST = 'Archivist'

function full(n: number): string {
  return Math.round(n).toLocaleString('en-US')
}

/** The text as you read it: the decisions without the comment lines of the app. */
function shown(proposal: ArchivistProposal, text: string): string {
  return proposal.key.startsWith('decisions:') ? withoutMarkers(text).trim() : text.trim()
}

const STATUS: Record<ArchivistOutcome['result'], string> = {
  applied: 'Applied. The earlier text is in the history of the memory.',
  discarded: 'Discarded. Nothing was changed.',
  outdated: 'Out of date: the text changed meanwhile, so nothing was changed.'
}

/** A change the archivist proposes: what and why, the lines that go and come, and Apply or Discard. */
function ProposalCard({
  proposal,
  result,
  busy,
  onDecide
}: {
  proposal: ArchivistProposal
  result: ArchivistOutcome['result'] | undefined
  busy: boolean
  onDecide(apply: boolean): void
}) {
  const before = shown(proposal, proposal.before)
  const after = shown(proposal, proposal.after)
  const items = foldDiff(lineDiff(before, after))
  return (
    <div className={`proposal-card ${result ?? 'open'}`} data-testid="proposal-card">
      <div className="proposal-head">
        <span className="proposal-title">
          Proposal {proposal.number}: {proposal.label}
          {proposal.file ? ` · core/${proposal.file}` : ''}
        </span>
        <span className="proposal-size" title="Characters before and after">
          {full(before.length)} → {full(after.length)} characters
        </span>
      </div>
      <div className="proposal-reason">{proposal.reason}</div>
      <div className="diff" role="group" aria-label="Before and after">
        {items.map((item, i) =>
          item.kind === 'gap' ? (
            <div key={i} className="diff-gap">
              … {item.count} {item.count === 1 ? 'line stays' : 'lines stay'} …
            </div>
          ) : (
            <div key={i} className={`diff-line diff-${item.kind}`}>
              <span className="diff-sign" aria-hidden="true">
                {item.kind === 'removed' ? '−' : item.kind === 'added' ? '+' : ' '}
              </span>
              <span className="diff-text">{item.text || ' '}</span>
            </div>
          )
        )}
      </div>
      <div className="proposal-actions">
        {result ? (
          <span className="proposal-status" data-testid="proposal-status">
            {STATUS[result]}
          </span>
        ) : (
          <>
            <button className="btn primary small" disabled={busy} onClick={() => onDecide(true)}>
              Apply
            </button>
            <button className="btn small" disabled={busy} onClick={() => onDecide(false)}>
              Discard
            </button>
          </>
        )}
      </div>
    </div>
  )
}

/** Your chat with the archivist, on its page. */
export function ArchivistChat() {
  const notice = useNotice()
  const { settings } = useSettings()
  const [entries, setEntries] = useState<LogEntry[] | null>(null)
  const [live, setLive] = useState<ArchivistChatLive | null>(null)
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [deciding, setDeciding] = useState<number | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)

  useEffect(() => {
    let alive = true
    const apply = (state: ArchivistChatState) => {
      setEntries(state.entries)
      // The answer that comes is newer by itself than a copy that came with the entries.
      setLive((current) => (state.live === null ? null : (current ?? state.live)))
    }
    const offChat = api.archivist.onChat((state) => {
      if (alive) apply(state)
    })
    const offLive = api.archivist.onChatLive((next) => {
      if (alive) setLive(next)
    })
    api.archivist
      .chat()
      .then((state) => {
        if (alive) apply(state)
      })
      .catch((err) => notice.error(err))
    return () => {
      alive = false
      offChat()
      offLive()
    }
  }, [notice])

  // New lines show at the bottom, unless you scrolled up to read.
  useLayoutEffect(() => {
    const list = listRef.current
    if (list && stickToBottom.current) list.scrollTop = list.scrollHeight
  }, [entries, live])

  const onScroll = () => {
    const list = listRef.current
    if (list) stickToBottom.current = list.scrollHeight - list.scrollTop - list.clientHeight < 40
  }

  const send = async () => {
    const message = text.trim()
    if (!message || sending || live) return
    setSending(true)
    try {
      stickToBottom.current = true
      await api.archivist.chatSend(message)
      setText('')
    } catch (err) {
      notice.error(err)
    } finally {
      setSending(false)
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void send()
    }
  }

  const decide = async (number: number, apply: boolean) => {
    setDeciding(number)
    try {
      await api.archivist.chatDecide(number, apply)
    } catch (err) {
      notice.error(err)
    } finally {
      setDeciding(null)
    }
  }

  const newChat = () => {
    setText('')
    api.archivist.chatNew().catch((err) => notice.error(err))
  }

  const shownEntries = (entries ?? []).filter((e) => !(e.kind === 'system' && (e.outcome || e.text === 'New chat')))
  const results = new Map<number, ArchivistOutcome['result']>()
  for (const entry of entries ?? []) if (entry.outcome) results.set(entry.outcome.proposal, entry.outcome.result)

  const renderEntry = (entry: LogEntry): JSX.Element => {
    if (entry.proposal) {
      const proposal = entry.proposal
      return (
        <Row key={entry.id}>
          <ProposalCard
            proposal={proposal}
            result={results.get(proposal.number)}
            busy={deciding !== null}
            onDecide={(apply) => void decide(proposal.number, apply)}
          />
        </Row>
      )
    }
    if (entry.kind === 'message' && entry.author === 'user') {
      return (
        <Row key={entry.id}>
          <div className="message mine">
            <div className="bubble">
              <MetaLine name={entry.authorName} time={entry.time} />
              <div className="text">{entry.text}</div>
            </div>
            <Avatar name={entry.authorName} color={settings.userColor} large />
          </div>
        </Row>
      )
    }
    if (entry.kind === 'message') {
      return (
        <Row key={entry.id} tokens={entry.tokens}>
          <div className="message" data-testid="archivist-answer">
            <Avatar name={ARCHIVIST} color={APP_COLOR} large provider={entry.access ? accessProvider(entry.access) : undefined} />
            <div className="message-body">
              <MetaLine name={entry.authorName} time={entry.time} model={entry.model} effort={entry.effort} />
              <MarkdownText text={entry.text} />
            </div>
          </div>
        </Row>
      )
    }
    return (
      <Row key={entry.id} tokens={entry.tokens}>
        <div className="event system">
          <EntryTime time={entry.time} />
          {entry.text}
        </div>
      </Row>
    )
  }

  return (
    <div className="form-card archivist-chat" data-testid="archivist-chat">
      <div className="archivist-chat-head">
        <h2>Chat</h2>
        <button className="btn small" onClick={newChat} disabled={!shownEntries.length && !live} title="The archivist forgets this chat and starts over.">
          New chat
        </button>
      </div>
      <p className="hint archivist-chat-intro">
        Ask the archivist what it changed, what a memory says or said before, or ask it for a change. It reads the memories and the
        decisions with their history, its logbook and the recaps of the rooms. Each change it proposes comes on a card with the text
        before and after, and only Apply changes the memory. It does not empty a memory: that stays with Clear memory.
      </p>
      <div
        className="messages archivist-chat-messages"
        ref={listRef}
        onScroll={onScroll}
        data-testid="archivist-chat-messages"
        style={{ '--user-color': settings.userColor } as CSSProperties}
      >
        {entries !== null && !shownEntries.length && !live && <div className="event">No messages yet.</div>}
        {shownEntries.map(renderEntry)}
        {live && (
          <Row tokens={live.tokens} live>
            <div className="message live" data-testid="archivist-live">
              <Avatar name={ARCHIVIST} color={APP_COLOR} large />
              <div className="message-body">
                <MetaLine
                  name={ARCHIVIST}
                  time={live.started}
                  model={live.model}
                  effort={live.effort}
                  activity={live.stopping ? 'Stopping' : live.activity || (live.text ? '' : 'Thinking')}
                />
                {live.text && <MarkdownText text={live.text} />}
                <div className="turn-actions">
                  <button className="btn small" disabled={live.stopping} onClick={() => api.archivist.chatStop().catch((err) => notice.error(err))}>
                    Stop
                  </button>
                </div>
              </div>
            </div>
          </Row>
        )}
      </div>
      <div className="composer archivist-chat-composer">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          rows={2}
          placeholder="Message to the archivist"
          aria-label="Message to the archivist"
        />
        <div className="composer-row">
          <span className="hint">Enter sends, Shift+Enter starts a new line.</span>
          <button className="btn primary" onClick={() => void send()} disabled={sending || !!live || !text.trim()}>
            Send
          </button>
        </div>
      </div>
    </div>
  )
}
