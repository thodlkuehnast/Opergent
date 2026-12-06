import { useEffect, useMemo, useState } from 'react'
import type { ArchivistSettings, ArchivistStatus, ArchivistUnit, LogEntry } from '../../../shared/types'
import { ARCHIVIST_RUNS_SHOWN, MEMORY_SIZES } from '../../../shared/defaults'
import { api } from '../api'
import { useLiveModels } from '../models'
import { useNotice } from '../components/Notices'
import { ArchivistChat } from '../components/ArchivistChat'
import { LogbookEntry, mergeEntries, when } from '../components/Logbook'
import { TaskModelFields } from '../components/TaskModelFields'

function full(n: number): string {
  return Math.round(n).toLocaleString('en-US')
}

function same(a: ArchivistSettings, b: ArchivistSettings): boolean {
  return (Object.keys(a) as (keyof ArchivistSettings)[]).every((key) => a[key] === b[key])
}

/** Runs loaded at a time when you look further back in the logbook. */
const OLDER_STEP = 50

/** The page of the archivist: its settings, “Run now”, its logbook and your chat with it. */
export function ArchivistView() {
  const notice = useNotice()
  const [saved, setSaved] = useState<ArchivistSettings | null>(null)
  const [form, setForm] = useState<ArchivistSettings | null>(null)
  const [status, setStatus] = useState<ArchivistStatus | null>(null)
  const [busy, setBusy] = useState(false)
  /** Older runs you asked for, and whether there are more; null before you ask. */
  const [older, setOlder] = useState<{ runs: LogEntry[]; more: boolean } | null>(null)
  const [loadingOlder, setLoadingOlder] = useState(false)
  useLiveModels()
  const runs = useMemo(() => mergeEntries(status?.runs ?? [], older?.runs ?? []), [status, older])
  // The page gets the newest runs; when they are as many as it shows, there may be older ones.
  const mayHaveOlder = older ? older.more : (status?.runs.length ?? 0) >= ARCHIVIST_RUNS_SHOWN

  useEffect(() => {
    let alive = true
    const off = api.archivist.onStatus((next) => {
      if (alive) setStatus(next)
    })
    api.archivist
      .get()
      .then(({ settings, status: current }) => {
        if (!alive) return
        setSaved(settings)
        setForm(settings)
        setStatus((s) => s ?? current)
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
        <div className="form-card hint">Loading the archivist …</div>
      </div>
    )
  }

  const set = <K extends keyof ArchivistSettings>(key: K, value: ArchivistSettings[K]) => setForm((f) => (f ? { ...f, [key]: value } : f))

  const dirty = !same(form, saved)

  /** Saves the settings; true when they were saved. */
  const save = async (): Promise<boolean> => {
    try {
      const next = await api.archivist.save(form)
      setSaved(next)
      setForm(next)
      notice.info('Saved.')
      return true
    } catch (err) {
      notice.error(err)
      return false
    }
  }

  const submit = async () => {
    setBusy(true)
    try {
      await save()
    } finally {
      setBusy(false)
    }
  }

  /** Runs with what the form shows: changes are saved first. */
  const runNow = async () => {
    setBusy(true)
    try {
      if (dirty && !(await save())) return
      await api.archivist.run()
    } catch (err) {
      notice.error(err)
    } finally {
      setBusy(false)
    }
  }

  /** Loads the next older runs of the logbook. */
  const showOlder = async () => {
    setLoadingOlder(true)
    try {
      const limit = runs.length + OLDER_STEP
      const loaded = await api.archivist.runs(limit)
      setOlder({ runs: loaded, more: loaded.length >= limit })
    } catch (err) {
      notice.error(err)
    } finally {
      setLoadingOlder(false)
    }
  }

  const running = status?.running ?? false
  return (
    <div className="page">
      <div className="page-head">
        <h1>Archivist</h1>
        <button className="btn" onClick={() => void runNow()} disabled={busy || running}>
          Run now
        </button>
      </div>
      <p className="hint archivist-intro">
        The archivist keeps the memories of the AIs in shape. It condenses a memory that reached its fixed size, removes what is noted
        twice, shortens the decisions of a topic when they grow too long, and gives the posts of the rooms keywords, so that the AIs find
        them with their search. It leaves black boxes alone. Each change is a step in the history of the memory, so nothing is lost, and
        what it changed in a topic shows as a line in the room.
      </p>
      <div className="archivist-page">
        <div className="form-card" data-testid="archivist-form">
          <h2>Settings</h2>
          <p className="hint" style={{ marginTop: 0 }}>
            Fixed sizes, in tokens: own memory and memory for a topic {full(MEMORY_SIZES.persona)} each, room memory{' '}
            {full(MEMORY_SIZES.room)}, decisions of a topic {full(MEMORY_SIZES.decisions)}.
          </p>
          <div className="grid-2">
            <TaskModelFields id="a" value={form} onChange={(next) => setForm(next)} />
            <div className="field">
              <label htmlFor="a-every">Every</label>
              <div className="every-row">
                <input
                  id="a-every"
                  type="number"
                  min={0}
                  max={1000}
                  value={form.every}
                  onChange={(e) => set('every', e.target.value === '' ? 0 : Number(e.target.value))}
                />
                <select aria-label="Unit" value={form.unit} onChange={(e) => set('unit', e.target.value as ArchivistUnit)}>
                  <option value="minutes">minutes</option>
                  <option value="hours">hours</option>
                  <option value="days">days</option>
                </select>
              </div>
              <span className="hint">0: not by time.</span>
            </div>
          </div>
          <label className="switch-row">
            <input type="checkbox" checked={form.whenFull} onChange={(e) => set('whenFull', e.target.checked)} />
            <span>
              <span className="title">When a memory is full</span>
              <br />
              <span className="hint">On: the archivist condenses a memory soon after it reached its fixed size.</span>
            </span>
          </label>
          <div className="field">
            <label htmlFor="a-rules">Rules</label>
            <textarea
              id="a-rules"
              rows={4}
              value={form.rules}
              onChange={(e) => set('rules', e.target.value)}
              placeholder="Rules just for the archivist, e.g. what it must always keep."
            />
          </div>
          <div className="form-actions">
            <button className="btn primary" onClick={() => void submit()} disabled={busy || !dirty}>
              Save
            </button>
          </div>
        </div>

        <div className="form-card" data-testid="archivist-logbook">
          <h2>Logbook</h2>
          <p className="hint archivist-status" data-testid="archivist-status">
            {running
              ? `Working: ${status?.activity || 'Starting'} …`
              : status?.nextRun
                ? `Next run by time: ${when(status.nextRun)}.`
                : 'No runs by time.'}
          </p>
          {runs.length > 0 ? (
            <ul className="archivist-runs">
              {runs.map((run) => (
                <LogbookEntry key={run.id} entry={run} testId="archivist-run" />
              ))}
            </ul>
          ) : (
            <p className="hint">No runs yet.</p>
          )}
          {mayHaveOlder && (
            <div className="form-actions">
              <button className="btn small" onClick={() => void showOlder()} disabled={loadingOlder}>
                Show older runs
              </button>
            </div>
          )}
        </div>
      </div>
      <ArchivistChat />
    </div>
  )
}
