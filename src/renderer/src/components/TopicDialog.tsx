import { useEffect, useRef, useState } from 'react'
import { DEFAULT_INTER_ROOM_ROUNDS, INTER_ROOM_ROUNDS, interRoomRounds } from '../../../shared/defaults'
import type { InterRoomRounds, ParticipantData, Persona, Topic, TopicIconChoice, TopicInput } from '../../../shared/types'
import { api } from '../api'
import { personaLabel } from './Avatar'
import { Confirm } from './Confirm'
import { Dialog } from './Dialog'
import { IconField } from './IconField'
import { useNotice } from './Notices'
import { RuleList } from './RuleList'

interface Props {
  topic?: Topic
  personas: Persona[]
  baseFolder: string
  onClose(): void
  onSaved(topic: Topic): void
  /** Delete or archive the topic. */
  onDelete?(): void
}

function hasData(d: ParticipantData | undefined): boolean {
  return !!d && (d.memory || d.sessions > 0 || d.posts > 0)
}

/** What a former participant left behind, for its row. */
function dataHint(d: ParticipantData | undefined): string {
  if (!d) return 'Data kept'
  const parts: string[] = []
  if (d.memory) parts.push('memory')
  if (d.sessions) parts.push(d.sessions === 1 ? '1 session' : `${d.sessions} sessions`)
  if (d.posts) parts.push(d.posts === 1 ? '1 post' : `${d.posts} posts`)
  return parts.length ? `Left the topic · kept: ${parts.join(', ')}` : 'Left the topic · data kept'
}

/**
 * Participants of a topic: + adds AIs from a list, × removes them. An AI that
 * already took part turns grey and moves down, its data stays. A second × on
 * a grey AI deletes its data in the topic for good, after a warning.
 */
