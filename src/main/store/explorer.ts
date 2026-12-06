// File listing for the explorer column. Everything stays inside the topic's
// work folder.

import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { FileEntry, FileKind, TextFile } from '../../shared/types'
import { isReallyInside, writeFileAtomic } from './fsutil'
import { CHAT_COPY, CHAT_COPY_IGNORE } from './log'

const HIDDEN = new Set(['.git'])

export function resolveInside(root: string, relPath: string): string {
  if (typeof relPath !== 'string') throw new Error('Invalid path.')
  const parts = relPath.split(/[\\/]+/).filter((p) => p && p !== '.')
  if (parts.some((p) => p === '..')) throw new Error('The path is outside the work folder.')
  const base = path.resolve(root)
  const target = path.resolve(base, ...parts)
  const relative = path.relative(base, target)
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error('The path is outside the work folder.')
  }
  return target
}

/** A path in the work folder, checked also where links in it lead: a link to outside is refused. */
export async function resolveReallyInside(root: string, relPath: string): Promise<string> {
  const target = resolveInside(root, relPath)
  if (!(await isReallyInside(root, target))) throw new Error('The path leads outside the work folder.')
  return target
}

export function toRelPath(root: string, absolute: string): string {
  return path.relative(path.resolve(root), absolute).split(path.sep).join('/')
}

export async function listFolder(root: string, relPath: string): Promise<FileEntry[]> {
  const dir = await resolveReallyInside(root, relPath)
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch (err) {
    const code = (err as { code?: string }).code
    if (code === 'ENOENT') throw new Error(`The folder does not exist: ${dir}`)
    throw err
  }
  const result: FileEntry[] = []
  // The file that keeps searches out of the copy of the chat is of no use to you.
  const chatCopy = toRelPath(root, dir) === CHAT_COPY
  for (const entry of entries) {
    if (HIDDEN.has(entry.name) || (chatCopy && entry.name === CHAT_COPY_IGNORE)) continue
    const absolute = path.join(dir, entry.name)
    let kind: FileKind = entry.isDirectory() ? 'dir' : entry.isFile() ? 'file' : 'other'
    let size = 0
    let modified = ''
    try {
      const stat = await fs.stat(absolute)
      if (entry.isSymbolicLink()) kind = stat.isDirectory() ? 'dir' : stat.isFile() ? 'file' : 'other'
      size = stat.isFile() ? stat.size : 0
      modified = stat.mtime.toISOString()
    } catch {
      // Broken link or no access: list it anyway.
    }
    result.push({ name: entry.name, relPath: toRelPath(root, absolute), kind, size, modified })
  }
  return result.sort((a, b) => {
    if ((a.kind === 'dir') !== (b.kind === 'dir')) return a.kind === 'dir' ? -1 : 1
    return a.name.localeCompare(b.name, 'de', { sensitivity: 'base' })
  })
}

/**
 * Files that the system would run rather than show: programs, scripts, shortcuts,
 * installers, and disk images and connections that open with what they carry. An
 * AI may have written them into the work folder, so the app does not start them;
 * it shows them in the file manager instead.
 */
const PROGRAMS =
  /\.(exe|com|bat|cmd|ps1|psm1|psd1|ps1xml|psc1|vb|vbs|vbe|js|jse|mjs|cjs|ws|wsf|wsh|wsc|msh|msh1|msh2|mshxml|msh1xml|msh2xml|msc|msi|msp|mst|msix|msixbundle|appx|appxbundle|appinstaller|scr|pif|cpl|hta|lnk|url|website|shb|shs|reg|inf|jar|xbap|appref-ms|application|gadget|scf|sct|chm|hlp|settingcontent-ms|library-ms|search-ms|searchconnector-ms|diagcab|iso|img|vhd|vhdx|rdp|xll|mde|accde|ade|adp|py|pyw|sh|bash|desktop|appimage|run|command|app)$/i

export function startsProgram(file: string): boolean {
  // Windows drops dots and spaces at the end of a name: “setup.exe.” runs as setup.exe.
  return PROGRAMS.test(file.replace(/[. ]+$/, ''))
}

/** Files the editor opens. */
export const EDITABLE = /\.(md|markdown)$/i
/** Larger files open only in their own program. */
export const MAX_EDIT_BYTES = 1024 * 1024

async function editablePath(root: string, relPath: string): Promise<string> {
  const file = resolveInside(root, relPath)
  if (!EDITABLE.test(file)) throw new Error('Only Markdown files open in the editor.')
  return resolveReallyInside(root, relPath)
}

export async function readTextFile(root: string, relPath: string): Promise<TextFile> {
  const file = await editablePath(root, relPath)
  const stat = await fs.stat(file)
  if (!stat.isFile()) throw new Error('This is not a file.')
  if (stat.size > MAX_EDIT_BYTES) {
    throw new Error(`The file is too large for the editor (${(stat.size / 1024 / 1024).toFixed(1)} MB). Open it with “Open”.`)
  }
  const raw = await fs.readFile(file, 'utf8')
  return {
    relPath: toRelPath(root, file),
    text: raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'),
    modified: stat.mtime.toISOString()
  }
}

/** Saves the text with the line ends and byte order mark the file has on disk. */
export async function writeTextFile(root: string, relPath: string, text: unknown): Promise<TextFile> {
  if (typeof text !== 'string') throw new Error('Invalid text.')
  const file = await editablePath(root, relPath)
  if (Buffer.byteLength(text, 'utf8') > MAX_EDIT_BYTES) throw new Error('The text is too long for the editor.')
  let before = ''
  try {
    before = await fs.readFile(file, 'utf8')
  } catch {
    // The file is new or was deleted meanwhile: plain line ends.
  }
  const lf = text.replace(/\r\n?/g, '\n')
  const body = before.includes('\r\n') ? lf.replace(/\n/g, '\r\n') : lf
  await writeFileAtomic(file, before.startsWith('\uFEFF') ? `\uFEFF${body}` : body)
  const stat = await fs.stat(file)
  return { relPath: toRelPath(root, file), text: lf, modified: stat.mtime.toISOString() }
}
