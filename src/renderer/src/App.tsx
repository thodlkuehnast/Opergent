import { useCallback, useEffect, useRef, useState } from 'react'
import logo from '../../../resources/icon.svg'
import type { AppInfo, Persona, Topic } from '../../shared/types'
import { AgentsProvider, useAgents, useStopAll } from './agents'
import { api } from './api'
import { NoticeProvider, useNotice } from './components/Notices'
import { ProviderMark, providerLabel } from './components/ProviderMark'
import { TopicIcon } from './components/TopicIcon'
import { SettingsProvider } from './settings'
import { UnsavedProvider, useUnsaved } from './unsaved'
import { ArchivistView } from './views/ArchivistView'
import { GeneralView } from './views/GeneralView'
import { PersonasView } from './views/PersonasView'
import { RulesView } from './views/RulesView'
import { SettingsView } from './views/SettingsView'
import { SupervisorView } from './views/SupervisorView'
import { TopicsView } from './views/TopicsView'
import { WorkspaceView } from './views/WorkspaceView'

type View =
  | { kind: 'general' }
  | { kind: 'topics' }
  | { kind: 'workspace'; topicId: string }
  | { kind: 'personas' }
  | { kind: 'archivist' }
  | { kind: 'supervisor' }
  | { kind: 'rules' }
  | { kind: 'settings' }

const NAV: { kind: View['kind']; label: string }[] = [
  { kind: 'general', label: 'General' },
  { kind: 'personas', label: 'Personas' },
  { kind: 'topics', label: 'Topics' },
  { kind: 'archivist', label: 'Archivist' },
  { kind: 'supervisor', label: 'Supervisor' },
  { kind: 'rules', label: 'Rules' },
  { kind: 'settings', label: 'Settings' }
]

function AgentsIndicator() {
  const { status, turns } = useAgents()
  const stopAll = useStopAll()
  if (status.running === 0) return null
  const working = status.running === 1 ? '1 AI at work' : `${status.running} AIs at work`
  return (
    <div className="agents-status" data-testid="agents-status">
      <span className="pulse" aria-hidden="true" />
      <span>{working}</span>
      {turns.length > 0 && (
        <span className="agents-marks">
          {turns.map((t) => (
            <ProviderMark key={t.id} provider={t.provider} size={14} label={`${t.personaName}, ${providerLabel(t.provider)}`} />
          ))}
        </span>
      )}
      {status.waiting > 0 && <span className="waiting">{status.waiting} waiting for your approval</span>}
      <button className="btn small danger" onClick={stopAll}>
        Stop all
      </button>
    </div>
  )
}

function Shell() {
  const notice = useNotice()
  const unsaved = useUnsaved()
  const [view, setView] = useState<View>({ kind: 'topics' })
  const [info, setInfo] = useState<AppInfo | null>(null)
  const [personas, setPersonas] = useState<Persona[]>([])
  const [openTopic, setOpenTopic] = useState<Topic | null>(null)
  const [roomRequest, setRoomRequest] = useState<{ roomId: string; seq: number } | null>(null)
  const requests = useRef(0)

  /** Changes the page; unsaved changes in an editor are not lost without asking. */
  const go = useCallback(
    async (next: View) => {
      if (!(await unsaved.confirmDiscard())) return false
      setView(next)
      return true
    },
    [unsaved]
  )

  // A click on a Windows notification opens the room it is about.
  useEffect(
    () =>
      api.app.onNavigate(async ({ topicId, roomId }) => {
        if (await go({ kind: 'workspace', topicId })) setRoomRequest({ roomId, seq: ++requests.current })
      }),
    [go]
  )

  const loadPersonas = useCallback(async () => {
    try {
      setPersonas(await api.personas.list())
    } catch (err) {
      notice.error(err)
    }
  }, [notice])

  useEffect(() => {
    api.app.info().then(setInfo).catch(notice.error)
    void loadPersonas()
  }, [notice, loadPersonas])

  // “Always allow” on an approval card changes personas, so the page shows them fresh.
  useEffect(() => {
    if (view.kind === 'personas') void loadPersonas()
  }, [view.kind, loadPersonas])

  const goTopics = useCallback(() => setView({ kind: 'topics' }), [])
  const active = view.kind === 'workspace' ? 'topics' : view.kind

  if (!info) return null
  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <img className="brand-logo" src={logo} alt="" aria-hidden="true" />
          Opergent
        </div>
        <nav className="nav">
          {NAV.map((item) => (
            <button
              key={item.kind}
              className={active === item.kind ? 'active' : ''}
              onClick={() => void go({ kind: item.kind } as View)}
            >
              {item.label}
            </button>
          ))}
        </nav>
        <span className="spacer" />
        <AgentsIndicator />
        {view.kind === 'workspace' && openTopic?.id === view.topicId && (
          <span className="crumb">
            Topic: <TopicIcon topic={openTopic} size="sm" />
            {openTopic.title}
          </span>
        )}
      </header>
      <main className="main" style={view.kind === 'workspace' ? { overflow: 'hidden' } : undefined}>
        {view.kind === 'topics' && (
          <TopicsView
            personas={personas}
            baseFolder={info.baseFolder}
            onOpen={(topicId) => {
              setRoomRequest(null)
              setView({ kind: 'workspace', topicId })
            }}
            onGoToPersonas={() => void go({ kind: 'personas' })}
          />
        )}
        {view.kind === 'workspace' && (
          <WorkspaceView
            key={view.topicId}
            topicId={view.topicId}
            roomRequest={roomRequest}
            personas={personas}
            baseFolder={info.baseFolder}
            onTopic={setOpenTopic}
            onBack={goTopics}
          />
        )}
        {view.kind === 'general' && (
          <GeneralView
            onOpenRoom={async (topicId, roomId) => {
              if (await go({ kind: 'workspace', topicId })) setRoomRequest({ roomId, seq: ++requests.current })
            }}
          />
        )}
        {view.kind === 'personas' && <PersonasView personas={personas} onChanged={loadPersonas} />}
        {view.kind === 'archivist' && <ArchivistView />}
        {view.kind === 'supervisor' && <SupervisorView personas={personas} />}
        {view.kind === 'rules' && <RulesView dataFolder={info.dataFolder} />}
        {view.kind === 'settings' && (
          <SettingsView
            info={info}
            onInfo={(next) => {
              setInfo(next)
              void loadPersonas()
            }}
          />
        )}
      </main>
    </div>
  )
}

export function App() {
  return (
    <NoticeProvider>
      <SettingsProvider>
        <UnsavedProvider>
          <AgentsProvider>
            <Shell />
          </AgentsProvider>
        </UnsavedProvider>
      </SettingsProvider>
    </NoticeProvider>
  )
}
