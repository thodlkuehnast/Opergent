import { useEffect, useRef, useState } from 'react'
import { MAX_CIRCLES, MAX_REACTIONS } from '../../../shared/defaults'
import type { Persona, Room } from '../../../shared/types'
import { api } from '../api'
import { Avatar } from './Avatar'
import { useNotice } from './Notices'

interface Limits {
  all: number
  by: Record<string, number>
}

/** The circle of the room: on or off, the order of the AIs, the ones that sit out and how many times it goes round. */
interface Course {
  circle: boolean
  order: string[]
  out: string[]
  circles: number
}

function courseOf(room: Room): Course {
  return { circle: room.circle, order: room.circleOrder, out: room.circleOut, circles: room.circles }
}

interface Props {
  topicId: string
  room: Room
  /** The AIs of the room. */
  personas: Persona[]
  /** The room was saved with new numbers. */
  onChanged(): void
}

interface StepperProps {
  value: number
  label: string
  text?: string
  min?: number
  max?: number
  onChange(value: number): void
}

function Stepper({ value, label, text, min = 0, max = MAX_REACTIONS, onChange }: StepperProps) {
  return (
    <span className="stepper" role="group" aria-label={label}>
      <button type="button" aria-label={`Fewer: ${label}`} disabled={value <= min} onClick={() => onChange(value - 1)}>
        ▼
      </button>
      <span className="stepper-value">{text ?? value}</span>
      <button type="button" aria-label={`More: ${label}`} disabled={value >= max} onClick={() => onChange(value + 1)}>
        ▲
      </button>
    </span>
  )
}

/**
 * How the AIs of the room answer your post, next to Send. All at once: ▲▼ sets how
 * many reaction rounds follow, for every AI, and a click on “Reactions” for each AI
 * on its own; it counts from the next reaction round on. In a circle: they answer one
 * after another, ▲▼ sets how many times the circle goes round, and a click on
 * “Circle” shows the order, who takes part and who starts; it counts from your next
 * post on. Saved for the room right away.
 */
