import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import type { Persona, Room, Topic } from '../../../shared/types'
import {
  checkText,
  DEFAULT_PASS,
  PLACEHOLDERS,
  TEXT_GROUPS,
  TEXT_WINDOWS,
  TEXTS,
  TURN_KINDS,
  type Placeholder,
  type SavedTexts,
  type TextKey,
  type TextPreview,
  type TextWindow,
  type TurnKind
} from '../../../shared/texts'
import { api } from '../api'
import { Confirm } from '../components/Confirm'
import { useNotice } from '../components/Notices'
import { useUnsaved } from '../unsaved'

type Drafts = Partial<Record<TextKey, string>>

/** The text that applies now: yours where you changed it, else the app's. */
function applied(saved: SavedTexts, key: TextKey): string {
  return saved.texts[key]?.text ?? TEXTS[key].text
}

/** Drafts that differ from what applies: only these are unsaved. */
function openDrafts(saved: SavedTexts, drafts: Drafts): Drafts {
  const open: Drafts = {}
  for (const [key, text] of Object.entries(drafts) as [TextKey, string][]) if (text !== applied(saved, key)) open[key] = text
  return open
}

function names(list: string[]): string {
  const quoted = list.map((name) => `{${name}}`)
  return quoted.length > 1 ? `${quoted.slice(0, -1).join(', ')} and ${quoted[quoted.length - 1]}` : quoted[0]
}

function tokens(n: number): string {
  return n.toLocaleString('en-US')
}

/** The windows of a part of the system prompt, with the budget their part shares. */
const WINDOW_PARTS: Record<string, string> = {
  persona: 'Your persona',
  topic: 'Topic',
  participants: 'Participants of this room',
  howTo: 'Participants of this room'
}

/** A text with the values of the turn marked, so you see where each placeholder went. */
function Filled({ text, values }: { text: string; values: Record<string, string> }) {
  return (
    <>
      {text.split(/(\{[A-Za-z]+\})/).map((part, i) => {
        const name = /^\{([A-Za-z]+)\}$/.exec(part)?.[1]
        if (name !== undefined && Object.hasOwn(values, name)) {
          return (
            <mark key={i} className="text-value" title={`{${name}}`}>
              {values[name]}
            </mark>
          )
        }
        return <Fragment key={i}>{part}</Fragment>
      })}
    </>
  )
}

interface FieldProps {
  textKey: TextKey
  saved: SavedTexts
  draft: string | undefined
  values: Record<string, string> | null
  onDraft(text: string): void
  onSave(): void
  onTakeNew(): void
  onKeepMine(): void
}

function TextField({ textKey, saved, draft, values, onDraft, onSave, onTakeNew, onKeepMine }: FieldProps) {
  const def = TEXTS[textKey]
  const value = draft ?? applied(saved, textKey)
  const own = saved.texts[textKey]
  const unsaved = draft !== undefined && draft !== applied(saved, textKey)
  const stale = own !== undefined && own.base !== def.text
  const id = `text-${textKey}`
  const hasPlaceholders = /\{[A-Za-z]+\}/.test(value)
  return (
    <div className="text-field" data-testid={id}>
      <div className="text-field-head">
        <label htmlFor={id}>{def.label}</label>
        {own && <span className="badge text-changed">Changed</span>}
        {unsaved && <span className="text-unsaved">Not saved</span>}
        {value !== def.text && (
          <button className="btn small ghost" onClick={() => onDraft(def.text)} title="Back to the text of the app; Save makes it apply">
            Reset
          </button>
        )}
      </div>
      {def.when && <div className="hint text-when">Only {def.when}.</div>}
      <textarea
        id={id}
        className="text-input"
        value={value}
        rows={Math.max(1, Math.ceil(value.length / 110) + (value.match(/\n/g)?.length ?? 0))}
        spellCheck={false}
        onChange={(e) => onDraft(e.target.value)}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === 's') {
            e.preventDefault()
            onSave()
          }
        }}
      />
      {stale && (
        <div className="text-stale" role="status">
          <div>
            <strong>The app's text changed since you edited it.</strong> Yours still applies. The app's text now:
          </div>
          <pre>{def.text}</pre>
          <div className="text-stale-actions">
            <button className="btn small" onClick={onTakeNew}>
              Take the new text
            </button>
            <button className="btn small ghost" onClick={onKeepMine}>
              Keep mine
            </button>
          </div>
        </div>
      )}
      {!value.trim() ? (
        <div className="hint text-preview">Empty: this line is left out.</div>
      ) : (
        hasPlaceholders &&
        values && (
          <div className="text-preview" data-testid={`${id}-preview`}>
            <span className="text-preview-label">Preview</span>
            <Filled text={value} values={values} />
          </div>
        )
      )}
      {def.placeholders.length > 0 && (
        <div className="hint text-placeholders">
          Placeholders:{' '}
          {def.placeholders.map((name: Placeholder) => (
            <code key={name} title={PLACEHOLDERS[name]}>{`{${name}}`}</code>
          ))}
        </div>
      )}
    </div>
  )
}

