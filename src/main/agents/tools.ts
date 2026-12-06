// Which Claude Code tools a persona gets, and plain words for what a tool call
// does. Used for approval cards, the activity line and the log.

import os from 'node:os'
import path from 'node:path'
import type { Rights } from '../../shared/types'
import { COMMAND_TOOLS } from '../../shared/rules'
import { isReallyInside } from '../store/fsutil'
import { appToolActivity, isAppTool } from './apptools'

const READ_TOOLS = ['Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'TodoWrite']
const WRITE_TOOLS = ['Edit', 'Write', 'NotebookEdit']

/** Tools per right level: talk has none, every level adds to the one before. */
export function toolsFor(rights: Rights): string[] {
  switch (rights) {
    case 'talk':
      return []
    case 'read':
      return [...READ_TOOLS]
    case 'write':
      return [...READ_TOOLS, ...WRITE_TOOLS]
    case 'commands':
      return [...READ_TOOLS, ...WRITE_TOOLS, ...COMMAND_TOOLS]
  }
}

/** Tools that change files; Delete is how Codex removes one. */
export const FILE_WRITE_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit', 'Delete'])
export const FILE_READ_TOOLS = new Set(['Read', 'Glob', 'Grep'])

function field(input: Record<string, unknown>, key: string): string {
  const value = input[key]
  return typeof value === 'string' ? value : ''
}

/** The file or folder a file tool works on; null when it has none (then it works in the work folder). */
export function toolPath(tool: string, input: Record<string, unknown>): string | null {
  if (tool === 'NotebookEdit') return field(input, 'notebook_path') || null
  if (tool === 'Glob' || tool === 'Grep') return field(input, 'path') || null
  if (FILE_READ_TOOLS.has(tool) || FILE_WRITE_TOOLS.has(tool)) return field(input, 'file_path') || null
  return null
}

/** The fixed start of a search pattern: the part before the first wildcard. */
function patternBase(pattern: string): string {
  const wildcard = pattern.search(/[*?[{]/)
  return (wildcard < 0 ? pattern : pattern.slice(0, wildcard)) || '.'
}

/** The pattern of a search: Glob's pattern, Grep's file filter. */
function searchPattern(tool: string, input: Record<string, unknown>): string {
  return tool === 'Glob' ? field(input, 'pattern') : tool === 'Grep' ? field(input, 'glob') : ''
}

/** A choice in braces that starts a path of its own ("{/etc,…}", "{..,…}", "{~,…}"): its start cannot be checked. */
const BRACE_PATH = /[{,]\s*(?:[\\/]|[a-z]:|~|\.\.)/i

/** Claude Code reads ~ as the home folder, so the check does too. */
function expandHome(file: string): string {
  if (file === '~') return os.homedir()
  if (file.startsWith('~/') || file.startsWith('~\\')) return path.join(os.homedir(), file.slice(2))
  return file
}

/**
 * Every path a file tool reaches: its file or folder, and for a search the
 * fixed start of its pattern, counted from the folder it searches.
 */
export function toolPaths(tool: string, input: Record<string, unknown>): string[] {
  const paths: string[] = []
  const file = toolPath(tool, input)
  if (file) paths.push(expandHome(file))
  const pattern = searchPattern(tool, input)
  if (pattern) {
    const base = expandHome(patternBase(pattern))
    paths.push(file && !path.isAbsolute(base) ? path.join(expandHome(file), base) : base)
  }
  return paths
}

/**
 * Whether a file tool reaches outside the work folder, also through a link in
 * it that leads outside. A tool without a path works in the work folder.
 */
export async function leavesWorkFolder(
  workFolder: string,
  tool: string,
  input: Record<string, unknown>,
  extra: (string | null)[] = []
): Promise<boolean> {
  if (BRACE_PATH.test(searchPattern(tool, input))) return true
  const paths = [...toolPaths(tool, input), ...extra]
    .filter((p): p is string => typeof p === 'string' && p.length > 0)
    .map((p) => path.resolve(workFolder, p))
  const inside = await Promise.all(paths.map((p) => isReallyInside(workFolder, p)))
  return inside.some((yes) => !yes)
}

/** The folders no AI may reach, as the app checks them for one persona. */
export interface Locks {
  /** The protected folder a path lies in, also through a link. */
  of(target: string): Promise<{ folder: string; name: string } | null>
  /** A protected folder inside a folder, which a search there would go through. */
  within(target: string): Promise<{ folder: string; name: string } | null>
  /** A copy of the chat inside a folder: a search there leaves it out, unless its file filter reaches into it. */
  copyWithin(target: string): Promise<{ folder: string; name: string } | null>
}

/**
 * Why a file tool may not run at all, not even with the approval of the user:
 * it reaches a folder no AI may reach, or a search would go through one.
 * Null when it does not.
 */
export async function lockedReason(
  workFolder: string,
  tool: string,
  input: Record<string, unknown>,
  locks: Locks,
  extra: (string | null)[] = []
): Promise<string | null> {
  if (BRACE_PATH.test(searchPattern(tool, input))) {
    return 'A search pattern with folders in braces cannot be checked. Search each folder on its own.'
  }
  const paths = [...toolPaths(tool, input), ...extra]
    .filter((p): p is string => typeof p === 'string' && p.length > 0)
    .map((p) => path.resolve(workFolder, p))
  const search = tool === 'Glob' || tool === 'Grep'
  for (const target of paths) {
    const inside = await locks.of(target)
    if (inside) return `This is in ${inside.name} (${inside.folder}). No AI may read or change files there, also not with the approval of the user.`
    const held = search ? await locks.within(target) : null
    if (held) return `This search would go through ${held.name} (${held.folder}), which no AI may read. Search a folder that does not hold it.`
  }
  const filter = tool === 'Grep' ? field(input, 'glob') : ''
  if (filter && !filterKeepsOutOfCopies(filter)) {
    const copy = await locks.copyWithin(path.resolve(workFolder, expandHome(toolPath(tool, input) ?? '.')))
    if (copy) {
      return `This search would go through ${copy.name} (${copy.folder}), which no AI may read, and its file filter could reach into it. Use a filter that names a file type, such as *.ts, or search without one.`
    }
  }
  return null
}

/**
 * Whether the file filter of a search keeps out of the copies of the chat.
 * Their file .rgignore keeps ripgrep out, but a filter that matches a room
 * folder in a copy (such as * or **) overrides it. A room folder has no dot
 * in its name, so a filter whose names all need a dot keeps out.
 */
export function filterKeepsOutOfCopies(filter: string): boolean {
  // Claude Code splits the filter at spaces, and at commas outside braces.
  const globs = filter.split(/\s+/).flatMap((glob) => (glob.includes('{') && glob.includes('}') ? [glob] : glob.split(',')))
  return globs
    .filter((glob) => glob && !glob.startsWith('!'))
    .every((glob) => {
      const choices = expandBraces(glob)
      return (
        choices !== null &&
        choices.every((choice) => {
          const name = choice.slice(Math.max(choice.lastIndexOf('/'), choice.lastIndexOf('\\')) + 1)
          return name.replace(/\[[^\]]*\]/g, '').includes('.')
        })
      )
    })
}

/** The globs a glob with choices in braces stands for, such as *.{ts,md} for *.ts and *.md; null for too many. */
function expandBraces(glob: string, limit = 64): string[] | null {
  const open = glob.indexOf('{')
  if (open < 0) return [glob]
  let depth = 0
  for (let end = open; end < glob.length; end++) {
    if (glob[end] === '{') depth++
    else if (glob[end] === '}' && --depth === 0) {
      const parts: string[] = []
      let start = open + 1
      let level = 0
      for (let i = open + 1; i < end; i++) {
        if (glob[i] === '{') level++
        else if (glob[i] === '}') level--
        else if (glob[i] === ',' && level === 0) {
          parts.push(glob.slice(start, i))
          start = i + 1
        }
      }
      parts.push(glob.slice(start, end))
      const rest = expandBraces(glob.slice(end + 1), limit)
      if (!rest) return null
      const all: string[] = []
      for (const part of parts) {
        const heads = expandBraces(glob.slice(0, open) + part, limit)
        if (!heads) return null
        for (const head of heads) for (const tail of rest) all.push(head + tail)
        if (all.length > limit) return null
      }
      return all
    }
  }
  // Braces that do not close: ripgrep refuses such a filter.
  return [glob]
}

/** Shows a path relative to the work folder when it is inside it. */
export function displayPath(file: string, workFolder: string): string {
  const resolved = path.resolve(workFolder, file)
  const rel = path.relative(workFolder, resolved)
  if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel.split(path.sep).join('/')
  return resolved
}

export interface ToolSummary {
  /** e.g. "run a command" */
  action: string
  /** the command, file, address or search words */
  detail: string
}

export function summarizeTool(tool: string, input: Record<string, unknown>, workFolder: string): ToolSummary {
  const file = toolPath(tool, input)
  const shown = file ? displayPath(file, workFolder) : ''
  switch (tool) {
    case 'Bash':
    case 'PowerShell':
      return { action: 'run a command', detail: field(input, 'command') }
    case 'Read':
      return { action: 'read a file', detail: shown }
    case 'Edit':
    case 'NotebookEdit':
      return { action: 'change a file', detail: shown }
    case 'Write':
      return { action: 'write a file', detail: shown }
    case 'Delete':
      return { action: 'delete a file', detail: shown }
    case 'Glob':
    case 'Grep':
      return { action: 'search files', detail: [field(input, 'pattern'), shown ? `in ${shown}` : ''].filter(Boolean).join(' ') }
    case 'WebFetch':
      return { action: 'open a web page', detail: field(input, 'url') }
    case 'WebSearch':
      return { action: 'search the web', detail: field(input, 'query') }
    case 'SandboxNetworkAccess':
      return { action: 'connect to the network', detail: field(input, 'host') }
    default: {
      let detail = ''
      try {
        detail = JSON.stringify(input)
      } catch {
        detail = ''
      }
      return { action: `use the tool ${tool}`, detail: detail.length > 300 ? `${detail.slice(0, 300)}…` : detail }
    }
  }
}

function short(text: string, max = 80): string {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

/** The activity line while a tool runs, e.g. "Running npm test". */
export function activityFor(tool: string, input: Record<string, unknown>, workFolder: string): string {
  if (isAppTool(tool)) return appToolActivity(tool)
  const { detail } = summarizeTool(tool, input, workFolder)
  switch (tool) {
    case 'Bash':
    case 'PowerShell':
      return `Running ${short(detail)}`
    case 'Read':
      return `Reading ${short(detail)}`
    case 'Edit':
    case 'NotebookEdit':
    case 'Write':
      return `Writing ${short(detail)}`
    case 'Delete':
      return `Deleting ${short(detail)}`
    case 'Glob':
    case 'Grep':
      return 'Searching files'
    case 'WebFetch':
      return `Opening ${short(detail)}`
    case 'WebSearch':
      return `Searching the web for ${short(detail, 60)}`
    case 'SandboxNetworkAccess':
      return `Connecting to ${short(detail)}`
    case 'TodoWrite':
      return 'Planning the next steps'
    default:
      return `Using ${tool}`
  }
}
