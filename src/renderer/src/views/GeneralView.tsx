import { Fragment, useCallback, useEffect, useState } from 'react'
import { ACCESS_LABELS, ACCESS_ROUTES, accessProvider, isApiAccess, personaAccess } from '../../../shared/agents'
import { compactCount, percentLeft } from '../../../shared/labels'
import { findModel, withTurnEffort } from '../../../shared/models'
import { formatCost, PRICES_DATE } from '../../../shared/prices'
import { useLiveModels } from '../models'
import type { AccessUsage, ApiKeyStatus, Overview, Persona, PlanLimits, TokenTotals } from '../../../shared/types'
import { api } from '../api'
import { APP_COLOR, Avatar, personaLabel } from '../components/Avatar'
import { useNotice } from '../components/Notices'
import { TopicIcon } from '../components/TopicIcon'

interface Props {
  onOpenRoom(topicId: string, roomId: string): void
}

const stamp = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

function when(iso: string | null): string {
  const time = iso ? Date.parse(iso) : NaN
  return Number.isFinite(time) ? stamp.format(new Date(time)) : ''
}

function full(n: number): string {
  return Math.round(n).toLocaleString('en-US')
}

function sum(t: TokenTotals): number {
  return t.input + t.output + t.cache
}

function PersonaChip({ id, personas }: { id: string; personas: Persona[] }) {
  const persona = personas.find((p) => p.id === id)
  return (
    <span className="chip" title={persona ? personaLabel(persona) : id}>
      <span className="dot" style={{ background: persona?.color ?? APP_COLOR }} aria-hidden="true" />
      {persona?.name ?? id}
    </span>
  )
}

function limitsText(limits: PlanLimits): string {
  const parts: string[] = []
  if (limits.fiveHour) parts.push(`5h ${percentLeft(limits.fiveHour)}% left`)
  if (limits.weekly) parts.push(`weekly ${percentLeft(limits.weekly)}% left`)
  return parts.join(' · ')
}

/** The token columns and, on an API key, what the tokens cost; a subscription has no price per token. */
function TokenCells({ tokens, api }: { tokens: TokenTotals; api: boolean }) {
  const cells: [string, number][] = [
    ['new input tokens', tokens.input],
    ['output tokens', tokens.output],
    ['input tokens read from the cache', tokens.cache],
    ['tokens in all', sum(tokens)]
  ]
  return (
    <>
      <td className="num">{tokens.turns.toLocaleString('en-US')}</td>
      {cells.map(([what, value]) => (
        <td key={what} className="num" title={`${full(value)} ${what}`}>
          {compactCount(value)}
        </td>
      ))}
      {api ? (
        <td className="num" title={`About $${tokens.cost.toFixed(4)}, estimated from the tokens`}>
          {formatCost(tokens.cost)}
        </td>
      ) : (
        <td className="num faint" title="Included in your plan">
          –
        </td>
      )}
    </>
  )
}

function AccessRows({ usage, personas, keys }: { usage: AccessUsage; personas: Persona[]; keys: ApiKeyStatus[] | null }) {
  const api = isApiAccess(usage.access)
  // An API key works only once you saved it under Settings.
  const missing = api && keys !== null && !keys.some((k) => k.provider === accessProvider(usage.access) && k.saved)
  const status = missing ? 'No key saved' : usage.tokens.turns > 0 ? 'In use' : 'Available'
  return (
    <>
      <tr className="access-row" data-testid={`access-${usage.access}`}>
        <td>
          <strong>{ACCESS_LABELS[usage.access]}</strong>
          <div className="faint small">{ACCESS_ROUTES[usage.access]}</div>
        </td>
        <td>
          <span className={`status ${missing ? 'off' : 'on'}`}>{status}</span>
          {usage.lastUsed && <div className="faint small">Last used {when(usage.lastUsed)}</div>}
          {usage.limits && <div className="faint small">{limitsText(usage.limits)}</div>}
        </td>
        <td>
          <span className="chips">
            {usage.personas.length ? usage.personas.map((id) => <PersonaChip key={id} id={id} personas={personas} />) : <span className="faint">None</span>}
          </span>
        </td>
        <TokenCells tokens={usage.tokens} api={api} />
      </tr>
      {usage.byPersona.map((row) => (
        <tr key={row.personaId || '-'} className="sub-row">
          <td colSpan={3}>{row.name}</td>
          <TokenCells tokens={row.tokens} api={api} />
        </tr>
      ))}
    </>
  )
}

