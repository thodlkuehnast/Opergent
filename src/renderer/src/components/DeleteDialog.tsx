import { useState } from 'react'
import { Dialog } from './Dialog'

/** What “Delete for good” takes with a topic. */
export const topicDeleteText =
  'The topic is deleted for good: its rooms with their logs, the decisions, the room memories and the memory of every AI for this topic. This cannot be undone. The work folder stays as it is.'

/** What “Delete for good” takes with a persona. */
export function personaDeleteText(name: string): string {
  return `${name} is deleted for good, with the profile, its own memory and its memory for every topic. Its posts stay in the logs. This cannot be undone.`
}

interface Props {
  title: string
  text: string
  onDelete(): Promise<void>
  onArchive(): Promise<void>
  onCancel(): void
}

/** Delete for good, or archive instead: the question before a topic or a persona goes. */
export function DeleteDialog({ title, text, onDelete, onArchive, onCancel }: Props) {
  const [busy, setBusy] = useState(false)
  const run = (action: () => Promise<void>) => async () => {
    setBusy(true)
    try {
      await action()
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog title={title} onClose={onCancel}>
      <p className="hint" style={{ fontSize: 14 }}>
        {text}
      </p>
      <p className="hint" style={{ fontSize: 14 }}>
        Archive instead keeps everything in the archive in the data folder.
      </p>
      <div className="form-actions">
        <button className="btn left" onClick={onCancel} autoFocus>
          Cancel
        </button>
        <button className="btn" disabled={busy} onClick={run(onArchive)}>
          Archive instead
        </button>
        <button className="btn danger solid" disabled={busy} onClick={run(onDelete)}>
          Delete for good
        </button>
      </div>
    </Dialog>
  )
}
