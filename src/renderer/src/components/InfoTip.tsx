// A small ⓘ that explains something: pointing at it, or moving the focus onto
// it, shows the text in a box beside it, always within the window. The box
// stays while the mouse moves onto it; Escape, a click elsewhere or scrolling
// closes it, and so does another ⓘ, so that one box is open at a time.

import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'

const GAP = 6
const MARGIN = 8

/** The box that is open now. */
let current: { close(): void } | null = null

/**
 * Where the box goes: at the height of the mark, to the left of it, or of the
 * part it is in, so that it covers nothing there; to the right when there is
 * no room; else below or above the mark.
 */
function placeBox(at: DOMRect, part: DOMRect, width: number, height: number): { left: number; top: number } {
  const across = window.innerWidth
  const down = window.innerHeight
  const top = Math.max(MARGIN, Math.min(at.top - 8, down - height - MARGIN))
  if (part.left - GAP - width >= MARGIN) return { left: part.left - GAP - width, top }
  if (part.right + GAP + width <= across - MARGIN) return { left: part.right + GAP, top }
  const left = Math.max(MARGIN, Math.min(at.left + at.width / 2 - width / 2, across - width - MARGIN))
  const below = at.bottom + GAP
  return { left, top: below + height <= down - MARGIN ? below : Math.max(MARGIN, at.top - GAP - height) }
}

export function InfoTip({ label, beside, children }: { label: string; beside?: RefObject<HTMLElement | null>; children: ReactNode }) {
  const id = useId()
  const mark = useRef<HTMLButtonElement>(null)
  const box = useRef<HTMLDivElement>(null)
  const timer = useRef<number | undefined>(undefined)
  const [open, setOpen] = useState(false)
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null)
  const self = useRef({ close: () => setOpen(false) })

  const show = () => {
    window.clearTimeout(timer.current)
    if (current && current !== self.current) current.close()
    current = self.current
    setOpen(true)
  }
  // A moment's grace, so that the mouse can move from the mark onto the box.
  const hide = () => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setOpen(false), 150)
  }

  useLayoutEffect(() => {
    if (!open) {
      setPlace(null)
      return
    }
    const at = mark.current?.getBoundingClientRect()
    const el = box.current
    if (at && el) setPlace(placeBox(at, beside?.current?.getBoundingClientRect() ?? at, el.offsetWidth, el.offsetHeight))
  }, [open, beside])

  useEffect(() => {
    if (!open) return
    const close = () => setOpen(false)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    const onPointer = (e: PointerEvent) => {
      const target = e.target as Node
      if (!mark.current?.contains(target) && !box.current?.contains(target)) close()
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('pointerdown', onPointer)
    window.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('pointerdown', onPointer)
      window.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [open])

  useEffect(() => {
    const me = self.current
    return () => {
      window.clearTimeout(timer.current)
      if (current === me) current = null
    }
  }, [])

  return (
    <>
      <button
        ref={mark}
        type="button"
        className="info-tip"
        aria-label={label}
        aria-describedby={open ? id : undefined}
        aria-expanded={open}
        onMouseEnter={show}
        onMouseLeave={hide}
        onFocus={show}
        onBlur={(e) => !box.current?.contains(e.relatedTarget as Node | null) && hide()}
        onClick={show}
      >
        i
      </button>
      {open &&
        createPortal(
          <div
            ref={box}
            id={id}
            role="tooltip"
            className="info-tip-box"
            // Focusable, so that a click into it, such as to select a path, keeps it open.
            tabIndex={-1}
            style={place ? { left: place.left, top: place.top } : { left: 0, top: 0, visibility: 'hidden' }}
            onMouseEnter={show}
            onMouseLeave={hide}
            onBlur={(e) => e.relatedTarget !== mark.current && hide()}
          >
            {children}
          </div>,
          document.body
        )}
    </>
  )
}

/** A text with `names of files` in code type. */
export function WithCode({ text }: { text: string }) {
  return (
    <>
      {text.split('`').map((part, i) => (i % 2 === 1 ? <code key={i}>{part}</code> : <Fragment key={i}>{part}</Fragment>))}
    </>
  )
}