/** Overview of the structure, the personas and what each AI access used so far. */
export function GeneralView({ onOpenRoom }: Props) {
  const notice = useNotice()
  useLiveModels()
  const [data, setData] = useState<Overview | null>(null)
  const [keys, setKeys] = useState<ApiKeyStatus[] | null>(null)
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    setBusy(true)
    try {
      const [overview, saved] = await Promise.all([api.overview.get(), api.keys.status()])
      setData(overview)
      setKeys(saved)
    } catch (err) {
      notice.error(err)
    } finally {
      setBusy(false)
    }
  }, [notice])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // The archivist gives a new topic its icon a little later.
  useEffect(
    () =>
      api.topics.onChange((topic) =>
        setData((current) => current && { ...current, topics: current.topics.map((t) => (t.topic.id === topic.id ? { ...t, topic } : t)) })
      ),
    []
  )

  // Tokens come with the posts of the AIs: count again shortly after one.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const off = api.log.onEntry(({ entry }) => {
      if (!entry.tokens) return
      clearTimeout(timer)
      timer = setTimeout(() => void refresh(), 1500)
    })
    return () => {
      off()
      clearTimeout(timer)
    }
  }, [refresh])

  if (!data) return null
  const { topics, personas, usage } = data

  /** “Test: # Main room, # Design review” for each topic the persona is in. */
  const placesOf = (persona: Persona): string[] =>
    topics
      .filter(({ topic }) => topic.participants.includes(persona.id))
      .map(({ topic, rooms }) => {
        const inRooms = rooms.filter((r) => r.participants.includes(persona.id)).map((r) => `# ${r.name}`)
        return inRooms.length ? `${topic.title}: ${inRooms.join(', ')}` : topic.title
      })

  return (
    <div className="page general" data-testid="general">
      <div className="page-head">
        <h1>General</h1>
        <span className="spacer" />
        <span className="faint small">Counted {when(data.counted)}</span>
        <button className="btn" onClick={() => void refresh()} disabled={busy}>
          Refresh
        </button>
      </div>

      <section className="general-section">
        <h2>Structure</h2>
        {topics.length === 0 ? (
          <div className="hint">No topics yet.</div>
        ) : (
          <div className="structure">
            {topics.map(({ topic, rooms }) => (
              <div key={topic.id} className="structure-topic" data-testid="structure-topic">
                <div className="structure-head">
                  <h3 className="topic-head">
                    <TopicIcon topic={topic} size="md" />
                    <span>{topic.title}</span>
                  </h3>
                  {topic.blackBox && <span className="badge">Black box</span>}
                  <span className="faint small">
                    {rooms.length === 1 ? '1 room' : `${rooms.length} rooms`} ·{' '}
                    {topic.participants.length === 1 ? '1 persona' : `${topic.participants.length} personas`}
                  </span>
                </div>
                <ul className="structure-rooms">
                  {rooms.map((room) => (
                    <li key={room.id}>
                      <button className="structure-room" title="Open this room" onClick={() => onOpenRoom(topic.id, room.id)}>
                        <span className="room-hash">#</span>
                        {room.name}
                      </button>
                      <span className="chips">
                        {room.participants.length ? (
                          room.participants.map((id) => <PersonaChip key={id} id={id} personas={personas} />)
                        ) : (
                          <span className="faint">Nobody</span>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="general-section">
        <h2>Personas</h2>
        {personas.length === 0 ? (
          <div className="hint">No personas yet.</div>
        ) : (
          <table className="overview-table">
            <thead>
              <tr>
                <th>Persona</th>
                <th>Access</th>
                <th>Model</th>
                <th>Topics and rooms</th>
              </tr>
            </thead>
            <tbody>
              {personas.map((persona) => {
                const places = placesOf(persona)
                const access = personaAccess(persona)
                const noKey = isApiAccess(access) && keys !== null && !keys.some((k) => k.provider === persona.provider && k.saved)
                return (
                  <tr key={persona.id} data-testid="persona-row">
                    <td>
                      <span className="persona-cell">
                        <Avatar name={persona.name} color={persona.color} provider={persona.provider} />
                        <span>{personaLabel(persona)}</span>
                        {persona.blackBox && <span className="badge">Black box</span>}
                      </span>
                    </td>
                    <td>
                      {ACCESS_LABELS[access]}
                      {persona.mode === 'api-chat' && <div className="faint small">API chat</div>}
                      {noKey && <div className="faint small">No key saved under Settings</div>}
                    </td>
                    <td>
                      {findModel(persona.provider, persona.model)?.name ?? persona.model}
                      {withTurnEffort(persona).effort && <span className="faint"> · {persona.effort}</span>}
                    </td>
                    <td>{places.length ? places.map((place) => <div key={place}>{place}</div>) : <span className="faint">In no topic</span>}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </section>

      <section className="general-section">
        <h2>AI access</h2>
        <table className="overview-table usage">
          <thead>
            <tr>
              <th>Access</th>
              <th>Status</th>
              <th>Personas</th>
              <th className="num">Turns</th>
              <th className="num">In</th>
              <th className="num">Out</th>
              <th className="num">Cache</th>
              <th className="num">Σ</th>
              <th className="num">Cost</th>
            </tr>
          </thead>
          <tbody>
            {usage.map((u) => (
              <Fragment key={u.access}>
                <AccessRows usage={u} personas={personas} keys={keys} />
              </Fragment>
            ))}
          </tbody>
        </table>
        <p className="hint">
          Counted from the logs of all topics, archived ones too. In, Out and Cache are counted like the column left of the posts. The cost on
          an API key is an estimate from the tokens and the prices of {PRICES_DATE}; the bill of the provider is what counts.
        </p>
      </section>
    </div>
  )
}
