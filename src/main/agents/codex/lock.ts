// What Codex's sandbox keeps from the commands of a persona. Codex locks
// folders by their paths, so every folder no AI may reach becomes a path the
// commands cannot read. Three things stay readable: in the program folder the
// folder of Codex's own program, since Codex's sandbox runs it from there (it
// still keeps the commands from changing it; the rest of the program folder is
// locked); in Codex's own folder what the sandbox needs for the commands
// (everything else there, such as the sign-in, the sessions and the logs, is
// locked); and the private folder for a persona that may read it. The lock
// names no file that the app itself keeps open with the right to delete it,
// such as Electron's lock against a second start: with such a file in the
// lock, MXC on Windows cannot start any command (HRESULT 0x80070020).

import { lstat, readdir } from 'node:fs/promises'
import path from 'node:path'
import { realPath } from '../../store/fsutil'

/** What Codex's sandbox needs in Codex's folder for the commands: its helpers, temporary files, the snapshot of the shell, its settings. */
const SANDBOX_NEEDS = new Set(['.sandbox', '.sandbox-bin', '.sandbox-secrets', 'tmp', '.tmp', 'shell_snapshots', 'skills', 'rules', 'config.toml'])

export interface CodexLockPlaces {
  /** Folders and files no AI may read. */
  locked: string[]
  /** Folders Codex's sandbox runs its program from. */
  program: string[]
  /** Codex's own folder. */
  codexHome: string | null
  /** A folder in a locked one that the persona may read: the private folder. */
  open: string | null
  /** Files the app itself keeps open with the right to delete them; they hold nothing and stay out of the lock. */
  inUse?: string[]
}

function same(a: string, b: string): boolean {
  return path.relative(a, b) === ''
}

function holds(folder: string, inner: string): boolean {
  const relative = path.relative(folder, inner)
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

async function present(target: string): Promise<boolean> {
  try {
    await lstat(target)
    return true
  } catch {
    return false
  }
}

async function entries(folder: string): Promise<string[]> {
  try {
    return await readdir(folder)
  } catch {
    return []
  }
}

/** The paths Codex's sandbox denies to the commands of a persona, each also where it really leads. */
export async function codexDenied(places: CodexLockPlaces): Promise<string[]> {
  const denied = new Set<string>()
  const home = places.codexHome ? path.resolve(places.codexHome) : null
  const keep = [...places.program, ...(places.open ? [places.open] : []), ...(home ? [home] : [])].map((p) => path.resolve(p))
  const inUse = (places.inUse ?? []).map((p) => path.resolve(p))

  const deny = async (target: string): Promise<void> => {
    denied.add(target)
    // Where a link leads, unless that is something that stays readable.
    const real = await realPath(target)
    if (!keep.some((k) => same(k, real) || holds(real, k))) denied.add(real)
  }
  const visit = async (target: string): Promise<void> => {
    if (!(await present(target))) return
    if (inUse.some((p) => same(p, target))) return
    if (home && same(target, home)) {
      for (const entry of await entries(target)) {
        if (!SANDBOX_NEEDS.has(entry)) await deny(path.join(target, entry))
      }
      return
    }
    if (keep.some((k) => same(k, target))) return
    if (!keep.some((k) => holds(target, k))) return deny(target)
    // Something in it stays readable: everything around it is locked instead.
    for (const entry of await entries(target)) await visit(path.join(target, entry))
  }

  // Codex's own folder also when it lies in none of the locked folders.
  for (const folder of [...places.locked, ...(home ? [home] : [])]) await visit(path.resolve(folder))
  return [...denied]
}
