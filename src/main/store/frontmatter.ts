// Markdown files with a YAML header, as the concept prescribes for all data.

import { parse, stringify } from 'yaml'

export interface MarkdownDoc {
  data: Record<string, unknown>
  body: string
}

const FRONT_MATTER = /^---\n(?:([\s\S]*?)\n)?---[ \t]*(?:\n|$)/

export function normalizeNewlines(text: string): string {
  return text.replace(/^﻿/, '').replace(/\r\n?/g, '\n')
}

export function parseMarkdown(text: string): MarkdownDoc {
  const normalized = normalizeNewlines(text)
  const match = FRONT_MATTER.exec(normalized)
  if (!match) return { data: {}, body: normalized }
  let data: unknown
  try {
    data = match[1] ? parse(match[1]) : {}
  } catch (err) {
    throw new Error(`The YAML header is invalid: ${err instanceof Error ? err.message : String(err)}`)
  }
  const record = data && typeof data === 'object' && !Array.isArray(data) ? (data as Record<string, unknown>) : {}
  return { data: record, body: normalized.slice(match[0].length) }
}

export function stringifyMarkdown(data: Record<string, unknown>, body: string): string {
  const header = stringify(data, { lineWidth: 0 })
  const cleanBody = body.replace(/^\n+/, '')
  return `---\n${header}---\n${cleanBody ? `\n${cleanBody.replace(/\n*$/, '\n')}` : ''}`
}

export interface Section {
  title: string
  content: string
}

/** Splits a markdown body at level-2 headings ("## Title"). */
export function parseSections(body: string): { intro: string; sections: Section[] } {
  const lines = normalizeNewlines(body).split('\n')
  const intro: string[] = []
  const sections: { title: string; lines: string[] }[] = []
  for (const line of lines) {
    const heading = /^## (.+?)\s*$/.exec(line)
    if (heading) {
      sections.push({ title: heading[1], lines: [] })
    } else if (sections.length > 0) {
      sections[sections.length - 1].lines.push(line)
    } else {
      intro.push(line)
    }
  }
  return {
    intro: trimBlankLines(intro.join('\n')),
    sections: sections.map((s) => ({ title: s.title, content: trimBlankLines(s.lines.join('\n')) }))
  }
}

export function trimBlankLines(text: string): string {
  return text.replace(/^(?:[ \t]*\n)+/, '').replace(/(?:\n[ \t]*)+$/, '').replace(/[ \t]+$/, '')
}

export function asString(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return fallback
}

export function asBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value
  if (value === 'ja' || value === 'true' || value === 'an') return true
  if (value === 'nein' || value === 'false' || value === 'aus') return false
  return fallback
}

export function asStringList(value: unknown): string[] {
  if (Array.isArray(value)) return value.map((v) => asString(v)).filter((v) => v.length > 0)
  if (typeof value === 'string' && value.trim()) return value.split(',').map((v) => v.trim()).filter(Boolean)
  return []
}
