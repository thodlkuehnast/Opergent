import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useUnsaved } from '../unsaved'
import { useNotice } from './Notices'

export interface EditorText {
  text: string
  /** Changes when the text changed on disk, e.g. the modification time. */
  version: string
}

interface Props {
  /** For the question about unsaved changes. */
  id: string
  label: string
  heading: ReactNode
  load(): Promise<EditorText>
  save(text: string): Promise<EditorText>
  /** Goes up when the text may have changed elsewhere. */
  refresh?: number
  placeholder?: string
  /** More buttons after Save and Discard, e.g. Close. */
  actions?: ReactNode
}

/**
 * A plain Markdown editor with Save and Discard at the top right. Both are pale
 * and cannot be pressed until you change something.
 */
export function TextEditor({ id, label, heading, load, save, refresh = 0, placeholder, actions }: Props) {
  const notice = useNotice()
  const unsaved = useUnsaved()
  const [saved, setSaved] = useState<EditorText | null>(null)
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [changedOutside, setChangedOutside] = useState(false)
  const [busy, setBusy] = useState(false)
  const dirty = saved !== null && text !== saved.text
  const state = useRef({ dirty, saved })
  state.current = { dirty, saved }

  useEffect(() => {
    unsaved.setDirty(id, dirty ? label : null)
  }, [unsaved, id, label, dirty])
  useEffect(() => () => unsaved.setDirty(id, null), [unsaved, id])

  const reload = useCallback(
    async (first: boolean) => {
      try {
        const loaded = await load()
        setError(null)
        const { dirty: isDirty, saved: current } = state.current
        if (first || !isDirty) {
          if (first || !current || loaded.text !== current.text || loaded.version !== current.version) {
            setSaved(loaded)
            setText(loaded.text)
          }
          setChangedOutside(false)
        } else if (current && loaded.version !== current.version) {
          setChangedOutside(true)
        }
      } catch (err) {
        if (first) setError(err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']*': (?:Error: )?/, '') : String(err))
      }
    },
    [load]
  )

  useEffect(() => {
    void reload(true)
  }, [reload])

  useEffect(() => {
    if (refresh > 0) void reload(false)
  }, [refresh, reload])

  const doSave = async () => {
    if (!dirty || busy) return
    setBusy(true)
    try {
      const result = await save(text)
      setSaved(result)
      setText(result.text)
      setChangedOutside(false)
    } catch (err) {
      notice.error(err)
    } finally {
      setBusy(false)
    }
  }

  const discard = async () => {
    if (!dirty || !saved) return
    if (changedOutside) {
      setSaved(null)
      await reload(true)
    } else {
      setText(saved.text)
    }
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      void doSave()
    }
  }

  return (
    <div className="text-editor" data-testid={`editor-${id}`}>
      <div className="editor-head">
        <span className="editor-title">{heading}</span>
        <span className="editor-actions">
          <button className={`btn small ${dirty ? 'primary' : 'pale'}`} disabled={!dirty || busy} onClick={doSave}>
            Save
          </button>
          <button className={`btn small ${dirty ? 'highlight' : 'pale'}`} disabled={!dirty || busy} onClick={discard}>
            Discard
          </button>
          {actions}
        </span>
      </div>
      {changedOutside && (
        <div className="editor-note">The text changed elsewhere since you opened it. Save keeps your version, Discard loads the new one.</div>
      )}
      {error ? (
        <div className="hint editor-error">{error}</div>
      ) : (
        <textarea
          className="editor-text"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          spellCheck={false}
          aria-label={label}
          disabled={saved === null}
        />
      )}
    </div>
  )
}
