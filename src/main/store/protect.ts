// The folders no AI may reach: everything from using the app (data, with the
// backup and your private folder), the program of the app, its folder in your
// user profile and Claude Code's folder. A work folder may neither lie in one
// of them nor contain one, and the AIs get no file in them, not even with
// your approval. The one exception is your private folder for a persona that
// may read it.

import path from 'node:path'
import { isInside, realPath } from './fsutil'
import { oldFolders, type Layout } from './layout'

export interface ProtectedFolder {
  folder: string
  /** For messages, e.g. “the data folder of the app”. */
  name: string
}

/** The protected folders of a base folder, and those the app adds (program, AppData, Claude Code). */
export function protectedFolders(layout: Layout, extra: ProtectedFolder[] = []): ProtectedFolder[] {
  const old = oldFolders(layout)
    .filter(({ to }) => to !== layout.blank)
    .map(({ from, to }) => ({ folder: from, name: to === layout.privateDir ? 'your private folder' : 'the backup of the data folder' }))
  return [{ folder: layout.data, name: 'the data folder of the app' }, ...old, ...extra]
}

/** The path as it is written and where it really leads, through links. */
async function bothWays(target: string): Promise<{ named: string; real: string }> {
  const named = path.resolve(target)
  return { named, real: await realPath(named) }
}

function within(folder: { named: string; real: string }, target: { named: string; real: string }): boolean {
  return isInside(folder.named, target.named) || isInside(folder.real, target.real)
}

/**
 * The protected folder a path lies in, by its name or through a link; null when none.
 * A path that really leads into an allowed folder (such as the private folder for
 * a persona that may read it) is not protected.
 */
export async function protectedFolderOf(target: string, folders: ProtectedFolder[], allowed: string[] = []): Promise<ProtectedFolder | null> {
  const where = await bothWays(target)
  for (const folder of allowed) {
    if (isInside(await realPath(folder), where.real)) return null
  }
  for (const folder of folders) {
    if (within(await bothWays(folder.folder), where)) return folder
  }
  return null
}

/** A protected folder that lies in the given folder, so that a search there would go through it; null when none. */
export async function protectedFolderWithin(target: string, folders: ProtectedFolder[]): Promise<ProtectedFolder | null> {
  const where = await bothWays(target)
  for (const folder of folders) {
    const held = await bothWays(folder.folder)
    if (isInside(where.named, held.named) || isInside(where.real, held.real)) return folder
  }
  return null
}

/** Why a folder may not be a work folder: it lies in a protected folder or holds one. Null when it may. */
export async function workFolderProblem(workFolder: string, folders: ProtectedFolder[]): Promise<string | null> {
  const inside = await protectedFolderOf(workFolder, folders)
  if (inside) return `The work folder may not be inside ${inside.name} (${inside.folder}).`
  const held = await protectedFolderWithin(workFolder, folders)
  if (held) return `The work folder may not contain ${held.name} (${held.folder}), since the AIs could read everything in it.`
  return null
}
