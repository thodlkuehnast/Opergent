// The history of the memories: every change becomes a commit in a local Git
// repository next to the files, with the date, who changed it and why. It
// stays on this computer; nothing is ever pushed. Without Git on the computer
// the memories still work, only without a history.

import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { writeFileAtomic, withLock } from './fsutil'

export interface HistoryAuthor {
  name: string
  /** Only for Git; never shown or sent anywhere. */
  email: string
}

/**
 * What a repository tracks; the rest of its folder stays out.
 * - persona: the memory folder of a persona without its topics, which have repositories of their own
 * - all: everything, for the memory of a persona in one topic
 * - topic: in a topic folder only the decisions and the room memories, not the logs or sessions
 */
export type HistoryScope = 'persona' | 'all' | 'topic'

const IGNORE: Record<HistoryScope, string> = {
  persona: ['/topics/', '*.tmp', ''].join('\n'),
  all: ['*.tmp', ''].join('\n'),
  topic: ['/*', '!/.gitignore', '!/DECISIONS.md', '!/rooms/', '/rooms/*/*', '!/rooms/*/Memory.md', '*.tmp', ''].join('\n')
}

const GIT_TIMEOUT_MS = 20_000

let gitMissing = false
let emptyConfig: Promise<string> | null = null

/** An empty file that stands in for your own Git settings, so they cannot change these commits. */
function emptyConfigFile(): Promise<string> {
  emptyConfig ??= (async () => {
    const file = path.join(os.tmpdir(), 'opergent-git-empty.cfg')
    await fs.writeFile(file, '', 'utf8')
    return file
  })()
  return emptyConfig
}

function gitEnv(configFile: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.toUpperCase().startsWith('GIT_')) env[key] = value
  }
  env.GIT_CONFIG_NOSYSTEM = '1'
  env.GIT_CONFIG_GLOBAL = configFile
  env.GIT_TERMINAL_PROMPT = '0'
  env.GIT_OPTIONAL_LOCKS = '0'
  return env
}

function run(cwd: string, args: string[], configFile: string): Promise<{ code: number; stdout: string; stderr: string }> {
  // Settings that make every commit the same, whatever is set on this computer.
  const fixed = ['-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', '-c', 'core.quotepath=false']
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      [...fixed, ...args],
      { cwd, env: gitEnv(configFile), timeout: GIT_TIMEOUT_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') return reject(err)
        const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : 1) : 0
        resolve({ code, stdout: String(stdout), stderr: String(stderr) })
      }
    )
  })
}

/** One line, as Git wants it for a name or a message. */
function oneLine(text: string, fallback: string): string {
  const line = text.replace(/[\r\n<>]+/g, ' ').replace(/\s+/g, ' ').trim()
  return line || fallback
}

/** The author of the steps the app makes on its own. */
const APP_AUTHOR: HistoryAuthor = { name: 'Opergent', email: 'app@opergent.local' }

/**
 * Commits everything that changed in the folder; the caller holds the lock of
 * the repository. With `quiet`, a new repository with nothing in it but its
 * .gitignore gets no commit yet.
 */
async function commitNow(dir: string, scope: HistoryScope, message: string, author: HistoryAuthor, quiet = false): Promise<boolean> {
  if (gitMissing) return false
  try {
    const configFile = await emptyConfigFile()
    await fs.mkdir(dir, { recursive: true })
    const ignore = path.join(dir, '.gitignore')
    if ((await fs.readFile(ignore, 'utf8').catch(() => null)) !== IGNORE[scope]) await writeFileAtomic(ignore, IGNORE[scope])
    try {
      await fs.access(path.join(dir, '.git'))
    } catch {
      const init = await run(dir, ['-c', 'init.defaultBranch=main', 'init', '-q'], configFile)
      if (init.code !== 0) return false
    }
    const add = await run(dir, ['add', '-A'], configFile)
    if (add.code !== 0) return false
    const status = await run(dir, ['status', '--porcelain'], configFile)
    if (status.code !== 0) return false
    const changed = status.stdout.split('\n').filter(Boolean)
    if (changed.length === 0) return true
    if (quiet && changed.every((line) => line.slice(3) === '.gitignore')) return true
    const name = oneLine(author.name, 'Opergent')
    const email = oneLine(author.email, 'opergent@localhost')
    const commit = await run(
      dir,
      ['-c', `user.name=${name}`, '-c', `user.email=${email}`, 'commit', '-q', '--no-verify', '-m', oneLine(message, 'Memory changed')],
      configFile
    )
    return commit.code === 0
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      gitMissing = true
      console.warn('Git was not found, so the memories are kept without a history.')
    } else {
      console.warn('The memory history could not be written:', err)
    }
    return false
  }
}

