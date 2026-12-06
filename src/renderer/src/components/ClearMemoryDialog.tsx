import { useState } from 'react'
import type { Persona, Topic } from '../../../shared/types'
import { api } from '../api'
import { Dialog } from './Dialog'
import { useNotice } from './Notices'

interface Props {
  persona: Persona
  /** In a topic: its memory for the topic, and on request its own. Without: every memory of the persona. */
  topic?: Topic
  onDone(): void
  onCancel(): void
}

/** Empties memories of a persona; its sessions start new. The old text stays in the history. */
export function ClearMemoryDialog({ persona, topic, onDone, onCancel }: Props) {
  const notice = useNotice()
  const [own, setOwn] = useState(false)
  const [busy, setBusy] = useState(false)
  const { name } = persona

  const clear = async () => {
    setBusy(true)
    try {
      await api.memory.clear(persona.id, topic ? { topicId: topic.id, own } : { own: true })
      notice.info(`Memory of ${name} cleared.`)
      onDone()
    } catch (err) {
      notice.error(err)
      setBusy(false)
    }
  }

  return (
    <Dialog title={`Clear the memory of ${name}?`} onClose={onCancel}>
      {topic ? (
        <div role="radiogroup" aria-label="What to clear">
          <label className="switch-row">
            <input type="radio" name="clear-what" checked={!own} onChange={() => setOwn(false)} />
            <span>
              <span className="title">Only its memory for this topic</span>
              <br />
              <span className="hint">What {name} keeps about “{topic.title}”.</span>
            </span>
          </label>
          <label className="switch-row">
            <input type="radio" name="clear-what" checked={own} onChange={() => setOwn(true)} />
            <span>
              <span className="title">Also its own memory</span>
              <br />
              <span className="hint">The memory and the memory core that {name} reads in every topic.</span>
            </span>
          </label>
        </div>
      ) : (
        <p className="hint" style={{ fontSize: 14 }}>
          {name}'s own memory and memory core and its memory for every topic are emptied.
        </p>
      )}
      <p className="hint" style={{ fontSize: 14 }}>
        Its sessions {topic ? 'in this topic ' : ''}start new. The old text stays in the history of the memory on this computer.
      </p>
      <div className="form-actions">
        <button className="btn" onClick={onCancel} autoFocus>
          Cancel
        </button>
        <button className="btn danger solid" disabled={busy} onClick={clear}>
          Clear memory
        </button>
      </div>
    </Dialog>
  )
}