/** The page Rules: your General Rules, and every text the app writes to the AIs. */
export function RulesView({ dataFolder }: { dataFolder: string }) {
  const notice = useNotice()
  const unsaved = useUnsaved()
  const [rules, setRules] = useState<string | null>(null)
  const [rulesSaved, setRulesSaved] = useState('')
  const [savingRules, setSavingRules] = useState(false)
  const [saved, setSaved] = useState<SavedTexts | null>(null)
  const [drafts, setDrafts] = useState<Drafts>({})
  const [passDraft, setPassDraft] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<{ title: string; text: string; label: string; run(): void } | null>(null)
  const [topics, setTopics] = useState<Topic[]>([])
  const [rooms, setRooms] = useState<Room[]>([])
  const [personas, setPersonas] = useState<Persona[]>([])
  const [choice, setChoice] = useState<{ topicId: string; roomId: string; personaId: string; kind: TurnKind }>({
    topicId: '',
    roomId: '',
    personaId: '',
    kind: 'post'
  })
  const [preview, setPreview] = useState<TextPreview | null>(null)
  const [previewProblem, setPreviewProblem] = useState<string | null>(null)
  const requests = useRef(0)

  useEffect(() => {
    api.rules
      .get()
      .then((value) => {
        setRules(value)
        setRulesSaved(value)
      })
      .catch(notice.error)
    api.texts.saved().then(setSaved).catch(notice.error)
    api.personas.list().then(setPersonas).catch(notice.error)
    api.topics
      .list()
      .then((list) => {
        setTopics(list)
        if (list[0]) setChoice((c) => (c.topicId ? c : { ...c, topicId: list[0].id }))
      })
      .catch(notice.error)
  }, [notice])

  // The rooms of the chosen topic; the main room first.
  useEffect(() => {
    if (!choice.topicId) return
    let live = true
    api.rooms
      .list(choice.topicId)
      .then((list) => {
        if (!live) return
        setRooms(list)
        setChoice((c) => (list.some((r) => r.id === c.roomId) ? c : { ...c, roomId: (list.find((r) => r.isMain) ?? list[0])?.id ?? '' }))
      })
      .catch(notice.error)
    return () => {
      live = false
    }
  }, [choice.topicId, notice])

  const room = rooms.find((r) => r.id === choice.roomId) ?? null
  const inRoom = useMemo(() => (room ? personas.filter((p) => room.participants.includes(p.id)) : []), [room, personas])
  useEffect(() => {
    if (inRoom.length && !inRoom.some((p) => p.id === choice.personaId)) setChoice((c) => ({ ...c, personaId: inRoom[0].id }))
  }, [inRoom, choice.personaId])

  const open = useMemo(() => (saved ? openDrafts(saved, drafts) : {}), [saved, drafts])
  const passOpen = saved !== null && passDraft !== null && passDraft.trim() !== (saved.passWord ?? DEFAULT_PASS)
  const rulesDirty = rules !== null && rules !== rulesSaved
  const dirty = rulesDirty || passOpen || Object.keys(open).length > 0
  useEffect(() => {
    unsaved.setDirty('rules', dirty ? 'the page Rules' : null)
    return () => unsaved.setDirty('rules', null)
  }, [dirty, unsaved])

  // The preview follows what you type, a moment later.
  useEffect(() => {
    const { topicId, roomId, personaId, kind } = choice
    if (!topicId || !roomId || !personaId || !inRoom.some((p) => p.id === personaId)) {
      setPreview(null)
      return
    }
    const request = ++requests.current
    const timer = setTimeout(() => {
      api.texts
        .preview({ topicId, roomId, personaId, kind, drafts: open, passWord: passDraft ?? undefined })
        .then((result) => {
          if (request !== requests.current) return
          setPreview(result)
          setPreviewProblem(null)
        })
        .catch((err: unknown) => {
          if (request === requests.current) setPreviewProblem(err instanceof Error ? err.message : String(err))
        })
    }, 250)
    return () => clearTimeout(timer)
  }, [choice, inRoom, open, passDraft])

  const saveRules = async () => {
    if (rules === null) return
    setSavingRules(true)
    try {
      await api.rules.save(rules)
      setRulesSaved(rules)
      notice.info('General Rules saved.')
    } catch (err) {
      notice.error(err)
    } finally {
      setSavingRules(false)
    }
  }

  const forget = (keys: TextKey[]) =>
    setDrafts((d) => {
      const next = { ...d }
      for (const key of keys) delete next[key]
      return next
    })

  const saveWindow = async (win: TextWindow, confirmed = false) => {
    if (!saved) return
    const keys = win.keys.filter((key) => open[key] !== undefined)
    if (!keys.length) return
    const warnings: string[] = []
    for (const key of keys) {
      const check = checkText(key, open[key]!)
      const label = `${win.title}, ${TEXTS[key].label}`
      if (check.empty) {
        notice.error(`${label} may not be empty: the AI would get nothing, or Claude Code its own instructions instead.`)
        return
      }
      if (check.unknown.length) {
        const which = check.unknown.length === 1 ? 'is no placeholder of this text and stays' : 'are no placeholders of this text and stay'
        warnings.push(`${label}: ${names(check.unknown)} ${which} as written`)
      }
      if (check.missing.length) warnings.push(`${label}: the app's text has ${names(check.missing)}, yours does not`)
    }
    if (warnings.length && !confirmed) {
      setConfirm({
        title: 'Save anyway?',
        text: `${warnings.join('. ')}.`,
        label: 'Save anyway',
        run: () => void saveWindow(win, true)
      })
      return
    }
    setBusy(win.id)
    try {
      let next = saved
      for (const key of keys) next = await api.texts.save(key, open[key]!)
      setSaved(next)
      forget(keys)
      notice.info(`${win.title} saved. The AIs get it from their next turn on.`)
    } catch (err) {
      notice.error(err)
    } finally {
      setBusy(null)
    }
  }

  const settle = async (key: TextKey, text: string | null) => {
    try {
      setSaved(await api.texts.save(key, text))
      forget([key])
    } catch (err) {
      notice.error(err)
    }
  }

  const savePass = async () => {
    if (passDraft === null) return
    setBusy('pass')
    try {
      setSaved(await api.texts.savePassWord(passDraft))
      setPassDraft(null)
      notice.info('Pass word saved.')
    } catch (err) {
      notice.error(err)
    } finally {
      setBusy(null)
    }
  }

  const sep = dataFolder.includes('\\') ? '\\' : '/'
  const persona = inRoom.find((p) => p.id === choice.personaId) ?? null
  const kindLabel = TURN_KINDS.find((k) => k.id === choice.kind)?.label ?? ''
  const own = preview ? ownInstructions(preview) : null
  const together = preview ? togetherText(preview, own) : ''
  const pass = passDraft ?? saved?.passWord ?? DEFAULT_PASS

  const budgetOf = (win: TextWindow): string => {
    const part = WINDOW_PARTS[win.id]
    const budget = part && preview?.budgets.find((b) => b.parts.includes(part))
    if (!budget) return ''
    return ` · ~${tokens(budget.tokens)} of ${tokens(budget.limit)} tokens for ${budget.parts.join(', ')}`
  }

  return (
    <div className="page rules-page">
      <div className="page-head">
        <h1>Rules</h1>
      </div>
      <p className="hint">
        Everything the app writes to the AIs. Your General Rules come first; below them are the texts of the app, word for word. Change a text and save
        it: the AIs get yours from their next turn on. The file holds only the texts you changed:{' '}
        <span className="path">{`${dataFolder}${sep}APP_TEXTS.json`}</span>
      </p>

      <div className="preview-bar" data-testid="preview-bar">
        <span className="preview-bar-label">Preview for</span>
        <select aria-label="Topic of the preview" value={choice.topicId} onChange={(e) => setChoice((c) => ({ ...c, topicId: e.target.value, roomId: '' }))}>
          {topics.length === 0 && <option value="">No topic yet</option>}
          {topics.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title}
            </option>
          ))}
        </select>
        <select aria-label="Room of the preview" value={choice.roomId} onChange={(e) => setChoice((c) => ({ ...c, roomId: e.target.value }))}>
          {rooms.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
        <select aria-label="Persona of the preview" value={choice.personaId} onChange={(e) => setChoice((c) => ({ ...c, personaId: e.target.value }))}>
          {inRoom.length === 0 && <option value="">No AI in this room</option>}
          {inRoom.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <select aria-label="Kind of turn" value={choice.kind} onChange={(e) => setChoice((c) => ({ ...c, kind: e.target.value as TurnKind }))}>
          {TURN_KINDS.map((k) => (
            <option key={k.id} value={k.id}>
              {k.label}
            </option>
          ))}
        </select>
        {!persona && <span className="hint">The previews need a topic with an AI in the room.</span>}
        {previewProblem && <span className="hint" style={{ color: 'var(--danger)' }}>{previewProblem}</span>}
      </div>

      <section className="form-card text-window" data-testid="general-rules">
        <div className="text-window-head">
          <div>
            <h3>General Rules</h3>
            <div className="hint">System prompt · every turn of every AI, except a black box</div>
          </div>
          <button className="btn primary" onClick={() => void saveRules()} disabled={!rulesDirty || savingRules}>
            Save
          </button>
        </div>
        <p className="hint">
          Every AI reads these rules on every turn, in every topic. AIs may not change them, only suggest changes. File:{' '}
          <span className="path">{`${dataFolder}${sep}GENERAL_RULES.md`}</span>
        </p>
        {rules !== null && (
          <textarea
            className="rules-editor"
            value={rules}
            onChange={(e) => setRules(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 's') {
                e.preventDefault()
                void saveRules()
              }
            }}
            spellCheck={false}
            aria-label="General Rules"
          />
        )}
        <p className="hint">{rulesDirty ? 'Unsaved changes. Ctrl+S saves.' : 'All changes saved.'}</p>
      </section>

      {saved && (
        <>
          <section className="form-card text-window" data-testid="text-window-pass">
            <div className="text-window-head">
              <div>
                <h3>Pass word</h3>
                <div className="hint">In the texts as {'{pass}'} · and what the app looks for in an answer</div>
              </div>
              <button className="btn primary" onClick={() => void savePass()} disabled={!passOpen || busy === 'pass'}>
                Save
              </button>
            </div>
            <p className="hint">
              An AI that has nothing to add answers with exactly this word, and the app then posts nothing. Change it here, not in the texts, so that the
              app still knows it.
            </p>
            <div className="text-field-head">
              <input
                type="text"
                aria-label="Pass word"
                value={pass}
                maxLength={40}
                onChange={(e) => setPassDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || ((e.ctrlKey || e.metaKey) && e.key === 's')) {
                    e.preventDefault()
                    void savePass()
                  }
                }}
              />
              {saved.passWord && <span className="badge text-changed">Changed</span>}
              {pass !== DEFAULT_PASS && (
                <button className="btn small ghost" onClick={() => setPassDraft(DEFAULT_PASS)}>
                  Reset
                </button>
              )}
            </div>
          </section>

          {TEXT_GROUPS.map((group) => {
            const windows = TEXT_WINDOWS.filter((w) => w.group === group.id)
            const changed = windows.some((w) => w.keys.some((key) => saved.texts[key]))
            return (
              <div key={group.id} className="text-group" data-testid={`text-group-${group.id}`}>
                <h2 className="text-group-title">
                  {group.title}
                  {changed && <span className="dot text-group-dot" title="You changed texts here" />}
                </h2>
                {windows.map((win) => {
                  const pending = win.keys.some((key) => open[key] !== undefined)
                  return (
                    <section key={win.id} className="form-card text-window" data-testid={`text-window-${win.id}`}>
                      <div className="text-window-head">
                        <div>
                          <h3>{win.title}</h3>
                          <div className="hint">
                            {win.where}
                            {win.for ? ` · ${win.for}` : ''}
                            {budgetOf(win)}
                          </div>
                        </div>
                        <button className="btn primary" onClick={() => void saveWindow(win)} disabled={!pending || busy === win.id}>
                          Save
                        </button>
                      </div>
                      {win.note && <p className="hint">{win.note}</p>}
                      {win.keys.map((key) => (
                        <TextField
                          key={key}
                          textKey={key}
                          saved={saved}
                          draft={drafts[key]}
                          values={preview ? preview.values[key] : null}
                          onDraft={(text) => setDrafts((d) => ({ ...d, [key]: text }))}
                          onSave={() => void saveWindow(win)}
                          onTakeNew={() => void settle(key, null)}
                          onKeepMine={() => void settle(key, saved.texts[key]?.text ?? null)}
                        />
                      ))}
                    </section>
                  )
                })}
              </div>
            )
          })}
        </>
      )}

      <div className="text-group">
        <h2 className="text-group-title">Read only</h2>
        <section className="form-card text-window" data-testid="text-window-fixed">
          <p className="hint" style={{ marginTop: 0 }}>
            These texts stay as they are: the app recognizes them, they are entries of the log, or they do not come from the app.
          </p>
          <dl className="text-fixed">
            {FIXED.map((item) => (
              <Fragment key={item.title}>
                <dt>{item.title}</dt>
                <dd>
                  <pre>{item.text}</pre>
                  <span className="hint">{item.why}</span>
                </dd>
              </Fragment>
            ))}
          </dl>
        </section>
      </div>

      <div className="text-group">
        <h2 className="text-group-title">Everything together</h2>
        <section className="form-card text-window together" data-testid="text-together">
          <div className="text-window-head">
            <div className="hint">
              {persona && preview
                ? `What ${persona.name} gets at a turn of the kind “${kindLabel}”, in the order it arrives, with your texts as they are on this page.`
                : 'Choose a topic, a room and an AI above.'}
            </div>
            <button
              className="btn"
              disabled={!preview}
              onClick={() => {
                void navigator.clipboard.writeText(together).then(() => notice.info('Copied.'), notice.error)
              }}
            >
              Copy
            </button>
          </div>
          {preview && (
            <>
              {own && <div className="together-own">{own}</div>}
              <div className="together-label">{preview.blackBox ? 'System prompt of the black box' : 'System prompt of the app'}</div>
              {preview.system.map((part) => (
                <pre key={part.key} className="together-part">
                  {part.text}
                </pre>
              ))}
              {preview.tools.length > 0 && (
                <>
                  <div className="together-label">Tools of the app</div>
                  {preview.tools.map((tool) => (
                    <pre key={tool.name} className="together-part">
                      {toolText(tool)}
                    </pre>
                  ))}
                </>
              )}
              <div className="together-label">Message of the turn</div>
              <pre className="together-part" data-testid="together-message">
                {preview.message ?? 'A black box takes no such turn: it keeps no notes.'}
              </pre>
            </>
          )}
        </section>
      </div>

      {confirm && (
        <Confirm
          title={confirm.title}
          text={confirm.text}
          confirmLabel={confirm.label}
          onConfirm={() => {
            const run = confirm.run
            setConfirm(null)
            run()
          }}
          onCancel={() => setConfirm(null)}
        />
      )}
    </div>
  )
}