/**
 * Makes a change in a folder and commits it as one step of the folder's
 * history, with the reason as the message. What is not in the history yet,
 * such as an edit in another program or the text from before the history
 * began, gets a step of its own first, so the change never hides it. Changes
 * of the same folder wait for each other, so every change gets a commit of
 * its own. A failed commit leaves the change as it is.
 */
export function withHistory<T>(
  folder: string,
  scope: HistoryScope,
  message: string,
  author: HistoryAuthor,
  change: () => Promise<T>
): Promise<T> {
  const dir = path.resolve(folder)
  return withLock(path.join(dir, '.git'), async () => {
    await commitNow(dir, scope, 'Earlier changes', APP_AUTHOR, true)
    const result = await change()
    await commitNow(dir, scope, message, author)
    return result
  })
}

/** Commits what changed in the folder meanwhile, e.g. by hand. Returns false without Git. */
export function commitChange(folder: string, scope: HistoryScope, message: string, author: HistoryAuthor): Promise<boolean> {
  const dir = path.resolve(folder)
  return withLock(path.join(dir, '.git'), () => commitNow(dir, scope, message, author))
}

export interface HistoryStep {
  hash: string
  time: string
  author: string
  message: string
}

/** The newest steps of a repository's history, newest first; empty without Git or history. */
export function readHistory(folder: string, limit = 50): Promise<HistoryStep[]> {
  return steps(folder, limit, [])
}

/**
 * The newest steps of one file of a repository, newest first; empty without
 * Git or history. The path is relative to the repository, with forward slashes.
 */
export function readFileHistory(folder: string, relPath: string, limit = 50): Promise<HistoryStep[]> {
  if (!safeRelPath(relPath)) return Promise.resolve([])
  return steps(folder, limit, ['--', relPath])
}

async function steps(folder: string, limit: number, paths: string[]): Promise<HistoryStep[]> {
  if (gitMissing) return []
  try {
    await fs.access(path.join(folder, '.git'))
    const configFile = await emptyConfigFile()
    const log = await run(folder, ['log', `-n${Math.max(1, Math.min(500, limit))}`, '--format=%H%x1f%aI%x1f%an%x1f%s', ...paths], configFile)
    if (log.code !== 0) return []
    return log.stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [hash, time, author, message] = line.split('\x1f')
        return { hash, time, author, message }
      })
  } catch {
    return []
  }
}

/** A path inside a repository: relative, with forward slashes, without “..”. */
function safeRelPath(relPath: string): boolean {
  return relPath !== '' && !relPath.startsWith('/') && !relPath.includes('\\') && relPath.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
}

/**
 * The text of a file as it was at a step of the history, by the step's hash or
 * the start of it; null when the step or the file there does not exist.
 */
export async function readFileAt(folder: string, hash: string, relPath: string): Promise<string | null> {
  if (gitMissing || !/^[0-9a-f]{7,40}$/i.test(hash) || !safeRelPath(relPath)) return null
  try {
    await fs.access(path.join(folder, '.git'))
    const configFile = await emptyConfigFile()
    const shown = await run(folder, ['show', `${hash}:${relPath}`], configFile)
    return shown.code === 0 ? shown.stdout : null
  } catch {
    return null
  }
}
