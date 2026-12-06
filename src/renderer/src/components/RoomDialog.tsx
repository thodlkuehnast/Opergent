import { useState } from 'react'
import type { Persona, Room, Topic } from '../../../shared/types'
import { api } from '../api'
import { Dialog } from './Dialog'
import { ParticipantChecklist } from './Avatar'
import { useNotice } from './Notices'

interface Props {
  topic: Topic
  room?: Room
  personas: Persona[]
  onClose(): void
  onSaved(room: Room): void
}

export function RoomDialog({ topic, room, personas, onClose, onSaved }: Props) {
  const notice = useNotice()
  const [name, setName] = useState(room?.name ?? '')
  const [participants, setParticipants] = useState<string[]>(room?.participants ?? [])
  const [memory, setMemory] = useState(room?.hasMemory ?? false)
  const [summary, setSummary] = useState(room?.summary ?? '')
  const [saving, setSaving] = useState(false)
  const topicPersonas = personas.filter((p) => topic.participants.includes(p.id))
  const isMain = room?.isMain ?? false
  // Only an AI of the room can sum up there.
  const members = isMain ? topicPersonas : topicPersonas.filter((p) => participants.includes(p.id))
  const summaryBy = members.some((p) => p.id === summary) ? summary : ''

  const save = async () => {
    setSaving(true)
    try {
      const input = { name, participants, memory, summary: summaryBy }
      const saved = room ? await api.rooms.update(topic.id, room.id, input) : await api.rooms.create(topic.id, input)
      onSaved(saved)
    } catch (err) {
      notice.error(err)
      setSaving(false)
    }
  }

  return (
    <Dialog title={room ? `Room “${room.name}”` : 'New room'} onClose={onClose}>
      {isMain ? (
        <p className="hint">The main room always holds all participants of the topic. You change them in the topic.</p>
      ) : (
        <>
          <div className="field">
            <label htmlFor="room-name">Name</label>
            <input id="room-name" autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Design review" />
          </div>
          <div className="field">
            <span className="field-label">Participants</span>
            {topicPersonas.length === 0 ? (
              <div className="hint">The topic has no personas yet. Invite them to the topic first.</div>
            ) : (
              <ParticipantChecklist personas={topicPersonas} selected={participants} onChange={setParticipants} />
            )}
            <span className="hint">What happens in this room stays in this room.</span>
          </div>
        </>
      )}
      <div className="field">
        <label htmlFor="room-summary">Summary after the reaction round</label>
        <select id="room-summary" value={summaryBy} onChange={(e) => setSummary(e.target.value)}>
          <option value="">Nobody</option>
          {members.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <span className="hint">When everyone has reacted, or the circle is over, this AI sums up where the room agrees and where not.</span>
      </div>
      <label className="switch-row">
        <input type="checkbox" checked={memory} disabled={room?.hasMemory} onChange={(e) => setMemory(e.target.checked)} />
        <span>
          <span className="title">Room memory</span>
          <br />
          <span className="hint">A memory of its own that only the participants of this room read.</span>
        </span>
      </label>
      <div className="form-actions">
        <button className="btn" onClick={onClose}>
          Cancel
        </button>
        <button className="btn primary" onClick={save} disabled={saving || (!isMain && !name.trim())}>
          {room ? 'Save' : 'Create room'}
        </button>
      </div>
    </Dialog>
  )
}
