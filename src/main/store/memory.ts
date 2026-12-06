// Notes in the memory files. The AIs write them only through the tools of the
// app; each note is a dated item at the end of the file, which the archivist
// later condenses.

import type { MemoryTarget } from '../../shared/types'

export const MEMORY_TARGETS: MemoryTarget[] = ['personal', 'topic', 'room']

/** How the log names the memory a note went to. */
export function targetLabel(target: MemoryTarget): string {
  switch (target) {
    case 'personal':
      return 'personal memory'
    case 'topic':
      return 'topic memory'
    case 'room':
      return 'room memory'
  }
}

/** How the tools tell an AI where its note went. */
export function targetForAI(target: MemoryTarget): string {
  switch (target) {
    case 'personal':
      return 'your own memory'
    case 'topic':
      return 'your memory for this topic'
    case 'room':
      return 'the memory of this room'
  }
}

/** The text of the log entry of a note: where it went, the note and why. */
export function noteEntryText(target: MemoryTarget, note: string, reason: string): string {
  return `Noted in the ${targetLabel(target)}:\n\n${note}\n\nReason: ${reason}`
}

/** "2026-12-01T20:31:05.123+01:00" -> "2026-12-01" */
export function noteDate(iso: string): string {
  return /^\d{4}-\d{2}-\d{2}/.exec(iso)?.[0] ?? iso
}

/**
 * Adds a note as a list item with its date at the end of a memory file. A
 * file that is empty gets its heading first. Line breaks in the note stay,
 * indented under the item.
 */
export function addNote(text: string | null, heading: string, note: string, date: string): string {
  const lf = (text ?? '').replace(/\r\n?/g, '\n').replace(/\s+$/, '')
  const head = lf || `# ${heading}`
  const lines = note
    .replace(/\r\n?/g, '\n')
    .trim()
    .split('\n')
    .map((line) => line.trimEnd())
  const item = [`- ${date}: ${lines[0]}`, ...lines.slice(1).map((line) => (line ? `  ${line}` : ''))].join('\n')
  const lastLine = head.split('\n').at(-1) ?? ''
  const gap = /^\s*[-*] /.test(lastLine) || /^ {2}\S/.test(lastLine) ? '\n' : '\n\n'
  return `${head}${gap}${item}\n`
}

/** The text with the line ends of the file it replaces, e.g. after an edit in Notepad. */
export function keepLineEnds(before: string | null, after: string): string {
  return before?.includes('\r\n') ? after.replace(/\r?\n/g, '\r\n') : after
}

/** A file of the memory core: a plain name with .md, optionally in sub folders, never leaving the core. */
export function corePath(name: string): string | null {
  const parts = name.replace(/\\/g, '/').split('/').filter(Boolean)
  if (parts.length === 0 || parts.length > 4) return null
  if (parts.some((p) => p === '.' || p === '..' || !/^[\p{L}\p{N} _.()-]+$/u.test(p) || p.startsWith('.'))) return null
  if (!/\.md$/i.test(parts[parts.length - 1])) return null
  return parts.join('/')
}
