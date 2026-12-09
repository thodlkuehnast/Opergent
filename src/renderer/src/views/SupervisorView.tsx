import { useEffect, useMemo, useState } from 'react'
import type { LogEntry, Persona, SupervisorSettings } from '../../../shared/types'
import { DEFAULT_SUPERVISOR_RULES, MAX_SUPERVISOR_RULES, SUPERVISOR_DECISIONS_SHOWN } from '../../../shared/supervisor'
import { api } from '../api'
import { useLiveModels } from '../models'
import { useNotice } from '../components/Notices'
import { LogbookEntry, mergeEntries } from '../components/Logbook'
import { TaskModelFields } from '../components/TaskModelFields'

function same(a: SupervisorSettings, b: SupervisorSettings): boolean {
  return (Object.keys(a) as (keyof SupervisorSettings)[]).every((key) => a[key] === b[key])
}

/** Decisions loaded at a time when you look further back. */
const OLDER_STEP = 50

/** The page of the supervisor: its model, your rules for it, and its decisions. */
export function SupervisorView({ personas }: { personas: Persona[] }) {
  const notice = useNotice()
  const [saved, setSaved] = useState<SupervisorSettings | null>(null)
  const [form, setForm] = useState<SupervisorSettings | null>(null)
  const [busy, setBusy] = useState(false)
  /** The newest decisions, with those that came while the page is open. */
  const [latest, setLatest] = useState<LogEntry[]>([])
  /** Older decisions you asked for, and whether there are more; null before you ask. */
  const [older, setOlder] = useState<{ entries: LogEntry[]; more: boolean } | null>(null)
  const [loadingOlder, setLoadingOlder] = useState(false)
  useLiveModels()
  const decisions = useMemo(() => mergeEntries(latest, older?.entries ?? []), [latest, older])
  const mayHaveOlder = older ? older.more : latest.length >= SUPERVISOR_DECISIONS_SHOWN

  useEffect(() => {
    let alive = true
    const off = api.supervisor.onDecision((entry) => {
      if (alive) setLatest((list) => [entry, ...list])
    })
    api.supervisor
      .get()
      .then(({ settings, decisions: newest }) => {
        if (!alive) return
        setSaved(settings)
        setForm(settings)
        setLatest((list) => mergeEntries(list, newest))
      })
      .catch((err) => notice.error(err))
    return () => {
      alive = false
      off()
    }
  }, [notice])

  if (!form || !saved) {
    return (
      <div className="page">
        <div className="form-card hint">Loading the supervisor …</div>
      </div>
    )
  }

  const dirty = !same(form, saved)
  const supervised = personas.filter((p) => p.supervised && !p.blackBox && p.mode === 'agent' && p.rights !== 'talk')

  const save = async () => {
    setBusy(true)
    try {
      const next = await api.supervisor.save(form)
      setSaved(next)
      setForm(next)
      notice.info('Saved.')
    } catch (err) {
      notice.error(err)
    } finally {
      setBusy(false)
    }
  }

  const showOlder = async () => {
    setLoadingOlder(true)
    try {
      const limit = decisions.length + OLDER_STEP
      const loaded = await api.supervisor.decisions(limit)
      setOlder({ entries: loaded, more: loaded.length >= limit })
    } catch (err) {
      notice.error(err)
    } finally {
      setLoadingOlder(false)
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <h1>Supervisor</h1>
      </div>
      <p className="hint archivist-intro">
        The supervisor decides on the approval cards of the personas with “Supervisor approves” in place of you. It reads what the
        persona wants to do, why the app asks and your latest post in the room, and judges it by your rules: it allows what they allow,
        and sends anything else on to you as a card, with one short sentence in plain words on what the persona wants to do. Each
        time it says why: which of your rules allows it, or what sends the card to you. Each decision is a short turn of its model;
        they are listed here with that reason and counted on the page General.
      </p>
      <div className="archivist-page">
        <div className="form-card" data-testid="supervisor-form">
          <h2>Settings</h2>
          <p className="hint" style={{ marginTop: 0 }} data-testid="supervised-personas">
            {supervised.length
              ? `It approves for ${supervised.map((p) => p.name).join(', ')}.`
              : 'No persona has “Supervisor approves” on yet. Turn it on in the profile of a persona, under Protection.'}
          </p>
          <div className="grid-2">
            <TaskModelFields id="s" value={form} onChange={(next) => setForm(next)} />
          </div>
          <div className="field">
            <label htmlFor="s-rules">Rules</label>
            <textarea
              id="s-rules"
              rows={18}
              maxLength={MAX_SUPERVISOR_RULES}
              value={form.rules}
              onChange={(e) => setForm({ ...form, rules: e.target.value })}
              placeholder="What the supervisor allows, and what it sends to you."
            />
            <span className="hint">It reads them at every decision. Without rules it allows only what is plainly harmless.</span>
          </div>
          <div className="form-actions">
            <button className="btn" onClick={() => setForm({ ...form, rules: DEFAULT_SUPERVISOR_RULES })} disabled={busy || form.rules === DEFAULT_SUPERVISOR_RULES}>
              Default rules
            </button>
            <button className="btn primary" onClick={() => void save()} disabled={busy || !dirty}>
              Save
            </button>
          </div>
        </div>

        <div className="form-card" data-testid="supervisor-logbook">
          <h2>Decisions</h2>
          {decisions.length > 0 ? (
            <ul className="archivist-runs">
              {decisions.map((entry) => (
                <LogbookEntry key={entry.id} entry={entry} testId="supervisor-decision" />
              ))}
            </ul>
          ) : (
            <p className="hint">No decisions yet.</p>
          )}
          {mayHaveOlder && (
            <div className="form-actions">
              <button className="btn small" onClick={() => void showOlder()} disabled={loadingOlder}>
                Show older decisions
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
