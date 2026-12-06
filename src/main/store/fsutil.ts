import { promises as fs } from 'node:fs'
import path from 'node:path'

const RETRYABLE = new Set(['EPERM', 'EACCES', 'EBUSY'])

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function errorCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err ? String((err as { code: unknown }).code) : undefined
}

export async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p)
    return true
  } catch {
    return false
  }
}

export async function isDirectory(p: string): Promise<boolean> {
  try {
    return (await fs.stat(p)).isDirectory()
  } catch {
    return false
  }
}

export async function readTextIfExists(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, 'utf8')
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return null
    throw err
  }
}

/**
 * Writes a file via a temporary file and a rename, so a crash never leaves a
 * half-written file behind. Retries briefly when Windows holds a lock
 * (virus scanner, indexer).
 */
export async function writeFileAtomic(file: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`
  await fs.writeFile(tmp, content, 'utf8')
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(tmp, file)
      return
    } catch (err) {
      if (attempt >= 5 || !RETRYABLE.has(errorCode(err) ?? '')) {
        await fs.rm(tmp, { force: true })
        throw err
      }
      await sleep(50 * (attempt + 1))
    }
  }
}

/** Renames with the same retry behaviour as writeFileAtomic. */
export async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fs.rename(from, to)
      return
    } catch (err) {
      if (attempt >= 5 || !RETRYABLE.has(errorCode(err) ?? '')) throw err
      await sleep(100 * (attempt + 1))
    }
  }
}

/**
 * Deletes a folder for good. It first moves into the trash folder in one step,
 * so it is gone at once, even while Windows still holds one of its files;
 * what cannot be deleted right away goes when the trash is emptied.
 */
export async function deleteFolder(folder: string, trash: string): Promise<void> {
  if (!(await exists(folder))) return
  let target = folder
  try {
    await fs.mkdir(trash, { recursive: true })
    target = path.join(trash, `${path.basename(folder)}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`)
    await renameWithRetry(folder, target)
  } catch (err) {
    // On another drive it cannot move; then it is deleted where it is.
    if (errorCode(err) !== 'EXDEV') throw err
    target = folder
  }
  try {
    await fs.rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  } catch (err) {
    if (target === folder) throw err
    console.warn(`${target} is deleted at the next start:`, err)
  }
}

const locks = new Map<string, Promise<unknown>>()

/** Runs fn after every earlier call with the same key has finished. */
export function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve()
  const run = previous.catch(() => undefined).then(fn)
  const tail = run.catch(() => undefined)
  locks.set(key, tail)
  void tail.then(() => {
    if (locks.get(key) === tail) locks.delete(key)
  })
  return run
}

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0')
}

/** Local time with UTC offset, e.g. 2026-12-01T11:26:19.123+01:00 */
export function localIso(d: Date = new Date()): string {
  const offset = -d.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  const abs = Math.abs(offset)
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  )
}

/** Local date, e.g. 2026-12-01 */
export function localDate(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** For folder names, e.g. 2026-12-01_112619 */
export function stamp(d: Date = new Date()): string {
  return `${localDate(d)}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
}

/** Month key for log files, e.g. 2026-12 */
export function monthKey(d: Date = new Date()): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`
}

export async function listSubdirectories(dir: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true })
    return entries.filter((e) => e.isDirectory()).map((e) => e.name)
  } catch (err) {
    if (errorCode(err) === 'ENOENT') return []
    throw err
  }
}

/**
 * The bytes of the files in a folder and in all its subfolders; links are not
 * followed. Null when there is no such folder. A file or folder that goes away
 * meanwhile counts as nothing.
 */
export async function folderSize(dir: string): Promise<number | null> {
  let entries
  try {
    entries = await fs.readdir(dir, { withFileTypes: true })
  } catch (err) {
    if (errorCode(err) === 'ENOENT' || errorCode(err) === 'ENOTDIR') return null
    throw err
  }
  const sizes = await Promise.all(
    entries.map(async (entry) => {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) return (await folderSize(full)) ?? 0
      if (!entry.isFile()) return 0
      try {
        return (await fs.lstat(full)).size
      } catch (err) {
        if (errorCode(err) === 'ENOENT') return 0
        throw err
      }
    })
  )
  return sizes.reduce((sum, n) => sum + n, 0)
}

/** True if child is inside parent (or equal to it), by the names of the paths. */
export function isInside(parent: string, child: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(child))
  if (relative === '') return true
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

/**
 * Where a path really leads, through links (symbolic links, junctions). For a
 * path that does not exist yet: where its nearest existing folder leads, with
 * the rest of the path added.
 */
export async function realPath(target: string): Promise<string> {
  const resolved = path.resolve(target)
  const rest: string[] = []
  let current = resolved
  for (;;) {
    try {
      return path.join(await fs.realpath(current), ...rest)
    } catch {
      const parent = path.dirname(current)
      if (parent === current) return resolved
      rest.unshift(path.basename(current))
      current = parent
    }
  }
}

/** True if child is inside parent also where links lead: a link inside that points outside is outside. */
export async function isReallyInside(parent: string, child: string): Promise<boolean> {
  if (!isInside(parent, child)) return false
  return isInside(await realPath(parent), await realPath(child))
}
