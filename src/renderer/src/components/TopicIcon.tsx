import { createElement, type CSSProperties } from 'react'
import type { Topic } from '../../../shared/types'
import { iconNodes, NO_ICON_COLOR } from '../../../shared/topicIcons'
import { luminance } from './Avatar'

/** An icon of Lucide, drawn as Lucide draws it: lines in the color of the text. */
export function IconGlyph({ name }: { name: string }) {
  const nodes = iconNodes(name)
  if (!nodes) return null
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {nodes.map(([tag, attributes], i) => createElement(tag, { key: i, ...attributes }))}
    </svg>
  )
}

/** How much of the color the lines of the icon get, the rest is black: less for light colors such as yellow, so that they stand out on the tile. */
function inkShare(color: string): string {
  const light = luminance(color) ?? 0
  return light >= 0.5 ? '58%' : light >= 0.3 ? '72%' : '82%'
}

/** The first letter of a title, also when it is an emoji or a letter with an accent. */
function firstLetter(title: string): string {
  return Array.from(title.trim())[0]?.toUpperCase() ?? '?'
}

export type TopicIconSize = 'sm' | 'md' | 'lg'

/**
 * The tile of a topic: its icon in its color on a light shade of it, or the
 * first letter of its title until it has one.
 */
export function TopicIcon({ topic, size }: { topic: Pick<Topic, 'title' | 'icon' | 'iconColor'>; size?: TopicIconSize }) {
  const icon = iconNodes(topic.icon) ? topic.icon : ''
  const color = icon && topic.iconColor ? topic.iconColor : NO_ICON_COLOR
  const style = { '--c': color, '--ink': inkShare(color) } as CSSProperties
  return (
    <span
      className={`topic-icon${size ? ` ${size}` : ''}`}
      style={style}
      aria-hidden="true"
      data-icon={icon || undefined}
      data-letter={icon ? undefined : firstLetter(topic.title)}
    >
      {icon && <IconGlyph name={icon} />}
    </span>
  )
}
