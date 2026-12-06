// The copy of the chat that earlier versions of the app wrote into the work
// folder of every topic: a folder Log with a month file per room. The app
// writes none any more, since the copy put every post, command output and note
// into your project folder. An old copy stays locked for the AIs until you
// remove it under Settings, which deletes only the files the app wrote there.

import { promises as fs } from 'node:fs'
import path from 'node:path'
import { CHAT_COPY, CHAT_COPY_IGNORE } from './log'

/** A room folder in the copy: the id of a room. */
const ROOM = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/
/** A month file of a room, such as 2026-12.md. */
const MONTH = /^\d{4}-\d{2}\.md$/
/** How every month file of the app begins. */
const HEADING = '# Log · '

export interface ChatCopy {
  /** The Log folder in the work folder. */
  folder: string
  /** The folder is a link: the app neither looks into it nor deletes through it. */
  link: boolean
  /** The files the app wrote there: the month files of the rooms and the .rgignore. */
  files: string[]
}

async function beginsWith(file: string, text: string): Promise<boolean> {
  const handle = await fs.open(file, 'r')
  try {
    const buffer = Buffer.alloc(Buffer.byteLength(text))
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    return buffer.subarray(0, bytesRead).toString('utf8') === text
  } finally {
    await handle.close()
  }
}

/** The files of the app in the Log folder of a work folder; null when it holds none. */
export async function findChatCopy(workFolder: string): Promise<ChatCopy | null> {
  const folder = path.join(workFolder, CHAT_COPY)
  let stat
  try {
    stat = await fs.lstat(folder)
  } catch {
    return null
  }
  // Node reports a junction as a link too.
  if (stat.isSymbolicLink()) return { folder, link: true, files: [] }
  if (!stat.isDirectory()) return null
  const files: string[] = []
  try {
    for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
      const full = path.join(folder, entry.name)
      if (entry.isFile() && entry.name === CHAT_COPY_IGNORE) {
        if ((await fs.readFile(full, 'utf8')).trim() === '*') files.push(full)
      } else if (entry.isDirectory() && ROOM.test(entry.name)) {
        for (const month of await fs.readdir(full, { withFileTypes: true })) {
          const file = path.join(full, month.name)
          if (month.isFile() && MONTH.test(month.name) && (await beginsWith(file, HEADING))) files.push(file)
        }
      }
    }
  } catch {
    // A folder it cannot read counts as a copy, so it stays locked.
    return { folder, link: false, files }
  }
  return files.length ? { folder, link: false, files } : null
}

export interface ChatCopyRemoval {
  removed: number
  /** Other files keep the Log folder. */
  folderLeft: boolean
}

/**
 * Deletes the files of the app in the copy, then the room folders and the Log
 * folder when nothing else is in them. Your own files stay, and no link is
 * followed: a file whose folder no longer lies in the copy is left alone.
 */
export async function removeChatCopy(workFolder: string): Promise<ChatCopyRemoval> {
  const copy = await findChatCopy(workFolder)
  if (!copy) return { removed: 0, folderLeft: false }
  if (copy.link) throw new Error(`${copy.folder} is a link. The app does not delete through it; remove it in Windows yourself.`)
  const real = await fs.realpath(copy.folder)
  let removed = 0
  for (const file of copy.files) {
    const dir = await fs.realpath(path.dirname(file)).catch(() => '')
    if (dir !== real && path.dirname(dir) !== real) continue
    await fs.unlink(file)
    removed++
  }
  for (const entry of await fs.readdir(copy.folder, { withFileTypes: true })) {
    if (entry.isDirectory() && ROOM.test(entry.name)) await fs.rmdir(path.join(copy.folder, entry.name)).catch(() => undefined)
  }
  await fs.rmdir(copy.folder).catch(() => undefined)
  const left = await fs
    .lstat(copy.folder)
    .then(() => true)
    .catch(() => false)
  return { removed, folderLeft: left }
}