function ParticipantPicker({
  personas,
  participants,
  former,
  data,
  onAdd,
  onRemove
}: {
  personas: Persona[]
  participants: string[]
  former: string[]
  data: Map<string, ParticipantData>
  onAdd(id: string): void
  onRemove(id: string): void
}) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const available = personas.filter((p) => !participants.includes(p.id))

  useEffect(() => {
    if (!open) return
    const onDown = (event: MouseEvent) => {
      if (box.current && !box.current.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setOpen(false)
      }
    }
    window.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [open])

  useEffect(() => {
    if (available.length === 0) setOpen(false)
  }, [available.length])

  const row = (id: string, grey: boolean) => {
    const p = personas.find((x) => x.id === id)
    if (!p) return null
    return (
      <li key={id} className={`participant ${grey ? 'former' : ''}`} data-testid={`participant-${id}`}>
        <span className="dot" style={{ background: p.color }} />
        <span className="participant-name">
          {personaLabel(p)}
          {grey && <span className="faint participant-note">{dataHint(data.get(id))}</span>}
        </span>
        <button
          className="remove"
          title={grey ? `Delete ${p.name}'s data in this topic for good` : `Remove ${p.name}`}
          aria-label={grey ? `Delete ${p.name} for good` : `Remove ${p.name}`}
          onClick={() => onRemove(id)}
        >
          ×
        </button>
      </li>
    )
  }

  if (personas.length === 0) return <div className="hint">Create personas first.</div>
  return (
    <div className="participant-picker" ref={box}>
      {participants.length + former.length > 0 ? (
        <ul className="participant-list">
          {participants.map((id) => row(id, false))}
          {former.filter((id) => !participants.includes(id)).map((id) => row(id, true))}
        </ul>
      ) : (
        <div className="hint">No participants yet.</div>
      )}
      <button
        type="button"
        className="btn small add-participant"
        onClick={() => setOpen((o) => !o)}
        disabled={available.length === 0}
        aria-expanded={open}
      >
        + Add participant
      </button>
      {open && (
        <ul className="participant-menu" role="listbox" aria-label="AI profiles">
          {available.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                role="option"
                aria-selected={false}
                onClick={() => {
                  onAdd(p.id)
                  setOpen(false)
                }}
              >
                <span className="dot" style={{ background: p.color }} />
                <span>{personaLabel(p)}</span>
                <span className="faint">{former.includes(p.id) ? 'was here' : p.model}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function TopicDialog({ topic, personas, baseFolder, onClose, onSaved, onDelete }: Props) {
  const notice = useNotice()
  const [title, setTitle] = useState(topic?.title ?? '')
  const [description, setDescription] = useState(topic?.description ?? '')
  const [participants, setParticipants] = useState<string[]>(topic?.participants ?? [])
  const [former, setFormer] = useState<string[]>(topic?.formerParticipants ?? [])
  const [deleteData, setDeleteData] = useState<string[]>([])
  const [data, setData] = useState<Map<string, ParticipantData>>(new Map())
  const [confirmDelete, setConfirmDelete] = useState<Persona | null>(null)
  const [blackBox, setBlackBox] = useState(topic?.blackBox ?? false)
  const [customFolder, setCustomFolder] = useState(topic?.workFolder ?? '')
  const [useDefault, setUseDefault] = useState(!topic)
  const [alwaysAllowed, setAlwaysAllowed] = useState<string[]>(topic?.alwaysAllowed ?? [])
  const [interRoom, setInterRoom] = useState(topic?.interRoom ?? false)
  const [rounds, setRounds] = useState<InterRoomRounds>(topic?.interRoomRounds ?? DEFAULT_INTER_ROOM_ROUNDS)
  // Null until you change the icon here: the topic keeps its own, also one the archivist gives it meanwhile.
  const [icon, setIcon] = useState<TopicIconChoice | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!topic) return
    api.topics
      .participantData(topic.id)
      .then((list) => setData(new Map(list.map((d) => [d.personaId, d]))))
      .catch(notice.error)
  }, [topic, notice])

  const add = (id: string) => {
    setParticipants((list) => (list.includes(id) ? list : [...list, id]))
    setFormer((list) => list.filter((x) => x !== id))
    setDeleteData((list) => list.filter((x) => x !== id))
  }

  const remove = (id: string) => {
    if (participants.includes(id)) {
      setParticipants((list) => list.filter((x) => x !== id))
      // Took part already: grey at the bottom, its data stays.
      if (hasData(data.get(id)) || topic?.formerParticipants.includes(id)) setFormer((list) => [...list.filter((x) => x !== id), id])
      return
    }
    const persona = personas.find((p) => p.id === id)
    if (persona) setConfirmDelete(persona)
  }

  const chooseFolder = async () => {
    try {
      const folder = await api.app.chooseFolder('Choose work folder', customFolder || baseFolder)
      if (folder) {
        setCustomFolder(folder)
        setUseDefault(false)
      }
    } catch (err) {
      notice.error(err)
    }
  }

  const save = async () => {
    setSaving(true)
    const input: TopicInput = {
      title,
      description,
      participants,
      formerParticipants: former.filter((id) => !participants.includes(id)),
      deleteData,
      blackBox,
      workFolder: useDefault ? '' : customFolder,
      alwaysAllowed,
      interRoom: interRoom && !blackBox,
      interRoomRounds: rounds,
      ...(icon ? { iconChoice: icon } : {})
    }
    try {
      const saved = topic ? await api.topics.update(topic.id, input) : await api.topics.create(input)
      onSaved(saved)
    } catch (err) {
      notice.error(err)
      setSaving(false)
    }
  }

  const sep = baseFolder.includes('\\') ? '\\' : '/'
  return (
    <Dialog title={topic ? 'Edit topic' : 'New topic'} onClose={onClose}>
      <div className="field">
        <label htmlFor="topic-title">Title</label>
        <input id="topic-title" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Website relaunch" />
      </div>
      <div className="field">
        <label htmlFor="topic-description">Description</label>
        <textarea
          id="topic-description"
          rows={4}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={
            blackBox ? 'What is it about? Only for you: the AIs of a black box topic do not read it.' : 'What is it about? All AIs in the topic read this description.'
          }
        />
      </div>
      {topic ? (
        topic.blackBox && (
          <p className="hint black-box-note">Black box topic: its AIs get only their name and the posts of the room, nothing else.</p>
        )
      ) : (
        <label className="switch-row black-box-switch">
          <input type="checkbox" checked={blackBox} onChange={(e) => setBlackBox(e.target.checked)} />
          <span>
            <span className="title">Black box</span>
            <br />
            <span className="hint">
              The AIs in this topic get only their name and the posts of the room: no General Rules, no memory, no topic
              description, no room rules and no tools. You cannot change this later.
            </span>
          </span>
        </label>
      )}
      <IconField topic={topic} subject={{ title, description, blackBox }} choice={icon} onChoose={setIcon} />
      <div className="field">
        <span className="field-label">Participants</span>
        <ParticipantPicker
          personas={personas}
          participants={participants}
          former={former}
          data={data}
          onAdd={add}
          onRemove={remove}
        />
      </div>
      <div className="field">
        <span className="field-label">Work folder</span>
        {!topic && (
          <label className="radio-row">
            <input type="radio" checked={useDefault} onChange={() => setUseDefault(true)} />
            <span>
              Default: <span className="path">{`${baseFolder}${sep}work${sep}…`}</span>
            </span>
          </label>
        )}
        <div className="radio-row">
          {!topic && <input type="radio" checked={!useDefault} onChange={() => setUseDefault(false)} aria-label="Own folder" />}
          {customFolder ? (
            <span className="path" style={{ flex: 1 }}>
              {customFolder}
            </span>
          ) : (
            <span className="faint" style={{ flex: 1 }}>
              Own folder, e.g. an existing project folder
            </span>
          )}
          <button className="btn small" type="button" onClick={chooseFolder}>
            {topic ? 'Change …' : 'Choose …'}
          </button>
        </div>
        <span className="hint">
          {blackBox ? 'Only the copy of the log goes here; the AIs of a black box topic do not see this folder.' : 'The AIs work here. The app only puts a copy of the log here.'}
        </span>
      </div>
      {!blackBox && (
        <>
          <label className="switch-row">
            <input type="checkbox" checked={interRoom} onChange={(e) => setInterRoom(e.target.checked)} />
            <span>
              <span className="title">Inter-room work</span>
              <br />
              <span className="hint">
                An AI that takes part in several rooms of this topic may write to its other rooms when it sees fit. Its post starts a
                round there, like a post of yours, and when the round is over it goes on or finishes.
              </span>
            </span>
          </label>
          {interRoom && (
            <div className="field">
              <label htmlFor="topic-rounds">Rounds without you</label>
              <select
                id="topic-rounds"
                value={rounds ?? 'unlimited'}
                onChange={(e) => setRounds(interRoomRounds(e.target.value === 'unlimited' ? 'unlimited' : Number(e.target.value)))}
              >
                {INTER_ROOM_ROUNDS.map((n) => (
                  <option key={n ?? 'unlimited'} value={n ?? 'unlimited'}>
                    {n ?? 'Unlimited'}
                  </option>
                ))}
              </select>
              <span className="hint">
                How many rounds the AIs may start in this topic before you write again. Any post of yours starts the count anew.
              </span>
            </div>
          )}
        </>
      )}
      {topic && !topic.blackBox && (
        <div className="field">
          <span className="field-label">Always allowed in this topic</span>
          <RuleList
            rules={alwaysAllowed}
            empty="Nothing yet. “Always allow in this topic” on an approval card adds web pages or searches here."
            onChange={setAlwaysAllowed}
          />
        </div>
      )}
      <div className="form-actions">
        {topic && onDelete && (
          <button className="btn danger left" onClick={onDelete}>
            Delete
          </button>
        )}
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
        <button
          className="btn primary"
          onClick={save}
          disabled={saving || !title.trim() || (!useDefault && !customFolder)}
        >
          {topic ? 'Save' : 'Create topic'}
        </button>
      </div>
      {confirmDelete && (
        <Confirm
          title={`Delete ${confirmDelete.name} for good?`}
          text={`When you save, ${confirmDelete.name}'s memory for this topic and its sessions here are deleted for good. Its posts stay in the log. This cannot be undone.`}
          confirmLabel="Delete for good"
          onConfirm={() => {
            const id = confirmDelete.id
            setFormer((list) => list.filter((x) => x !== id))
            setDeleteData((list) => (list.includes(id) ? list : [...list, id]))
            setConfirmDelete(null)
          }}
          onCancel={() => setConfirmDelete(null)}
        />
      )}
    </Dialog>
  )
}