/** Where the instructions of Claude Code or Codex come, which the app cannot read. */
function ownInstructions(preview: TextPreview): string | null {
  if (preview.agent === 'api-chat') return null
  if (preview.blackBox) {
    return preview.agent === 'claude'
      ? 'Claude Code takes this line instead of its own instructions. With a subscription it still adds a few lines of its own, such as the date.'
      : 'Codex takes this line instead of its own instructions.'
  }
  return preview.agent === 'claude'
    ? 'Here Claude Code puts its own instructions, which it does not give out. The system prompt of the app follows them.'
    : 'Here Codex puts its own instructions, which it does not give out. The system prompt of the app follows as developer instructions.'
}

function toolText(tool: TextPreview['tools'][number]): string {
  const fields = tool.fields.map((f) => `- ${f.name}${f.description ? `: ${f.description}` : ''}`)
  return [`${tool.name}: ${tool.description}`, ...fields].join('\n')
}

function togetherText(preview: TextPreview, own: string | null): string {
  return [
    own ? `[${own}]` : '',
    ...preview.system.map((part) => part.text),
    ...preview.tools.map(toolText),
    preview.message ?? ''
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** The texts that stay as they are, and why. */
const FIXED: { title: string; text: string; why: string }[] = [
  {
    title: 'Header of a post',
    text: '[Mira, Architect · Claude Opus 5.5 · 2026-12-02 08:15]\n[Nova · GPT-6.2 · 2026-12-02 08:16 · from # Design]\n[Kim · Claude Sonnet 5.5 · 2026-12-02 08:17 · in # Office]',
    why: 'The app takes it out when an AI repeats it in its answer, and look_up finds posts in the same form, a post of another room with “in # …”. The line “Post headers” that explains it can be changed.'
  },
  {
    title: '@Name and the frame of the recap',
    text: '@Kim\n<recap> … </recap>',
    why: 'The app hands over to the AI named with @Name, and the frame keeps the recap of the archivist apart from the posts.'
  },
  {
    title: 'Answers of the tools',
    text: 'Noted in your memory for this topic.\nRecorded as a decision of the topic. Every AI in the topic reads it from now on.\nNo posts in this room match.',
    why: 'Short confirmations; what follows them comes from your data.'
  },
  {
    title: 'Notes of the app in the room',
    text: 'Topic participants changed. Added: Box.\nMemory of Mira for this topic cleared. Its sessions in this topic start new.',
    why: 'They are entries of the log, which you read as well. A change would reach only new notes.'
  },
  {
    title: 'A part shortened to its budget',
    text: '[…shortened to fit the context budget]',
    why: 'It tells the AI that it reads only the start of a part. The budgets are in the headers of the windows.'
  },
  {
    title: 'Stop, end of a turn and closing',
    text: 'The user stopped this turn.\nThe app is closing.',
    why: 'Messages to Claude Code or Codex when a turn ends early.'
  },
  {
    title: 'Locked folders',
    text: 'This is in the data folder of the app. No AI may read or change files there, also not with the approval of the user.',
    why: 'The lock works in the code; the text only tells the AI why, and it must always be true.'
  },
  {
    title: 'What Claude Code and Codex add',
    text: 'Their own instructions, the work folder, the system, the date, and their tools such as Read, Edit or commands.',
    why: 'Neither gives out the words. The app switches off what would come from files: no CLAUDE.md or AGENTS.md, no settings files, skills, plugins or memories of their own.'
  }
]
