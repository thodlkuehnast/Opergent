// Your settings for the whole window: your name, the color of your circle, voice input and the theme.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { DEFAULT_THEME, DEFAULT_USER_COLOR, DEFAULT_VOICE } from '../../shared/defaults'
import type { Settings } from '../../shared/types'
import { api } from './api'
import { useNotice } from './components/Notices'

interface SettingsState {
  settings: Settings
  /** Saves the given settings; the window shows them at once. */
  update(changes: Partial<Settings>): Promise<Settings>
}

const DEFAULTS: Settings = {
  userName: '',
  userColor: DEFAULT_USER_COLOR,
  voice: DEFAULT_VOICE,
  notificationButtons: false,
  stepSentences: true,
  theme: DEFAULT_THEME
}
const SettingsContext = createContext<SettingsState>({ settings: DEFAULTS, update: async () => DEFAULTS })

export function SettingsProvider({ children }: { children: ReactNode }) {
  const notice = useNotice()
  const [settings, setSettings] = useState<Settings>(DEFAULTS)
  const latest = useRef(0)

  useEffect(() => {
    api.settings.get().then(setSettings).catch(notice.error)
  }, [notice])

  const update = useCallback(async (changes: Partial<Settings>) => {
    const request = ++latest.current
    setSettings((current) => ({ ...current, ...changes }))
    const saved = await api.settings.save(changes)
    // A newer change wins; an older answer does not undo it.
    if (request === latest.current) setSettings(saved)
    return saved
  }, [])

  const value = useMemo(() => ({ settings, update }), [settings, update])
  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>
}

export function useSettings(): SettingsState {
  return useContext(SettingsContext)
}
