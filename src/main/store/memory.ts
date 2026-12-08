// Notes in the memory files. The AIs write them only through the tools of the
// app; each note is a dated item at the end of the file, which the archivist
// later condenses. An AI can replace or remove a note of its own memories.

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

/** The text of the log entry of a changed note: the new text, or none when it was removed, the old one and why. */
export function changedNoteEntryText(target: MemoryTarget, before: string, note: string | null, reason: string): string {
  const old = before
    .split('\n')
    .map((line) => (line ? `> ${line}` : '>'))
    .join('\n')
  return note === null
    ? `Removed a note from the ${targetLabel(target)}:\n\n${old}\n\nReason: ${reason}`
    : `Changed a note in the ${targetLabel(target)}:\n\n${note}\n\nBefore:\n\n${old}\n\nReason: ${reason}`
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
  const item = noteItem(note, date)
  const lastLine = head.split('\n').at(-1) ?? ''
  const gap = /^\s*[-*] /.test(lastLine) || /^ {2}\S/.test(lastLine) ? '\n' : '\n\n'
  return `${head}${gap}${item}\n`
}

/** A note as a list item with its date; its further lines are indented under it. */
function noteItem(note: string, date: string): string {
  const lines = note
    .replace(/\r\n?/g, '\n')
    .trim()
    .split('\n')
    .map((line) => line.trimEnd())
  return [`- ${date}: ${lines[0]}`, ...lines.slice(1).map((line) => (line ? `  ${line}` : ''))].join('\n')
}

/** The shortest piece of a note by which an AI may name it. */
export const MIN_NOTE_PIECE = 3

/** A piece of a note as it is compared: lower case, without the marks of bold text and code, spaces as one. */
function plainNote(text: string): string {
  return text
    .replace(/[*`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLocaleLowerCase()
}

/**
 * Where the notes of a memory file are, by line: each line below the heading
 * that starts at the margin, such as an item of a list, with the lines indented
 * under it, also after an empty line. Headings are no notes.
 */
function noteSpans(lines: string[]): { start: number; end: number }[] {
  const spans: { start: number; end: number }[] = []
  let i = 0
  while (i < lines.length) {
    if (!lines[i].trim() || /^\s/.test(lines[i]) || lines[i].startsWith('#')) {
      i++
      continue
    }
    let end = i + 1
    while (end < lines.length && (!lines[end].trim() || /^\s/.test(lines[end]))) end++
    while (end > i + 1 && !lines[end - 1].trim()) end--
    spans.push({ start: i, end })
    i = end
  }
  return spans
}

/** A note changed in a memory file: the new text of the file and the old note; or why no note was changed. */
export type NoteChange = { text: string; before: string } | { problem: 'short' | 'none' | 'several'; count: number }

/**
 * Replaces the one note of a memory file that contains the piece with the new
 * note, dated and in its place, or removes it when there is no new note. The
 * old note comes back without its list mark, as it was written.
 */
export function changeNote(text: string, piece: string, note: string | null, date: string): NoteChange {
  const wanted = plainNote(piece)
  if (wanted.length < MIN_NOTE_PIECE) return { problem: 'short', count: 0 }
  const lines = text.replace(/\r\n?/g, '\n').replace(/\s+$/, '').split('\n')
  const found = noteSpans(lines).filter((span) => plainNote(lines.slice(span.start, span.end).join('\n')).includes(wanted))
  if (found.length !== 1) return { problem: found.length ? 'several' : 'none', count: found.length }
  const { start, end } = found[0]
  const before = lines
    .slice(start, end)
    .map((line, i) => (i === 0 ? line.replace(/^[-*+] /, '') : line.replace(/^ {2}/, '')))
    .join('\n')
  if (note === null) {
    lines.splice(start, end - start)
    // No second empty line where the note was.
    if (start > 0 && !lines[start - 1].trim() && (start >= lines.length || !lines[start].trim())) lines.splice(start - 1, 1)
  } else {
    lines.splice(start, end - start, ...noteItem(note, date).split('\n'))
  }
  return { text: `${lines.join('\n').replace(/\s+$/, '')}\n`, before }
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
