// The AIs at work, for the whole window: running turns with their live text
// and approval cards, how many run and wait for you, the course of each room
// and what is left of the usage limits.

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { AgentStatus, LiveTurn, ProviderLimits, RoomFlowState } from '../../shared/types'
import { mergeLimits } from '../../shared/labels'
import { api } from './api'
import { useNotice } from './components/Notices'

interface AgentsState {
  turns: LiveTurn[]
  status: AgentStatus
  /** The course of the rooms, by “topic/room”. */
  flows: Map<string, RoomFlowState>
  /** What is left of the usage limits of each subscription. */
  limits: ProviderLimits
}

const IDLE: AgentStatus = { running: 0, waiting: 0 }
const AgentsContext = createContext<AgentsState>({ turns: [], status: IDLE, flows: new Map(), limits: {} })

export function flowKey(topicId: string, roomId: string): string {
  return `${topicId}/${roomId}`
}

export function AgentsProvider({ children }: { children: ReactNode }) {
  const [turns, setTurns] = useState<Map<string, LiveTurn>>(new Map())
  const [status, setStatus] = useState<AgentStatus>(IDLE)
  const [flows, setFlows] = useState<Map<string, RoomFlowState>>(new Map())
  const [limits, setLimits] = useState<ProviderLimits>({})

  useEffect(() => {
    let active = true
    const ended = new Set<string>()
    const heard = new Set<string>()
    const offEvent = api.agents.onEvent((event) => {
      if (event.type === 'limits') {
        setLimits((current) => mergeLimits(current, event.limits))
        return
      }
      if (event.type === 'flow') {
        const key = flowKey(event.flow.topicId, event.flow.roomId)
        heard.add(key)
        setFlows((current) => new Map(current).set(key, event.flow))
        return
      }
      if (event.type === 'end') ended.add(event.turnId)
      setTurns((current) => {
        const next = new Map(current)
        if (event.type === 'turn') {
          if (!ended.has(event.turn.id)) next.set(event.turn.id, event.turn)
        } else {
          next.delete(event.turnId)
        }
        return next
      })
    })
    const offStatus = api.agents.onStatus(setStatus)
    Promise.all([api.agents.state(), api.agents.status(), api.agents.flows()])
      .then(([list, current, rooms]) => {
        if (!active) return
        setTurns((known) => {
          const next = new Map(known)
          for (const turn of list) if (!next.has(turn.id) && !ended.has(turn.id)) next.set(turn.id, turn)
          return next
        })
        setStatus(current)
        setFlows((known) => {
          const next = new Map(known)
          for (const flow of rooms) {
            const key = flowKey(flow.topicId, flow.roomId)
            if (!heard.has(key)) next.set(key, flow)
          }
          return next
        })
      })
      .catch((err) => console.warn('Could not load the running turns:', err))
    // Read from the logs at first, which can take a moment: what turns reported meanwhile is newer.
    api.agents
      .limits()
      .then((known) => active && setLimits((current) => mergeLimits(known, current)))
      .catch((err) => console.warn('Could not load the usage limits:', err))
    return () => {
      active = false
      offEvent()
      offStatus()
    }
  }, [])

  const value = useMemo(() => ({ turns: [...turns.values()], status, flows, limits }), [turns, status, flows, limits])
  return <AgentsContext.Provider value={value}>{children}</AgentsContext.Provider>
}

export function useAgents(): AgentsState {
  return useContext(AgentsContext)
}

/** The stop button: stops every AI in all topics. */
export function useStopAll(): () => void {
  const notice = useNotice()
  return useCallback(() => {
    api.agents.stopAll().catch(notice.error)
  }, [notice])
}
