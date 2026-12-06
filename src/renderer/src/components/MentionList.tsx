import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type JSX,
  type KeyboardEvent,
  type RefObject,
  type TextareaHTMLAttributes
} from 'react'
import { mentionAt, mentionChoices } from '../../../shared/mentions'
import type { Persona } from '../../../shared/types'
import { Avatar } from './Avatar'

interface MentionList {
  /** For the message box. */
  ref: RefObject<HTMLTextAreaElement | null>
  /** The list above the message box while a name is being typed after @. */
  list: JSX.Element | null
  /** Arrow keys, Enter, Tab and Escape while the list is open; true when the list took the key. */
  onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): boolean
  /** Follows the cursor of the message box. */
  track(event: { currentTarget: HTMLTextAreaElement }): void
  textareaProps: TextareaHTMLAttributes<HTMLTextAreaElement>
}

/**
 * The names of the room after @ in the message box. Every letter narrows them down;
 * a click, Enter or Tab writes the chosen name, Escape closes the list, and you may
 * always write the name to the end yourself.
 */
export function useMentionList(people: Persona[], text: string, setText: (text: string) => void): MentionList {
  const ref = useRef<HTMLTextAreaElement>(null)
  const [cursor, setCursor] = useState(0)
  const [active, setActive] = useState(0)
  // The @ whose list you closed with Escape: it stays closed until you type a new @.
  const [closedAt, setClosedAt] = useState<number | null>(null)
  const nextCursor = useRef<number | null>(null)

  const mention = mentionAt(text, cursor)
  const choices = mention && mention.start !== closedAt ? mentionChoices(mention.query, people) : []
  const open = choices.length > 0
  const index = Math.min(active, Math.max(0, choices.length - 1))

  const noMention = mention === null
  useEffect(() => {
    if (noMention) setClosedAt(null)
  }, [noMention])
  useEffect(() => setActive(0), [mention?.start, mention?.query])

  // After a name was chosen, the cursor goes behind it.
  useLayoutEffect(() => {
    const box = ref.current
    if (!box || nextCursor.current === null) return
    box.focus()
    box.setSelectionRange(nextCursor.current, nextCursor.current)
    nextCursor.current = null
  }, [text])

  const choose = (person: Persona) => {
    if (!mention) return
    const at = ref.current?.selectionStart ?? cursor
    const before = text.slice(0, mention.start)
    const after = text.slice(at)
    const name = `@${person.name.trim()}`
    const next = after.startsWith(' ') ? before + name + after : `${before}${name} ${after}`
    const position = before.length + name.length + 1
    nextCursor.current = position
    setCursor(position)
    setText(next)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (!open || !mention || event.nativeEvent.isComposing) return false
    switch (event.key) {
      case 'ArrowDown':
        setActive((index + 1) % choices.length)
        break
      case 'ArrowUp':
        setActive((index - 1 + choices.length) % choices.length)
        break
      case 'Enter':
      case 'Tab':
        if (event.shiftKey) return false
        choose(choices[index])
        break
      case 'Escape':
        setClosedAt(mention.start)
        break
      default:
        return false
    }
    event.preventDefault()
    event.stopPropagation()
    return true
  }

  const list = open ? (
    <ul className="mention-list" role="listbox" id="mention-list" aria-label="Names in this room">
      {choices.map((person, i) => (
        <li
          key={person.id}
          id={`mention-${person.id}`}
          role="option"
          aria-selected={i === index}
          className={i === index ? 'active' : undefined}
          // Keeps the cursor in the message box.
          onMouseDown={(e) => {
            e.preventDefault()
            choose(person)
          }}
          onMouseEnter={() => setActive(i)}
        >
          <Avatar name={person.name} color={person.color} provider={person.provider} />
          <span className="mention-name">{person.name}</span>
          {person.title && <span className="mention-note">{person.title}</span>}
        </li>
      ))}
    </ul>
  ) : null

  return {
    ref,
    list,
    onKeyDown,
    track: (event) => setCursor(event.currentTarget.selectionStart),
    textareaProps: {
      'aria-autocomplete': 'list',
      'aria-controls': open ? 'mention-list' : undefined,
      'aria-activedescendant': open ? `mention-${choices[index].id}` : undefined
    }
  }
}
