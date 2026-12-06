// The log of a room as it grows, below the files: the newest month of the
// room's log in the data of the app, scrolled to its end while you are there,
// with every new entry as it comes.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { LogTail, Room, Topic } from '../../../shared/types'
import { api, errorMessage } from '../api'
import { MarkdownText } from './Markdown'

/** The hidden line above each entry of a log, with the data the app keeps of it. */
const ENTRY_LINE = /^<!-- opergent:entry \{.*\} -->$/m
/** The hidden lines, each with the start of the line under it when that is “##> ”: when and who. */
const ENTRY_LINES = new RegExp(`${ENTRY_LINE.source}\\n?(##> )?`, 'gm')

const monthFormat = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })

/** "2026-12" as "December 2026". */
function monthName(month: string): string {
  const [year, number] = month.split('-').map(Number)
  return year && number ? monthFormat.format(new Date(Date.UTC(year, number - 1, 1))) : month
}

/**
 * The text to show, without the hidden lines: the end of a long month starts
 * with a whole entry. The line with when and who shows as a heading, with its
 * “##>” as in the file; entries of earlier versions have a heading there.
 */
function shownText(tail: LogTail): string {
  const start = tail.cut ? tail.text.search(ENTRY_LINE) : -1
  return (start > 0 ? tail.text.slice(start) : tail.text).replace(ENTRY_LINES, (_, heading?: string) => (heading ? `### ${heading}` : ''))
}

interface Props {
  topic: Topic
  /** The room whose log it follows. */
  room: Room
  onClose(): void
}

export function LiveLog({ topic, room, onClose }: Props) {
  const [tail, setTail] = useState<LogTail | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const body = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  const loads = useRef(0)

  const load = useCallback(async () => {
    const ticket = ++loads.current
    try {
      const next = await api.log.tail(topic.id, room.id)
      if (ticket !== loads.current) return
      setError(null)
      setLoaded(true)
      setTail((current) => (current && next && current.modified === next.modified && current.text === next.text ? current : next))
    } catch (err) {
      if (ticket === loads.current) setError(errorMessage(err))
    }
  }, [topic.id, room.id])

  // Another room: from its end.
  useEffect(() => {
    atEnd.current = true
    setTail(null)
    setLoaded(false)
    setError(null)
    void load()
  }, [load])

  // Every new entry of the room, as it comes.
  useEffect(
    () =>
      api.log.onEntry((event) => {
        if (event.topicId === topic.id && event.roomId === room.id) void load()
      }),
    [topic.id, room.id, load]
  )

  // Stays at the end while you are there; you can scroll up and read in peace.
  useLayoutEffect(() => {
    const el = body.current
    if (el && atEnd.current) el.scrollTop = el.scrollHeight
  }, [tail])

  const onScroll = () => {
    const el = body.current
    if (el) atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
  }

  return (
    <div className="text-editor live-log" data-testid="live-log">
      <div className="editor-head">
        <span className="editor-title" title={`The log of # ${room.name} as the app keeps it, as it grows`}>
          <span aria-hidden="true">📜</span> Log of # {room.name}
          {tail && <span className="live-month"> · {monthName(tail.month)}</span>} <span className="live-badge">live</span>
        </span>
        <span className="editor-actions">
          <button className="btn small icon" title="Close the log" aria-label="Close the log" onClick={onClose}>
            ×
          </button>
        </span>
      </div>
      <div className="live-log-body" ref={body} onScroll={onScroll} data-testid="live-log-body">
        {error ? (
          <div className="hint">{error}</div>
        ) : tail ? (
          <>
            {tail.cut && <div className="hint live-log-cut">The newest entries of the month.</div>}
            <MarkdownText text={shownText(tail)} />
          </>
        ) : loaded ? (
          <div className="hint">The log of # {room.name} shows here from its first entry on, and grows with every new one.</div>
        ) : null}
      </div>
    </div>
  )
}
