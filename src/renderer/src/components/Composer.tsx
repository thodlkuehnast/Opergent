import { useCallback, useEffect, useState, type KeyboardEvent } from 'react'
import { unknownMentions, type UnknownMention } from '../../../shared/mentions'
import type { LogEntry, Persona, Room, Topic } from '../../../shared/types'
import { api } from '../api'
import { VoiceButton } from '../voice/VoiceButton'
import { useMentionList } from './MentionList'
import { useNotice } from './Notices'
import { ReactionControl } from './ReactionControl'

interface Props {
  topic: Topic
  room: Room
  /** All personas, to tell an @Name of another room from a name nobody has. */
  personas: Persona[]
  /** The personas of the room. */
  inRoom: Persona[]
  /** The height of the box, which the line above it changes. */
  height: number
  /** An AI works, in any topic: “Stop all” shows. */
  running: boolean
  onStopAll(): void
  /** Your post is in the log. */
  onSent(entry: LogEntry): void
  /** The room was saved here, such as its reaction rounds. */
  onRoomChanged(): void
}

/** What the box says about an @Name that calls nobody of the room. */
function unknownText(unknown: UnknownMention<Persona>): string {
  if (unknown.elsewhere) return `${unknown.elsewhere.name} is not in this room.`
  const names = unknown.meant.map((p) => p.name.trim())
  const guess = names.length ? ` Did you mean ${names.length > 1 ? `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}` : names[0]}?` : ''
  return `Nobody in this room is called “${unknown.typed}”.${guess}`
}

/**
 * The message box. What you type is kept in here, so a key or a move of the
 * cursor draws the box again and not the posts of the room.
 */
export function Composer({ topic, room, personas, inRoom, height, running, onStopAll, onSent, onRoomChanged }: Props) {
  const notice = useNotice()
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  /** The @Names of the post you sent that call nobody: the post waits in the box. */
  const [unknown, setUnknown] = useState<UnknownMention<Persona>[]>([])
  const mentions = useMentionList(inRoom, text, setText)
  // A changed post is checked again when you send it. Without a hint, nothing changes.
  useEffect(() => setUnknown((current) => (current.length ? [] : current)), [text])

  /** Sends your post; one with an @Name that calls nobody waits in the box, unless you send it anyway. */
  const send = async (anyway = false) => {
    const message = text.trim()
    if (!message || sending) return
    if (!anyway) {
      const others = personas.filter((p) => !room.participants.includes(p.id))
      const found = unknownMentions(message, inRoom, others)
      setUnknown(found)
      if (found.length) return
    }
    setUnknown([])
    setSending(true)
    try {
      const entry = await api.log.post(topic.id, room.id, message)
      onSent(entry)
      setText('')
    } catch (err) {
      notice.error(err)
    } finally {
      setSending(false)
    }
  }

  /** Spoken text goes where the cursor is, with a space to the words around it. */
  const insertSpoken = useCallback(
    (spoken: string) => {
      const box = mentions.ref.current
      setText((current) => {
        const start = Math.min(box?.selectionStart ?? current.length, current.length)
        const end = Math.min(box?.selectionEnd ?? current.length, current.length)
        const before = current.slice(0, start)
        const after = current.slice(end)
        const lead = before && !/\s$/.test(before) ? ' ' : ''
        const tail = after && !/^\s/.test(after) ? ' ' : ''
        const caret = before.length + lead.length + spoken.length
        requestAnimationFrame(() => {
          box?.focus()
          box?.setSelectionRange(caret, caret)
        })
        return before + lead + spoken + tail + after
      })
    },
    [mentions.ref]
  )

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentions.onKeyDown(event)) return
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void send()
    }
  }

  return (
    <div className="composer">
      {mentions.list}
      <textarea
        ref={mentions.ref}
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          mentions.track(e)
        }}
        onSelect={mentions.track}
        onKeyDown={onKeyDown}
        {...mentions.textareaProps}
        placeholder={`Message # ${room.name}`}
        aria-label="Message"
        style={{ height }}
      />
      {unknown.length > 0 && (
        <div className="mention-hint" role="alert" data-testid="mention-hint">
          <span>
            {unknown.map(unknownText).join(' ')} Your post is still here.
          </span>
          <button className="btn small" onClick={() => void send(true)} disabled={sending}>
            Send anyway
          </button>
        </div>
      )}
      <div className="composer-row">
        <span className="hint">Enter sends, Shift+Enter starts a new line, @ lists the names.</span>
        <span className="composer-actions">
          <VoiceButton onText={insertSpoken} />
          {inRoom.length > 1 && <ReactionControl topicId={topic.id} room={room} personas={inRoom} onChanged={onRoomChanged} />}
          {running && (
            <button className="btn danger" onClick={onStopAll} title="Stops every AI that is working, in all topics">
              Stop all
            </button>
          )}
          <button className="btn primary" onClick={() => void send()} disabled={sending || !text.trim()}>
            Send
          </button>
        </span>
      </div>
    </div>
  )
}
