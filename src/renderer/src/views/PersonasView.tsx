import { useMemo, useState } from 'react'
import type { Persona, PersonaInput } from '../../../shared/types'
import { defaultPersonaInput } from '../../../shared/defaults'
import { api } from '../api'
import { personaLabel } from '../components/Avatar'
import { ClearMemoryDialog } from '../components/ClearMemoryDialog'
import { DeleteDialog, personaDeleteText } from '../components/DeleteDialog'
import { PersonaForm } from '../components/PersonaForm'
import { useNotice } from '../components/Notices'

interface Props {
  personas: Persona[]
  onChanged(): Promise<void>
}

function toInput(p: Persona): PersonaInput {
  const { id: _id, memoryPath: _memoryPath, extra: _extra, ...input } = p
  return input
}

export function PersonasView({ personas, onChanged }: Props) {
  const notice = useNotice()
  const [selectedId, setSelectedId] = useState<string | null>(personas[0]?.id ?? null)
  const [creating, setCreating] = useState(personas.length === 0)
  const [dialog, setDialog] = useState<'none' | 'delete' | 'clear'>('none')
  const selected = creating ? null : personas.find((p) => p.id === selectedId) ?? null
  const initial = useMemo(
    () => (selected ? toInput(selected) : defaultPersonaInput('', personas.map((p) => p.color))),
    [selected, personas]
  )
  // The colors of the other personas, so that a shade of the provider is not taken twice.
  const usedColors = useMemo(() => personas.filter((p) => p.id !== selected?.id).map((p) => p.color), [personas, selected])

  const save = async (input: PersonaInput) => {
    try {
      const saved = selected ? await api.personas.update(selected.id, input) : await api.personas.create(input)
      await onChanged()
      setCreating(false)
      setSelectedId(saved.id)
      notice.info(selected ? 'Saved.' : `${saved.name} created.`)
    } catch (err) {
      notice.error(err)
    }
  }

  /** Deletes the persona for good or archives it; it leaves the list either way. */
  const remove = async (how: 'delete' | 'archive') => {
    if (!selected) return
    try {
      await (how === 'delete' ? api.personas.delete(selected.id) : api.personas.archive(selected.id))
      setDialog('none')
      await onChanged()
      setSelectedId(null)
      notice.info(how === 'delete' ? `${selected.name} deleted.` : `${selected.name} archived.`)
    } catch (err) {
      notice.error(err)
    }
  }

  return (
    <div className="page">
      <div className="page-head">
        <h1>Personas</h1>
        <button
          className="btn primary"
          onClick={() => {
            setCreating(true)
            setSelectedId(null)
          }}
        >
          New persona
        </button>
      </div>
      <div className="split">
        <ul className="list">
          {personas.length === 0 && <li className="hint" style={{ padding: 10 }}>No personas yet.</li>}
          {personas.map((p) => (
            <li key={p.id}>
              <button
                className={`list-item ${!creating && p.id === selected?.id ? 'active' : ''}`}
                onClick={() => {
                  setCreating(false)
                  setSelectedId(p.id)
                }}
              >
                <span className="dot" style={{ background: p.color }} />
                <span>
                  {personaLabel(p)}
                  <span className="sub">
                    {p.provider === 'anthropic' ? 'Anthropic' : 'OpenAI'} · {p.model}
                    {p.blackBox ? ' · Black box' : ''}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
        {creating || selected ? (
          <PersonaForm
            key={selected?.id ?? 'new'}
            persona={selected}
            initial={initial}
            usedColors={usedColors}
            onSave={save}
            onDelete={selected ? () => setDialog('delete') : undefined}
            onClearMemory={selected ? () => setDialog('clear') : undefined}
          />
        ) : (
          <div className="empty">Select a persona on the left or create a new one.</div>
        )}
      </div>
      {dialog === 'delete' && selected && (
        <DeleteDialog
          title={`Delete ${selected.name}?`}
          text={personaDeleteText(selected.name)}
          onDelete={() => remove('delete')}
          onArchive={() => remove('archive')}
          onCancel={() => setDialog('none')}
        />
      )}
      {dialog === 'clear' && selected && (
        <ClearMemoryDialog persona={selected} onDone={() => setDialog('none')} onCancel={() => setDialog('none')} />
      )}
    </div>
  )
}
