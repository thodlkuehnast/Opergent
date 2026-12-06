import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import { errorMessage } from '../api'

type Kind = 'info' | 'error'
interface Notice {
  id: number
  kind: Kind
  text: string
}

interface NoticeApi {
  info(text: string): void
  error(err: unknown): void
}

const NoticeContext = createContext<NoticeApi>({ info: () => {}, error: () => {} })

export function NoticeProvider({ children }: { children: ReactNode }) {
  const [notices, setNotices] = useState<Notice[]>([])
  const push = useCallback((kind: Kind, text: string) => {
    const id = Date.now() + Math.random()
    setNotices((list) => [...list, { id, kind, text }])
    setTimeout(() => setNotices((list) => list.filter((n) => n.id !== id)), kind === 'error' ? 7000 : 3500)
  }, [])
  const value = useMemo<NoticeApi>(
    () => ({ info: (text) => push('info', text), error: (err) => push('error', errorMessage(err)) }),
    [push]
  )
  return (
    <NoticeContext.Provider value={value}>
      {children}
      <div className="notices" role="status" aria-live="polite">
        {notices.map((n) => (
          <div key={n.id} className={`notice ${n.kind === 'error' ? 'error' : ''}`}>
            {n.text}
          </div>
        ))}
      </div>
    </NoticeContext.Provider>
  )
}

export function useNotice(): NoticeApi {
  return useContext(NoticeContext)
}
