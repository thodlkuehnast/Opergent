import { Fragment, useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import type { LogEvent, MemoryFile, OpenTopicResult, Persona, Room, Topic } from '../../../shared/types'
import { api } from '../api'
import { APP_COLOR } from '../components/Avatar'
import { Chat } from '../components/Chat'
import { DeleteDialog, topicDeleteText } from '../components/DeleteDialog'
import { Explorer } from '../components/Explorer'
import { useNotice } from '../components/Notices'
import { RoomDialog } from '../components/RoomDialog'
import { TextEditor } from '../components/TextEditor'
import { TopicDialog } from '../components/TopicDialog'
import { TopicIcon } from '../components/TopicIcon'
import { WorkingLamp } from '../components/WorkingLamp'
import { loadPaneLayout, maxPaneWidth, PANE_MIN, paneColumns, resizeTarget, savePaneLayout, toggleCollapsed, type PaneId, type PaneLayout } from '../layout'
import { SplitLine, useStoredSize } from '../split'
import { useUnsaved } from '../unsaved'

interface Props {
  topicId: string
  /** Opens this room, e.g. after a click on a notification. */
  roomRequest: { roomId: string; seq: number } | null
  personas: Persona[]
  baseFolder: string
  /** The topic, for the bar at the top: when it opens and when it changes. */
  onTopic(topic: Topic): void
  onBack(): void
}

type DialogState = { kind: 'none' } | { kind: 'topic' } | { kind: 'room'; room?: Room } | { kind: 'delete' }

/** What the lower half of the rooms column shows: the rules of the room or a memory. */
type Panel = { kind: 'rules' } | { kind: 'memory'; key: string } | null

const DIVIDER = 6
const PANE_NAMES: Record<PaneId, string> = { rooms: 'Rooms', files: 'Work folder', chat: 'Chat' }

function rulesId(topicId: string, roomId: string): string {
  return `rules:${topicId}:${roomId}`
}

function memoryId(topicId: string, key: string): string {
  return `memory:${topicId}:${key}`
}

interface MemoryLabels {
  /** In the list */
  name: string
  kind: string
  /** Above the editor */
  heading: string
  /** Below the editor: who reads it */
  note: string
  color: string | null
}

function memoryLabels(file: MemoryFile, topic: Topic, rooms: Room[], personas: Persona[]): MemoryLabels {
  if (file.kind === 'decisions') {
    return {
      name: 'Decisions',
      kind: 'topic',
      heading: 'Decisions of the topic',
      note: topic.blackBox
        ? 'Black box topic: the AIs here do not read this file.'
        : 'Every AI in this topic reads this. 📌 on a post in the chat adds it here.',
      color: null
    }
  }
  if (file.kind === 'room') {
    const name = rooms.find((r) => r.id === file.owner)?.name ?? file.owner
    return {
      name: `# ${name}`,
      kind: 'room',
      heading: `Memory of # ${name}`,
      note: topic.blackBox ? 'Black box topic: the AIs here do not read this file.' : `Every AI in # ${name} reads this.`,
      color: null
    }
  }
  const persona = personas.find((p) => p.id === file.owner)
  const name = persona?.name ?? file.owner
  const blind = topic.blackBox || persona?.blackBox
  const personal = file.kind === 'persona'
  return {
    name,
    kind: personal ? 'personal' : 'in this topic',
    heading: personal ? `Memory of ${name}` : `${name} in this topic`,
    note: blind
      ? `Black box: ${name} does not read this file.`
      : personal
        ? `${name} reads this in every topic.`
        : `${name} reads this only in this topic.`,
    color: persona?.color ?? APP_COLOR
  }
}

/** The memories of the topic, below the rooms. A click opens one in the editor. */
function MemoryList({
  files,
  labels,
  active,
  onOpen
}: {
  files: MemoryFile[]
  labels(file: MemoryFile): MemoryLabels
  active: string | null
  onOpen(file: MemoryFile): void
}) {
  return (
    <div className="memory" data-testid="memory-list">
      <div className="list-head">Memory</div>
      <ul className="memory-list">
        {files.map((file) => {
          const l = labels(file)
          return (
            <li key={file.key}>
              <button
                className={`memory-item ${active === file.key ? 'active' : ''}`}
                title={file.path}
                onClick={() => onOpen(file)}
              >
                {l.color ? (
                  <span className="dot" style={{ background: l.color }} aria-hidden="true" />
                ) : (
                  <span className="memory-icon" aria-hidden="true">
                    {file.kind === 'decisions' ? '📌' : '#'}
                  </span>
                )}
                <span className="memory-name">{file.kind === 'room' ? l.name.replace(/^# /, '') : l.name}</span>
                <span className="memory-kind">{l.kind}</span>
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** The memory a note of an AI went to, as its key in the memory list; its own memory counts in every topic. */
function noteKey(event: LogEvent, topicId: string): string | null {
  const { entry } = event
  if (entry.kind !== 'memory' || entry.memory?.action !== 'note') return null
  if (entry.memory.target === 'personal') return `persona:${entry.author}`
  if (event.topicId !== topicId) return null
  if (entry.memory.target === 'topic') return `topic:${entry.author}`
  if (entry.memory.target === 'room') return `room:${event.roomId}`
  return null
}

/** A memory file in the editor, below the lists. */
function MemoryEditor({ topic, file, labels, onClose }: { topic: Topic; file: MemoryFile; labels: MemoryLabels; onClose(): void }) {
  // A memory changes when an AI keeps a note in it, the archivist condenses it or it is cleared;
  // the decisions when a post is pinned or an AI records one.
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    const bump = () => setRefresh((n) => n + 1)
    const offLog = api.log.onEntry((event) => {
      if (noteKey(event, topic.id) === file.key) bump()
    })
    const offChange = api.memory.onChange((change) => {
      if (change.key === file.key && (change.topicId === null || change.topicId === topic.id)) bump()
    })
    const offClear = file.kind === 'persona' || file.kind === 'topic' ? api.memory.onClear(bump) : null
    const offDecisions =
      file.kind === 'decisions'
        ? api.decisions.onChange((topicId) => {
            if (topicId === topic.id) bump()
          })
        : null
    return () => {
      offLog()
      offChange()
      offClear?.()
      offDecisions?.()
    }
  }, [topic.id, file.key, file.kind])
  const load = useCallback(async () => {
    const text = await api.memory.read(topic.id, file.key)
    return { text: text.text, version: text.modified }
  }, [topic.id, file.key])
  const save = useCallback(
    async (text: string) => {
      const saved = await api.memory.write(topic.id, file.key, text)
      return { text: saved.text, version: saved.modified }
    },
    [topic.id, file.key]
  )
  return (
    <>
      <TextEditor
        id={memoryId(topic.id, file.key)}
        label={labels.heading}
        heading={labels.heading}
        load={load}
        save={save}
        refresh={refresh}
        placeholder="Empty so far."
        actions={
          <button className="btn small icon" title="Close" aria-label="Close the memory" onClick={onClose}>
            ×
          </button>
        }
      />
      <div className="hint room-rules-note" title={file.path}>
        {labels.note}
      </div>
    </>
  )
}

/** The rules of a room, below the room list. The AIs of the room read them. */
function RoomRules({ topic, room, onClose }: { topic: Topic; room: Room; onClose(): void }) {
  const load = useCallback(async () => {
    const text = (await api.rooms.rules(topic.id, room.id)).replace(/\n$/, '')
    return { text, version: text }
  }, [topic.id, room.id])
  const save = useCallback(
    async (text: string) => {
      const saved = (await api.rooms.saveRules(topic.id, room.id, text)).replace(/\n$/, '')
      return { text: saved, version: saved }
    },
    [topic.id, room.id]
  )
  return (
    <>
      <TextEditor
        id={rulesId(topic.id, room.id)}
        label={`Rules of # ${room.name}`}
        heading={<>Rules of # {room.name}</>}
        load={load}
        save={save}
        placeholder={'Rules for this room. Every AI in it reads them, e.g.\n- Answer in three sentences at most.'}
        actions={
          <button className="btn small icon" title="Close the rules" aria-label="Close the rules" onClick={onClose}>
            ×
          </button>
        }
      />
      {topic.blackBox && <div className="hint room-rules-note">Black box topic: the AIs here do not read these rules.</div>}
    </>
  )
}

export function WorkspaceView({ topicId, roomRequest, personas, baseFolder, onTopic, onBack }: Props) {
  const notice = useNotice()
  const unsaved = useUnsaved()
  const [data, setData] = useState<OpenTopicResult | null>(null)
  const [roomId, setRoomId] = useState<string | null>(roomRequest?.roomId ?? null)
  const [panel, setPanel] = useState<Panel>(null)
  const [memory, setMemory] = useState<MemoryFile[]>([])
  const [panelShare, setPanelShare] = useStoredSize('rooms-panel', 0.5, 0.1, 0.9)
  const listBody = useRef<HTMLDivElement>(null)
  const panelBody = useRef<HTMLDivElement>(null)
  const [dialog, setDialog] = useState<DialogState>({ kind: 'none' })
  const [layout, setLayout] = useState<PaneLayout>(loadPaneLayout)
  const [dragging, setDragging] = useState<PaneId | null>(null)
  const [dropTarget, setDropTarget] = useState<PaneId | null>(null)
  const grid = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (roomRequest) setRoomId(roomRequest.roomId)
  }, [roomRequest])

  useEffect(() => savePaneLayout(layout), [layout])

  const reload = useCallback(async () => {
    try {
      const result = await api.topics.open(topicId)
      const files = await api.memory.list(topicId)
      setData(result)
      setMemory(files)
      setPanel((current) => (current?.kind === 'memory' && !files.some((f) => f.key === current.key) ? null : current))
      onTopic(result.topic)
      setRoomId((current) => (current && result.rooms.some((r) => r.id === current) ? current : result.rooms[0]?.id ?? null))
    } catch (err) {
      notice.error(err)
      onBack()
    }
  }, [topicId, notice, onTopic, onBack])

  useEffect(() => {
    void reload()
  }, [reload])

  // The archivist gives a new topic its icon a little later.
  useEffect(
    () =>
      api.topics.onChange((changed) => {
        if (changed.id !== topicId) return
        setData((current) => (current ? { ...current, topic: changed } : current))
        onTopic(changed)
      }),
    [topicId, onTopic]
  )

  if (!data) return null
  const { topic, rooms } = data
  const room = rooms.find((r) => r.id === roomId) ?? rooms[0]

  /** Deletes the topic for good or archives it, then back to the topics. */
  const remove = async (how: 'delete' | 'archive') => {
    try {
      await (how === 'delete' ? api.topics.delete(topic.id) : api.topics.archive(topic.id))
      setDialog({ kind: 'none' })
      notice.info(how === 'delete' ? 'Topic deleted.' : 'Topic archived.')
      onBack()
    } catch (err) {
      notice.error(err)
    }
  }

  /** Unsaved changes in the lower half are not lost without asking. */
  const leavePanel = async (): Promise<boolean> => {
    if (!panel) return true
    const id = panel.kind === 'rules' ? (room ? rulesId(topic.id, room.id) : null) : memoryId(topic.id, panel.key)
    return id === null || unsaved.confirmDiscard([id])
  }

  /** A click on a room shows its rules below the lists; a second click hides them. */
  const clickRoom = async (target: Room) => {
    if (!(await leavePanel())) return
    if (room && target.id === room.id && panel?.kind === 'rules') {
      setPanel(null)
      return
    }
    setRoomId(target.id)
    setPanel({ kind: 'rules' })
  }

  /** A click on a memory opens it below the lists; a second click closes it. */
  const clickMemory = async (file: MemoryFile) => {
    if (!(await leavePanel())) return
    setPanel(panel?.kind === 'memory' && panel.key === file.key ? null : { kind: 'memory', key: file.key })
  }

  const closePanel = async () => {
    if (await leavePanel()) setPanel(null)
  }

  const labels = (file: MemoryFile) => memoryLabels(file, topic, rooms, personas)
  const openMemory = panel?.kind === 'memory' ? memory.find((f) => f.key === panel.key) ?? null : null
  const panelContent: ReactNode =
    panel?.kind === 'rules' && room ? (
      <RoomRules key={room.id} topic={topic} room={room} onClose={() => void closePanel()} />
    ) : openMemory ? (
      <MemoryEditor key={openMemory.key} topic={topic} file={openMemory} labels={labels(openMemory)} onClose={() => void closePanel()} />
    ) : null

  // ------------------------------------------------------------ moving and sizing the windows

  /**
   * Drags the line between two windows: the nearest open window on the side
   * away from the chat changes its width, so that the line follows the mouse.
   * While the chat is collapsed, the work folder or the rooms take its place.
   */
  const startResize = (index: number) => (event: ReactPointerEvent<HTMLDivElement>) => {
    const target = resizeTarget(layout, index)
    if (!target) return
    const { pane, sign } = target
    const startX = event.clientX
    const startWidth = layout.widths[pane]
    const max = maxPaneWidth(layout, pane, grid.current?.clientWidth ?? window.innerWidth, DIVIDER)
    const line = event.currentTarget
    line.setPointerCapture(event.pointerId)
    line.classList.add('active')
    const onMove = (e: PointerEvent) => {
      const width = Math.round(Math.min(max, Math.max(PANE_MIN[pane], startWidth + sign * (e.clientX - startX))))
      setLayout((current) => ({ ...current, widths: { ...current.widths, [pane]: width } }))
    }
    const onUp = () => {
      line.classList.remove('active')
      line.removeEventListener('pointermove', onMove)
      line.removeEventListener('pointerup', onUp)
      line.removeEventListener('pointercancel', onUp)
    }
    line.addEventListener('pointermove', onMove)
    line.addEventListener('pointerup', onUp)
    line.addEventListener('pointercancel', onUp)
  }

  /** Collapses a window to a narrow bar, or opens it again as it was. */
  const toggle = (pane: PaneId) =>
    setLayout((current) => toggleCollapsed(current, pane, grid.current?.clientWidth ?? window.innerWidth, DIVIDER))

  /** Drops a window on another one: the two swap places. */
  const drop = (target: PaneId) => {
    if (!dragging || dragging === target) return
    setLayout((current) => {
      const order = [...current.order]
      const a = order.indexOf(dragging)
      const b = order.indexOf(target)
      ;[order[a], order[b]] = [order[b], order[a]]
      return { ...current, order }
    })
    setDragging(null)
    setDropTarget(null)
  }

  const grip = (pane: PaneId): ReactNode => (
    <span
      className="grip"
      draggable
      title={`Drag to move the window “${PANE_NAMES[pane]}”`}
      aria-label={`Move ${PANE_NAMES[pane]}`}
      data-testid={`grip-${pane}`}
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', pane)
        e.dataTransfer.effectAllowed = 'move'
        setDragging(pane)
      }}
      onDragEnd={() => {
        setDragging(null)
        setDropTarget(null)
      }}
    >
      ⠿
    </span>
  )

  // The last open window cannot be collapsed.
  const lastOpen = layout.collapsed.length === layout.order.length - 1

  /** At the start of the head of a window: ⠿ to move it, – to collapse it. */
  const controls = (pane: PaneId): ReactNode => (
    <>
      {grip(pane)}
      <button
        className="btn small icon"
        title={lastOpen ? 'One window stays open' : `Collapse the window “${PANE_NAMES[pane]}” to a narrow bar`}
        aria-label={`Collapse ${PANE_NAMES[pane]}`}
        data-testid={`collapse-${pane}`}
        disabled={lastOpen}
        onClick={() => toggle(pane)}
      >
        –
      </button>
    </>
  )

  /** A collapsed window: a narrow bar with its name, which opens it again; ⠿ still moves it. */
  const bar = (pane: PaneId): ReactNode => (
    <div className="pane-bar">
      {grip(pane)}
      <button
        className="pane-expand"
        title={`Open the window “${PANE_NAMES[pane]}” again`}
        aria-label={`Expand ${PANE_NAMES[pane]}`}
        data-testid={`expand-${pane}`}
        onClick={() => toggle(pane)}
      >
        <span aria-hidden="true">+</span>
        <span className="pane-bar-name">{PANE_NAMES[pane]}</span>
      </button>
    </div>
  )

  const columns = paneColumns(layout, DIVIDER)

  const renderPane = (pane: PaneId): ReactNode => {
    switch (pane) {
      case 'rooms':
        return (
          <>
            <div className="topic-title">
              <h2>
                <TopicIcon topic={topic} size="md" />
                <span>{topic.title}</span>
              </h2>
              {topic.blackBox && <span className="badge">Black box</span>}
              <button
                className="link"
                onClick={async () => {
                  // Fresh data: “Always allow” on an approval card may have changed the topic.
                  await reload()
                  setDialog({ kind: 'topic' })
                }}
              >
                Edit topic
              </button>
            </div>
            <div className="column-head">
              {controls('rooms')}
              <h2>Rooms</h2>
              <button className="btn small icon" title="New room" aria-label="New room" onClick={() => setDialog({ kind: 'room' })}>
                +
              </button>
            </div>
            <div
              className={`column-body ${panelContent ? 'half' : ''}`}
              ref={listBody}
              style={panelContent ? { flex: `${1 - panelShare} 1 0` } : undefined}
            >
              <ul className="room-list">
                {rooms.map((r) => (
                  <li key={r.id}>
                    <button
                      className={`room-item ${r.id === room?.id ? 'active' : ''}`}
                      onClick={() => void clickRoom(r)}
                      title={
                        r.id === room?.id
                          ? panel?.kind === 'rules'
                            ? 'Hide the rules of this room'
                            : 'Show the rules of this room'
                          : undefined
                      }
                    >
                      <span className="room-hash">#</span>
                      <span>{r.name}</span>
                      <WorkingLamp topicId={topicId} roomId={r.id} testId="room-working" />
                      <span className="count" title="Participants">
                        {r.participants.length}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
              <MemoryList files={memory} labels={labels} active={openMemory?.key ?? null} onOpen={(f) => void clickMemory(f)} />
            </div>
            {panelContent && (
              <>
                <SplitLine
                  label="Drag to change the height of the lower window"
                  testId="split-rooms"
                  upper={() => listBody.current}
                  lower={() => panelBody.current}
                  onShare={setPanelShare}
                />
                <div className="side-panel" ref={panelBody} style={{ flex: `${panelShare} 1 0` }}>
                  {panelContent}
                </div>
              </>
            )}
          </>
        )
      case 'files':
        return <Explorer topic={topic} room={room} controls={controls('files')} />
      case 'chat':
        return room ? (
          <Chat
            topic={topic}
            room={room}
            rooms={rooms}
            personas={personas}
            controls={controls('chat')}
            onEditRoom={() => setDialog({ kind: 'room', room })}
            onRoomChanged={() => void reload()}
          />
        ) : null
    }
  }

  return (
    <div className="workspace" ref={grid} style={{ gridTemplateColumns: columns }}>
      {layout.order.map((pane, index) => {
        const collapsed = layout.collapsed.includes(pane)
        // A line next to collapsed windows only may have nothing to resize.
        const sizing = index > 0 && resizeTarget(layout, index) !== null
        return (
          <Fragment key={pane}>
            {index > 0 && (
              <div
                className={`divider ${sizing ? '' : 'fixed'}`}
                role="separator"
                aria-orientation="vertical"
                aria-label={sizing ? 'Drag to change the width' : undefined}
                data-testid={`divider-${index}`}
                onPointerDown={sizing ? startResize(index) : undefined}
              />
            )}
            <div
              className={`column ${pane === 'rooms' ? 'rooms' : ''} ${collapsed ? 'collapsed' : ''} ${dropTarget === pane ? 'drop-target' : ''}`}
              data-pane={pane}
              onDragOver={(e) => {
                if (!dragging || dragging === pane) return
                e.preventDefault()
                setDropTarget(pane)
              }}
              onDragLeave={() => setDropTarget((current) => (current === pane ? null : current))}
              onDrop={(e) => {
                e.preventDefault()
                drop(pane)
              }}
            >
              {collapsed && bar(pane)}
              {renderPane(pane)}
            </div>
          </Fragment>
        )
      })}
      {dialog.kind === 'delete' && (
        <DeleteDialog
          title={`Delete topic “${topic.title}”?`}
          text={topicDeleteText}
          onDelete={() => remove('delete')}
          onArchive={() => remove('archive')}
          onCancel={() => setDialog({ kind: 'none' })}
        />
      )}
      {dialog.kind === 'topic' && (
        <TopicDialog
          topic={topic}
          personas={personas}
          baseFolder={baseFolder}
          onClose={() => setDialog({ kind: 'none' })}
          onSaved={() => {
            setDialog({ kind: 'none' })
            void reload()
          }}
          onDelete={() => setDialog({ kind: 'delete' })}
        />
      )}
      {dialog.kind === 'room' && (
        <RoomDialog
          topic={topic}
          room={dialog.room}
          personas={personas}
          onClose={() => setDialog({ kind: 'none' })}
          onSaved={(saved) => {
            setDialog({ kind: 'none' })
            setRoomId(saved.id)
            void reload()
          }}
        />
      )}
    </div>
  )
}