export function ReactionControl({ topicId, room, personas, onChanged }: Props) {
  const notice = useNotice()
  const [limits, setLimits] = useState<Limits>({ all: room.reactions, by: room.reactionsBy })
  const [course, setCourse] = useState<Course>(courseOf(room))
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)

  const saved = JSON.stringify([room.reactions, room.reactionsBy])
  useEffect(() => setLimits({ all: room.reactions, by: room.reactionsBy }), [room.id, saved]) // eslint-disable-line react-hooks/exhaustive-deps
  const savedCourse = JSON.stringify(courseOf(room))
  useEffect(() => setCourse(courseOf(room)), [room.id, savedCourse]) // eslint-disable-line react-hooks/exhaustive-deps

  // A click outside or Escape closes the list.
  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  const save = (next: Limits) => {
    setLimits(next)
    api.rooms
      .reactions(topicId, room.id, next)
      .then(onChanged)
      .catch((err) => {
        notice.error(err)
        setLimits({ all: room.reactions, by: room.reactionsBy })
      })
  }
  const clamp = (n: number) => Math.max(0, Math.min(MAX_REACTIONS, n))
  const of = (id: string) => limits.by[id] ?? limits.all
  // ▲▼ for every AI gives all the same number.
  const setAll = (n: number) => save({ all: clamp(n), by: {} })
  const setOne = (id: string, n: number) => {
    const by = { ...limits.by }
    const value = clamp(n)
    if (value === limits.all) delete by[id]
    else by[id] = value
    save({ all: limits.all, by })
  }

  const values = personas.map((p) => of(p.id))
  const low = Math.min(...values)
  const high = Math.max(...values)
  const text = low === high ? String(low) : `${low}–${high}`

  const saveCourse = (next: Course) => {
    setCourse(next)
    api.rooms
      .course(topicId, room.id, next)
      .then(onChanged)
      .catch((err) => {
        notice.error(err)
        setCourse(courseOf(room))
      })
  }
  // The AIs of the room in the order of the circle; the first one starts.
  const ordered = [
    ...course.order.map((id) => personas.find((p) => p.id === id)).filter((p): p is Persona => p !== undefined),
    ...personas.filter((p) => !course.order.includes(p.id))
  ]
  const taking = ordered.filter((p) => !course.out.includes(p.id))
  const move = (id: string, by: number) => {
    const ids = ordered.map((p) => p.id)
    const from = ids.indexOf(id)
    const to = from + by
    if (from < 0 || to < 0 || to >= ids.length) return
    ;[ids[from], ids[to]] = [ids[to], ids[from]]
    saveCourse({ ...course, order: ids })
  }
  const takePart = (id: string, on: boolean) =>
    saveCourse({ ...course, out: on ? course.out.filter((other) => other !== id) : [...course.out.filter((other) => other !== id), id] })
  const setCircles = (n: number) => saveCourse({ ...course, circles: Math.max(1, Math.min(MAX_CIRCLES, n)) })

  return (
    <div className="reactions" ref={box}>
      <button
        type="button"
        className="reactions-toggle"
        aria-expanded={open}
        title={
          course.circle
            ? 'The AIs answer one after another, and how many times the circle goes round. A click shows the order.'
            : 'How many reaction rounds the AIs take after your post. A click shows each AI.'
        }
        onClick={() => setOpen((o) => !o)}
      >
        {course.circle ? 'Circle' : 'Reactions'}
      </button>
      {course.circle ? (
        <Stepper value={course.circles} min={1} max={MAX_CIRCLES} label="Times the circle goes round" onChange={setCircles} />
      ) : (
        <Stepper value={limits.all} label="Reaction rounds of every AI" text={text} onChange={setAll} />
      )}
      {open && (
        <div className="reactions-popover" role="dialog" aria-label={course.circle ? 'Circle' : 'Reaction rounds'}>
          <div className="reactions-course" role="radiogroup" aria-label="How the AIs answer your post">
            <label>
              <input type="radio" name={`course-${room.id}`} checked={!course.circle} onChange={() => saveCourse({ ...course, circle: false })} />
              All at once
            </label>
            <label>
              <input type="radio" name={`course-${room.id}`} checked={course.circle} onChange={() => saveCourse({ ...course, circle: true })} />
              Circle
            </label>
          </div>
          {course.circle ? (
            <>
              <div className="hint">
                The AIs answer one after another, from the top, and each one reads the answers before it. Only the ticked ones take part. From
                your next post on.
              </div>
              <div className="reactions-row reactions-all">
                <span className="reactions-name">Times round</span>
                <Stepper value={course.circles} min={1} max={MAX_CIRCLES} label="Times the circle goes round, in the list" onChange={setCircles} />
              </div>
              <ol className="circle-list" aria-label="Order of the circle">
                {ordered.map((p, i) => {
                  const takes = !course.out.includes(p.id)
                  return (
                    <li className={`reactions-row ${takes ? '' : 'sits-out'}`} key={p.id}>
                      <input
                        type="checkbox"
                        aria-label={`${p.name} takes part`}
                        checked={takes}
                        // The last one that takes part stays in.
                        disabled={takes && taking.length <= 1}
                        onChange={(e) => takePart(p.id, e.target.checked)}
                      />
                      <Avatar name={p.name} color={p.color} provider={p.provider} />
                      <span className="reactions-name">{p.name}</span>
                      <span className="circle-move">
                        <button type="button" aria-label={`${p.name} earlier`} disabled={i === 0} onClick={() => move(p.id, -1)}>
                          ↑
                        </button>
                        <button type="button" aria-label={`${p.name} later`} disabled={i === ordered.length - 1} onClick={() => move(p.id, 1)}>
                          ↓
                        </button>
                      </span>
                    </li>
                  )
                })}
              </ol>
            </>
          ) : (
            <>
              <div className="hint">How often each AI reacts after your post; 0 means no reaction. From the next round on.</div>
              <div className="reactions-row reactions-all">
                <span className="reactions-name">Every AI</span>
                <Stepper value={limits.all} label="Reaction rounds of every AI in the list" onChange={setAll} />
              </div>
              {personas.map((p) => (
                <div className="reactions-row" key={p.id}>
                  <Avatar name={p.name} color={p.color} provider={p.provider} />
                  <span className="reactions-name">{p.name}</span>
                  <Stepper value={of(p.id)} label={`Reaction rounds of ${p.name}`} onChange={(n) => setOne(p.id, n)} />
                </div>
              ))}
            </>
          )}
        </div>
      )}
    </div>
  )
}
