import type { Persona, Provider } from '../../../shared/types'
import { nameWithTitle } from '../../../shared/labels'
import { ProviderMark, providerLabel } from './ProviderMark'

export const APP_COLOR = '#8A94A3'

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0].slice(0, 1).toUpperCase()
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
}

/** How light a color #RRGGBB looks, from 0 for black to 1 for white; null for no such color. */
export function luminance(color: string): number | null {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color)
  if (!m) return null
  const [r, g, b] = m.slice(1).map((h) => {
    const c = parseInt(h, 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** Dark letters on light colors such as yellow, white letters on dark ones. */
export function letterColor(color: string): string {
  return (luminance(color) ?? 0) > 0.4 ? '#1d232b' : '#fff'
}

export function personaLabel(p: Pick<Persona, 'name' | 'title'>): string {
  return nameWithTitle(p.name, p.title)
}

export function Avatar({
  name,
  color,
  large,
  title,
  provider,
  hint
}: {
  name: string
  color: string
  large?: boolean
  title?: string
  /** Shows the mark of the AI's provider on the circle. */
  provider?: Provider
  /** A second line in the tooltip, e.g. what a click does. */
  hint?: string
}) {
  const label = title ?? name
  const tooltip = provider ? `${label} · ${providerLabel(provider)}` : label
  return (
    <span
      className={`avatar ${large ? 'lg' : ''}`}
      style={{ background: color, color: letterColor(color) }}
      title={hint ? `${tooltip}\n${hint}` : tooltip}
      aria-hidden="true"
    >
      {initials(name)}
      {provider && (
        <span className="avatar-mark" data-provider={provider}>
          <ProviderMark provider={provider} size={large ? 11 : 9} />
        </span>
      )}
    </span>
  )
}

export function PersonaAvatars({
  ids,
  personas,
  onClick,
  hint
}: {
  ids: string[]
  personas: Persona[]
  /** Makes the circles buttons, e.g. to clear the memory of an AI. */
  onClick?(persona: Persona): void
  /** What a click does, below the name in the tooltip. */
  hint?: string
}) {
  if (ids.length === 0) return <span className="faint">No personas yet</span>
  return (
    <span className="avatars">
      {ids.map((id) => {
        const p = personas.find((x) => x.id === id)
        const avatar = (
          <Avatar
            key={id}
            name={p?.name ?? id}
            title={p ? personaLabel(p) : id}
            color={p?.color ?? APP_COLOR}
            provider={p?.provider}
            hint={p && onClick ? hint : undefined}
          />
        )
        if (!p || !onClick) return avatar
        return (
          <button key={id} className="avatar-button" aria-label={`${p.name}: ${hint ?? 'open'}`} onClick={() => onClick(p)}>
            {avatar}
          </button>
        )
      })}
    </span>
  )
}

export function ParticipantChecklist({
  personas,
  selected,
  onChange
}: {
  personas: Persona[]
  selected: string[]
  onChange(ids: string[]): void
}) {
  if (personas.length === 0) return <div className="hint">Create personas first.</div>
  return (
    <div className="checklist">
      {personas.map((p) => (
        <label key={p.id} className="check">
          <input
            type="checkbox"
            checked={selected.includes(p.id)}
            onChange={(e) =>
              onChange(e.target.checked ? [...selected, p.id] : selected.filter((id) => id !== p.id))
            }
          />
          <span className="dot" style={{ background: p.color }} />
          <span>{personaLabel(p)}</span>
          <span className="faint">{p.model}</span>
        </label>
      ))}
    </div>
  )
}
