// Unsaved changes in the editors: before they would be lost (another file,
// another page, closing the window) the app asks first.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Confirm } from './components/Confirm'

interface UnsavedState {
  /** An editor reports whether it has unsaved changes (label) or not (null). */
  setDirty(id: string, label: string | null): void
  /** Asks before unsaved changes are lost; true when it may go on. Without ids, all editors count. */
  confirmDiscard(ids?: string[]): Promise<boolean>
}

const UnsavedContext = createContext<UnsavedState>({ setDirty: () => undefined, confirmDiscard: async () => true })

interface Question {
  labels: string[]
  answer(ok: boolean): void
}

export function UnsavedProvider({ children }: { children: ReactNode }) {
  const dirty = useRef(new Map<string, string>())
  const [question, setQuestion] = useState<Question | null>(null)

  const setDirty = useCallback((id: string, label: string | null) => {
    if (label === null) dirty.current.delete(id)
    else dirty.current.set(id, label)
  }, [])

  const confirmDiscard = useCallback((ids?: string[]) => {
    const labels = [...dirty.current.entries()].filter(([id]) => !ids || ids.includes(id)).map(([, label]) => label)
    if (labels.length === 0) return Promise.resolve(true)
    return new Promise<boolean>((resolve) => {
      setQuestion({
        labels,
        answer: (ok) => {
          setQuestion(null)
          if (ok) for (const id of ids ?? [...dirty.current.keys()]) dirty.current.delete(id)
          resolve(ok)
        }
      })
    })
  }, [])

  // Closing the window: the main process asks when this handler objects.
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (dirty.current.size === 0) return
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [])

  const value = useMemo(() => ({ setDirty, confirmDiscard }), [setDirty, confirmDiscard])
  return (
    <UnsavedContext.Provider value={value}>
      {children}
      {question && (
        <Confirm
          title="Discard your changes?"
          text={`You have not saved your changes to ${question.labels.join(', ')}. They are lost if you go on.`}
          confirmLabel="Discard changes"
          onConfirm={() => question.answer(true)}
          onCancel={() => question.answer(false)}
        />
      )}
    </UnsavedContext.Provider>
  )
}

export function useUnsaved(): UnsavedState {
  return useContext(UnsavedContext)
}
