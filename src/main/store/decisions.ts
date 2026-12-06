// Pinned decisions (concept: “Beschluss-Pin”). A post pinned in the chat is
// added to DECISIONS.md of its topic, which every AI of the topic reads. Each
// decision sits between two comment lines with the id of its post, so it can
// be found and unpinned again; the AIs read it without them.

import { nameWithTitle } from '../../shared/labels'
import type { LogEntry } from '../../shared/types'

const ID = String.raw`[A-Za-z0-9_-]+`
const START = new RegExp(String.raw`^<!-- decision:(${ID}) -->[ \t]*$`, 'gm')

function startLine(id: string): string {
  return `<!-- decision:${id} -->`
}

function endLine(id: string): string {
  return `<!-- /decision:${id} -->`
}

/** "2026-12-01T18:48:11.123+01:00" -> "2026-12-01 18:48" */
function shortTime(iso: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(iso)
  return m ? `${m[1]} ${m[2]}` : iso
}

/** The block of a decision: who said it, when and where, then the post as it is. */
export function decisionBlock(entry: LogEntry, roomName: string): string {
  const who = nameWithTitle(entry.authorName || entry.author, entry.authorTitle)
  return [
    startLine(entry.id),
    `### ${shortTime(entry.time)} · ${who} · # ${roomName}`,
    '',
    entry.text.trim(),
    endLine(entry.id)
  ].join('\n')
}

/** The ids of the posts pinned in a decisions file, in the order of the file. */
export function pinnedIds(text: string): string[] {
  const ids: string[] = []
  for (const match of text.replace(/\r\n?/g, '\n').matchAll(START)) {
    if (!ids.includes(match[1])) ids.push(match[1])
  }
  return ids
}

/** Adds a decision at the end; a post that is pinned already stays as it is. */
export function addDecision(text: string, entry: LogEntry, roomName: string): string {
  const lf = text.replace(/\r\n?/g, '\n')
  if (pinnedIds(lf).includes(entry.id)) return lf
  const head = lf.replace(/\s+$/, '')
  return `${head ? `${head}\n\n` : ''}${decisionBlock(entry, roomName)}\n`
}

/**
 * Removes a decision. Without its end line (edited by hand) it reaches to the
 * next decision or the end of the file. Returns the text unchanged when the
 * post is not pinned.
 */
export function removeDecision(text: string, id: string): string {
  const lf = text.replace(/\r\n?/g, '\n')
  const lines = lf.split('\n')
  const start = lines.findIndex((line) => line.trim() === startLine(id))
  if (start < 0) return lf
  let end = lines.findIndex((line, i) => i > start && line.trim() === endLine(id))
  if (end < 0) {
    const next = lines.findIndex((line, i) => i > start && /^<!-- decision:/.test(line.trim()))
    end = next < 0 ? lines.length - 1 : next - 1
  }
  const before = lines.slice(0, start).join('\n').replace(/\s+$/, '')
  const after = lines.slice(end + 1).join('\n').trim()
  const joined = [before, after].filter(Boolean).join('\n\n')
  return joined ? `${joined}\n` : ''
}

export { withoutMarkers } from '../../shared/decisions'

/** A decision in the file with its heading and its text, for the archivist. */
export interface DecisionBlock {
  id: string
  heading: string
  text: string
}

/** Where a decision sits: the lines of its start and end marker; null without an end marker. */
function blockLines(lines: string[], id: string): { start: number; end: number } | null {
  const start = lines.findIndex((line) => line.trim() === startLine(id))
  if (start < 0) return null
  const end = lines.findIndex((line, i) => i > start && line.trim() === endLine(id))
  return end < 0 ? null : { start, end }
}

/** The decisions that have both markers, in the order of the file. */
export function decisionBlocks(text: string): DecisionBlock[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const blocks: DecisionBlock[] = []
  for (const id of pinnedIds(text)) {
    const at = blockLines(lines, id)
    if (!at) continue
    const inner = lines.slice(at.start + 1, at.end)
    const headingAt = inner.findIndex((line) => line.trim() !== '')
    const hasHeading = headingAt >= 0 && inner[headingAt].startsWith('### ')
    const heading = hasHeading ? inner[headingAt] : ''
    const body = hasHeading ? inner.slice(headingAt + 1) : inner
    blocks.push({ id, heading, text: body.join('\n').trim() })
  }
  return blocks
}

/**
 * Gives decisions a new text; their markers and headings stay, and so does
 * everything else in the file. Decisions that are gone meanwhile are left out.
 */
export function replaceDecisionTexts(text: string, texts: Map<string, string>): string {
  let lines = text.replace(/\r\n?/g, '\n').split('\n')
  for (const [id, next] of texts) {
    const at = blockLines(lines, id)
    if (!at) continue
    const block = decisionBlocks(lines.slice(at.start, at.end + 1).join('\n'))[0]
    const replacement = [startLine(id), ...(block?.heading ? [block.heading, ''] : []), ...next.trim().split('\n'), endLine(id)]
    lines = [...lines.slice(0, at.start), ...replacement, ...lines.slice(at.end + 1)]
  }
  return lines.join('\n')
}
