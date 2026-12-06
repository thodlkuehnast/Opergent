// The icons a topic may have: those of Lucide (https://lucide.dev), from the
// package lucide-static. Lucide is under the ISC License, Copyright (c) 2026
// Lucide Icons and Contributors; see node_modules/lucide-static/LICENSE.

import nodes from 'lucide-static/icon-nodes.json'
import { USER_COLORS } from './defaults'

/** A shape of an icon: an SVG element with its attributes, such as ['path', { d: '…' }]. */
export type IconNode = [tag: string, attributes: Record<string, string>]

const ICONS = nodes as unknown as Record<string, IconNode[]>

/** The names of all icons, such as globe or party-popper. */
export const ICON_NAMES: readonly string[] = Object.keys(ICONS)

export function isIconName(name: unknown): name is string {
  return typeof name === 'string' && Object.hasOwn(ICONS, name)
}

/** The shapes of an icon; null for a name that is no icon. */
export function iconNodes(name: string): IconNode[] | null {
  return isIconName(name) ? ICONS[name] : null
}

/** “party-popper” → “Party popper”. */
export function iconLabel(name: string): string {
  const words = name.replace(/-/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** The colors an icon may have: those of your circle in the chat, with names for the archivist. */
const COLOR_NAMES = ['yellow', 'amber', 'orange', 'red', 'pink', 'purple', 'blue', 'cyan', 'green', 'slate'] as const
export type IconColorName = (typeof COLOR_NAMES)[number]
export const ICON_COLOR_NAMES: readonly [IconColorName, ...IconColorName[]] = COLOR_NAMES
export const ICON_COLORS: readonly { name: IconColorName; hex: string }[] = COLOR_NAMES.map((name, i) => ({ name, hex: USER_COLORS[i] }))

/** The color of the first letter of the title, before a topic has an icon. */
export const NO_ICON_COLOR = ICON_COLORS[ICON_COLORS.length - 1].hex

/** A color as #RRGGBB in capitals; empty when it is none. */
export function iconColor(value: unknown): string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value.trim()) ? value.trim().toUpperCase() : ''
}

export function iconColorName(hex: string): string {
  return ICON_COLORS.find((c) => c.hex === iconColor(hex))?.name ?? hex
}

/** The archivist names at most this many more icons for you to choose from. */
export const MAX_ICON_IDEAS = 9

/** Ideas that are icons, each once and without the icon itself, at most MAX_ICON_IDEAS. */
export function iconIdeas(value: unknown, icon: string): string[] {
  const list = Array.isArray(value) ? value : []
  const ideas: string[] = []
  for (const name of list) {
    if (isIconName(name) && name !== icon && !ideas.includes(name)) ideas.push(name)
    if (ideas.length === MAX_ICON_IDEAS) break
  }
  return ideas
}

/** The keywords of each icon, in English, such as “money” for wallet. */
export type IconTags = Readonly<Record<string, readonly string[]>>

/** How well a word you search for fits an icon: 0 when it does not. */
function fit(word: string, name: string, tags: readonly string[]): number {
  const parts = name.split('-')
  if (name === word) return 100
  if (parts.includes(word)) return 60
  if (tags.includes(word)) return 45
  if (parts.some((part) => part.startsWith(word))) return 40
  if (tags.some((tag) => tag.split(' ').some((part) => part.startsWith(word)))) return 20
  return name.includes(word) ? 10 : 0
}

/**
 * Icons for the words you search for, the best first: each word has to fit
 * the name of the icon or one of its keywords. A whole part of the name fits
 * best, then a keyword, the start of a part and the start of a keyword.
 */
export function searchIcons(query: string, tags: IconTags, limit: number): { names: string[]; total: number } {
  const words = query.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
  if (!words.length) return { names: [], total: 0 }
  const found: { name: string; score: number }[] = []
  for (const name of ICON_NAMES) {
    const fits = words.map((word) => fit(word, name, tags[name] ?? []))
    if (fits.every((f) => f > 0)) found.push({ name, score: fits.reduce((a, b) => a + b, 0) })
  }
  found.sort((a, b) => b.score - a.score || a.name.length - b.name.length || a.name.localeCompare(b.name))
  return { names: found.slice(0, limit).map((f) => f.name), total: found.length }
}
