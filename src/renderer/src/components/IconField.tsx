import { useEffect, useMemo, useState } from 'react'
import type { IconSubject, Topic, TopicIconChoice } from '../../../shared/types'
import { ICON_COLORS, ICON_NAMES, iconIdeas, iconLabel, searchIcons, type IconTags } from '../../../shared/topicIcons'
import { api } from '../api'
import { useNotice } from './Notices'
import { IconGlyph, TopicIcon } from './TopicIcon'

/** At most this many icons for a search; more words find fewer. */
const MAX_FOUND = 60

/** The color of the first icon you choose for a topic, until you choose another. */
const FIRST_COLOR = ICON_COLORS.find((c) => c.name === 'blue')?.hex ?? ICON_COLORS[0].hex

/** The keywords of the icons: they come the first time you change an icon. */
let tagsLoading: Promise<IconTags> | null = null
function loadTags(): Promise<IconTags> {
  tagsLoading ??= import('lucide-static/tags.json').then((m) => m.default as IconTags)
  return tagsLoading
}

/** The icon of a topic as it is saved; null while it has none. */
function savedChoice(topic: Topic | undefined): TopicIconChoice | null {
  if (!topic?.icon) return null
  return { name: topic.icon, color: topic.iconColor, by: topic.iconBy || 'archivist', ideas: topic.iconIdeas }
}

/** The archivist's icons for the grid: its choice and its more ideas. */
function ideaGrid(choice: TopicIconChoice | null): string[] {
  if (!choice) return []
  return choice.by === 'archivist' ? [choice.name, ...choice.ideas.filter((name) => name !== choice.name)] : choice.ideas
}

function foundLabel(names: string[], total: number): string {
  if (!total) return 'No icon found. The icons have English names and keywords.'
  if (total > names.length) return `The first ${names.length} of ${total} icons. More words find fewer.`
  return total === 1 ? '1 icon' : `${total} icons`
}

function IconGrid({ names, selected, onPick }: { names: string[]; selected: string; onPick(name: string): void }) {
  return (
    <div className="icon-grid">
      {names.map((name) => (
        <button
          key={name}
          type="button"
          className={name === selected ? 'selected' : ''}
          title={iconLabel(name)}
          aria-label={iconLabel(name)}
          aria-pressed={name === selected}
          onClick={() => onPick(name)}
        >
          <IconGlyph name={name} />
        </button>
      ))}
    </div>
  )
}

interface Props {
  /** The topic as it is saved; none for a new topic. */
  topic?: Topic
  /** What the archivist reads: the title and description in the dialog. */
  subject: IconSubject
  /** The icon chosen in the dialog, by you or the archivist; null keeps the topic's own. */
  choice: TopicIconChoice | null
  onChoose(choice: TopicIconChoice): void
}

/**
 * The icon of a topic in its dialog: the tile, who chose the icon, Suggest
 * again, and Change … with the archivist's more ideas, a search in all icons
 * and the colors.
 */
export function IconField({ topic, subject, choice, onChoose }: Props) {
  const notice = useNotice()
  const current = choice ?? savedChoice(topic)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [tags, setTags] = useState<IconTags | null>(null)
  const [suggesting, setSuggesting] = useState(false)
  const [firstColor, setFirstColor] = useState(FIRST_COLOR)
  // The ideas of the newest suggestion in the dialog; they keep their order while you choose from them.
  const [suggested, setSuggested] = useState<string[] | null>(null)
  const grid = suggested ?? ideaGrid(savedChoice(topic))
  const found = useMemo(() => searchIcons(query, tags ?? {}, MAX_FOUND), [query, tags])

  useEffect(() => {
    if (!open || tags) return
    let live = true
    loadTags().then(
      (loaded) => live && setTags(loaded),
      (err) => notice.error(err)
    )
    return () => {
      live = false
    }
  }, [open, tags, notice])

  const suggest = async () => {
    setSuggesting(true)
    try {
      const suggestion = await api.topics.suggestIcon(subject)
      setSuggested([suggestion.name, ...suggestion.ideas])
      onChoose({ ...suggestion, by: 'archivist' })
      setQuery('')
      setOpen(true)
    } catch (err) {
      notice.error(err)
    } finally {
      setSuggesting(false)
    }
  }

  const pick = (name: string) => {
    onChoose({ name, color: current?.color || firstColor, by: 'you', ideas: iconIdeas([...grid, ...(current?.ideas ?? [])], name) })
  }

  const pickColor = (color: string) => {
    if (current) onChoose({ ...current, color, by: 'you' })
    else setFirstColor(color)
  }

  const color = current?.color || firstColor
  const hint = current
    ? current.by === 'you'
      ? 'Chosen by you.'
      : subject.blackBox
        ? 'Suggested by the archivist from the title.'
        : 'Suggested by the archivist from the title and description.'
    : topic
      ? 'None yet: the tile shows the first letter of the title.'
      : 'The archivist suggests an icon when you create the topic.'
  return (
    <div className="field" data-testid="icon-field">
      <span className="field-label">Icon</span>
      <div className="icon-field-row">
        <TopicIcon topic={{ title: subject.title, icon: current?.name ?? '', iconColor: current?.color ?? '' }} size="lg" />
        <div className="icon-meta">
          <div className="icon-name">{current ? iconLabel(current.name) : 'No icon yet'}</div>
          <div className="hint">{hint}</div>
        </div>
        {topic && (
          <button className="btn small" type="button" onClick={() => void suggest()} disabled={suggesting || !subject.title.trim()}>
            {suggesting ? 'Suggesting …' : current ? 'Suggest again' : 'Suggest'}
          </button>
        )}
        <button
          className={`btn small${open ? ' pressed' : ''}`}
          type="button"
          aria-label="Change icon"
          aria-expanded={open}
          aria-controls="icon-picker"
          onClick={() => setOpen((o) => !o)}
        >
          Change …
        </button>
      </div>
      {open && (
        <div className="icon-picker" id="icon-picker">
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={`Search ${ICON_NAMES.length.toLocaleString('en')} icons, e.g. money, travel, garden`}
            aria-label="Search icons"
          />
          {query.trim() ? (
            <>
              <div className="picker-label">{foundLabel(found.names, found.total)}</div>
              {found.names.length > 0 && <IconGrid names={found.names} selected={current?.name ?? ''} onPick={pick} />}
            </>
          ) : (
            grid.length > 0 && (
              <>
                <div className="picker-label">More ideas of the archivist</div>
                <IconGrid names={grid} selected={current?.name ?? ''} onPick={pick} />
              </>
            )
          )}
          <div className="picker-label" id="icon-colors-label">
            Color
          </div>
          <div className="icon-colors" role="group" aria-labelledby="icon-colors-label">
            {ICON_COLORS.map((c) => {
              const label = c.name.charAt(0).toUpperCase() + c.name.slice(1)
              return (
                <button
                  key={c.name}
                  type="button"
                  className={`swatch${c.hex === color ? ' active' : ''}`}
                  style={{ background: c.hex }}
                  title={label}
                  aria-label={label}
                  aria-pressed={c.hex === color}
                  onClick={() => pickColor(c.hex)}
                />
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
