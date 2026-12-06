// The model field: every model the app knows for the provider in one list,
// the ones Codex leaves out of its own list under “More models”, and any
// other model ID by hand.

import { useEffect, useState } from 'react'
import { modelsFor } from '../../../shared/models'
import type { Provider } from '../../../shared/types'

/** The entry for a model ID by hand; no model has this ID. */
const OTHER = '\u0000other'

interface Props {
  id: string
  provider: Provider
  value: string
  onChange(model: string): void
  /** The label of the field for a model ID by hand. */
  idLabel: string
  /** The first entry, for an empty value, e.g. the default fallback model. */
  empty?: string
}

export function ModelPicker({ id, provider, value, onChange, idLabel, empty }: Props) {
  const models = modelsFor(provider)
  const listed = value === '' ? empty !== undefined : models.some((m) => m.id === value)
  const [byHand, setByHand] = useState(false)
  // Another provider starts with one of its models from the list.
  useEffect(() => setByHand(false), [provider])
  const typing = byHand || !listed
  const shown = models.filter((m) => !m.more)
  const more = models.filter((m) => m.more)
  return (
    <>
      <select
        id={id}
        value={typing ? OTHER : value}
        onChange={(e) => {
          const chosen = e.target.value
          setByHand(chosen === OTHER)
          if (chosen !== OTHER) onChange(chosen)
        }}
      >
        {empty !== undefined && <option value="">{empty}</option>}
        {shown.map((m) => (
          <option key={m.id} value={m.id}>
            {m.name}
          </option>
        ))}
        {more.length > 0 && (
          <optgroup label="More models">
            {more.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </optgroup>
        )}
        <option value={OTHER}>Other model…</option>
      </select>
      {typing && <input aria-label={idLabel} value={value} placeholder="Model ID" onChange={(e) => onChange(e.target.value.trim())} />}
    </>
  )
}
