import { Dialog } from './Dialog'

interface Props {
  title: string
  text: string
  confirmLabel: string
  onConfirm(): void
  onCancel(): void
}

export function Confirm({ title, text, confirmLabel, onConfirm, onCancel }: Props) {
  return (
    <Dialog title={title} onClose={onCancel}>
      <p className="hint" style={{ fontSize: 14 }}>
        {text}
      </p>
      <div className="form-actions">
        <button className="btn" onClick={onCancel} autoFocus>
          Cancel
        </button>
        <button className="btn primary" onClick={onConfirm}>
          {confirmLabel}
        </button>
      </div>
    </Dialog>
  )
}
